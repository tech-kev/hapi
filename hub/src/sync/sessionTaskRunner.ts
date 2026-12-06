import {
    buildSessionTaskMessageLocalId,
    nextRepeatRunAt,
    type SessionTaskErrorCode,
    type SessionTaskPromptOutcome
} from '@hapi/protocol'
import type { Session } from '@hapi/protocol/types'
import type { Store } from '../store'
import {
    SESSION_TASK_RUN_RETENTION_MS,
    sessionTaskRunPreview,
    type StoredSessionTask
} from '../store/sessionTaskStore'

/**
 * Drives session tasks (SOF-65) on the hub's 5 s tick.
 *
 * At most one prompt per task is outstanding. A due run goes out only while
 * the session is idle: no turn running, no approval or question waiting and
 * no other user prompt queued. So a task never stacks prompts on a busy
 * agent, and a queue really sends its next prompt after the previous turn.
 *
 * - An inactive session (also an archived one) is resumed first, through
 *   the engine's wake gate (backoff, at most a few resumes at a time).
 * - `repeat`: fixed grid. A run that waited (busy session, offline machine,
 *   hub down) goes out once when it can, later slots stay on the grid; slots
 *   that passed meanwhile are skipped, not caught up.
 * - `queue`: the next prompt is due `intervalMs` after the agent took the
 *   previous one (at least `QUEUE_MIN_GAP_MS`), and still waits for idle.
 * - A known usage-limit reset holds every run until the reset, so a task
 *   does not hammer an exhausted plan.
 * - The task steps on only when the CLI acknowledges the prompt (`invokedAt`).
 *   A prompt the user discarded from the queued-message bar counts as done.
 *
 * Everything lives in SQLite, so a hub restart picks up where it was: the
 * localId of a prompt is derived from the task's `send_seq`, which makes an
 * insert that happened right before a crash idempotent.
 */

/** Wakes per pending prompt before the runner gives up with `prompt_not_taken`. */
export const SESSION_TASK_MAX_PENDING_WAKES = 3
/** A queue's next prompt never goes out sooner than this after the previous was taken. */
export const QUEUE_MIN_GAP_MS = 10_000
/** A skipped slot is written to the history at most this often per task. */
export const SESSION_TASK_SKIP_LOG_MS = 60 * 60 * 1000
/** Margin after a usage-limit reset (same as the schedule picker, SOF-95). */
export const SESSION_TASK_QUOTA_RESET_MARGIN_MS = 2 * 60 * 1000
const RUN_PRUNE_INTERVAL_MS = 60 * 60 * 1000

export type SessionWakeOutcome =
    | { type: 'active' }
    | { type: 'waking' }
    | { type: 'refused'; code: string }

export type SessionTaskRunnerDeps = {
    store: Pick<Store, 'sessionTasks' | 'messages'>
    getSession: (sessionId: string) => Session | undefined
    /** The session can take a new prompt now (see class comment). */
    isIdle: (session: Session) => boolean
    /** Resume an inactive session; answers whether it is running, being woken, or why not. */
    wake: (session: Session) => SessionWakeOutcome
    /** Insert the prompt as a normal user message. */
    sendPrompt: (sessionId: string, payload: { text: string; localId: string }) => Promise<void>
    /** Withdraw a prompt the agent has not taken. */
    cancelPrompt: (sessionId: string, localId: string) => Promise<SessionTaskPromptOutcome>
    /** Until when the session's plan is out of quota (epoch ms), or null. */
    quotaBlockedUntil: (session: Session) => number | null
    onTasksChanged: (sessionId: string) => void
    now?: () => number
    /** Wait after a failed send before the next try. */
    retryDelayMs?: number
    log?: (message: string, detail: Record<string, unknown>) => void
}

export function taskErrorCodeFor(wakeCode: string): SessionTaskErrorCode {
    switch (wakeCode) {
        case 'no_machine_online':
            return 'machine_offline'
        case 'resume_unavailable':
        case 'resume_failed':
        case 'session_not_found':
        case 'access_denied':
        case 'flavor_removed':
            return 'session_unavailable'
        default:
            return 'session_unavailable'
    }
}

