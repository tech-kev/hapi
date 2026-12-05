import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { Store } from '../../store'
import { createAuthMiddleware, type WebAppEnv } from '../middleware/auth'
import { createAccountRoutes, createAuthRoutes, createGlobalLoginLimiter } from './auth'
import { createPasskeyLoginRoutes, createSecondFactorRoutes } from './authFactors'
import { LoginRateLimiter, hashPassword } from '../../auth/adminAuth'
import { totpCodeAt, totpStep } from '../../auth/totp'
import { PasskeyChallenges, androidOrigins, assetLinks, readAndroidAppIdentity } from '../../auth/passkeys'
import { SoftAuthenticator } from '../testHelpers/passkeyAuthenticator'

const jwtSecret = new TextEncoder().encode('test-secret-for-auth-factors-0123456789')
const PASSWORD = 'correct-horse-battery'
const HOST = 'hub.example'
const ORIGIN = `https://${HOST}`
const android = readAndroidAppIdentity({})

function createApp(store: Store) {
    const base = {
        jwtSecret,
        store,
        limiter: new LoginRateLimiter({ windowMs: 60_000, maxAttempts: 1000, freeFailures: 1000, baseLockMs: 1, maxLockMs: 1 }),
        globalLimiter: createGlobalLoginLimiter(),
        trustProxy: true
    }
    const factors = { ...base, allowedOrigins: [], challenges: new PasskeyChallenges(), android }
    const app = new Hono<WebAppEnv>()
    app.route('/api', createAuthRoutes(base))
    app.route('/api', createPasskeyLoginRoutes(factors))
    app.use('/api/*', createAuthMiddleware(jwtSecret, (sid) => store.adminAccount.isRefreshTokenActive(sid, Date.now())))
    app.route('/api', createAccountRoutes(base))
    app.route('/api', createSecondFactorRoutes(factors))
    return app
}

