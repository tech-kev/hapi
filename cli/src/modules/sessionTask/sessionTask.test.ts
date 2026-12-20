import { describe, expect, it, vi } from 'vitest'
import type { AxiosInstance } from 'axios'
import type { SessionTask } from '@hapi/protocol'
import {
    ONE_SHOT_INTERVAL_MS,
    buildCreateTaskRequest,
    createSessionTask,
    deleteSessionTask,
    formatTaskLine,
    parseTaskDuration,
    parseTaskTime
} from './sessionTask'

const NOW = new Date(2026, 11, 20, 10, 0).getTime()
const HOUR = 60 * 60 * 1000

function task(overrides: Partial<SessionTask> = {}): SessionTask {
    return {
        id: 'task-aaaa',
        sessionId: 'sid-1',
        kind: 'repeat',
        paused: false,
        items: [{ text: 'Erinnerung: alte Worktrees prüfen' }],
        intervalMs: ONE_SHOT_INTERVAL_MS,
        maxRuns: 1,
        runCount: 0,
        totalRuns: 1,
        nextRunAt: new Date(2026, 11, 27, 9, 0).getTime(),
        pending: false,
        startAt: new Date(2026, 11, 27, 9, 0).getTime(),
        lastRunAt: null,
        heldUntil: null,
        lastError: null,
        createdAt: NOW,
        updatedAt: NOW,
        ...overrides
    }
}

describe('parseTaskDuration', () => {
    it('reads single and compound durations', () => {
        expect(parseTaskDuration('90m')).toBe(90 * 60 * 1000)
        expect(parseTaskDuration('+2h')).toBe(2 * HOUR)
        expect(parseTaskDuration('1d12h')).toBe(36 * HOUR)
        expect(parseTaskDuration('1w')).toBe(7 * 24 * HOUR)
    })

    it('refuses anything else', () => {
        expect(parseTaskDuration('0m')).toBeNull()
        expect(parseTaskDuration('5s')).toBeNull()
        expect(parseTaskDuration('2026-12-27')).toBeNull()
        expect(parseTaskDuration('')).toBeNull()
    })
})

describe('parseTaskTime', () => {
    it('takes durations from now, local ISO times and epochs', () => {
        expect(parseTaskTime('+3d', NOW)).toBe(NOW + 72 * HOUR)
        expect(parseTaskTime('2026-12-27T09:00', NOW)).toBe(new Date(2026, 11, 27, 9, 0).getTime())
        expect(parseTaskTime('1800000000000', NOW)).toBe(1_800_000_000_000)
        expect(parseTaskTime('1800000000', NOW)).toBe(1_800_000_000_000)
    })

    it('asks for a clock time on a bare date and rejects garbage', () => {
        expect(() => parseTaskTime('2026-12-27', NOW)).toThrow(/2026-12-27T09:00/)
        expect(() => parseTaskTime('next friday', NOW)).toThrow(/duration/)
    })
})

describe('buildCreateTaskRequest', () => {
    it('makes a one-shot reminder a repeat task with a single run', () => {
        expect(buildCreateTaskRequest({ text: '  Prüfen  ', at: '+2h' }, NOW)).toEqual({
            kind: 'repeat',
            text: 'Prüfen',
            intervalMs: ONE_SHOT_INTERVAL_MS,
            startAt: NOW + 2 * HOUR,
            maxRuns: 1
        })
    })

    it('builds a repeat with optional start and run limit', () => {
        expect(buildCreateTaskRequest({ text: 'x', every: '1d', times: 3 }, NOW)).toEqual({
            kind: 'repeat', text: 'x', intervalMs: 24 * HOUR, maxRuns: 3
        })
        expect(buildCreateTaskRequest({ text: 'x', every: '12h', at: '+1h' }, NOW)).toEqual({
            kind: 'repeat', text: 'x', intervalMs: 12 * HOUR, startAt: NOW + HOUR
        })
    })

    it('rejects incomplete or out-of-range input', () => {
        expect(() => buildCreateTaskRequest({ text: 'x' }, NOW)).toThrow(/needs a time/)
        expect(() => buildCreateTaskRequest({ text: ' ', at: '+1h' }, NOW)).toThrow(/text is required/)
        expect(() => buildCreateTaskRequest({ text: 'x', at: '1000000000' }, NOW)).toThrow(/future/)
        expect(() => buildCreateTaskRequest({ text: 'x', at: '+1h', times: 2 }, NOW)).toThrow(/--times only/)
        expect(() => buildCreateTaskRequest({ text: 'x', every: '31d' }, NOW)).toThrow(/between 1m and 30d/)
        expect(() => buildCreateTaskRequest({ text: 'x', every: 'daily' }, NOW)).toThrow(/duration/)
        expect(() => buildCreateTaskRequest({ text: 'x', every: '1d', times: 0 }, NOW)).toThrow(/--times/)
    })
})

