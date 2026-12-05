import { Hono } from 'hono'
import { UpdateHubSettingsRequestSchema, type HubSettingsResponse } from '@hapi/protocol'
import { mergePeerSpawnDefaults } from '@hapi/protocol/peerSpawnDefaults'
import {
    getSettingsFile,
    readSettingsOrThrowCached,
    updateSettings,
    type Settings
} from '../../config/settings'
import { applyPeerSpawnDefaultsPatch } from '../../config/peerSpawnDefaults'
import { pruneExpiredMutes } from '../../config/notificationMute'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'

const OWNER_ONLY_ERROR = 'Hub settings are only available to the hub owner'

function toHubSettings(settings: Settings): HubSettingsResponse {
    return {
        sessionSummaryContract: settings.sessionSummaryContract === true,
        sessionSummaryInChat: settings.sessionSummaryInChat === true,
        translateInputByDefault: settings.translateInputByDefault === true,
        followUpDefault: settings.followUpDefault === 'queue' ? 'queue' : 'steer',
        peerSpawnDefaults: mergePeerSpawnDefaults(settings.peerSpawnDefaults),
        ...(settings.defaultSessionBaseDir ? { defaultSessionBaseDir: settings.defaultSessionBaseDir } : {}),
        ...(settings.systemPrompt ? { systemPrompt: settings.systemPrompt } : {}),
        ...(settings.folderPrompts && Object.keys(settings.folderPrompts).length > 0
            ? { folderPrompts: settings.folderPrompts }
            : {}),
        ...(settings.archivedFolders && settings.archivedFolders.length > 0
            ? { archivedFolders: settings.archivedFolders }
            : {}),
        ...(settings.mutedSessions && Object.keys(settings.mutedSessions).length > 0
            ? { mutedSessions: settings.mutedSessions }
            : {}),
        ...(settings.mutedFolders && Object.keys(settings.mutedFolders).length > 0
            ? { mutedFolders: settings.mutedFolders }
            : {})
    }
}

export function createHubSettingsRoutes(
    dataDir: string,
    getSyncEngine?: () => SyncEngine | null
): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    // Authenticated readers (any namespace) can observe hub-wide display/emit
    // flags. Mutations stay owner-only below.
    app.get('/hub-settings', async (c) => {
        c.header('Cache-Control', 'no-store')
        const settings = await readSettingsOrThrowCached(getSettingsFile(dataDir))
        return c.json(toHubSettings(settings))
    })

    app.put('/hub-settings', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: OWNER_ONLY_ERROR }, 403)
        }
        const json = await c.req.json().catch(() => null)
        const parsed = UpdateHubSettingsRequestSchema.safeParse(json)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }
        const providedFieldCount = [
            parsed.data.sessionSummaryContract,
            parsed.data.sessionSummaryInChat,
            parsed.data.translateInputByDefault,
            parsed.data.followUpDefault,
            parsed.data.defaultSessionBaseDir,
            parsed.data.systemPrompt,
            parsed.data.folderPrompt,
            parsed.data.archivedFolder,
            parsed.data.mute
        ].filter((value) => value !== undefined).length
        if (providedFieldCount > 1) {
            return c.json({ error: 'Update one hub setting per request' }, 400)
        }
        if (parsed.data.translateInputByDefault === true) {
            const engine = getSyncEngine?.() ?? null
            if (engine && !engine.isInputTranslationAvailable()) {
                return c.json({ error: 'Input translation is not configured on this hub' }, 400)
            }
        }
        const response = await updateSettings(getSettingsFile(dataDir), (current) => {
            const settings: Settings = { ...current }
            if (parsed.data.sessionSummaryContract !== undefined) {
                settings.sessionSummaryContract = parsed.data.sessionSummaryContract
            }
            if (parsed.data.sessionSummaryInChat !== undefined) {
                settings.sessionSummaryInChat = parsed.data.sessionSummaryInChat
            }
            if (parsed.data.translateInputByDefault !== undefined) {
                settings.translateInputByDefault = parsed.data.translateInputByDefault
            }
            if (parsed.data.followUpDefault !== undefined) {
                settings.followUpDefault = parsed.data.followUpDefault
            }
            if (parsed.data.systemPrompt !== undefined) {
                const prompt = parsed.data.systemPrompt?.trim() ?? ''
                if (prompt) {
                    settings.systemPrompt = prompt
                } else {
                    delete settings.systemPrompt
                }
            }
            if (parsed.data.mute !== undefined) {
                const { target, until } = parsed.data.mute
                const key = target === 'folder' && parsed.data.mute.key.length > 1
                    ? parsed.data.mute.key.replace(/\/+$/, '')
                    : parsed.data.mute.key
                const field = target === 'session' ? 'mutedSessions' : 'mutedFolders'
                const entries = pruneExpiredMutes(current[field], Date.now())
                if (until === 'off') {
                    delete entries[key]
                } else {
                    entries[key] = until
                }
                settings[field] = entries
            }
            if (parsed.data.archivedFolder !== undefined) {
                const { path, archived } = parsed.data.archivedFolder
                const others = (current.archivedFolders ?? []).filter((folder) => folder !== path)
                settings.archivedFolders = archived ? [...others, path] : others
            }
            if (parsed.data.folderPrompt !== undefined) {
                const path = parsed.data.folderPrompt.path.length > 1
                    ? parsed.data.folderPrompt.path.replace(/\/+$/, '')
                    : parsed.data.folderPrompt.path
                const prompt = parsed.data.folderPrompt.prompt?.trim() ?? ''
                const folderPrompts = { ...(current.folderPrompts ?? {}) }
                if (prompt) {
                    folderPrompts[path] = prompt
                } else {
                    delete folderPrompts[path]
                }
                settings.folderPrompts = folderPrompts
            }
            if (parsed.data.defaultSessionBaseDir !== undefined) {
                const dir = parsed.data.defaultSessionBaseDir?.replace(/\/+$/, '') ?? ''
                if (dir) {
                    settings.defaultSessionBaseDir = dir
                } else {
                    delete settings.defaultSessionBaseDir
                }
            }
            if (parsed.data.peerSpawnDefaults !== undefined) {
                settings.peerSpawnDefaults = applyPeerSpawnDefaultsPatch(
                    current,
                    parsed.data.peerSpawnDefaults
                )
            }
            return {
                settings,
                result: toHubSettings(settings)
            }
        })
        c.header('Cache-Control', 'no-store')
        return c.json(response)
    })

    return app
}
