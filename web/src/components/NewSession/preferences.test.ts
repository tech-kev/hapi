import { beforeEach, describe, expect, it } from 'vitest'
import {
    loadPreferredLaunchSettings,
    resolvePreferredLaunchSettings,
    savePreferredLaunchSettings,
    seedNewSessionFromPeerSpawnDefaults,
} from './preferences'

describe('NewSession preferences', () => {
    beforeEach(() => {
        localStorage.clear()
    })

    it('round-trips launch settings per machine', () => {
        savePreferredLaunchSettings('machine-1', { effort: 'high' })

        expect(loadPreferredLaunchSettings('machine-1')).toEqual({ effort: 'high' })
        expect(loadPreferredLaunchSettings('machine-2')).toBeNull()
    })

    it('reads Claude launch settings saved by multi-agent builds', () => {
        localStorage.setItem(
            'hapi:newSession:launchSettings:v1:machine-1:claude',
            JSON.stringify({ model: 'auto', cursorSelectedBase: 'auto', effort: 'high', modelReasoningEffort: 'default', permissionMode: 'default' })
        )
        const loaded = loadPreferredLaunchSettings('machine-1')
        expect(loaded).toEqual({ effort: 'high' })
        expect(resolvePreferredLaunchSettings(loaded, 'yolo').permissionMode).toBe('bypassPermissions')
    })

    it('ignores malformed launch settings', () => {
        localStorage.setItem('hapi:newSession:launchSettings:v1:machine-1:claude', '{not-json')
        expect(loadPreferredLaunchSettings('machine-1')).toBeNull()
    })

    it('drops an unknown Claude effort', () => {
        expect(resolvePreferredLaunchSettings({ effort: 'ultra' }))
            .toEqual({ effort: 'auto', permissionMode: 'default' })
    })

    it('takes the permission mode from the hub, mapped to a launchable Claude mode', () => {
        expect(resolvePreferredLaunchSettings(null, 'yolo').permissionMode).toBe('bypassPermissions')
        expect(resolvePreferredLaunchSettings(null, 'plan').permissionMode).toBe('plan')
        expect(resolvePreferredLaunchSettings(null).permissionMode).toBe('default')
    })

    it('seeds New Session permission and model from hub peerSpawnDefaults', () => {
        expect(seedNewSessionFromPeerSpawnDefaults({
            agent: 'claude',
            permissionMode: 'bypassPermissions',
            models: { claude: 'opus' }
        })).toEqual({
            permissionMode: 'bypassPermissions',
            model: 'opus'
        })

        expect(seedNewSessionFromPeerSpawnDefaults({
            agent: 'claude',
            permissionMode: 'yolo',
            models: {}
        })).toEqual({
            permissionMode: 'bypassPermissions',
            model: undefined
        })
    })
})
