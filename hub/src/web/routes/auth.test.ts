import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { Store } from '../../store'
import { createAuthMiddleware, type WebAppEnv } from '../middleware/auth'
import { createAccountRoutes, createAuthRoutes } from './auth'
import { SignJWT } from 'jose'
import { LoginRateLimiter, REFRESH_TOKEN_MAX_AGE_MS, hashPassword, hashRefreshToken, issueRefreshToken, redeemRefreshToken } from '../../auth/adminAuth'
import { redactLogLine } from '../server'

const jwtSecret = new TextEncoder().encode('test-secret-for-auth-routes-0123456789')
const PASSWORD = 'correct-horse-battery'

function createApp(store: Store, limiter = new LoginRateLimiter()) {
    const options = { jwtSecret, store, limiter, trustProxy: true }
    const app = new Hono<WebAppEnv>()
    app.route('/api', createAuthRoutes(options))
    app.use('/api/*', createAuthMiddleware(jwtSecret, (sid) => store.adminAccount.isRefreshTokenActive(sid, Date.now())))
    app.route('/api', createAccountRoutes(options))
    app.get('/api/whoami', (c) => c.json({ userId: c.get('userId'), namespace: c.get('namespace') }))
    return app
}

function post(app: Hono<WebAppEnv>, path: string, body: unknown, headers: Record<string, string> = {}) {
    return app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7', ...headers },
        body: JSON.stringify(body)
    })
}

async function login(app: Hono<WebAppEnv>, username = 'admin', password = PASSWORD) {
    return await post(app, '/api/auth/login', { username, password, client: 'test' })
}

