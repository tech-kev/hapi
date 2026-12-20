/**
 * Session tasks from the agent side (SOF-165): reminders and repeats the
 * agent sets for its own session. The hub stores them (SOF-65) and resumes
 * the session when one is due, so they survive hub, runner and VM restarts,
 * unlike Claude Code's in-memory CronCreate.
 */

import axios, { type AxiosInstance } from 'axios'
import {
    SESSION_TASK_MIN_REPEAT_INTERVAL_MS,
    SESSION_TASK_MAX_INTERVAL_MS,
    SESSION_TASK_MAX_RUNS,
    type CreateSessionTaskRequest,
    type SessionTask
} from '@hapi/protocol'
import { buildHubRequestHeaders } from '@/api/hubExtraHeaders'
import { SessionJobError, resolveSessionJobClient } from '@/modules/sessionJob/sessionJob'

/** When a reminder is worth setting. Shared by the MCP tool description and `hapi task --help`. */
export const SESSION_TASK_GATE =
    'Use this when the operator asks to be reminded later or wants something re-checked at a time'
    + ' (hours, days or weeks ahead). Unlike CronCreate it is stored on the hub and survives'
    + ' hub, runner and VM restarts; the session is resumed (also when archived) and gets the text as a prompt,'
    + ' and the operator gets the normal turn-finished notification. Only lost if the session is deleted.'
    + ' Write the text as a self-contained prompt for your future self: what to check, how, and what to report.'
    + ' For cleanups: the reminder only checks read-only and lists what it would delete; delete only after the operator says go.'

/** A one-shot reminder is a repeat task with one run; the interval only shows in the task bar. */
export const ONE_SHOT_INTERVAL_MS = 24 * 60 * 60 * 1000

const DURATION_UNITS: Record<string, number> = {
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000
}

/** `90m`, `2h`, `3d`, `1w`, `1d12h` → ms, or null when the text is no duration. */
export function parseTaskDuration(raw: string): number | null {
    const trimmed = raw.trim().replace(/^\+/, '').toLowerCase()
    if (!/^(\d+[mhdw])+$/.test(trimmed)) return null
    let total = 0
    for (const match of trimmed.matchAll(/(\d+)([mhdw])/g)) {
        total += Number(match[1]) * DURATION_UNITS[match[2]!]!
    }
    return total > 0 && Number.isSafeInteger(total) ? total : null
}

/**
 * When a task first runs: a duration from now (`+3d`, `2h`), epoch ms/s, or an
 * ISO timestamp. Without a zone the timestamp is local time of this machine.
 */
export function parseTaskTime(raw: string, nowMs: number = Date.now()): number {
    const trimmed = raw.trim()
    const duration = parseTaskDuration(trimmed)
    if (duration !== null) return nowMs + duration
    if (/^\d+$/.test(trimmed)) {
        return trimmed.length <= 10 ? Number(trimmed) * 1000 : Number(trimmed)
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        throw new SessionJobError('bad_args', `time needs a clock time, e.g. ${trimmed}T09:00`)
    }
    const parsed = Date.parse(trimmed)
    if (!Number.isFinite(parsed)) {
        throw new SessionJobError(
            'bad_args',
            `time must be a duration (+3d, 2h, 90m), an ISO timestamp (2026-12-27T09:00) or epoch ms (got ${JSON.stringify(trimmed)})`
        )
    }
    return parsed
}

export type SessionTaskInput = {
    text: string
    /** First run (see {@link parseTaskTime}). Defaults to now for a repeat, required for a one-shot. */
    at?: string
    /** Repeat interval (`1d`, `12h`). Omit for a one-shot reminder. */
    every?: string
    /** Stop a repeat after this many runs. */
    times?: number
}

export function buildCreateTaskRequest(input: SessionTaskInput, nowMs: number = Date.now()): CreateSessionTaskRequest {
    const text = input.text.trim()
    if (!text) throw new SessionJobError('bad_args', 'reminder text is required')
    const startAt = input.at !== undefined ? parseTaskTime(input.at, nowMs) : undefined
    if (startAt !== undefined && startAt <= nowMs) {
        throw new SessionJobError('bad_args', 'time must be in the future')
    }

    if (input.every === undefined) {
        if (startAt === undefined) {
            throw new SessionJobError('bad_args', 'a one-shot reminder needs a time (--at); add --every to repeat')
        }
        if (input.times !== undefined) {
            throw new SessionJobError('bad_args', '--times only applies with --every')
        }
        return { kind: 'repeat', text, intervalMs: ONE_SHOT_INTERVAL_MS, startAt, maxRuns: 1 }
    }

    const intervalMs = parseTaskDuration(input.every)
    if (intervalMs === null) {
        throw new SessionJobError('bad_args', `--every must be a duration such as 1d, 12h or 90m (got ${JSON.stringify(input.every)})`)
    }
    if (intervalMs < SESSION_TASK_MIN_REPEAT_INTERVAL_MS || intervalMs > SESSION_TASK_MAX_INTERVAL_MS) {
        throw new SessionJobError('bad_args', '--every must be between 1m and 30d')
    }
    if (input.times !== undefined && (!Number.isInteger(input.times) || input.times < 1 || input.times > SESSION_TASK_MAX_RUNS)) {
        throw new SessionJobError('bad_args', `--times must be a whole number from 1 to ${SESSION_TASK_MAX_RUNS}`)
    }
    return {
        kind: 'repeat',
        text,
        intervalMs,
        ...(startAt !== undefined ? { startAt } : {}),
        ...(input.times !== undefined ? { maxRuns: input.times } : {})
    }
}

