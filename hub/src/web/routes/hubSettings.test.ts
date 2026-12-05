import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { STOCK_PEER_SPAWN_DEFAULTS } from '@hapi/protocol/peerSpawnDefaults'
import type { WebAppEnv } from '../middleware/auth'
import { createHubSettingsRoutes } from './hubSettings'
import { writeSessionSummaryContractEnabled } from '../../config/sessionSummaryContract'
import { writeSessionSummaryInChatEnabled } from '../../config/sessionSummaryInChat'

const directories: string[] = []
const stockPeerSpawnDefaults = {
    ...STOCK_PEER_SPAWN_DEFAULTS,
    permissionMode: 'bypassPermissions' as const
}

afterEach(async () => {
    await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('GET/PUT /api/hub-settings', () => {
    async function createApp(namespace = 'default') {
        const dataDir = await mkdtemp(join(tmpdir(), 'hapi-hub-settings-'))
        directories.push(dataDir)
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', namespace)
            await next()
        })
        app.route('/api', createHubSettingsRoutes(dataDir))
        return { app, dataDir }
    }

    it('returns default off for emit, chat display, auto-bridge, and stock peer spawn defaults', async () => {
        const { app } = await createApp()
        const response = await app.request('/api/hub-settings')
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({
            sessionSummaryContract: false,
            sessionSummaryInChat: false,
            translateInputByDefault: false,
            followUpDefault: 'steer',
            continueQueueAfterStop: true,
            peerSpawnDefaults: stockPeerSpawnDefaults
        })
    })

    it('stores the default session directory without a trailing slash and clears it', async () => {
        const { app } = await createApp()
        const put = (body: unknown) => app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        })

        expect((await put({ defaultSessionBaseDir: 'relative/dir' })).status).toBe(400)
        const set = await put({ defaultSessionBaseDir: '/home/kevin/projekte/' })
        expect(set.status).toBe(200)
        expect(((await set.json()) as { defaultSessionBaseDir?: string }).defaultSessionBaseDir).toBe('/home/kevin/projekte')

        const cleared = await put({ defaultSessionBaseDir: null })
        expect(await cleared.json()).not.toHaveProperty('defaultSessionBaseDir')
    })

    it('mutes and unmutes sessions and folders', async () => {
        const { app } = await createApp()
        const put = (body: unknown) => app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        })
        const until = Date.now() + 3_600_000
        await put({ mute: { target: 'session', key: 's1', until: null } })
        const folder = await put({ mute: { target: 'folder', key: '/srv/proj/', until } })
        const body = await folder.json() as { mutedSessions?: Record<string, number | null>; mutedFolders?: Record<string, number | null> }
        expect(body.mutedSessions).toEqual({ s1: null })
        expect(body.mutedFolders).toEqual({ '/srv/proj': until })

        const off = await put({ mute: { target: 'session', key: 's1', until: 'off' } })
        expect(await off.json()).not.toHaveProperty('mutedSessions')
    })

    it('archives and restores a folder once', async () => {
        const { app } = await createApp()
        const put = (body: unknown) => app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        })
        await put({ archivedFolder: { path: '/srv/a', archived: true } })
        const twice = await put({ archivedFolder: { path: '/srv/a', archived: true } })
        expect(((await twice.json()) as { archivedFolders?: string[] }).archivedFolders).toEqual(['/srv/a'])

        const restored = await put({ archivedFolder: { path: '/srv/a', archived: false } })
        expect(await restored.json()).not.toHaveProperty('archivedFolders')
    })

    it('persists emit toggle for owner without changing display or auto-bridge', async () => {
        const { app } = await createApp()
        const put = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionSummaryContract: true })
        })
        expect(put.status).toBe(200)
        expect(await put.json()).toEqual({
            sessionSummaryContract: true,
            sessionSummaryInChat: false,
            translateInputByDefault: false,
            followUpDefault: 'steer',
            continueQueueAfterStop: true,
            peerSpawnDefaults: stockPeerSpawnDefaults
        })

        const get = await app.request('/api/hub-settings')
        expect(await get.json()).toEqual({
            sessionSummaryContract: true,
            sessionSummaryInChat: false,
            translateInputByDefault: false,
            followUpDefault: 'steer',
            continueQueueAfterStop: true,
            peerSpawnDefaults: stockPeerSpawnDefaults
        })
    })

    it('persists chat display toggle for owner without changing emit', async () => {
        const { app, dataDir } = await createApp()
        await writeSessionSummaryContractEnabled(dataDir, true)

        const put = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionSummaryInChat: true })
        })
        expect(put.status).toBe(200)
        expect(await put.json()).toEqual({
            sessionSummaryContract: true,
            sessionSummaryInChat: true,
            translateInputByDefault: false,
            followUpDefault: 'steer',
            continueQueueAfterStop: true,
            peerSpawnDefaults: stockPeerSpawnDefaults
        })
    })

    it('persists the follow-up default for owner', async () => {
        const { app } = await createApp()
        const put = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ followUpDefault: 'queue' })
        })
        expect(put.status).toBe(200)
        expect(((await (await app.request('/api/hub-settings')).json()) as { followUpDefault?: string }).followUpDefault).toBe('queue')
    })

    it('persists the continue-queue-after-stop switch for owner (SOF-57)', async () => {
        const { app } = await createApp()
        const put = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ continueQueueAfterStop: false })
        })
        expect(put.status).toBe(200)
        expect(((await put.json()) as { continueQueueAfterStop?: boolean }).continueQueueAfterStop).toBe(false)
        expect(((await (await app.request('/api/hub-settings')).json()) as { continueQueueAfterStop?: boolean }).continueQueueAfterStop).toBe(false)
    })

    it('rejects invalid body', async () => {
        const { app } = await createApp()
        const response = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionSummaryContract: 'yes' })
        })
        expect(response.status).toBe(400)
    })

    it('rejects combined two-field updates', async () => {
        const { app } = await createApp()
        const response = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                sessionSummaryContract: true,
                sessionSummaryInChat: true
            })
        })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'Update one hub setting per request' })
    })

    it('rejects retired gemini as peer spawn default agent', async () => {
        const { app } = await createApp()
        const response = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                peerSpawnDefaults: { agent: 'gemini' }
            })
        })
        expect(response.status).toBe(400)
    })

    it('rejects empty body', async () => {
        const { app } = await createApp()
        const response = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        })
        expect(response.status).toBe(400)
    })

    it('rejects non-default namespaces for PUT but allows GET', async () => {
        const { app, dataDir } = await createApp('default')
        await writeSessionSummaryInChatEnabled(dataDir, true)

        const tenantApp = new Hono<WebAppEnv>()
        tenantApp.use('*', async (c, next) => {
            c.set('namespace', 'tenant')
            await next()
        })
        tenantApp.route('/api', createHubSettingsRoutes(dataDir))

        const get = await tenantApp.request('/api/hub-settings')
        expect(get.status).toBe(200)
        expect(await get.json()).toEqual({
            sessionSummaryContract: false,
            sessionSummaryInChat: true,
            translateInputByDefault: false,
            followUpDefault: 'steer',
            continueQueueAfterStop: true,
            peerSpawnDefaults: stockPeerSpawnDefaults
        })

        const put = await tenantApp.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionSummaryContract: true })
        })
        expect(put.status).toBe(403)
    })

    it('survives a prior write via settings helpers', async () => {
        const { app, dataDir } = await createApp()
        await writeSessionSummaryContractEnabled(dataDir, true)
        await writeSessionSummaryInChatEnabled(dataDir, true)
        const response = await app.request('/api/hub-settings')
        expect(await response.json()).toEqual({
            sessionSummaryContract: true,
            sessionSummaryInChat: true,
            translateInputByDefault: false,
            followUpDefault: 'steer',
            continueQueueAfterStop: true,
            peerSpawnDefaults: stockPeerSpawnDefaults
        })
    })

    it('persists the translation default for the owner', async () => {
        const { app } = await createApp()
        const put = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ translateInputByDefault: true })
        })
        expect(put.status).toBe(200)
        expect(((await put.json()) as { translateInputByDefault: boolean }).translateInputByDefault).toBe(true)
        const get = await app.request('/api/hub-settings')
        expect(((await get.json()) as { translateInputByDefault: boolean }).translateInputByDefault).toBe(true)
    })

    it('refuses to turn the translation default on without a provider', async () => {
        const dataDir = await mkdtemp(join(tmpdir(), 'hapi-hub-settings-'))
        directories.push(dataDir)
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        const engine = { isInputTranslationAvailable: () => false }
        app.route('/api', createHubSettingsRoutes(dataDir, () => engine as never))
        const on = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ translateInputByDefault: true })
        })
        expect(on.status).toBe(400)
        const off = await app.request('/api/hub-settings', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ translateInputByDefault: false })
        })
        expect(off.status).toBe(200)
    })
})
