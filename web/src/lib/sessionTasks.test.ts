import { describe, expect, it } from 'vitest'
import type { SessionTask } from '@hapi/protocol'
import { en } from '@/lib/locales'
import {
    describeTaskStatus,
    formatTaskInterval,
    isValidTaskInterval,
    nextTaskPromptText,
    parseTaskInterval,
    splitTaskInterval
} from './sessionTasks'

const t = (key: string, params?: Record<string, string | number>) =>
    ((en as Record<string, string>)[key] ?? key).replace(/\{(\w+)\}/g, (_m, name: string) => String(params?.[name] ?? `{${name}}`))

function task(overrides: Partial<SessionTask> = {}): SessionTask {
    return {
        id: 't', sessionId: 's', kind: 'repeat', paused: false, items: [{ text: 'x' }], intervalMs: 60_000,
        maxRuns: null, runCount: 0, totalRuns: null, nextRunAt: 10_000, pending: false, startAt: 0,
        lastRunAt: null, heldUntil: null, lastError: null, createdAt: 0, updatedAt: 0, ...overrides
    }
}

describe('session task helpers (SOF-65)', () => {
    it('parses and splits intervals', () => {
        expect(parseTaskInterval('1,5', 'h')).toBe(90 * 60_000)
        expect(parseTaskInterval('', 'm')).toBeNull()
        expect(parseTaskInterval('-1', 'm')).toBeNull()
        expect(splitTaskInterval(2 * 24 * 3_600_000)).toEqual({ amount: '2', unit: 'd' })
        expect(splitTaskInterval(90 * 60_000)).toEqual({ amount: '90', unit: 'm' })
        expect(formatTaskInterval(3 * 3_600_000, t)).toBe('3 h')
    })

    it('checks intervals per kind', () => {
        expect(isValidTaskInterval('repeat', 59_000)).toBe(false)
        expect(isValidTaskInterval('repeat', 60_000)).toBe(true)
        expect(isValidTaskInterval('queue', 0)).toBe(true)
        expect(isValidTaskInterval('queue', 31 * 24 * 3_600_000)).toBe(false)
    })

    it('names the next prompt of a queue', () => {
        const queue = task({ kind: 'queue', items: [{ text: 'a' }, { text: 'b' }, { text: 'c' }], runCount: 1 })
        expect(nextTaskPromptText(queue)).toBe('b')
        expect(nextTaskPromptText({ ...queue, pending: true })).toBe('c')
    })

    it('describes the status', () => {
        expect(describeTaskStatus(task({ paused: true }), { now: 0, sessionBusy: false }, t).text).toBe('Paused')
        expect(describeTaskStatus(task({ pending: true }), { now: 0, sessionBusy: false }, t).text).toMatch(/waiting for the agent/)
        expect(describeTaskStatus(task({ nextRunAt: 0 }), { now: 5, sessionBusy: true }, t).text).toMatch(/until the session is free/)
        const held = describeTaskStatus(task({ lastError: 'quota_exhausted', heldUntil: 1_000 }), { now: 0, sessionBusy: false }, t)
        expect(held.tone).toBe('warning')
        expect(held.text).toMatch(/Usage limit reached/)
    })
})
