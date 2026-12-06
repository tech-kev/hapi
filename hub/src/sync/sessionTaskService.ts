import {
    SESSION_TASK_MAX_ACTIVE_PER_SESSION,
    SESSION_TASK_MIN_REPEAT_INTERVAL_MS,
    checkSessionTaskStartAt,
    nextRepeatRunAt,
    type CreateSessionTaskRequest,
    type SessionTask,
    type SessionTaskPromptOutcome,
    type SessionTaskRun,
    type UpdateSessionTaskRequest
} from '@hapi/protocol'
import type { Store } from '../store'
import { toSessionTask, type StoredSessionTask } from '../store/sessionTaskStore'
import type { SessionTaskRunner } from './sessionTaskRunner'

export type SessionTaskErrorResult = {
    ok: false
    status: 400 | 404 | 409
    code: 'task_not_found' | 'invalid_start_at' | 'too_many_tasks' | 'wrong_task_kind' | 'invalid_max_runs' | 'invalid_interval' | 'prompt_pending'
    error: string
}

export type SessionTaskResult = { ok: true; task: SessionTask } | SessionTaskErrorResult

type Deps = {
    store: Pick<Store, 'sessionTasks'>
    runner: SessionTaskRunner
    /** Withdraw a prompt the agent has not taken yet. */
    cancelPrompt: (sessionId: string, localId: string) => Promise<SessionTaskPromptOutcome>
    onTasksChanged: (sessionId: string) => void
    now?: () => number
}

function notFound(): SessionTaskErrorResult {
    return { ok: false, status: 404, code: 'task_not_found', error: 'Task not found' }
}

/**
 * REST-facing operations on session tasks (SOF-65). The runner sends; this
 * creates, edits, pauses, runs now and deletes, and withdraws a waiting
 * prompt where a change makes it obsolete.
 */
export class SessionTaskService {
    constructor(private readonly deps: Deps) {}

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private find(sessionId: string, taskId: string): StoredSessionTask | null {
        const task = this.deps.store.sessionTasks.getById(taskId)
        return task && task.sessionId === sessionId ? task : null
    }

    list(sessionId: string): SessionTask[] {
        return this.deps.store.sessionTasks.list(sessionId).map(toSessionTask)
    }

    listRuns(sessionId: string, limit: number): SessionTaskRun[] {
        return this.deps.store.sessionTasks.listRuns(sessionId, limit)
    }

    create(sessionId: string, request: CreateSessionTaskRequest): SessionTaskResult {
        const now = this.now()
        const startAt = request.startAt ?? now
        const startIssue = checkSessionTaskStartAt(startAt, now)
        if (startIssue) {
            return { ok: false, status: 400, code: 'invalid_start_at', error: startIssue === 'past' ? 'First run is in the past' : 'First run is too far ahead' }
        }
        if (this.deps.store.sessionTasks.countActive(sessionId) >= SESSION_TASK_MAX_ACTIVE_PER_SESSION) {
            return { ok: false, status: 409, code: 'too_many_tasks', error: `A session holds at most ${SESSION_TASK_MAX_ACTIVE_PER_SESSION} active tasks` }
        }
        const task = this.deps.store.sessionTasks.create({
            sessionId,
            kind: request.kind,
            items: request.kind === 'repeat' ? [request.text] : request.items.map((item) => item.text),
            intervalMs: request.intervalMs,
            startAt: Math.max(startAt, now),
            maxRuns: request.kind === 'repeat' ? request.maxRuns ?? null : null,
            now
        })
        this.deps.onTasksChanged(sessionId)
        return { ok: true, task: toSessionTask(task) }
    }