/** The prompt the task's next run sends. */
export function nextTaskPrompt(task: StoredSessionTask): string | undefined {
    return task.kind === 'queue' ? task.items[task.runCount] : task.items[0]
}

export class SessionTaskRunner {
    private readonly inFlight = new Set<string>()
    /** Tasks the engine changes itself (pause, delete): the tick leaves them alone. */
    private readonly held = new Set<string>()
    private readonly pendingWakes = new Map<string, number>()
    /** Prompts whose current resume attempt was counted already. */
    private readonly wakeCounted = new Set<string>()
    private readonly skipLoggedAt = new Map<string, number>()
    private lastPruneAt = 0

    constructor(private readonly deps: SessionTaskRunnerDeps) {}

    hold(taskId: string): void {
        this.held.add(taskId)
    }

    release(taskId: string): void {
        this.held.delete(taskId)
    }

    /** The user resumed or deleted the task: wake for its prompt from scratch. */
    forgetPrompt(localId: string | null): void {
        if (localId) this.pendingWakes.delete(localId)
    }

    async tick(): Promise<void> {
        const now = this.now()
        this.prune(now)
        const runs: Array<Promise<void>> = []
        for (const task of this.deps.store.sessionTasks.findRunnable(now)) {
            if (this.inFlight.has(task.id) || this.held.has(task.id)) continue
            this.inFlight.add(task.id)
            runs.push(this.run(task, now).finally(() => this.inFlight.delete(task.id)))
        }
        if (runs.length > 0) await Promise.all(runs)
    }

    private prune(now: number): void {
        if (now - this.lastPruneAt < RUN_PRUNE_INTERVAL_MS) return
        this.lastPruneAt = now
        try {
            this.deps.store.sessionTasks.pruneRuns(now - SESSION_TASK_RUN_RETENTION_MS)
        } catch (error) {
            this.log('prune failed', error)
        }
        for (const taskId of this.skipLoggedAt.keys()) {
            if (!this.deps.store.sessionTasks.getById(taskId)) this.skipLoggedAt.delete(taskId)
        }
    }

    private async run(task: StoredSessionTask, now: number): Promise<void> {
        try {
            if (task.pendingLocalId !== null) {
                this.settle(task, now)
                return
            }
            if (task.paused || task.nextRunAt === null || task.nextRunAt > now) return
            await this.deliver(task, now)
        } catch (error) {
            this.log('run failed', error, task)
            const failedAt = this.now()
            if (this.deps.store.sessionTasks.setHold(task.id, 'send_failed', failedAt + (this.deps.retryDelayMs ?? 30_000), failedAt)) {
                this.recordRun(task, { outcome: 'failed', detail: 'send_failed', now: failedAt })
                this.changed(task.sessionId)
            }
        }
    }

