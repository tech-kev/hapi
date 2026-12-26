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

    describe('folded folders (SOF-230)', () => {
        const HUB_KEY = 'hapi.closed-projects.v1'
        const LOCAL_KEY = `${HUB_KEY}:owner`

        it('uploads this browser\'s folds when the hub holds none, instead of clearing them', async () => {
            localStorage.setItem(LOCAL_KEY, '["m1::/a"]')
            const api = fakeApi({ settings: {}, revision: 7 })
            sync = new SettingsSync(api, localStorage, LOCAL_KEY)
            sync.start()

            await sync.pull()

            expect(localStorage.getItem(LOCAL_KEY)).toBe('["m1::/a"]')
            expect(api.updateWebSettings).toHaveBeenCalledTimes(1)
            expect(api.updateWebSettings).toHaveBeenCalledWith({ settings: { [HUB_KEY]: '["m1::/a"]' } })
        })

        it('takes over the hub\'s folds under the local key and announces them', async () => {
            localStorage.setItem(LOCAL_KEY, '["m1::/a"]')
            const api = fakeApi({ settings: { [HUB_KEY]: '["m1::/b"]' }, revision: 7 })
            sync = new SettingsSync(api, localStorage, LOCAL_KEY)
            sync.start()
            const events: StorageEvent[] = []
            const onStorage = (event: StorageEvent) => events.push(event)
            window.addEventListener('storage', onStorage)

            await sync.pull()
            window.removeEventListener('storage', onStorage)

            expect(localStorage.getItem(LOCAL_KEY)).toBe('["m1::/b"]')
            expect(localStorage.getItem(HUB_KEY)).toBeNull()
            expect(events.map(({ key, oldValue, newValue }) => ({ key, oldValue, newValue }))).toEqual([
                { key: LOCAL_KEY, oldValue: '["m1::/a"]', newValue: '["m1::/b"]' },
            ])
            await vi.advanceTimersByTimeAsync(5_000)
            expect(api.updateWebSettings).not.toHaveBeenCalled()
        })

        it('sends a burst of folds as one upload', async () => {
            const api = fakeApi({ settings: {}, revision: 1 })
            sync = new SettingsSync(api, localStorage, LOCAL_KEY)
            sync.start()
            await sync.pull()

            for (let n = 1; n <= 10; n += 1) {
                localStorage.setItem(LOCAL_KEY, JSON.stringify([`m1::/${n}`]))
                await vi.advanceTimersByTimeAsync(1_000)
            }
            expect(api.updateWebSettings).not.toHaveBeenCalled()
            await vi.advanceTimersByTimeAsync(2_000)

            expect(api.updateWebSettings).toHaveBeenCalledTimes(1)
            expect(api.updateWebSettings).toHaveBeenCalledWith({ settings: { [HUB_KEY]: '["m1::/10"]' } })
        })

        it('uploads waiting folds at once when the page goes away', async () => {
            const api = fakeApi({ settings: {}, revision: 1 })
            sync = new SettingsSync(api, localStorage, LOCAL_KEY)
            sync.start()
            await sync.pull()

            localStorage.setItem(LOCAL_KEY, '["m1::/a"]')
            await sync.flush(true)
            await vi.advanceTimersByTimeAsync(5_000)

            expect(api.updateWebSettings).toHaveBeenCalledTimes(1)
            expect(api.updateWebSettings).toHaveBeenCalledWith({ settings: { [HUB_KEY]: '["m1::/a"]' } }, { keepalive: true })
        })

        it('keeps a fold made while the hub\'s answer is under way', async () => {
            const api = fakeApi({ settings: { [HUB_KEY]: '[]' }, revision: 7 })
            sync = new SettingsSync(api, localStorage, LOCAL_KEY)
            sync.start()

            const pull = sync.pull()
            localStorage.setItem(LOCAL_KEY, '["m1::/a"]')
            await pull
            expect(localStorage.getItem(LOCAL_KEY)).toBe('["m1::/a"]')
            await vi.advanceTimersByTimeAsync(5_000)
            expect(api.updateWebSettings).toHaveBeenCalledWith({ settings: { [HUB_KEY]: '["m1::/a"]' } })
        })

        it('leaves folds alone without a shared account and when the list is too long', async () => {
            const api = fakeApi({ settings: { [HUB_KEY]: '["m1::/b"]' }, revision: 7 })
            sync = new SettingsSync(api)
            sync.start()
            localStorage.setItem(LOCAL_KEY, '["m1::/a"]')
            await sync.pull()
            expect(localStorage.getItem(LOCAL_KEY)).toBe('["m1::/a"]')
            sync.stop()

            sync = new SettingsSync(api, localStorage, LOCAL_KEY)
            sync.start()
            localStorage.setItem(LOCAL_KEY, JSON.stringify(['x'.repeat(70_000)]))
            await vi.advanceTimersByTimeAsync(5_000)
            expect(api.updateWebSettings).not.toHaveBeenCalled()
        })
    })

    it('keeps device-local settings out of the synced set', () => {
        expect(SYNCED_SETTINGS_KEYS).toContain('hapi-appearance')
        expect(SYNCED_SETTINGS_KEYS).not.toContain('hapi-font-scale')
    })
})
