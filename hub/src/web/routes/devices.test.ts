import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import type { WebAppEnv } from '../middleware/auth'
import { createAuthMiddleware } from '../middleware/auth'
import { Store } from '../../store'
import { createDevicesRoutes } from './devices'

const JWT_SECRET = new TextEncoder().encode('test-secret')

// Every test JWT is bound to this sign-in id; the check below accepts it.
const SESSION_ID = 'test-session'
const isSessionActive = (sid: string) => sid === SESSION_ID

async function authHeaders() {
    const token = await new SignJWT({ uid: 1, ns: 'default', sid: SESSION_ID })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(JWT_SECRET)
    return { authorization: `Bearer ${token}` }
}

function createApp(store: Store) {
    const app = new Hono<WebAppEnv>()
    app.use('*', createAuthMiddleware(JWT_SECRET, isSessionActive))
    app.route('/api', createDevicesRoutes(store))
    return app
}

describe('devices routes', () => {
    it('validates and stores phone keys and replaces the legacy install identity without duplicates', async () => {
        const store = new Store(':memory:')
        store.fcm.upsertDevice('default', { token: 'same-token', platform: 'phone', deviceId: 'old-datastore-id' })
        const app = createApp(store)
        const headers = { ...await authHeaders(), 'content-type': 'application/json' }
        for (const pushKey of ['', '!!!!' + 'a'.repeat(43), Buffer.alloc(31).toString('base64')]) {
            expect((await app.request('/api/devices/register', { method: 'POST', headers,
                body: JSON.stringify({ token: 'same-token', platform: 'phone', deviceId: 'new-id', pushKey }) })).status).toBe(400)
        }
        const pushKey = Buffer.alloc(32, 3).toString('base64')
        for (const token of ['same-token', 'rotated-token']) {
            expect((await app.request('/api/devices/register', { method: 'POST', headers,
                body: JSON.stringify({ token, platform: 'phone', deviceId: 'new-id', pushKey: pushKey.replace(/=+$/, '') }) })).status).toBe(200)
        }
        const devices = store.fcm.getDevicesByNamespace('default')
        expect(devices).toHaveLength(1)
        expect(devices[0]).toMatchObject({ deviceId: 'new-id', token: 'rotated-token', pushKey })
        store.close()
    })
    it('registers and unregisters FCM devices for namespace', async () => {
        const store = new Store(':memory:')
        const app = createApp(store)
        const headers = await authHeaders()

        const register = await app.request('/api/devices/register', {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({
                token: 'fcm-tok-1',
                platform: 'wear',
                deviceId: 'watch-1'
            })
        })
        expect(register.status).toBe(200)

        const devices = store.fcm.getDevicesByNamespace('default')
        expect(devices).toHaveLength(1)
        expect(devices[0].platform).toBe('wear')

        const unregister = await app.request('/api/devices/register', {
            method: 'DELETE',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ token: 'fcm-tok-1' })
        })
        expect(unregister.status).toBe(200)
        expect(store.fcm.getDevicesByNamespace('default')).toHaveLength(0)
    })

    it('old phone registration remains usable without a pushKey', async () => {
        const store = new Store(':memory:')
        const app = createApp(store)
        const headers = await authHeaders()

        const register = await app.request('/api/devices/register', {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({
                token: 'fcm-tok-2',
                platform: 'phone',
                deviceId: 'pixel-1'
            })
        })
        expect(register.status).toBe(200)

        const devices = store.fcm.getDevicesByNamespace('default')
        expect(devices).toHaveLength(1)
        expect(devices[0].platform).toBe('phone')
        expect(devices[0].pushKey).toBeNull()
    })

    it('rejects the removed iOS platform', async () => {
        const store = new Store(':memory:')
        const app = createApp(store)
        const headers = await authHeaders()
        const register = await app.request('/api/devices/register', {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({
                token: 'a1b2c3d4e5f6',
                platform: 'ios',
                deviceId: 'iphone-1',
                pushKey: Buffer.alloc(32, 9).toString('base64')
            })
        })
        expect(register.status).toBe(400)
        expect(store.fcm.getDevicesByNamespace('default')).toHaveLength(0)
        store.close()
    })

    it('accepts per-device push preferences, preserves them when omitted, and returns hubId when provided', async () => {
        const store = new Store(':memory:')
        const app = new Hono<WebAppEnv>()
        app.use('*', createAuthMiddleware(JWT_SECRET, isSessionActive))
        app.route('/api', createDevicesRoutes(store, 'hub-uuid-1234'))
        const headers = { ...await authHeaders(), 'content-type': 'application/json' }
        const pushKey = Buffer.alloc(32, 6).toString('base64')

        const first = await app.request('/api/devices/register', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                token: 'apns-pref-1',
                platform: 'phone',
                deviceId: 'iphone-pref',
                pushKey,
                preferences: { ready: false, permissionRequest: true, inputRequest: false, modelError: true }
            })
        })
        expect(first.status).toBe(200)
        expect(await first.json()).toEqual({ ok: true, hubId: 'hub-uuid-1234' })
        expect(store.fcm.getDevicesByNamespace('default', ['phone'])[0].preferences).toEqual({
            ready: false,
            permissionRequest: true,
            inputRequest: false,
            modelError: true
        })

        // Omitting preferences keeps the previously registered preferences intact.
        const second = await app.request('/api/devices/register', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                token: 'apns-pref-2',
                platform: 'phone',
                deviceId: 'iphone-pref',
                pushKey
            })
        })
        expect(second.status).toBe(200)
        expect(store.fcm.getDevicesByNamespace('default', ['phone'])[0].preferences).toEqual({
            ready: false,
            permissionRequest: true,
            inputRequest: false,
            modelError: true
        })

        // Rejects malformed preference values.
        const bad = await app.request('/api/devices/register', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                token: 'apns-pref-2',
                platform: 'phone',
                deviceId: 'iphone-pref',
                pushKey,
                preferences: { ready: 'no' }
            })
        })
        expect(bad.status).toBe(400)
        store.close()
    })
})