    /** A prompt is out: see whether the agent took it, and step the task on. */
    private settle(task: StoredSessionTask, now: number): void {
        const store = this.deps.store.sessionTasks
        const localId = task.pendingLocalId as string
        const lookup = this.deps.store.messages.lookupQueuedMessage(task.sessionId, localId)

        if (lookup.status === 'invoked' || lookup.status === 'absent') {
            const taken = lookup.status === 'invoked'
            const takenAt = taken ? (lookup.message.invokedAt ?? now) : now
            this.complete(task, localId, taken, takenAt, now)
            return
        }
        if (lookup.status === 'indeterminate') {
            // Only Retry or Discard in the queued-message bar moves this on.
            if (store.setHold(task.id, 'prompt_indeterminate', null, now)) this.changed(task.sessionId)
            return
        }
        if (task.lastError === 'prompt_indeterminate' && store.setHold(task.id, null, null, now)) {
            this.changed(task.sessionId)
        }

        // A repeat slot that comes due while the prompt still waits is skipped.
        if (task.kind === 'repeat' && !task.paused && task.nextRunAt !== null && task.nextRunAt <= now) {
            const skippedFor = task.nextRunAt
            if (store.moveNextRun(task.id, nextRepeatRunAt(task.nextRunAt, task.intervalMs, now), now)) {
                this.recordSkip(task, skippedFor, 'previous_prompt_waiting', now)
                this.changed(task.sessionId)
            }
        }

        // The prompt waits in a session that is not running (it ended before
        // the agent took it): wake it so the prompt is replayed, a few times.
        // A paused task wakes nothing.
        const session = this.deps.getSession(task.sessionId)
        if (session && !session.active && !task.paused) {
            const attempts = this.pendingWakes.get(localId) ?? 0
            if (attempts >= SESSION_TASK_MAX_PENDING_WAKES) {
                if (store.setHold(task.id, 'prompt_not_taken', null, now)) this.changed(task.sessionId)
                return
            }
            const outcome = this.deps.wake(session)
            if (outcome.type === 'refused') {
                this.applyWakeRefusal(task, outcome.code, now, false)
            } else if (outcome.type === 'waking') {
                // Counted once per resume attempt the gate actually starts.
                if (!this.wakeCounted.has(localId)) {
                    this.wakeCounted.add(localId)
                    this.pendingWakes.set(localId, attempts + 1)
                }
            }
        } else {
            this.wakeCounted.delete(localId)
        }
    }

    private complete(task: StoredSessionTask, localId: string, taken: boolean, takenAt: number, now: number): void {
        const store = this.deps.store.sessionTasks
        this.pendingWakes.delete(localId)
        this.wakeCounted.delete(localId)
        if (taken) store.markRunTaken(task.sessionId, localId, takenAt)
        else store.markRunCancelled(task.sessionId, localId)

        const done = task.runCount + 1
        const finished = task.kind === 'queue'
            ? done >= task.items.length
            : task.maxRuns !== null && done >= task.maxRuns
        if (finished) {
            // Nothing left to send; the prompts stay in the transcript, the runs in the history.
            if (store.delete(task.id)) this.changed(task.sessionId)
            this.skipLoggedAt.delete(task.id)
            return
        }
        let nextRunAt: number | null | undefined
        if (task.kind === 'queue') {
            nextRunAt = takenAt + Math.max(task.intervalMs, QUEUE_MIN_GAP_MS)
        } else if (task.nextRunAt !== null && task.nextRunAt < takenAt) {
            // A slot passed while the prompt waited for the agent: skip it.
            this.recordSkip(task, task.nextRunAt, 'previous_prompt_waiting', now)
            nextRunAt = nextRepeatRunAt(task.nextRunAt, task.intervalMs, now)
        } else {
            nextRunAt = undefined
        }
        if (store.settlePending(task.id, { localId, takenAt, nextRunAt, now })) this.changed(task.sessionId)
    }

    private async deliver(task: StoredSessionTask, now: number): Promise<void> {
        const store = this.deps.store.sessionTasks
        if (task.heldUntil !== null && task.heldUntil > now) return
        if (task.lastError === 'quota_exhausted' && store.setHold(task.id, null, null, now)) {
            // The reset passed; checked again right below.
            this.changed(task.sessionId)
        }
        const session = this.deps.getSession(task.sessionId)
        if (!session) {
            // The session is gone; its tasks normally went with it (FK cascade).
            if (store.delete(task.id)) this.changed(task.sessionId)
            return
        }

        const blockedUntil = this.deps.quotaBlockedUntil(session)
        if (blockedUntil !== null && blockedUntil > now) {
            if (store.setHold(task.id, 'quota_exhausted', blockedUntil + SESSION_TASK_QUOTA_RESET_MARGIN_MS, now)) {
                this.recordRun(task, { outcome: 'failed', detail: 'quota_exhausted', now })
                this.changed(task.sessionId)
            }
            return
        }

        if (!session.active) {
            const outcome = this.deps.wake(session)
            if (outcome.type === 'refused') this.applyWakeRefusal(task, outcome.code, now, true)
            return
        }

        if (!this.deps.isIdle(session)) {
            // The run waits for the turn to end. A repeat slot that passes
            // meanwhile is not caught up later; note it in the history.
            if (task.kind === 'repeat' && task.nextRunAt !== null && now - task.nextRunAt >= task.intervalMs) {
                this.recordSkip(task, task.nextRunAt + task.intervalMs, 'session_busy', now)
            }
            return
        }

        await this.send(task, session)
    }

