import { describe, expect, it } from 'bun:test'
import {
    PeerSpawnDefaultsSchema,
    STOCK_PEER_SPAWN_DEFAULTS,
    mergePeerSpawnDefaults,
    resolvePeerSpawnConfig,
    resolvePermissionModeForFlavor
} from './peerSpawnDefaults'

describe('resolvePermissionModeForFlavor', () => {
    it('maps stock yolo to bypassPermissions for claude', () => {
        expect(resolvePermissionModeForFlavor('yolo', 'claude')).toBe('bypassPermissions')
    })

    it('keeps explicit bypassPermissions for claude', () => {
        expect(resolvePermissionModeForFlavor('bypassPermissions', 'claude')).toBe('bypassPermissions')
    })

})

describe('mergePeerSpawnDefaults', () => {
    it('returns stock when hub settings are unset', () => {
        expect(mergePeerSpawnDefaults(null)).toEqual({
            ...STOCK_PEER_SPAWN_DEFAULTS,
            permissionMode: 'bypassPermissions'
        })
        expect(mergePeerSpawnDefaults(undefined)).toEqual({
            ...STOCK_PEER_SPAWN_DEFAULTS,
            permissionMode: 'bypassPermissions'
        })
    })

})

describe('resolvePeerSpawnConfig', () => {

    it('falls back to hub model for resolved agent', () => {
        expect(resolvePeerSpawnConfig(
            { agent: 'claude' },
            { models: { claude: 'opus' } }
        )).toEqual({
            agent: 'claude',
            permissionMode: 'bypassPermissions',
            model: 'opus'
        })
    })

    it('uses stock defaults when hub settings are unavailable', () => {
        expect(resolvePeerSpawnConfig({})).toEqual({
            agent: 'claude',
            permissionMode: 'bypassPermissions',
            model: 'sonnet'
        })
    })

    it('forwards explicit effort', () => {
        expect(resolvePeerSpawnConfig({ effort: 'high' })).toEqual({
            agent: 'claude',
            permissionMode: 'bypassPermissions',
            model: 'sonnet',
            effort: 'high'
        })
    })
})

describe('PeerSpawnDefaultsSchema', () => {
    it('rejects retired gemini as a spawn default agent', () => {
        expect(PeerSpawnDefaultsSchema.safeParse({ agent: 'gemini' }).success).toBe(false)
    })

})