export type SessionTaskClientOptions = {
    sessionIdPrefix: string
    apiUrl?: string
    accessToken?: string
    http?: AxiosInstance
}

type HubResponse = { status: number; data?: unknown }

async function request(
    options: SessionTaskClientOptions,
    send: (ctx: { url: string; headers: Record<string, string>; http: AxiosInstance }) => Promise<HubResponse>
): Promise<{ sessionId: string; response: HubResponse }> {
    const http = options.http ?? axios
    const resolved = await resolveSessionJobClient(options)
    const headers = buildHubRequestHeaders({
        Authorization: `Bearer ${resolved.jwt}`,
        'Content-Type': 'application/json'
    })
    const url = `${resolved.apiUrl}/cli/sessions/${resolved.sessionId}/tasks`
    const response = await send({ url, headers, http })
    return { sessionId: resolved.sessionId, response }
}

function hubError(action: string, response: HubResponse): SessionJobError {
    const data = response.data as { error?: unknown } | undefined
    const detail = typeof data?.error === 'string' && data.error.length > 0 ? data.error : `HTTP ${response.status}`
    if (response.status === 401) return new SessionJobError('auth_failed', `${action} failed: ${detail}`, response.status)
    if (response.status === 404) return new SessionJobError('not_found', `${action} failed: ${detail}`, response.status)
    return new SessionJobError('request_failed', `${action} failed: ${detail}`, response.status)
}

const REQUEST_CONFIG = { timeout: 15_000, validateStatus: () => true } as const

export async function listSessionTasks(
    options: SessionTaskClientOptions
): Promise<{ sessionId: string; tasks: SessionTask[] }> {
    const { sessionId, response } = await request(options, ({ url, headers, http }) =>
        http.get(url, { headers, ...REQUEST_CONFIG }))
    if (response.status < 200 || response.status >= 300) throw hubError('list tasks', response)
    const tasks = (response.data as { tasks?: SessionTask[] } | undefined)?.tasks
    return { sessionId, tasks: Array.isArray(tasks) ? tasks : [] }
}

export async function createSessionTask(
    options: SessionTaskClientOptions & { body: CreateSessionTaskRequest }
): Promise<{ sessionId: string; task: SessionTask }> {
    const { sessionId, response } = await request(options, ({ url, headers, http }) =>
        http.post(url, options.body, { headers, ...REQUEST_CONFIG }))
    const task = (response.data as { task?: SessionTask } | undefined)?.task
    if (response.status < 200 || response.status >= 300 || !task) throw hubError('create task', response)
    return { sessionId, task }
}

/** Delete by full id or unique prefix of one of the session's tasks. */
export async function deleteSessionTask(
    options: SessionTaskClientOptions & { taskIdPrefix: string }
): Promise<{ sessionId: string; taskId: string }> {
    const prefix = options.taskIdPrefix.trim()
    if (!prefix) throw new SessionJobError('bad_args', 'task id is required')
    const { tasks } = await listSessionTasks(options)
    const matches = tasks.filter((task) => task.id === prefix || task.id.startsWith(prefix))
    if (matches.length === 0) throw new SessionJobError('not_found', `no task matching '${prefix}' on this session`)
    if (matches.length > 1) throw new SessionJobError('ambiguous', `'${prefix}' matches ${matches.length} tasks; use a longer id`)
    const taskId = matches[0]!.id
    const { sessionId, response } = await request(options, ({ url, headers, http }) =>
        http.delete(`${url}/${encodeURIComponent(taskId)}`, { headers, ...REQUEST_CONFIG }))
    if (response.status < 200 || response.status >= 300) throw hubError('delete task', response)
    return { sessionId, taskId }
}

function formatTime(ms: number): string {
    const date = new Date(ms)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatInterval(ms: number): string {
    for (const [unit, size] of [['w', DURATION_UNITS.w!], ['d', DURATION_UNITS.d!], ['h', DURATION_UNITS.h!]] as const) {
        if (ms % size === 0) return `${ms / size}${unit}`
    }
    return `${Math.round(ms / DURATION_UNITS.m!)}m`
}

/** One line per task: `<id> next 2026-12-27 09:00 · once · <text preview>`. */
export function formatTaskLine(task: SessionTask): string {
    const schedule = task.kind === 'queue'
        ? `queue ${task.runCount}/${task.items.length}`
        : task.maxRuns === 1
            ? 'once'
            : `every ${formatInterval(task.intervalMs)}${task.maxRuns !== null ? ` · ${task.runCount}/${task.maxRuns}` : ''}`
    const state = task.paused
        ? 'paused'
        : task.pending
            ? 'sent, waiting for the agent'
            : task.nextRunAt !== null
                ? `next ${formatTime(task.nextRunAt)}`
                : 'after the current turn'
    const text = task.items[Math.min(task.runCount, task.items.length - 1)]?.text ?? ''
    const preview = text.replace(/\s+/g, ' ').trim()
    const shortPreview = preview.length > 80 ? `${preview.slice(0, 79)}…` : preview
    const error = task.lastError ? ` · ${task.lastError}` : ''
    return `${task.id} ${state} · ${schedule}${error} · ${shortPreview}`
}
