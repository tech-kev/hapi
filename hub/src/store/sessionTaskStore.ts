import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import {
    SESSION_TASK_RUN_PREVIEW_LENGTH,
    type SessionTask,
    type SessionTaskErrorCode,
    type SessionTaskKind,
    type SessionTaskRun,
    type SessionTaskRunOutcome
} from '@hapi/protocol'

/**
 * Session tasks (SOF-65): `repeat` and `queue` prompts the hub sends on its
 * own schedule. Created by the v40→v41 migration and by createSchema.
 *
 * Both tables hang off `sessions` with ON DELETE CASCADE: a deleted session
 * takes its tasks and their history with it. A merge moves them first
 * (`transfer`, called from `SessionCache.mergeSessionData`).
 *
 * `run_count` counts prompts the agent took (or the user discarded); for a
 * queue it is the index of the next item. `send_seq` counts every insert,
 * including prompts the hub withdrew again (pause, delete), and names the
 * next prompt's localId, so a withdrawn prompt is never sent again under the
 * same localId while a hub restart between insert and bookkeeping stays idempotent.
 */
export const SESSION_TASK_TABLES_SQL = `
    CREATE TABLE IF NOT EXISTS session_tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('repeat', 'queue')),
        items TEXT NOT NULL,
        interval_ms INTEGER NOT NULL,
        start_at INTEGER NOT NULL,
        next_run_at INTEGER,
        max_runs INTEGER,
        run_count INTEGER NOT NULL DEFAULT 0,
        send_seq INTEGER NOT NULL DEFAULT 0,
        paused INTEGER NOT NULL DEFAULT 0,
        pending_local_id TEXT,
        pending_since INTEGER,
        last_run_at INTEGER,
        last_taken_at INTEGER,
        held_until INTEGER,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_session_tasks_session_created
        ON session_tasks(session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_session_tasks_next_run
        ON session_tasks(paused, next_run_at);

    CREATE TABLE IF NOT EXISTS session_task_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        task_kind TEXT NOT NULL,
        run_number INTEGER,
        local_id TEXT,
        outcome TEXT NOT NULL CHECK (outcome IN ('sent', 'skipped', 'failed', 'cancelled')),
        scheduled_for INTEGER,
        detail TEXT,
        preview TEXT,
        recorded_at INTEGER NOT NULL,
        taken_at INTEGER,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_session_task_runs_session_recorded
        ON session_task_runs(session_id, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_session_task_runs_local_id
        ON session_task_runs(session_id, local_id);
`

/** History rows kept per session (newest win). */
export const SESSION_TASK_RUNS_PER_SESSION = 300
/** History rows older than this are dropped. */
export const SESSION_TASK_RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export type StoredSessionTask = {
    id: string
    sessionId: string
    kind: SessionTaskKind
    items: string[]
    intervalMs: number
    startAt: number
    nextRunAt: number | null
    maxRuns: number | null
    runCount: number
    sendSeq: number
    paused: boolean
    pendingLocalId: string | null
    pendingSince: number | null
    lastRunAt: number | null
    lastTakenAt: number | null
    heldUntil: number | null
    lastError: SessionTaskErrorCode | null
    createdAt: number
    updatedAt: number
}

type TaskRow = {
    id: string
    session_id: string
    kind: string
    items: string
    interval_ms: number
    start_at: number
    next_run_at: number | null
    max_runs: number | null
    run_count: number
    send_seq: number
    paused: number
    pending_local_id: string | null
    pending_since: number | null
    last_run_at: number | null
    last_taken_at: number | null
    held_until: number | null
    last_error: string | null
    created_at: number
    updated_at: number
}

type RunRow = {
    id: number
    session_id: string
    task_id: string
    task_kind: string
    run_number: number | null
    local_id: string | null
    outcome: string
    scheduled_for: number | null
    detail: string | null
    preview: string | null
    recorded_at: number
    taken_at: number | null
}

function parseItems(raw: string): string[] {
    try {
        const parsed = JSON.parse(raw) as unknown
        return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
        return []
    }
}