describe('formatTaskLine', () => {
    it('shows id, next run, schedule and a preview', () => {
        expect(formatTaskLine(task())).toBe('task-aaaa next 2026-12-27 09:00 · once · Erinnerung: alte Worktrees prüfen')
        expect(formatTaskLine(task({ maxRuns: 5, runCount: 2, intervalMs: 24 * HOUR, paused: true, lastError: 'machine_offline' })))
            .toBe('task-aaaa paused · every 1d · 2/5 · machine_offline · Erinnerung: alte Worktrees prüfen')
    })
})

describe('session task HTTP client', () => {
    const options = (http: object) => ({
        sessionIdPrefix: 'sid-1',
        apiUrl: 'http://hub.test',
        accessToken: 'cli-token',
        http: http as unknown as AxiosInstance
    })
    const sessions = { status: 200, data: { sessions: [{ id: 'sid-1' }] } }

    it('posts the body to the CLI task route of the resolved session', async () => {
        const created = task()
        const http = {
            get: vi.fn(async () => sessions),
            post: vi.fn(async () => ({ status: 201, data: { task: created } }))
        }
        const body = buildCreateTaskRequest({ text: 'x', at: '+1h' })
        const result = await createSessionTask({ ...options(http), body })
        expect(result).toEqual({ sessionId: 'sid-1', task: created })
        expect(http.post).toHaveBeenCalledWith(
            'http://hub.test/cli/sessions/sid-1/tasks',
            body,
            expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer cli-token' }) })
        )
    })

    it('passes the hub error text through', async () => {
        const http = {
            get: vi.fn(async () => sessions),
            post: vi.fn(async () => ({ status: 409, data: { error: 'Too many active tasks' } }))
        }
        await expect(createSessionTask({ ...options(http), body: buildCreateTaskRequest({ text: 'x', at: '+1h' }) }))
            .rejects.toThrow('create task failed: Too many active tasks')
    })

    it('deletes by unique id prefix and refuses ambiguous ones', async () => {
        const tasks = [task({ id: 'abc-1' }), task({ id: 'abd-2' })]
        const http = {
            get: vi.fn(async (url: string) => url.endsWith('/tasks') ? { status: 200, data: { tasks } } : sessions),
            delete: vi.fn(async () => ({ status: 200, data: { ok: true, prompt: 'none' } }))
        }
        await expect(deleteSessionTask({ ...options(http), taskIdPrefix: 'abc' })).resolves.toEqual({ sessionId: 'sid-1', taskId: 'abc-1' })
        expect(http.delete).toHaveBeenCalledWith('http://hub.test/cli/sessions/sid-1/tasks/abc-1', expect.anything())
        await expect(deleteSessionTask({ ...options(http), taskIdPrefix: 'ab' })).rejects.toThrow(/matches 2 tasks/)
        await expect(deleteSessionTask({ ...options(http), taskIdPrefix: 'zz' })).rejects.toThrow(/no task matching/)
    })
})
