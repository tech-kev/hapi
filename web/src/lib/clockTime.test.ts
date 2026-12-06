import { describe, expect, it } from 'vitest'
import { formatClockParts } from './clockTime'

describe('formatClockParts (SOF-101)', () => {
    const now = new Date(2026, 11, 6, 12, 0).getTime()

    it('shows only the clock time for today', () => {
        const parts = formatClockParts(new Date(2026, 11, 6, 15, 50).getTime(), now)
        expect(parts.date).toBeNull()
        expect(parts.time).toMatch(/15:50|3:50/)
    })

    it('adds the short date for another day', () => {
        const parts = formatClockParts(new Date(2026, 11, 8, 20, 0).getTime(), now)
        expect(parts.date).toMatch(/8/)
        expect(parts.time).toMatch(/20:00|8:00/)
    })
})