function toTask(row: TaskRow): StoredSessionTask {
    return {
        id: row.id,
        sessionId: row.session_id,
        kind: row.kind === 'queue' ? 'queue' : 'repeat',
        items: parseItems(row.items),
        intervalMs: row.interval_ms,
        startAt: row.start_at,
        nextRunAt: row.next_run_at,
        maxRuns: row.max_runs,
        runCount: row.run_count,
        sendSeq: row.send_seq,
        paused: row.paused !== 0,
        pendingLocalId: row.pending_local_id,
        pendingSince: row.pending_since,
        lastRunAt: row.last_run_at,
        lastTakenAt: row.last_taken_at,
        heldUntil: row.held_until,
        lastError: row.last_error as SessionTaskErrorCode | null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    }
}

function toRun(row: RunRow): SessionTaskRun {
    return {
        id: row.id,
        sessionId: row.session_id,
        taskId: row.task_id,
        taskKind: row.task_kind === 'queue' ? 'queue' : 'repeat',
        runNumber: row.run_number,
        outcome: row.outcome as SessionTaskRunOutcome,
        scheduledFor: row.scheduled_for,
        recordedAt: row.recorded_at,
        takenAt: row.taken_at,
        detail: row.detail,
        preview: row.preview
    }
}

/** Runs a task makes in total when it ends by itself, else null. */
export function sessionTaskTotalRuns(task: Pick<StoredSessionTask, 'kind' | 'items' | 'maxRuns'>): number | null {
    return task.kind === 'queue' ? task.items.length : task.maxRuns
}

/** The wire shape of a stored task. */
export function toSessionTask(task: StoredSessionTask): SessionTask {
    return {
        id: task.id,
        sessionId: task.sessionId,
        kind: task.kind,
        paused: task.paused,
        items: task.items.map((text) => ({ text })),
        intervalMs: task.intervalMs,
        maxRuns: task.kind === 'repeat' ? task.maxRuns : null,
        runCount: task.runCount,
        totalRuns: sessionTaskTotalRuns(task),
        nextRunAt: task.paused ? null : task.nextRunAt,
        pending: task.pendingLocalId !== null,
        startAt: task.startAt,
        lastRunAt: task.lastRunAt,
        heldUntil: task.heldUntil,
        lastError: task.lastError,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt
    }
}

export function sessionTaskRunPreview(text: string): string {
    const flat = text.trim().replace(/\s+/g, ' ')
    return flat.length > SESSION_TASK_RUN_PREVIEW_LENGTH
        ? `${flat.slice(0, SESSION_TASK_RUN_PREVIEW_LENGTH - 1)}…`
        : flat
}

export type SessionTaskRunInput = {
    sessionId: string
    taskId: string
    taskKind: SessionTaskKind
    runNumber: number | null
    localId?: string | null
    outcome: SessionTaskRunOutcome
    scheduledFor: number | null
    detail?: string | null
    preview?: string | null
}

export class SessionTaskStore {
    constructor(private readonly db: Database) {}

