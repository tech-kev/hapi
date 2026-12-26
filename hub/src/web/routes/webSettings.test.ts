import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { WebAppEnv } from '../middleware/auth'
import { createWebSettingsRoutes } from './webSettings'

const directories: string[] = []

afterEach(async () => {
    await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function createApp(namespace = 'default', sharedDir?: string) {
    const dataDir = sharedDir ?? await mkdtemp(join(tmpdir(), 'hapi-web-settings-'))
    if (!sharedDir) directories.push(dataDir)
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', namespace)
        await next()
    })
    app.route('/api', createWebSettingsRoutes(dataDir))
    return app
}

function put(app: Hono<WebAppEnv>, body: unknown) {
    return app.request('/api/web-settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
    })
}

describe('GET/PUT /api/web-settings', () => {
    it('starts empty at revision 0', async () => {
        const app = await createApp()
        const response = await app.request('/api/web-settings')
        expect(await response.json()).toEqual({ settings: {}, revision: 0 })
    })

    it('applies a patch, removes null keys and bumps the revision', async () => {
        const app = await createApp()
        await put(app, { settings: { 'hapi-appearance': 'dark', 'hapi-lang': 'de' } })
        const response = await put(app, { settings: { 'hapi-lang': null, 'hapi-code-wrap': 'true' } })

        expect(await response.json()).toEqual({
            settings: { 'hapi-appearance': 'dark', 'hapi-code-wrap': 'true' },
            revision: 2
        })
        expect(await (await app.request('/api/web-settings')).json()).toEqual({
            settings: { 'hapi-appearance': 'dark', 'hapi-code-wrap': 'true' },
            revision: 2
        })
    })

    it('keeps the owner\'s folded folder paths from other namespaces', async () => {
        const dataDir = await mkdtemp(join(tmpdir(), 'hapi-web-settings-'))
        directories.push(dataDir)
        const settings = { 'hapi-appearance': 'dark', 'hapi.closed-projects.v1': '["m1::/work/secret"]' }
        const owner = await createApp('default', dataDir)
        await put(owner, { settings })
        expect(await (await owner.request('/api/web-settings')).json()).toEqual({ settings, revision: 1 })
        const guest = await createApp('guest', dataDir)
        expect(await (await guest.request('/api/web-settings')).json()).toEqual({
            settings: { 'hapi-appearance': 'dark' },
            revision: 1
        })
    })

    it('rejects keys outside the hapi namespace and non-owner writes', async () => {
        const app = await createApp()
        expect((await put(app, { settings: { token: 'x' } })).status).toBe(400)
        const other = await createApp('guest')
        expect((await put(other, { settings: { 'hapi-lang': 'de' } })).status).toBe(403)
    })
})
