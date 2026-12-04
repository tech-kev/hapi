import { describe, expect, it } from 'vitest'
import type { Session } from '@/types/api'
import {
    inactiveSessionCanResume,
    inactiveSessionBannerKey,
    isLegacyFlavorSession,
    resolveAgentSessionIdFromMetadata,
} from './sessionResume'

function makeSession(overrides: Partial<Session> = {}): Session {
    return {
        id: 'session-1',
        active: false,
        thinking: false,
        activeAt: 0,
        updatedAt: 0,
        metadata: { path: '/tmp/project', host: 'localhost', flavor: 'claude' },
        ...overrides,
    } as Session
}

describe('sessionResume', () => {
    it('does not report a reconnect or unconfirmed disconnect as an archive', () => {
        const session = makeSession()
        expect(inactiveSessionBannerKey(session, true, true)).toBe('session.inactive.checking')
        expect(inactiveSessionBannerKey(session, false, true)).toBe('session.inactive.disconnectedResume')
        expect(inactiveSessionBannerKey({ ...session, active: true }, true, true)).toBeNull()
        expect(inactiveSessionBannerKey(makeSession({ metadata: { path: '/', host: 'test', lifecycleState: 'archived' } }), false, true)).toBe('session.inactive.autoResume')
    })

    it('only resolves the Claude id', () => {
        expect(resolveAgentSessionIdFromMetadata({ path: '/p', host: 'h', flavor: 'claude', claudeSessionId: 'claude-1' })).toBe('claude-1')
        expect(resolveAgentSessionIdFromMetadata({ path: '/p', host: 'h', claudeSessionId: 'claude-2' })).toBe('claude-2')
        expect(resolveAgentSessionIdFromMetadata({ path: '/p', host: 'h', flavor: 'codex', codexSessionId: 'codex-1', claudeSessionId: 'x' } as never)).toBeUndefined()
        expect(resolveAgentSessionIdFromMetadata(null)).toBeUndefined()
    })

    it('resumes inactive Claude sessions (and sessions without flavor) that have a path', () => {
        expect(inactiveSessionCanResume(makeSession({ active: true }), 0)).toBe(true)
        expect(inactiveSessionCanResume(makeSession(), 0)).toBe(true)
        expect(inactiveSessionCanResume(makeSession(), 3)).toBe(true)
        expect(inactiveSessionCanResume(makeSession({ metadata: { path: '/p', host: 'h' } }), 2)).toBe(true)
        expect(inactiveSessionCanResume(makeSession({ metadata: { path: '', host: 'localhost' } }), 0)).toBe(false)
    })

    it.each(['codex', 'cursor', 'opencode', 'pi', 'gemini'])('keeps %s sessions read-only', (flavor) => {
        const session = makeSession({ metadata: { path: '/tmp/project', host: 'localhost', flavor, codexSessionId: 'x' } as never })
        expect(isLegacyFlavorSession(session)).toBe(true)
        expect(inactiveSessionCanResume(session, 0)).toBe(false)
        expect(inactiveSessionCanResume(session, 5)).toBe(false)
        expect(inactiveSessionBannerKey(session, true, false)).toBe('session.inactive.flavorRemoved')
        expect(inactiveSessionBannerKey(session, false, false)).toBe('session.inactive.flavorRemoved')
    })

    it('treats Claude and unset flavors as current', () => {
        expect(isLegacyFlavorSession(makeSession())).toBe(false)
        expect(isLegacyFlavorSession({ metadata: { flavor: null } })).toBe(false)
        expect(isLegacyFlavorSession({ metadata: null })).toBe(false)
    })
})
