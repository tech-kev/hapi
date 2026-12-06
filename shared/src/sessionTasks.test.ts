import { describe, expect, it } from 'bun:test'
import {
    CreateSessionTaskRequestSchema,
    UpdateSessionTaskRequestSchema,
    buildSessionTaskMessageLocalId,
    checkSessionTaskStartAt,
    isSessionTaskMessageLocalId,
    nextRepeatRunAt
} from './sessionTasks'

describe('session tasks (SOF-65)', () => {
    it('keeps the repeat grid and skips missed slots', () => {
        expect(nextRepeatRunAt(1_000, 100, 500)).toBe(1_000)
        expect(nextRepeatRunAt(1_000, 100, 1_000)).toBe(1_100)
        expect(nextRepeatRunAt(1_000, 100, 1_350)).toBe(1_400)
    })

    it('validates create requests per kind', () => {
        expect(CreateSessionTaskRequestSchema.safeParse({ kind: 'repeat', text: 'x', intervalMs: 60_000 }).success).toBe(true)
        expect(CreateSessionTaskRequestSchema.safeParse({ kind: 'repeat', text: 'x', intervalMs: 59_999 }).success).toBe(false)
        expect(CreateSessionTaskRequestSchema.safeParse({ kind: 'repeat', text: '   ', intervalMs: 60_000 }).success).toBe(false)
        expect(CreateSessionTaskRequestSchema.safeParse({ kind: 'queue', items: [{ text: 'a' }], intervalMs: 0 }).success).toBe(true)
        expect(CreateSessionTaskRequestSchema.safeParse({ kind: 'queue', items: [], intervalMs: 0 }).success).toBe(false)
        expect(CreateSessionTaskRequestSchema.safeParse({ kind: 'queue', items: [{ text: 'a' }], intervalMs: 0, extra: 1 }).success).toBe(false)
    })

    it('requires at least one field to update', () => {
        expect(UpdateSessionTaskRequestSchema.safeParse({}).success).toBe(false)
        expect(UpdateSessionTaskRequestSchema.safeParse({ paused: true }).success).toBe(true)
        expect(UpdateSessionTaskRequestSchema.safeParse({ maxRuns: null }).success).toBe(true)
    })

    it('checks the first run range and builds task localIds', () => {
        expect(checkSessionTaskStartAt(0, 10 * 60_000)).toBe('past')
        expect(checkSessionTaskStartAt(10 * 60_000, 10 * 60_000)).toBeNull()
        expect(checkSessionTaskStartAt(400 * 24 * 3_600_000, 0)).toBe('too-far')
        const localId = buildSessionTaskMessageLocalId('t1', 3)
        expect(localId).toBe('hapi-task:t1:3')
        expect(isSessionTaskMessageLocalId(localId)).toBe(true)
        expect(isSessionTaskMessageLocalId('user-1')).toBe(false)
    })
})
