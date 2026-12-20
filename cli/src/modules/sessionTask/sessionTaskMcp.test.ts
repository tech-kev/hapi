import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSessionTask, deleteSessionTask, listSessionTasks } from './sessionTask'
import { SESSION_TASK_TOOL_DESCRIPTION, handleSessionTaskTool } from './sessionTaskMcp'

vi.mock('./sessionTask', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./sessionTask')>()
    return {
        ...actual,
        createSessionTask: vi.fn(async ({ body }: { body: { text: string; startAt: number } }) => ({
            sessionId: 'sid-1',
            task: {
                id: 'task-1', sessionId: 'sid-1', kind: 'repeat', paused: false, items: [{ text: body.text }],
                intervalMs: actual.ONE_SHOT_INTERVAL_MS, maxRuns: 1, runCount: 0, totalRuns: 1,
                nextRunAt: body.startAt, pending: false, startAt: body.startAt, lastRunAt: null,
                heldUntil: null, lastError: null, createdAt: 1, updatedAt: 1
            }
        })),
        listSessionTasks: vi.fn(async () => ({ sessionId: 'sid-1', tasks: [] })),
        deleteSessionTask: vi.fn(async () => ({ sessionId: 'sid-1', taskId: 'task-1' }))
    }
})

describe('sessionTaskMcp', () => {
    beforeEach(() => vi.clearAllMocks())

    it('description says it is durable, own-session and read-only for cleanups', () => {
        expect(SESSION_TASK_TOOL_DESCRIPTION).toMatch(/THIS HAPI session/)
        expect(SESSION_TASK_TOOL_DESCRIPTION).toMatch(/survives/)
        expect(SESSION_TASK_TOOL_DESCRIPTION).toMatch(/CronCreate/)
        expect(SESSION_TASK_TOOL_DESCRIPTION).toMatch(/read-only/)
    })

    it('adds a one-shot reminder on the own session', async () => {
        const result = await handleSessionTaskTool({ action: 'add', text: 'Prüfen', at: '+2h' }, 'sid-1')
        expect(result.isError).toBe(false)
        expect(result.text).toMatch(/^added task-1 next .* · once · Prüfen on sid-1$/)
        expect(createSessionTask).toHaveBeenCalledWith(expect.objectContaining({
            sessionIdPrefix: 'sid-1',
            body: expect.objectContaining({ kind: 'repeat', maxRuns: 1, text: 'Prüfen' })
        }))
    })

    it('reports bad input without calling the hub', async () => {
        const result = await handleSessionTaskTool({ action: 'add', text: 'Prüfen' }, 'sid-1')
        expect(result).toEqual({ isError: true, text: expect.stringMatching(/needs a time/) })
        expect(createSessionTask).not.toHaveBeenCalled()
        expect(await handleSessionTaskTool({ action: 'remove' }, 'sid-1')).toEqual({ isError: true, text: 'taskId is required for remove' })
    })

    it('lists and removes', async () => {
        expect(await handleSessionTaskTool({ action: 'list' }, 'sid-1')).toEqual({ isError: false, text: 'session sid-1\n(no tasks)' })
        expect(listSessionTasks).toHaveBeenCalledWith({ sessionIdPrefix: 'sid-1' })
        expect(await handleSessionTaskTool({ action: 'remove', taskId: 'task' }, 'sid-1'))
            .toEqual({ isError: false, text: 'removed task task-1 on sid-1' })
        expect(deleteSessionTask).toHaveBeenCalledWith({ sessionIdPrefix: 'sid-1', taskIdPrefix: 'task' })
    })

    it('needs the own session id', async () => {
        const previous = process.env.HAPI_SESSION_ID
        delete process.env.HAPI_SESSION_ID
        try {
            expect((await handleSessionTaskTool({ action: 'list' }, '')).isError).toBe(true)
        } finally {
            if (previous !== undefined) process.env.HAPI_SESSION_ID = previous
        }
    })
})
