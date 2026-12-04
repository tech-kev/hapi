import type { UpdateWebSettingsRequest, WebSettingsResponse } from '@hapi/protocol/apiTypes'
import { SETTINGS_STORAGE_KEYS } from './settingsTransfer'

/**
 * Settings that describe this device rather than the user's preferences;
 * they stay in this browser only (SOF-16).
 */
export const DEVICE_LOCAL_SETTINGS_KEYS: readonly string[] = [
    'hapi-font-scale',
    'hapi-terminal-font-size',
    'hapi-composer-toolbar-layout',
]

export const SYNCED_SETTINGS_KEYS: readonly string[] = SETTINGS_STORAGE_KEYS
    .filter((key) => !DEVICE_LOCAL_SETTINGS_KEYS.includes(key))

export type SettingsSyncApi = {
    getWebSettings(): Promise<WebSettingsResponse>
    updateWebSettings(patch: UpdateWebSettingsRequest): Promise<WebSettingsResponse>
}

const PUSH_DELAY_MS = 400

let activeSync: SettingsSync | null = null

/** Uploads changes still waiting for the push delay (e.g. before a reload). */
export async function flushPendingSettings(): Promise<void> {
    await activeSync?.flush()
}

/**
 * Mirrors the synced localStorage settings to the hub and back. Hooks keep
 * reading and writing localStorage as before: writes are picked up by a
 * wrapper around Storage#setItem/removeItem, pulled values are written back
 * and announced with a `storage` event, which the settings hooks already
 * listen to for cross-tab changes.
 */
export class SettingsSync {
    private readonly synced = new Set(SYNCED_SETTINGS_KEYS)
    private pending = new Map<string, string | null>()
    private pushTimer: ReturnType<typeof setTimeout> | null = null
    private applying = false
    private revision = -1
    private restore: (() => void) | null = null

    constructor(private readonly api: SettingsSyncApi, private readonly storage: Storage = localStorage) {}

    start(): void {
        if (this.restore) return
        activeSync = this
        const storage = this.storage
        const proto = Object.getPrototypeOf(storage) as Storage
        const originalSet = proto.setItem
        const originalRemove = proto.removeItem
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const sync = this
        proto.setItem = function (this: Storage, key: string, value: string) {
            originalSet.call(this, key, value)
            if (this === storage) sync.noteChange(key, value)
        }
        proto.removeItem = function (this: Storage, key: string) {
            originalRemove.call(this, key)
            if (this === storage) sync.noteChange(key, null)
        }
        this.restore = () => {
            proto.setItem = originalSet
            proto.removeItem = originalRemove
        }
    }

    stop(): void {
        if (activeSync === this) activeSync = null
        this.restore?.()
        this.restore = null
        if (this.pushTimer) clearTimeout(this.pushTimer)
        this.pushTimer = null
    }

    private noteChange(key: string, value: string | null): void {
        if (this.applying || !this.synced.has(key)) return
        this.pending.set(key, value)
        if (this.pushTimer) clearTimeout(this.pushTimer)
        this.pushTimer = setTimeout(() => void this.flush(), PUSH_DELAY_MS)
    }

    async flush(): Promise<void> {
        this.pushTimer = null
        if (this.pending.size === 0) return
        const patch = Object.fromEntries(this.pending)
        this.pending = new Map()
        try {
            const response = await this.api.updateWebSettings({ settings: patch })
            this.revision = response.revision
        } catch {
            // Keep the change for the next attempt unless a newer one replaced it.
            for (const [key, value] of Object.entries(patch)) {
                if (!this.pending.has(key)) this.pending.set(key, value)
            }
        }
    }

    /**
     * Pulls the hub's settings. The first browser to sync (revision 0)
     * uploads its own; afterwards the hub is the source of truth and a key it
     * does not hold falls back to the default here as well.
     */
    async pull(): Promise<void> {
        if (this.pending.size > 0) await this.flush()
        const remote = await this.api.getWebSettings()
        if (remote.revision === this.revision) return
        if (remote.revision === 0) {
            for (const key of this.synced) {
                const value = this.storage.getItem(key)
                if (value !== null) this.pending.set(key, value)
            }
            await this.flush()
            return
        }
        this.revision = remote.revision
        this.applying = true
        try {
            for (const key of this.synced) {
                const next = remote.settings[key] ?? null
                const previous = this.storage.getItem(key)
                if (next === previous) continue
                if (next === null) {
                    this.storage.removeItem(key)
                } else {
                    this.storage.setItem(key, next)
                }
                announce(key, previous, next, this.storage)
            }
        } finally {
            this.applying = false
        }
    }
}

function announce(key: string, oldValue: string | null, newValue: string | null, storageArea: Storage): void {
    if (typeof window === 'undefined') return
    try {
        window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea }))
    } catch {
        // StorageEvent unavailable (old engines): the value applies on next load.
    }
}
