import { z } from 'zod'

/**
 * Session tasks (SOF-65, port of upstream tiann/hapi#2614): prompts the hub
 * sends into a session on its own schedule, also while nobody watches.
 *
 * - `repeat`: the same prompt on a fixed grid (`startAt + k * intervalMs`),
 *   optionally bounded by `maxRuns`.
 * - `queue`: a list of prompts sent one after another; the next one goes out
 *   `intervalMs` after the agent took the previous one, and never while the
 *   session is still working on a turn.
 *
 * A due run only goes out while the session is idle (no turn running, no
 * approval waiting, no other user prompt waiting). An inactive or archived
 * session is resumed first. A `repeat` slot that passes while a run waits is
 * skipped, so a busy or offline session never gets a burst of catch-up runs.
 */

/** localId prefix of the messages a task inserts (`hapi-task:<taskId>:<n>`). */
export const SESSION_TASK_MESSAGE_LOCAL_ID_PREFIX = 'hapi-task:'

/** Shortest interval of a `repeat` task. */
export const SESSION_TASK_MIN_REPEAT_INTERVAL_MS = 60 * 1000
/** A `queue` may send its next prompt right after the previous turn (interval 0). */
export const SESSION_TASK_MIN_QUEUE_INTERVAL_MS = 0
export const SESSION_TASK_MAX_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000
export const SESSION_TASK_MAX_ITEMS = 50
export const SESSION_TASK_MAX_TEXT_LENGTH = 20_000
export const SESSION_TASK_MAX_RUNS = 10_000
/** How far ahead a task's first run may be. */
export const SESSION_TASK_MAX_START_OFFSET_MS = 366 * 24 * 60 * 60 * 1000
/** Tolerance for a first-run time that is already in the past (clock skew, slow request). */
export const SESSION_TASK_START_GRACE_MS = 60 * 1000
/** A session may not hold more active (not paused) tasks than this. */
export const SESSION_TASK_MAX_ACTIVE_PER_SESSION = 20
/** How much of a prompt a run-history `preview` carries. */
export const SESSION_TASK_RUN_PREVIEW_LENGTH = 120

export const SessionTaskKindSchema = z.enum(['repeat', 'queue'])
export type SessionTaskKind = z.infer<typeof SessionTaskKindSchema>

/**
 * Why a due run did not go out. None of them pauses the task: it stays due
 * and goes on by itself once the cause is gone; the code clears on the next
 * prompt that goes out.
 *
 * - `machine_offline`: the session's machine has no runner online.
 * - `session_unavailable`: the session cannot be resumed right now.
 * - `quota_exhausted`: the plan's usage limit is reached; `heldUntil` is the reset.
 * - `prompt_indeterminate`: the prompt was sent, whether the agent took it is unknown
 *   (Retry or Discard in the queued-message bar).
 * - `prompt_not_taken`: the session was woken a few times for the prompt, the agent never took it.
 * - `send_failed`: anything else that stopped a run (retried after a delay).
 */
export const SessionTaskErrorCodeSchema = z.enum([
    'machine_offline',
    'session_unavailable',
    'quota_exhausted',
    'prompt_indeterminate',
    'prompt_not_taken',
    'send_failed'
])
export type SessionTaskErrorCode = z.infer<typeof SessionTaskErrorCodeSchema>

const TaskTextSchema = z.string()
    .max(SESSION_TASK_MAX_TEXT_LENGTH)
    .refine((text) => text.trim().length > 0, { message: 'text must not be blank' })

const RepeatIntervalSchema = z.number().int()
    .min(SESSION_TASK_MIN_REPEAT_INTERVAL_MS)
    .max(SESSION_TASK_MAX_INTERVAL_MS)

const QueueIntervalSchema = z.number().int()
    .min(SESSION_TASK_MIN_QUEUE_INTERVAL_MS)
    .max(SESSION_TASK_MAX_INTERVAL_MS)

const ItemsSchema = z.array(z.object({ text: TaskTextSchema }).strict())
    .min(1)
    .max(SESSION_TASK_MAX_ITEMS)

export const SessionTaskSchema = z.object({
    id: z.string(),
    sessionId: z.string(),
    kind: SessionTaskKindSchema,
    paused: z.boolean(),
    /** `repeat`: exactly one entry. `queue`: all prompts in sending order (sent ones included). */
    items: z.array(z.object({ text: z.string() })),
    intervalMs: z.number().int().nonnegative(),
    /** `repeat`: stop after this many runs. `queue`: null (the items bound it). */
    maxRuns: z.number().int().positive().nullable(),
    /** Prompts the agent took (or the user discarded) so far. */
    runCount: z.number().int().nonnegative(),
    /** Runs in total when the task ends on its own, else null. */
    totalRuns: z.number().int().positive().nullable(),
    /** When the next run is due. null while a queue waits for the agent to take its prompt. */
    nextRunAt: z.number().nullable(),
    /** A prompt of this task is waiting for the agent. */
    pending: z.boolean(),
    startAt: z.number(),
    lastRunAt: z.number().nullable(),
    /** No run before this time (usage-limit reset, retry delay). */
    heldUntil: z.number().nullable(),
    lastError: SessionTaskErrorCodeSchema.nullable(),
    createdAt: z.number(),
    updatedAt: z.number()
})
export type SessionTask = z.infer<typeof SessionTaskSchema>