    private async send(task: StoredSessionTask, session: Session): Promise<void> {
        const store = this.deps.store.sessionTasks
        const text = nextTaskPrompt(task)
        if (text === undefined) {
            if (store.delete(task.id)) this.changed(task.sessionId)
            return
        }
        const localId = buildSessionTaskMessageLocalId(task.id, task.sendSeq + 1)
        // A previous hub process may have inserted this prompt and stopped
        // before recording it; the localId makes the insert idempotent.
        if (this.deps.store.messages.lookupQueuedMessage(session.id, localId).status === 'absent') {
            await this.deps.sendPrompt(session.id, { text, localId })
        }

        // The insert awaited: the task may have been paused, edited or deleted meanwhile.
        const current = store.getById(task.id)
        if (!current || current.paused || current.sendSeq !== task.sendSeq || current.sessionId !== task.sessionId) {
            await this.takeBack(session.id, localId)
            return
        }
        const sentAt = this.now()
        const nextRunAt = task.kind === 'repeat' && task.nextRunAt !== null
            ? nextRepeatRunAt(task.nextRunAt, task.intervalMs, sentAt)
            : null
        if (!store.markSent(task.id, { expectedSendSeq: task.sendSeq, localId, nextRunAt, now: sentAt })) {
            await this.takeBack(session.id, localId)
            return
        }
        this.recordRun(task, {
            runNumber: task.runCount + 1,
            localId,
            outcome: 'sent',
            preview: sessionTaskRunPreview(text),
            now: sentAt
        })
        this.changed(task.sessionId)
    }

    private async takeBack(sessionId: string, localId: string): Promise<void> {
        try {
            await this.deps.cancelPrompt(sessionId, localId)
        } catch (error) {
            this.log('could not take back an untracked prompt', error)
        }
    }

    private applyWakeRefusal(task: StoredSessionTask, wakeCode: string, now: number, recordFailure: boolean): void {
        const code = taskErrorCodeFor(wakeCode)
        if (!this.deps.store.sessionTasks.setHold(task.id, code, null, now)) return
        if (recordFailure) this.recordRun(task, { outcome: 'failed', detail: code, now })
        this.changed(task.sessionId)
    }

    private recordSkip(task: StoredSessionTask, scheduledFor: number, detail: string, now: number): void {
        const last = this.skipLoggedAt.get(task.id)
        if (last !== undefined && now - last < SESSION_TASK_SKIP_LOG_MS) return
        this.skipLoggedAt.set(task.id, now)
        this.recordRun(task, { outcome: 'skipped', scheduledFor, detail, now })
    }

    private recordRun(task: StoredSessionTask, run: {
        runNumber?: number
        localId?: string
        outcome: 'sent' | 'skipped' | 'failed'
        scheduledFor?: number | null
        detail?: string | null
        preview?: string | null
        now: number
    }): void {
        this.deps.store.sessionTasks.recordRun({
            sessionId: task.sessionId,
            taskId: task.id,
            taskKind: task.kind,
            runNumber: run.runNumber ?? null,
            localId: run.localId ?? null,
            outcome: run.outcome,
            scheduledFor: run.scheduledFor === undefined ? task.nextRunAt : run.scheduledFor,
            detail: run.detail ?? null,
            preview: run.preview ?? sessionTaskRunPreview(nextTaskPrompt(task) ?? task.items[0] ?? '')
        }, run.now)
    }

    private changed(sessionId: string): void {
        this.deps.onTasksChanged(sessionId)
    }

    private log(message: string, error: unknown, task?: StoredSessionTask): void {
        this.deps.log?.(`[session-task] ${message}`, {
            ...(task ? { taskId: task.id, sessionId: task.sessionId } : {}),
            error: error instanceof Error ? error.message : String(error)
        })
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }
}
