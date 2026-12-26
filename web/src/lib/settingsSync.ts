import {
    CLOSED_PROJECTS_SETTINGS_KEY,
    WEB_SETTINGS_VALUE_MAX_LENGTH,
    type UpdateWebSettingsRequest,
    type WebSettingsResponse,
} from '@hapi/protocol/apiTypes'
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
    updateWebSettings(patch: UpdateWebSettingsRequest, options?: { keepalive?: boolean }): Promise<WebSettingsResponse>
}

const PUSH_DELAY_MS = 400
/** Folding comes in bursts; one upload covers a whole round of tidying up (SOF-230). */
const FOLD_PUSH_DELAY_MS = 2_000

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
 *
 * The session list's folded folders travel the same way (SOF-230), but are
 * not a setting: they stay out of export/import, their local key is scoped to
 * hub and account (`closedProjectsKey`), and a hub that does not hold them yet
 * gets this browser's instead of clearing them.
 */
export class SettingsSync {
    private readonly synced = new Set(SYNCED_SETTINGS_KEYS)
    private pending = new Map<string, string | null>()
    private pushTimer: ReturnType<typeof setTimeout> | null = null
    private applying = false
    private revision = -1
    private restore: (() => void) | null = null

    constructor(
        private readonly api: SettingsSyncApi,
        private readonly storage: Storage = localStorage,
        /** Local key of the folded folders; null when this account cannot share them. */
        private readonly closedProjectsKey: string | null = null
    ) {}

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
        if (this.applying) return
        if (key === this.closedProjectsKey) {
            if (!this.queueClosedProjects(value)) return
        } else if (this.synced.has(key)) {
            this.pending.set(key, value)
        } else {
            return
        }
        if (this.pushTimer) clearTimeout(this.pushTimer)
        const onlyFolds = this.pending.size === 1 && this.pending.has(CLOSED_PROJECTS_SETTINGS_KEY)
        this.pushTimer = setTimeout(() => void this.flush(), onlyFolds ? FOLD_PUSH_DELAY_MS : PUSH_DELAY_MS)
    }

    /** An oversized list stays local: the hub would reject the whole patch with it. */
    private queueClosedProjects(value: string | null): boolean {
        if (value === null || value.length > WEB_SETTINGS_VALUE_MAX_LENGTH) return false
        this.pending.set(CLOSED_PROJECTS_SETTINGS_KEY, value)
        return true
    }

    /** `leaving`: the page is being hidden or closed, the request must outlive it. */
    async flush(leaving = false): Promise<void> {
        if (this.pushTimer) clearTimeout(this.pushTimer)
        this.pushTimer = null
        if (this.pending.size === 0) return
        const patch = Object.fromEntries(this.pending)
        this.pending = new Map()
        try {
            const response = leaving
                ? await this.api.updateWebSettings({ settings: patch }, { keepalive: true })
                : await this.api.updateWebSettings({ settings: patch })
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
            if (this.closedProjectsKey) this.queueClosedProjects(this.storage.getItem(this.closedProjectsKey))
            await this.flush()
            return
        }
        this.revision = remote.revision
        let seeded = false
        this.applying = true
        try {
            for (const key of this.synced) {
                // Changed here while the answer was under way: the upload that follows wins.
                if (this.pending.has(key)) continue
                this.apply(key, remote.settings[key] ?? null)
            }
            if (this.closedProjectsKey && !this.pending.has(CLOSED_PROJECTS_SETTINGS_KEY)) {
                const folds = remote.settings[CLOSED_PROJECTS_SETTINGS_KEY]
                if (folds !== undefined) this.apply(this.closedProjectsKey, folds)
                else seeded = this.queueClosedProjects(this.storage.getItem(this.closedProjectsKey))
            }
        } finally {
            this.applying = false
        }
        if (seeded) await this.flush()
    }

    private apply(key: string, next: string | null): void {
        const previous = this.storage.getItem(key)
        if (next === previous) return
        if (next === null) {
            this.storage.removeItem(key)
        } else {
            this.storage.setItem(key, next)
        }
        announce(key, previous, next, this.storage)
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