export const CreateSessionTaskRequestSchema = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('repeat'),
        text: TaskTextSchema,
        intervalMs: RepeatIntervalSchema,
        /** First run. Defaults to now. */
        startAt: z.number().int().positive().optional(),
        maxRuns: z.number().int().min(1).max(SESSION_TASK_MAX_RUNS).optional()
    }).strict(),
    z.object({
        kind: z.literal('queue'),
        items: ItemsSchema,
        intervalMs: QueueIntervalSchema,
        /** First prompt. Defaults to now. */
        startAt: z.number().int().positive().optional()
    }).strict()
])
export type CreateSessionTaskRequest = z.infer<typeof CreateSessionTaskRequestSchema>

/**
 * Changes to a task; at least one field. `text`/`maxRuns` are for `repeat`,
 * `items` are the prompts a `queue` has not sent yet. The hub answers
 * `wrong_task_kind` otherwise. The interval is checked against the task's kind.
 */
export const UpdateSessionTaskRequestSchema = z.object({
    paused: z.boolean().optional(),
    text: TaskTextSchema.optional(),
    items: ItemsSchema.optional(),
    intervalMs: QueueIntervalSchema.optional(),
    /** null removes the limit. Must not be below the runs already done. */
    maxRuns: z.number().int().min(1).max(SESSION_TASK_MAX_RUNS).nullable().optional()
}).strict().refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    { message: 'at least one field is required' }
)
export type UpdateSessionTaskRequest = z.infer<typeof UpdateSessionTaskRequestSchema>

export type SessionTaskResponse = { task: SessionTask }
export type SessionTaskListResponse = { tasks: SessionTask[] }

/**
 * What became of a prompt the task had sent and the agent had not taken yet:
 * `none` (no such prompt), `cancelled`, `taken` (the agent got it first) or
 * `unconfirmed` (the CLI did not confirm; the row stays in the queued-message bar).
 */
export const SessionTaskPromptOutcomeSchema = z.enum(['none', 'cancelled', 'taken', 'unconfirmed'])
export type SessionTaskPromptOutcome = z.infer<typeof SessionTaskPromptOutcomeSchema>

export type SessionTaskDeleteResponse = { ok: true; prompt: SessionTaskPromptOutcome }

export const SessionTaskRunOutcomeSchema = z.enum(['sent', 'skipped', 'failed', 'cancelled'])
export type SessionTaskRunOutcome = z.infer<typeof SessionTaskRunOutcomeSchema>

/** One line of what a task did. Runs stay after their task is gone. */
export const SessionTaskRunSchema = z.object({
    id: z.number().int(),
    sessionId: z.string(),
    taskId: z.string(),
    taskKind: SessionTaskKindSchema,
    /** 1-based number of the prompt, null when no prompt went out. */
    runNumber: z.number().int().positive().nullable(),
    outcome: SessionTaskRunOutcomeSchema,
    /** When this run was due. */
    scheduledFor: z.number().nullable(),
    recordedAt: z.number(),
    /** For `sent`: when the agent took the prompt, null while it waits. */
    takenAt: z.number().nullable(),
    /** For `skipped`/`failed`: the reason (`session_busy`, `previous_prompt_waiting` or an error code). */
    detail: z.string().nullable(),
    preview: z.string().nullable()
})
export type SessionTaskRun = z.infer<typeof SessionTaskRunSchema>
export type SessionTaskRunListResponse = { runs: SessionTaskRun[] }

export type SessionTaskStartAtIssue = 'past' | 'too-far'

/** Range check for a task's first run. Null when `startAt` is acceptable. */
export function checkSessionTaskStartAt(startAt: number, now: number): SessionTaskStartAtIssue | null {
    if (startAt < now - SESSION_TASK_START_GRACE_MS) return 'past'
    if (startAt > now + SESSION_TASK_MAX_START_OFFSET_MS) return 'too-far'
    return null
}

/** localId of the `sendNumber`-th prompt a task inserts (1-based, counts withdrawn ones too). */
export function buildSessionTaskMessageLocalId(taskId: string, sendNumber: number): string {
    return `${SESSION_TASK_MESSAGE_LOCAL_ID_PREFIX}${taskId}:${sendNumber}`
}

export function isSessionTaskMessageLocalId(localId: string | null | undefined): boolean {
    return typeof localId === 'string' && localId.startsWith(SESSION_TASK_MESSAGE_LOCAL_ID_PREFIX)
}

/**
 * Next slot of a fixed grid (`anchor + k * intervalMs`) strictly after `now`.
 * A late run skips the slots it missed instead of catching them up, and
 * later runs stay on the original grid.
 */
export function nextRepeatRunAt(anchor: number, intervalMs: number, now: number): number {
    if (!Number.isFinite(anchor) || intervalMs <= 0) return now
    if (anchor > now) return anchor
    const missed = Math.floor((now - anchor) / intervalMs)
    return anchor + (missed + 1) * intervalMs
}
