import {
    SESSION_TASK_MAX_INTERVAL_MS,
    SESSION_TASK_MIN_REPEAT_INTERVAL_MS,
    type SessionTask
} from '@hapi/protocol'
import { formatScheduledFireLabel, formatScheduledTime } from '@/lib/scheduledTime'

/** Helpers for session tasks in the web UI (SOF-65). */

type Translate = (key: string, params?: Record<string, string | number>) => string

export type TaskIntervalUnit = 'm' | 'h' | 'd'

const UNIT_MS: Record<TaskIntervalUnit, number> = {
    m: 60_000,
    h: 60 * 60_000,
    d: 24 * 60 * 60_000
}

/** Interval from the form; null when the number is not usable. */
export function parseTaskInterval(amount: string, unit: TaskIntervalUnit): number | null {
    const trimmed = amount.trim().replace(',', '.')
    if (trimmed === '') return null
    const value = Number(trimmed)
    if (!Number.isFinite(value) || value < 0) return null
    return Math.round(value * UNIT_MS[unit])
}

/** Whether an interval is allowed for the task kind (repeat: 1 min to 30 days; queue: 0 to 30 days). */
export function isValidTaskInterval(kind: SessionTask['kind'], intervalMs: number | null): intervalMs is number {
    if (intervalMs === null || !Number.isInteger(intervalMs)) return false
    const min = kind === 'repeat' ? SESSION_TASK_MIN_REPEAT_INTERVAL_MS : 0
    return intervalMs >= min && intervalMs <= SESSION_TASK_MAX_INTERVAL_MS
}

/** Split a stored interval into the largest unit that divides it, for an edit form. */
export function splitTaskInterval(intervalMs: number): { amount: string; unit: TaskIntervalUnit } {
    if (intervalMs > 0 && intervalMs % UNIT_MS.d === 0) return { amount: String(intervalMs / UNIT_MS.d), unit: 'd' }
    if (intervalMs > 0 && intervalMs % UNIT_MS.h === 0) return { amount: String(intervalMs / UNIT_MS.h), unit: 'h' }
    return { amount: String(Math.round(intervalMs / UNIT_MS.m)), unit: 'm' }
}

export function formatTaskInterval(intervalMs: number, t: Translate): string {
    const { amount, unit } = splitTaskInterval(intervalMs)
    const key = unit === 'd' ? 'tasks.unit.days' : unit === 'h' ? 'tasks.unit.hours' : 'tasks.unit.minutes'
    return `${amount} ${t(key)}`
}

/** "every 2 h" for a repeat, "one after another" / "10 min apart" for a queue. */
export function describeTaskSchedule(task: Pick<SessionTask, 'kind' | 'intervalMs'>, t: Translate): string {
    if (task.kind === 'repeat') return t('tasks.every', { interval: formatTaskInterval(task.intervalMs, t) })
    if (task.intervalMs === 0) return t('tasks.queueDirect')
    return t('tasks.queueGap', { interval: formatTaskInterval(task.intervalMs, t) })
}

/** The prompt that goes out next. */
export function nextTaskPromptText(task: Pick<SessionTask, 'kind' | 'items' | 'runCount' | 'pending'>): string | null {
    if (task.kind === 'repeat') return task.items[0]?.text ?? null
    const index = task.runCount + (task.pending ? 1 : 0)
    return task.items[index]?.text ?? null
}

/**
 * One line on where the task stands: paused, waiting for the agent, held by
 * an error or a usage limit, due, or the next run time.
 */
export function describeTaskStatus(
    task: SessionTask,
    context: { now: number; sessionBusy: boolean },
    t: Translate
): { text: string; tone: 'normal' | 'warning' } {
    if (task.paused) return { text: t('tasks.status.paused'), tone: 'normal' }
    if (task.lastError === 'quota_exhausted') {
        return {
            text: t('tasks.error.quota_exhausted', { time: formatScheduledTime(task.heldUntil ?? context.now) }),
            tone: 'warning'
        }
    }
    if (task.lastError) return { text: t(`tasks.error.${task.lastError}`), tone: 'warning' }
    if (task.pending) return { text: t('tasks.status.pending'), tone: 'normal' }
    if (task.nextRunAt === null) return { text: t('tasks.status.afterTurn'), tone: 'normal' }
    if (task.nextRunAt <= context.now) {
        return { text: t(context.sessionBusy ? 'tasks.status.dueBusy' : 'tasks.status.due'), tone: 'normal' }
    }
    const when = formatScheduledFireLabel(task.nextRunAt, t) ?? formatScheduledTime(task.nextRunAt)
    return { text: t('tasks.status.next', { when }), tone: 'normal' }
}

/** "2/5" for a task that ends by itself, else the number of runs. */
export function describeTaskProgress(task: Pick<SessionTask, 'runCount' | 'totalRuns'>, t: Translate): string {
    if (task.totalRuns !== null) return t('tasks.progress', { done: task.runCount, total: task.totalRuns })
    return t('tasks.runs', { count: task.runCount })
}

/** `datetime-local` value → epoch ms, or null when empty/invalid. */
export function parseFirstRun(value: string): number | null {
    if (!value) return null
    const parsed = new Date(value).getTime()
    return Number.isFinite(parsed) ? parsed : null
}
