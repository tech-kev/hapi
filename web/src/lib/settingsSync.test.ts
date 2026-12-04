import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateWebSettingsRequest, WebSettingsResponse } from '@hapi/protocol/apiTypes'
import { SettingsSync, SYNCED_SETTINGS_KEYS } from './settingsSync'

function fakeApi(initial: WebSettingsResponse) {
    let state = initial
    return {
        getWebSettings: vi.fn(async () => state),
        updateWebSettings: vi.fn(async (patch: UpdateWebSettingsRequest) => {
            const settings = { ...state.settings }
            for (const [key, value] of Object.entries(patch.settings)) {
                if (value === null) delete settings[key]
                else settings[key] = value
            }
            state = { settings, revision: state.revision + 1 }
            return state
        }),
    }
}

describe('SettingsSync', () => {
    let sync: SettingsSync | null = null

    beforeEach(() => {
        localStorage.clear()
        vi.useFakeTimers()
    })

    afterEach(() => {
        sync?.stop()
        sync = null
        vi.useRealTimers()
        localStorage.clear()
    })

    it('uploads this browser\'s settings when the hub has none yet', async () => {
        localStorage.setItem('hapi-appearance', 'dark')
        localStorage.setItem('hapi-font-scale', '1.2')
        const api = fakeApi({ settings: {}, revision: 0 })
        sync = new SettingsSync(api)
        sync.start()

        await sync.pull()

        expect(api.updateWebSettings).toHaveBeenCalledWith({ settings: { 'hapi-appearance': 'dark' } })
    })

    it('applies hub values, announces them and drops keys the hub cleared', async () => {
        localStorage.setItem('hapi-appearance', 'light')
        localStorage.setItem('hapi-code-wrap', 'true')
        localStorage.setItem('hapi-font-scale', '1.2')
        const api = fakeApi({ settings: { 'hapi-appearance': 'dark' }, revision: 3 })
        sync = new SettingsSync(api)
        sync.start()
        const events: Array<string | null> = []
        const onStorage = (event: StorageEvent) => events.push(event.key)
        window.addEventListener('storage', onStorage)

        await sync.pull()
        window.removeEventListener('storage', onStorage)

        expect(localStorage.getItem('hapi-appearance')).toBe('dark')
        expect(localStorage.getItem('hapi-code-wrap')).toBeNull()
        expect(localStorage.getItem('hapi-font-scale')).toBe('1.2')
        expect(events.sort()).toEqual(['hapi-appearance', 'hapi-code-wrap'])
        // Applying pulled values must not echo them back.
        await vi.advanceTimersByTimeAsync(1_000)
        expect(api.updateWebSettings).not.toHaveBeenCalled()
    })

    it('pushes local changes to synced keys after a short delay, never device-local ones', async () => {
        const api = fakeApi({ settings: {}, revision: 1 })
        sync = new SettingsSync(api)
        sync.start()
        await sync.pull()

        localStorage.setItem('hapi-lang', 'de')
        localStorage.setItem('hapi-terminal-font-size', '15')
        localStorage.removeItem('hapi-code-wrap')
        await vi.advanceTimersByTimeAsync(1_000)

        expect(api.updateWebSettings).toHaveBeenCalledTimes(1)
        expect(api.updateWebSettings).toHaveBeenCalledWith({ settings: { 'hapi-lang': 'de', 'hapi-code-wrap': null } })
    })

    it('keeps device-local settings out of the synced set', () => {
        expect(SYNCED_SETTINGS_KEYS).toContain('hapi-appearance')
        expect(SYNCED_SETTINGS_KEYS).not.toContain('hapi-font-scale')
    })
})
