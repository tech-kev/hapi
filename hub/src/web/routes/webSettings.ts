import { Hono } from 'hono'
import { CLOSED_PROJECTS_SETTINGS_KEY, UpdateWebSettingsRequestSchema, type WebSettingsResponse } from '@hapi/protocol'
import { getSettingsFile, readSettingsOrThrowCached, updateSettings, type Settings } from '../../config/settings'
import type { WebAppEnv } from '../middleware/auth'

function toResponse(settings: Settings): WebSettingsResponse {
    return {
        settings: settings.webSettings ?? {},
        revision: settings.webSettingsRevision ?? 0
    }
}

/**
 * Web UI settings shared by every browser on this hub (SOF-16). The web app
 * keeps them in localStorage and mirrors each change here; another browser
 * pulls them on start and when it regains focus.
 */
export function createWebSettingsRoutes(dataDir: string): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/web-settings', async (c) => {
        c.header('Cache-Control', 'no-store')
        const settings = await readSettingsOrThrowCached(getSettingsFile(dataDir))
        const response = toResponse(settings)
        if (c.get('namespace') !== 'default') {
            // The owner's folder paths are not for other namespaces (SOF-230).
            const { [CLOSED_PROJECTS_SETTINGS_KEY]: _closedProjects, ...shared } = response.settings
            return c.json({ ...response, settings: shared })
        }
        return c.json(response)
    })

    app.put('/web-settings', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: 'Web settings are only available to the hub owner' }, 403)
        }
        const parsed = UpdateWebSettingsRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }
        const response = await updateSettings(getSettingsFile(dataDir), (current) => {
            const webSettings = { ...(current.webSettings ?? {}) }
            for (const [key, value] of Object.entries(parsed.data.settings)) {
                if (value === null) {
                    delete webSettings[key]
                } else {
                    webSettings[key] = value
                }
            }
            const settings: Settings = {
                ...current,
                webSettings,
                webSettingsRevision: (current.webSettingsRevision ?? 0) + 1
            }
            return { settings, result: toResponse(settings) }
        })
        c.header('Cache-Control', 'no-store')
        return c.json(response)
    })

    return app
}
