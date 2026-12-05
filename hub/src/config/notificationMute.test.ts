import { describe, expect, it } from 'bun:test'
import { isSessionMuted, pruneExpiredMutes } from './notificationMute'

describe('notification mutes', () => {
    const now = 1_000_000
    it('mutes a session directly or through an enclosing folder until the end time', () => {
        const settings = {
            mutedSessions: { a: null, b: now - 1 },
            mutedFolders: { '/srv/proj': now + 60_000, '/srv/other/': null }
        }
        expect(isSessionMuted(settings, { id: 'a', path: '/x' }, now)).toBe(true)
        expect(isSessionMuted(settings, { id: 'b', path: '/x' }, now)).toBe(false)
        expect(isSessionMuted(settings, { id: 'c', path: '/srv/proj/web' }, now)).toBe(true)
        expect(isSessionMuted(settings, { id: 'c', path: '/srv/project' }, now)).toBe(false)
        expect(isSessionMuted(settings, { id: 'c', path: '/srv/other' }, now)).toBe(true)
        expect(isSessionMuted(settings, { id: 'c', path: '/srv/proj/web' }, now + 120_000)).toBe(false)
    })

    it('prunes expired entries but keeps "until turned off"', () => {
        expect(pruneExpiredMutes({ a: null, b: now - 1, c: now + 1 }, now)).toEqual({ a: null, c: now + 1 })
    })
})