    create(input: {
        sessionId: string
        kind: SessionTaskKind
        items: string[]
        intervalMs: number
        startAt: number
        maxRuns: number | null
        now: number
    }): StoredSessionTask {
        const id = randomUUID()
        this.db.prepare(`
            INSERT INTO session_tasks (
                id, session_id, kind, items, interval_ms, start_at, next_run_at, max_runs,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            id,
            input.sessionId,
            input.kind,
            JSON.stringify(input.items),
            input.intervalMs,
            input.startAt,
            input.startAt,
            input.kind === 'repeat' ? input.maxRuns : null,
            input.now,
            input.now
        )
        return this.getById(id)!
    }

    getById(taskId: string): StoredSessionTask | null {
        const row = this.db.prepare('SELECT * FROM session_tasks WHERE id = ?').get(taskId) as TaskRow | null
        return row ? toTask(row) : null
    }

    list(sessionId: string): StoredSessionTask[] {
        const rows = this.db.prepare(
            'SELECT * FROM session_tasks WHERE session_id = ? ORDER BY created_at ASC, id ASC'
        ).all(sessionId) as TaskRow[]
        return rows.map(toTask)
    }

    countActive(sessionId: string): number {
        const row = this.db.prepare(
            'SELECT COUNT(*) AS n FROM session_tasks WHERE session_id = ? AND paused = 0'
        ).get(sessionId) as { n: number } | null
        return row?.n ?? 0
    }

    /** Tasks the runner has to look at: a prompt waiting, or an active task that is due. */
    findRunnable(now: number): StoredSessionTask[] {
        const rows = this.db.prepare(`
            SELECT * FROM session_tasks
            WHERE pending_local_id IS NOT NULL
               OR (paused = 0 AND next_run_at IS NOT NULL AND next_run_at <= ?)
            ORDER BY COALESCE(next_run_at, 0) ASC, created_at ASC
        `).all(now) as TaskRow[]
        return rows.map(toTask)
    }

    /**
     * Record an inserted prompt. Compare-and-set on `send_seq`: two
     * overlapping runs cannot both count the same send.
     */
    markSent(taskId: string, input: { expectedSendSeq: number; localId: string; nextRunAt: number | null; now: number }): boolean {
        return this.db.prepare(`
            UPDATE session_tasks
            SET send_seq = send_seq + 1,
                pending_local_id = ?,
                pending_since = ?,
                next_run_at = ?,
                last_run_at = ?,
                last_error = NULL,
                held_until = NULL,
                updated_at = ?
            WHERE id = ? AND send_seq = ? AND pending_local_id IS NULL
        `).run(input.localId, input.now, input.nextRunAt, input.now, input.now, taskId, input.expectedSendSeq).changes > 0
    }

    /**
     * The pending prompt was taken (or discarded by the user): count it and
     * schedule the next run. `nextRunAt` undefined keeps the stored value.
     */
    settlePending(taskId: string, input: { localId: string; takenAt: number; nextRunAt: number | null | undefined; now: number }): boolean {
        const current = this.getById(taskId)
        if (!current || current.pendingLocalId !== input.localId) return false
        return this.db.prepare(`
            UPDATE session_tasks
            SET run_count = run_count + 1,
                pending_local_id = NULL,
                pending_since = NULL,
                last_taken_at = ?,
                next_run_at = ?,
                updated_at = ?
            WHERE id = ? AND pending_local_id = ?
        `).run(
            input.takenAt,
            input.nextRunAt === undefined ? current.nextRunAt : input.nextRunAt,
            input.now,
            taskId,
            input.localId
        ).changes > 0
    }

    /**
     * The hub withdrew the pending prompt (pause): the same item goes out
     * again later. A queue, which had no next run while it waited, is due again.
     */
    clearPending(taskId: string, localId: string, now: number): boolean {
        return this.db.prepare(`
            UPDATE session_tasks
            SET pending_local_id = NULL, pending_since = NULL,
                next_run_at = COALESCE(next_run_at, ?), updated_at = ?
            WHERE id = ? AND pending_local_id = ?
        `).run(now, now, taskId, localId).changes > 0
    }

    /** Move a repeat task's due run to the next slot without sending. */
    moveNextRun(taskId: string, nextRunAt: number | null, now: number): boolean {
        return this.db.prepare(`
            UPDATE session_tasks SET next_run_at = ?, updated_at = ?
            WHERE id = ? AND (next_run_at IS NOT ? )
        `).run(nextRunAt, now, taskId, nextRunAt).changes > 0
    }

    /** Set or clear why runs do not go out, and until when nothing is tried. Changes only when something differs. */
    setHold(taskId: string, error: SessionTaskErrorCode | null, heldUntil: number | null, now: number): boolean {
        return this.db.prepare(`
            UPDATE session_tasks SET last_error = ?, held_until = ?, updated_at = ?
            WHERE id = ? AND (last_error IS NOT ? OR held_until IS NOT ?)
        `).run(error, heldUntil, now, taskId, error, heldUntil).changes > 0
    }

    update(taskId: string, patch: {
        paused?: boolean
        items?: string[]
        intervalMs?: number
        maxRuns?: number | null
        nextRunAt?: number | null
        lastError?: SessionTaskErrorCode | null
        heldUntil?: number | null
    }, now: number): StoredSessionTask | null {
        const sets: string[] = []
        const values: Array<string | number | null> = []
        if (patch.paused !== undefined) { sets.push('paused = ?'); values.push(patch.paused ? 1 : 0) }
        if (patch.items !== undefined) { sets.push('items = ?'); values.push(JSON.stringify(patch.items)) }
        if (patch.intervalMs !== undefined) { sets.push('interval_ms = ?'); values.push(patch.intervalMs) }
        if (patch.maxRuns !== undefined) { sets.push('max_runs = ?'); values.push(patch.maxRuns) }
        if (patch.nextRunAt !== undefined) { sets.push('next_run_at = ?'); values.push(patch.nextRunAt) }
        if (patch.lastError !== undefined) { sets.push('last_error = ?'); values.push(patch.lastError) }
        if (patch.heldUntil !== undefined) { sets.push('held_until = ?'); values.push(patch.heldUntil) }
        sets.push('updated_at = ?')
        values.push(now)
        this.db.prepare(`UPDATE session_tasks SET ${sets.join(', ')} WHERE id = ?`).run(...values, taskId)
        return this.getById(taskId)
    }

    delete(taskId: string): boolean {
        return this.db.prepare('DELETE FROM session_tasks WHERE id = ?').run(taskId).changes > 0
    }

    /** Move tasks and their history to the surviving session of a merge. */
    transfer(fromSessionId: string, toSessionId: string): number {
        if (fromSessionId === toSessionId) return 0
        return this.db.transaction(() => {
            const moved = this.db.prepare('UPDATE session_tasks SET session_id = ? WHERE session_id = ?')
                .run(toSessionId, fromSessionId).changes
            const movedRuns = this.db.prepare('UPDATE session_task_runs SET session_id = ? WHERE session_id = ?')
                .run(toSessionId, fromSessionId).changes
            return moved + movedRuns
        })()
    }

    recordRun(run: SessionTaskRunInput, now: number): void {
        this.db.transaction(() => {
            this.db.prepare(`
                INSERT INTO session_task_runs (
                    session_id, task_id, task_kind, run_number, local_id, outcome,
                    scheduled_for, detail, preview, recorded_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                run.sessionId,
                run.taskId,
                run.taskKind,
                run.runNumber,
                run.localId ?? null,
                run.outcome,
                run.scheduledFor,
                run.detail ?? null,
                run.preview ?? null,
                now
            )
            // Keep the newest rows per session.
            this.db.prepare(`
                DELETE FROM session_task_runs
                WHERE session_id = ? AND id NOT IN (
                    SELECT id FROM session_task_runs WHERE session_id = ?
                    ORDER BY recorded_at DESC, id DESC LIMIT ?
                )
            `).run(run.sessionId, run.sessionId, SESSION_TASK_RUNS_PER_SESSION)
        })()
    }

    markRunTaken(sessionId: string, localId: string, takenAt: number): boolean {
        return this.db.prepare(`
            UPDATE session_task_runs SET taken_at = ?
            WHERE session_id = ? AND local_id = ? AND outcome = 'sent' AND taken_at IS NULL
        `).run(takenAt, sessionId, localId).changes > 0
    }

    markRunCancelled(sessionId: string, localId: string): boolean {
        return this.db.prepare(`
            UPDATE session_task_runs SET outcome = 'cancelled'
            WHERE session_id = ? AND local_id = ? AND outcome = 'sent'
        `).run(sessionId, localId).changes > 0
    }

    listRuns(sessionId: string, limit: number): SessionTaskRun[] {
        const rows = this.db.prepare(`
            SELECT * FROM session_task_runs WHERE session_id = ?
            ORDER BY recorded_at DESC, id DESC LIMIT ?
        `).all(sessionId, limit) as RunRow[]
        return rows.map(toRun)
    }

    pruneRuns(olderThan: number): number {
        return this.db.prepare('DELETE FROM session_task_runs WHERE recorded_at < ?').run(olderThan).changes
    }
}