function call(app: Hono<WebAppEnv>, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return app.request(path, {
        method,
        headers: { 'content-type': 'application/json', host: HOST, 'x-forwarded-for': '203.0.113.7', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
}

async function login(app: Hono<WebAppEnv>, extra: Record<string, unknown> = {}) {
    return await call(app, 'POST', '/api/auth/login', { username: 'admin', password: PASSWORD, ...extra })
}

describe('second factors', () => {
    let store: Store
    let app: Hono<WebAppEnv>
    let auth: Record<string, string>

    beforeEach(async () => {
        store = new Store(':memory:')
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        app = createApp(store)
        const body = await (await login(app)).json() as { token: string }
        auth = { authorization: `Bearer ${body.token}` }
    })

    afterEach(() => {
        store.close()
    })

    it('turns TOTP on with a confirmed code and then asks for it at login', async () => {
        expect((await call(app, 'POST', '/api/auth/totp/setup', { currentPassword: 'wrong-password-1' }, auth)).status).toBe(403)
        const setup = await call(app, 'POST', '/api/auth/totp/setup', { currentPassword: PASSWORD }, auth)
        expect(setup.status).toBe(200)
        const { secret, otpauthUri } = await setup.json() as { secret: string; otpauthUri: string }
        expect(otpauthUri).toContain(`secret=${secret}`)
        expect(otpauthUri).toContain('HAPI%20(hub.example)')

        // Not enabled until a code is confirmed.
        expect((await login(app)).status).toBe(200)
        expect((await call(app, 'POST', '/api/auth/totp/enable', { code: '000000' }, auth)).status).toBe(400)
        const step = totpStep(Date.now())
        const enable = await call(app, 'POST', '/api/auth/totp/enable', { code: totpCodeAt(secret, step) }, auth)
        expect(enable.status).toBe(200)
        const { recoveryCodes } = await enable.json() as { recoveryCodes: string[] }
        expect(recoveryCodes).toHaveLength(10)

        const missing = await login(app)
        expect(missing.status).toBe(401)
        expect((await missing.json() as { code: string }).code).toBe('totp_required')
        const wrong = await login(app, { totpCode: '123456' === totpCodeAt(secret, step + 1) ? '654321' : '123456' })
        expect((await wrong.json() as { code: string }).code).toBe('invalid_totp')
        // The enabling code is used up; the next one works once.
        expect((await login(app, { totpCode: totpCodeAt(secret, step) })).status).toBe(401)
        expect((await login(app, { totpCode: totpCodeAt(secret, step + 1) })).status).toBe(200)
        expect((await login(app, { totpCode: totpCodeAt(secret, step + 1) })).status).toBe(401)

        // Recovery codes work once each, with or without the dash.
        expect((await login(app, { totpCode: recoveryCodes[0].toUpperCase().replace('-', '') })).status).toBe(200)
        expect((await login(app, { totpCode: recoveryCodes[0] })).status).toBe(401)
        const factors = await (await call(app, 'GET', '/api/auth/factors', undefined, auth)).json() as { totp: { enabled: boolean; recoveryCodesLeft: number } }
        expect(factors.totp).toEqual({ enabled: true, recoveryCodesLeft: 9 })

        const regenerated = await call(app, 'POST', '/api/auth/totp/recovery-codes', { currentPassword: PASSWORD }, auth)
        const fresh = (await regenerated.json() as { recoveryCodes: string[] }).recoveryCodes
        expect((await login(app, { totpCode: recoveryCodes[1] })).status).toBe(401)
        expect((await login(app, { totpCode: fresh[0] })).status).toBe(200)

        expect((await call(app, 'POST', '/api/auth/totp/disable', { currentPassword: 'wrong-password-1' }, auth)).status).toBe(403)
        expect((await call(app, 'POST', '/api/auth/totp/disable', { currentPassword: PASSWORD }, auth)).status).toBe(200)
        expect((await login(app)).status).toBe(200)
    })

    it('registers a passkey after the password and signs in with it, without TOTP', async () => {
        const authenticator = new SoftAuthenticator(HOST, ORIGIN)
        const browser = { origin: ORIGIN }
        expect((await call(app, 'POST', '/api/auth/passkeys/register/options', { currentPassword: 'nope-nope-nope' }, { ...auth, ...browser })).status).toBe(403)
        const options = await (await call(app, 'POST', '/api/auth/passkeys/register/options', { currentPassword: PASSWORD }, { ...auth, ...browser })).json() as { challenge: string; rp: { id: string }; user: { id: string } }
        expect(options.rp.id).toBe(HOST)
        const created = authenticator.create(options)
        const registered = await call(app, 'POST', '/api/auth/passkeys/register/verify', { response: created, name: 'Laptop' }, { ...auth, ...browser })
        expect(registered.status).toBe(200)
        // A challenge is single-use.
        expect((await call(app, 'POST', '/api/auth/passkeys/register/verify', { response: created }, { ...auth, ...browser })).status).toBe(400)

        const status = await (await call(app, 'GET', '/api/auth/status')).json() as { passkeys: boolean }
        expect(status.passkeys).toBe(true)

        // TOTP on: passkey sign-in still needs no code.
        store.adminMfa.enableTotp('JBSWY3DPEHPK3PXP', 0, [], Date.now())
        const loginOptions = await (await call(app, 'POST', '/api/auth/passkey/login/options', {}, browser)).json() as { challenge: string; rpId: string }
        expect(loginOptions.rpId).toBe(HOST)
        const assertion = authenticator.get(loginOptions)
        const verified = await call(app, 'POST', '/api/auth/passkey/login/verify', { response: assertion, client: 'test' }, browser)
        expect(verified.status).toBe(200)
        const tokens = await verified.json() as { token: string; refreshToken: string }
        expect((await call(app, 'GET', '/api/auth/factors', undefined, { authorization: `Bearer ${tokens.token}` })).status).toBe(200)
        expect((await call(app, 'POST', '/api/auth/passkey/login/verify', { response: assertion }, browser)).status).toBe(400)
        expect(store.adminMfa.listPasskeys()[0]).toMatchObject({ name: 'Laptop', counter: 1 })

        // A ceremony from another origin does not verify.
        const phishing = new SoftAuthenticator(HOST, 'https://evil.example')
        Object.assign(phishing, { credentialId: authenticator.credentialId })
        const evilOptions = await (await call(app, 'POST', '/api/auth/passkey/login/options', {}, browser)).json() as { challenge: string }
        expect((await call(app, 'POST', '/api/auth/passkey/login/verify', { response: phishing.get(evilOptions) }, browser)).status).toBe(401)

        const list = await (await call(app, 'GET', '/api/auth/factors', undefined, auth)).json() as { passkeys: Array<{ id: string }> }
        expect((await call(app, 'DELETE', `/api/auth/passkeys/${list.passkeys[0].id}`, undefined, auth)).status).toBe(200)
        const afterDelete = await (await call(app, 'POST', '/api/auth/passkey/login/options', {}, browser)).json() as { challenge: string }
        expect((await call(app, 'POST', '/api/auth/passkey/login/verify', { response: authenticator.get(afterDelete) }, browser)).status).toBe(401)
    })

    it('accepts the Android app (no Origin, apk-key-hash origin) for the hub domain', async () => {
        const web = new SoftAuthenticator(HOST, ORIGIN)
        const options = await (await call(app, 'POST', '/api/auth/passkeys/register/options', { currentPassword: PASSWORD }, { ...auth, origin: ORIGIN })).json() as { challenge: string; user: { id: string } }
        expect((await call(app, 'POST', '/api/auth/passkeys/register/verify', { response: web.create(options) }, { ...auth, origin: ORIGIN })).status).toBe(200)

        // Same synced passkey, used from the app.
        web.origin = androidOrigins(android)[0]
        const loginOptions = await (await call(app, 'POST', '/api/auth/passkey/login/options', {})).json() as { challenge: string; rpId: string }
        expect(loginOptions.rpId).toBe(HOST)
        expect((await call(app, 'POST', '/api/auth/passkey/login/verify', { response: web.get(loginOptions), client: 'android' })).status).toBe(200)
    })

    it('refuses passkeys for an IP address or plain HTTP, and foreign origins', async () => {
        const viaIp = await call(app, 'POST', '/api/auth/passkey/login/options', {}, { host: '192.168.0.221:3006', origin: 'http://192.168.0.221:3006' })
        expect(viaIp.status).toBe(400)
        expect((await viaIp.json() as { code: string }).code).toBe('passkey_unavailable')
        const plainHttp = await call(app, 'POST', '/api/auth/passkey/login/options', {}, { origin: `http://${HOST}` })
        expect(plainHttp.status).toBe(400)
        const foreign = await call(app, 'POST', '/api/auth/passkey/login/options', {}, { origin: 'https://evil.example' })
        expect(foreign.status).toBe(400)
        const factors = await (await call(app, 'GET', '/api/auth/factors', undefined, { ...auth, host: '192.168.0.221:3006', origin: 'http://192.168.0.221:3006' })).json() as { passkeyAvailability: { available: boolean } }
        expect(factors.passkeyAvailability.available).toBe(false)
    })

    it('publishes asset links for both app flavours', () => {
        const links = assetLinks(android) as Array<{ target: { package_name: string; sha256_cert_fingerprints: string[] } }>
        expect(links.map((l) => l.target.package_name)).toEqual(['de.techkev.hapi', 'de.techkev.hapi.dev'])
        expect(links[0].target.sha256_cert_fingerprints[0]).toMatch(/^8E:B3:95/)
        expect(androidOrigins(android)[0]).toBe(`android:apk-key-hash:${Buffer.from('8eb3958447fc90f8c3aceea0c528ee4d42d2c803287260f7afc0524adefc6134', 'hex').toString('base64url')}`)
        expect(readAndroidAppIdentity({ HAPI_ANDROID_CERT_SHA256: 'aa'.repeat(32), HAPI_ANDROID_PACKAGES: 'x.y' })).toEqual({
            packages: ['x.y'],
            certSha256: [Array(32).fill('AA').join(':')]
        })
    })
})