    async update(sessionId: string, taskId: string, patch: UpdateSessionTaskRequest): Promise<SessionTaskResult> {
        const task = this.find(sessionId, taskId)
        if (!task) return notFound()
        if (task.kind === 'repeat' && patch.items !== undefined) {
            return { ok: false, status: 400, code: 'wrong_task_kind', error: 'A repeat task has no prompt list' }
        }
        if (task.kind === 'queue' && (patch.text !== undefined || patch.maxRuns !== undefined)) {
            return { ok: false, status: 400, code: 'wrong_task_kind', error: 'A queue has no single prompt or run limit' }
        }
        if (task.kind === 'repeat' && patch.intervalMs !== undefined && patch.intervalMs < SESSION_TASK_MIN_REPEAT_INTERVAL_MS) {
            return { ok: false, status: 400, code: 'invalid_interval', error: 'Interval too short for a repeat task' }
        }
        if (patch.maxRuns != null && patch.maxRuns <= task.runCount) {
            return { ok: false, status: 400, code: 'invalid_max_runs', error: 'The limit must be above the runs already done' }
        }
        if (patch.paused === false && task.paused
            && this.deps.store.sessionTasks.countActive(sessionId) >= SESSION_TASK_MAX_ACTIVE_PER_SESSION) {
            return { ok: false, status: 409, code: 'too_many_tasks', error: `A session holds at most ${SESSION_TASK_MAX_ACTIVE_PER_SESSION} active tasks` }
        }

        this.deps.runner.hold(taskId)
        try {
            let current = task
            const now = this.now()
            // Pausing takes a waiting prompt back, so a resumed queue sends it again.
            if (patch.paused === true && !task.paused && task.pendingLocalId !== null) {
                const outcome = await this.deps.cancelPrompt(sessionId, task.pendingLocalId)
                if (outcome === 'cancelled' || outcome === 'none') {
                    this.deps.store.sessionTasks.clearPending(taskId, task.pendingLocalId, now)
                    this.deps.store.sessionTasks.markRunCancelled(sessionId, task.pendingLocalId)
                }
                current = this.deps.store.sessionTasks.getById(taskId) ?? current
            }

            const changes: Parameters<Store['sessionTasks']['update']>[1] = {}
            if (patch.paused !== undefined) changes.paused = patch.paused
            if (patch.text !== undefined) changes.items = [patch.text]
            if (patch.items !== undefined) {
                // The sent prompts stay; the rest is replaced.
                const keep = current.runCount + (current.pendingLocalId !== null ? 1 : 0)
                changes.items = [...current.items.slice(0, keep), ...patch.items.map((item) => item.text)]
            }
            if (patch.maxRuns !== undefined) changes.maxRuns = patch.maxRuns
            const intervalMs = patch.intervalMs ?? current.intervalMs
            if (patch.intervalMs !== undefined) changes.intervalMs = intervalMs

            const resuming = patch.paused === false && current.paused
            if (resuming) {
                this.deps.runner.forgetPrompt(current.pendingLocalId)
                changes.lastError = null
                changes.heldUntil = null
            }
            // Where the next run lands after the change.
            const willBePaused = patch.paused ?? current.paused
            if (!willBePaused && current.pendingLocalId === null && current.nextRunAt !== null
                && (resuming || patch.intervalMs !== undefined)) {
                if (current.kind === 'repeat') {
                    // Stay on the grid of the last run; slots missed while paused are not caught up.
                    changes.nextRunAt = current.lastRunAt === null && current.nextRunAt > now
                        ? current.nextRunAt
                        : nextRepeatRunAt(current.lastRunAt ?? current.nextRunAt, intervalMs, now)
                } else if (current.lastTakenAt !== null) {
                    changes.nextRunAt = Math.max(current.lastTakenAt + intervalMs, now)
                } else {
                    changes.nextRunAt = Math.max(current.nextRunAt, now)
                }
            }
            const updated = this.deps.store.sessionTasks.update(taskId, changes, now)
            if (!updated) return notFound()
            // A lowered limit or shortened queue may end the task right away.
            if (updated.pendingLocalId === null) {
                const ended = updated.kind === 'queue'
                    ? updated.runCount >= updated.items.length
                    : updated.maxRuns !== null && updated.runCount >= updated.maxRuns
                if (ended) this.deps.store.sessionTasks.delete(taskId)
            }
            this.deps.onTasksChanged(sessionId)
            return { ok: true, task: toSessionTask(updated) }
        } finally {
            this.deps.runner.release(taskId)
        }
    }

    /** The next run is due now; a paused task becomes active again. */
    runNow(sessionId: string, taskId: string): SessionTaskResult {
        const task = this.find(sessionId, taskId)
        if (!task) return notFound()
        if (task.pendingLocalId !== null) {
            return { ok: false, status: 409, code: 'prompt_pending', error: 'A prompt of this task is still waiting' }
        }
        if (task.paused && this.deps.store.sessionTasks.countActive(sessionId) >= SESSION_TASK_MAX_ACTIVE_PER_SESSION) {
            return { ok: false, status: 409, code: 'too_many_tasks', error: `A session holds at most ${SESSION_TASK_MAX_ACTIVE_PER_SESSION} active tasks` }
        }
        const now = this.now()
        const updated = this.deps.store.sessionTasks.update(taskId, {
            paused: false,
            nextRunAt: now,
            heldUntil: null,
            lastError: null
        }, now)
        if (!updated) return notFound()
        this.deps.onTasksChanged(sessionId)
        return { ok: true, task: toSessionTask(updated) }
    }

    async delete(sessionId: string, taskId: string): Promise<{ ok: true; prompt: SessionTaskPromptOutcome } | SessionTaskErrorResult> {
        const task = this.find(sessionId, taskId)
        if (!task) return notFound()
        this.deps.runner.hold(taskId)
        try {
            let prompt: SessionTaskPromptOutcome = 'none'
            if (task.pendingLocalId !== null) {
                prompt = await this.deps.cancelPrompt(sessionId, task.pendingLocalId)
                if (prompt === 'cancelled') this.deps.store.sessionTasks.markRunCancelled(sessionId, task.pendingLocalId)
                this.deps.runner.forgetPrompt(task.pendingLocalId)
            }
            this.deps.store.sessionTasks.delete(taskId)
            this.deps.onTasksChanged(sessionId)
            return { ok: true, prompt }
        } finally {
            this.deps.runner.release(taskId)
        }
    }
}