describe('admin login', () => {
    let store: Store

    beforeEach(() => {
        store = new Store(':memory:')
    })

    afterEach(() => {
        store.close()
    })

    it('refuses every login until an account exists and points at hapi setup', async () => {
        const app = createApp(store)
        const status = await app.request('/api/auth/status')
        expect(await status.json()).toEqual({ setupRequired: true, passkeys: false })

        const response = await login(app)
        expect(response.status).toBe(503)
        const body = await response.json() as { code: string; error: string }
        expect(body.code).toBe('setup_required')
        expect(body.error).toContain('hapi setup')
    })

    it('issues a JWT and a refresh token for the right credentials', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const app = createApp(store)

        const response = await login(app)
        expect(response.status).toBe(200)
        const body = await response.json() as { token: string; refreshToken: string }
        expect(body.token).toBeString()
        expect(body.refreshToken).toBeString()

        const whoami = await app.request('/api/whoami', { headers: { authorization: `Bearer ${body.token}` } })
        expect(await whoami.json()).toEqual({ userId: 1, namespace: 'default' })
    })

    it('answers a wrong username and a wrong password with the same generic error', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const app = createApp(store)

        const wrongPassword = await login(app, 'admin', 'not-the-password')
        const wrongUser = await login(app, 'someone', PASSWORD)
        expect(wrongPassword.status).toBe(401)
        expect(wrongUser.status).toBe(401)
        expect(await wrongPassword.json()).toEqual(await wrongUser.json())
    })

    it('locks a client out with a growing wait after repeated failures', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const limiter = new LoginRateLimiter({ windowMs: 60_000, maxAttempts: 100, freeFailures: 2, baseLockMs: 30_000, maxLockMs: 600_000 })
        const app = createApp(store, limiter)

        expect((await login(app, 'admin', 'wrong-1')).status).toBe(401)
        expect((await login(app, 'admin', 'wrong-2')).status).toBe(401)
        expect((await login(app, 'admin', 'wrong-3')).status).toBe(401)
        const locked = await login(app)
        expect(locked.status).toBe(429)
        expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0)

        // Another address is not affected by this client's lockout.
        const other = await post(app, '/api/auth/login', { username: 'admin', password: PASSWORD }, { 'x-forwarded-for': '198.51.100.9' })
        expect(other.status).toBe(200)
    })

    it('keys the lockout on the configured client-IP header, not a forged X-Forwarded-For', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const limiter = new LoginRateLimiter({ windowMs: 60_000, maxAttempts: 100, freeFailures: 1, baseLockMs: 30_000, maxLockMs: 600_000 })
        const app = new Hono<WebAppEnv>()
        app.route('/api', createAuthRoutes({ jwtSecret, store, limiter, trustProxy: true, clientIpHeader: 'cf-connecting-ip' }))
        const attempt = (password: string, forged: string, real: string) => post(app, '/api/auth/login',
            { username: 'admin', password }, { 'x-forwarded-for': forged, 'cf-connecting-ip': real })

        expect((await attempt('wrong-1', '10.0.0.1', '203.0.113.50')).status).toBe(401)
        expect((await attempt('wrong-2', '10.0.0.2', '203.0.113.50')).status).toBe(401)
        // Rotating the forged X-Forwarded-For does not escape the lockout.
        expect((await attempt(PASSWORD, '10.0.0.3', '203.0.113.50')).status).toBe(429)
        // The owner at another real address can still sign in.
        expect((await attempt(PASSWORD, '10.0.0.3', '198.51.100.20')).status).toBe(200)
    })

    it('doubles the lockout with every further failure', () => {
        const limiter = new LoginRateLimiter({ windowMs: 60_000, maxAttempts: 100, freeFailures: 1, baseLockMs: 1000, maxLockMs: 8000 })
        const now = 1_000_000
        limiter.recordFailure('ip', now)
        expect(limiter.check('ip', now)).toEqual({ allowed: true })
        limiter.recordFailure('ip', now)
        const first = limiter.check('ip', now)
        limiter.recordFailure('ip', now)
        const second = limiter.check('ip', now)
        expect(first).toEqual({ allowed: false, retryAfterMs: 1000 })
        expect(second).toEqual({ allowed: false, retryAfterMs: 2000 })
        for (let i = 0; i < 10; i++) limiter.recordFailure('ip', now)
        expect(limiter.check('ip', now)).toEqual({ allowed: false, retryAfterMs: 8000 })
        limiter.recordSuccess('ip')
        expect(limiter.check('ip', now)).toEqual({ allowed: true })
    })

    it('refreshes with the refresh token and stops after logout', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const app = createApp(store)
        const { refreshToken } = await (await login(app)).json() as { refreshToken: string }

        const refreshed = await post(app, '/api/auth/refresh', { refreshToken })
        expect(refreshed.status).toBe(200)
        expect((await refreshed.json() as { token: string }).token).toBeString()

        expect((await post(app, '/api/auth/logout', { refreshToken })).status).toBe(200)
        const afterLogout = await post(app, '/api/auth/refresh', { refreshToken })
        expect(afterLogout.status).toBe(401)
        expect((await post(app, '/api/auth/refresh', { refreshToken: 'made-up' })).status).toBe(401)
    })

    it('rejects the CLI access token on web endpoints', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const app = createApp(store)

        const legacyExchange = await post(app, '/api/auth', { accessToken: 'cli-api-token' })
        expect(legacyExchange.status).toBe(401)
        const bearer = await app.request('/api/whoami', { headers: { authorization: 'Bearer cli-api-token' } })
        expect(bearer.status).toBe(401)
        const asRefresh = await post(app, '/api/auth/refresh', { refreshToken: 'cli-api-token' })
        expect(asRefresh.status).toBe(401)
    })

    it('changes the password only with the old one and signs out every other client', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const app = createApp(store)
        const first = await (await login(app)).json() as { token: string; refreshToken: string }
        const second = await (await login(app)).json() as { token: string; refreshToken: string }
        const auth = { authorization: `Bearer ${first.token}` }

        const wrongOld = await post(app, '/api/auth/password', { currentPassword: 'nope-nope-nope', newPassword: 'brand-new-password-1' }, auth)
        expect(wrongOld.status).toBe(403)
        const tooShort = await post(app, '/api/auth/password', { currentPassword: PASSWORD, newPassword: 'short' }, auth)
        expect(tooShort.status).toBe(400)
        const unauthenticated = await post(app, '/api/auth/password', { currentPassword: PASSWORD, newPassword: 'brand-new-password-1' })
        expect(unauthenticated.status).toBe(401)

        const changed = await post(app, '/api/auth/password', { currentPassword: PASSWORD, newPassword: 'brand-new-password-1' }, auth)
        expect(changed.status).toBe(200)
        const fresh = await changed.json() as { refreshToken: string }

        expect((await post(app, '/api/auth/refresh', { refreshToken: first.refreshToken })).status).toBe(401)
        expect((await post(app, '/api/auth/refresh', { refreshToken: second.refreshToken })).status).toBe(401)
        expect((await post(app, '/api/auth/refresh', { refreshToken: fresh.refreshToken })).status).toBe(200)
        expect((await login(app)).status).toBe(401)
        expect((await login(app, 'admin', 'brand-new-password-1')).status).toBe(200)
    })

    it('kills the JWT as soon as its sign-in is gone (logout, revoke, password change)', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const app = createApp(store)
        const whoami = (token: string) => app.request('/api/whoami', { headers: { authorization: `Bearer ${token}` } })

        const a = await (await login(app)).json() as { token: string; refreshToken: string }
        expect((await whoami(a.token)).status).toBe(200)
        await post(app, '/api/auth/logout', { refreshToken: a.refreshToken })
        expect((await whoami(a.token)).status).toBe(401)

        const b = await (await login(app)).json() as { token: string; refreshToken: string }
        const c = await (await login(app)).json() as { token: string; refreshToken: string }
        const list = await app.request('/api/auth/sessions', { headers: { authorization: `Bearer ${b.token}` } })
        const { sessions } = await list.json() as { sessions: Array<{ id: string; client: string | null; current: boolean }> }
        expect(sessions).toHaveLength(2)
        expect(sessions.filter((s) => s.current)).toHaveLength(1)
        expect(sessions.every((s) => s.client === 'test')).toBe(true)
        const other = sessions.find((s) => !s.current)!
        const revoke = await app.request(`/api/auth/sessions/${other.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${b.token}` } })
        expect(revoke.status).toBe(200)
        expect((await whoami(c.token)).status).toBe(401)
        expect((await post(app, '/api/auth/refresh', { refreshToken: c.refreshToken })).status).toBe(401)
        expect((await whoami(b.token)).status).toBe(200)

        await post(app, '/api/auth/password', { currentPassword: PASSWORD, newPassword: 'brand-new-password-1' }, { authorization: `Bearer ${b.token}` })
        expect((await whoami(b.token)).status).toBe(401)
    })

    it('signs out every device at once, the caller included', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const app = createApp(store)
        const whoami = (token: string) => app.request('/api/whoami', { headers: { authorization: `Bearer ${token}` } })
        const a = await (await login(app)).json() as { token: string; refreshToken: string }
        const b = await (await login(app)).json() as { token: string; refreshToken: string }

        expect((await app.request('/api/auth/sessions', { method: 'DELETE' })).status).toBe(401)
        const all = await app.request('/api/auth/sessions', { method: 'DELETE', headers: { authorization: `Bearer ${a.token}` } })
        expect(await all.json()).toEqual({ ok: true, revoked: 2 })
        for (const s of [a, b]) {
            expect((await whoami(s.token)).status).toBe(401)
            expect((await post(app, '/api/auth/refresh', { refreshToken: s.refreshToken })).status).toBe(401)
        }
        expect((await login(app)).status).toBe(200)
    })

    it('rejects a validly signed JWT without a bound sign-in', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const app = createApp(store)
        const unbound = await new SignJWT({ uid: 1, ns: 'default' })
            .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(jwtSecret)
        const madeUp = await new SignJWT({ uid: 1, ns: 'default', sid: 'not-a-session' })
            .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(jwtSecret)
        for (const token of [unbound, madeUp]) {
            expect((await app.request('/api/whoami', { headers: { authorization: `Bearer ${token}` } })).status).toBe(401)
        }
    })

    it('counts malformed login bodies against the rate limit and refuses large ones', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const limiter = new LoginRateLimiter({ windowMs: 60_000, maxAttempts: 3, freeFailures: 100, baseLockMs: 1000, maxLockMs: 1000 })
        const app = createApp(store, limiter)

        const body = '[' + 'x'.repeat(64 * 1024)
        const big = await app.request('/api/auth/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'content-length': String(body.length), 'x-forwarded-for': '203.0.113.7' },
            body
        })
        expect(big.status).toBe(413)
        // Without a length the read stops at the limit; the request still counts.
        const streamed = await app.request('/api/auth/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
            body
        })
        expect(streamed.status).toBe(400)
        for (let i = 0; i < 2; i++) {
            expect((await post(app, '/api/auth/login', { username: 1, password: false })).status).toBe(400)
        }
        expect((await login(app)).status).toBe(429)
    })

    it('ends a refresh token at its hard age limit, however often it is used', async () => {
        store.adminAccount.setAccount('admin', await hashPassword(PASSWORD))
        const start = 1_000_000
        const issued = issueRefreshToken(store.adminAccount, 'test', start)
        const day = 24 * 60 * 60 * 1000
        // Used every 60 days, so the 90-day sliding expiry never runs out.
        for (let t = start + 60 * day; t < start + REFRESH_TOKEN_MAX_AGE_MS - 1000; t += 60 * day) {
            expect(redeemRefreshToken(store.adminAccount, issued.token, t)).toBe(issued.id)
        }
        expect(redeemRefreshToken(store.adminAccount, issued.token, start + REFRESH_TOKEN_MAX_AGE_MS - 1000)).toBe(issued.id)
        const row = store.adminAccount.listRefreshTokens(start + REFRESH_TOKEN_MAX_AGE_MS - 1000)[0]
        expect(row.expiresAt).toBe(start + REFRESH_TOKEN_MAX_AGE_MS)
        expect(redeemRefreshToken(store.adminAccount, issued.token, start + REFRESH_TOKEN_MAX_AGE_MS)).toBeNull()
        expect(store.adminAccount.revokeRefreshToken(hashRefreshToken(issued.token))).toBe(false)
    })

    it('redacts bearer tokens from request log lines', () => {
        expect(redactLogLine('--> GET /api/events?token=eyJ.abc.def&visibility=hidden 200 2ms'))
            .toBe('--> GET /api/events?token=<redacted>&visibility=hidden 200 2ms')
        expect(redactLogLine('<-- GET /api/sessions?x=1&token=abc')).toBe('<-- GET /api/sessions?x=1&token=<redacted>')
    })
})
