import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
    ChangePasswordRequestSchema,
    LoginRequestSchema,
    RefreshRequestSchema,
    type AuthSessionSummary
} from '@hapi/protocol'
import type { Store } from '../../store'
import type { WebAppEnv } from '../middleware/auth'
import { signWebJwt } from '../authTokens'
import { verifySecondFactor } from './authFactors'
import {
    ADMIN_USER_ID,
    DEFAULT_NAMESPACE,
    LoginRateLimiter,
    SETUP_REQUIRED_CODE,
    SETUP_REQUIRED_MESSAGE,
    checkCredentials,
    hashPassword,
    hashRefreshToken,
    issueRefreshToken,
    redeemRefreshToken,
    validatePassword
} from '../../auth/adminAuth'

/** Generic on purpose: never reveal whether the username or the password was wrong. */
const INVALID_CREDENTIALS = 'Invalid username or password'
const GLOBAL_LIMITER_KEY = '*'
/**
 * Auth bodies are tiny (credentials, tokens, WebAuthn responses). The hub
 * otherwise accepts large uploads, so without this an unauthenticated client
 * could make it parse megabytes per request.
 */
export const AUTH_BODY_LIMIT_BYTES = 16 * 1024

/** Shared by the public and the account auth routes (both live under `/auth/*`). */
export function authBodyLimit() {
    return bodyLimit({
        maxSize: AUTH_BODY_LIMIT_BYTES,
        onError: (c) => c.json({ error: 'Request body too large' }, 413)
    })
}

export type AuthRouteOptions = {
    jwtSecret: Uint8Array
    store: Store
    limiter?: LoginRateLimiter
    globalLimiter?: LoginRateLimiter
    /** Trust X-Forwarded-For for the client address (behind a reverse proxy). */
    trustProxy?: boolean
    /**
     * Header that carries the real client address, set by the outermost proxy
     * (e.g. `cf-connecting-ip` behind Cloudflare). Wins over X-Forwarded-For,
     * whose first entry a client can forge.
     */
    clientIpHeader?: string
}

type AuthBindings = { requestIP?: string }

/** Looser limit over all addresses, so many addresses together cannot brute-force the account. */
export function createGlobalLoginLimiter(): LoginRateLimiter {
    return new LoginRateLimiter({
        windowMs: 15 * 60 * 1000,
        maxAttempts: 300,
        freeFailures: 20,
        baseLockMs: 1000,
        maxLockMs: 5 * 60 * 1000
    })
}

export function clientAddress(c: Context, trustProxy: boolean, clientIpHeader?: string): string {
    if (clientIpHeader) {
        const value = c.req.header(clientIpHeader)?.trim()
        if (value) return value
    }
    if (trustProxy) {
        const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
        if (forwarded) return forwarded
    }
    const env = c.env as AuthBindings | undefined
    return env?.requestIP || 'unknown'
}

function authUser() {
    return { id: ADMIN_USER_ID, firstName: 'Admin' }
}

/**
 * Public auth endpoints: status, login, refresh, logout. Web and app clients
 * hold a refresh token and trade it for a short-lived JWT; the password is
 * never stored client-side. CLI_API_TOKEN is not accepted here.
 */
export function createAuthRoutes(options: AuthRouteOptions): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const limiter = options.limiter ?? new LoginRateLimiter()
    const globalLimiter = options.globalLimiter ?? createGlobalLoginLimiter()
    const accounts = options.store.adminAccount

    app.use('/auth/*', authBodyLimit())

    app.get('/auth/status', (c) => c.json({
        setupRequired: !accounts.hasAccount(),
        passkeys: options.store.adminMfa.listPasskeys().length > 0
    }))

    app.post('/auth/login', async (c) => {
        const address = clientAddress(c, options.trustProxy ?? false, options.clientIpHeader)
        for (const [key, current] of [[address, limiter], [GLOBAL_LIMITER_KEY, globalLimiter]] as const) {
            const decision = current.check(key)
            if (!decision.allowed) {
                const retryAfter = Math.max(1, Math.ceil(decision.retryAfterMs / 1000))
                c.header('Retry-After', String(retryAfter))
                return c.json({ error: 'Too many login attempts. Try again later.', code: 'rate_limited', retryAfter }, 429)
            }
        }

        // Counted before parsing, so malformed requests use up the budget too.
        limiter.recordAttempt(address)
        globalLimiter.recordAttempt(GLOBAL_LIMITER_KEY)

        const parsed = LoginRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }
        if (!accounts.hasAccount()) {
            return c.json({ error: SETUP_REQUIRED_MESSAGE, code: SETUP_REQUIRED_CODE }, 503)
        }

        const result = await checkCredentials(accounts, parsed.data.username, parsed.data.password)
        if (result === SETUP_REQUIRED_CODE) {
            return c.json({ error: SETUP_REQUIRED_MESSAGE, code: SETUP_REQUIRED_CODE }, 503)
        }
        if (result !== 'ok') {
            limiter.recordFailure(address)
            globalLimiter.recordFailure(GLOBAL_LIMITER_KEY)
            return c.json({ error: INVALID_CREDENTIALS }, 401)
        }
        if (options.store.adminMfa.isTotpEnabled()) {
            const code = parsed.data.totpCode?.trim()
            if (!code) {
                // Not a failure: the client asks for the code and sends the login again.
                return c.json({ error: 'Two-factor code required', code: 'totp_required' }, 401)
            }
            if (!verifySecondFactor(options.store.adminMfa, code)) {
                limiter.recordFailure(address)
                globalLimiter.recordFailure(GLOBAL_LIMITER_KEY)
                return c.json({ error: 'Invalid two-factor code', code: 'invalid_totp' }, 401)
            }
        }
        limiter.recordSuccess(address)
        globalLimiter.recordSuccess(GLOBAL_LIMITER_KEY)

        const issued = issueRefreshToken(accounts, parsed.data.client ?? null)
        const token = await signWebJwt(options.jwtSecret, ADMIN_USER_ID, DEFAULT_NAMESPACE, issued.id)
        return c.json({ token, refreshToken: issued.token, user: authUser() })
    })

    app.post('/auth/refresh', async (c) => {
        const parsed = RefreshRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }
        if (!accounts.hasAccount()) {
            return c.json({ error: SETUP_REQUIRED_MESSAGE, code: SETUP_REQUIRED_CODE }, 503)
        }
        const sessionId = redeemRefreshToken(accounts, parsed.data.refreshToken)
        if (!sessionId) {
            return c.json({ error: 'Session expired. Please sign in again.', code: 'invalid_refresh_token' }, 401)
        }
        const token = await signWebJwt(options.jwtSecret, ADMIN_USER_ID, DEFAULT_NAMESPACE, sessionId)
        return c.json({ token, user: authUser() })
    })

    app.post('/auth/logout', async (c) => {
        const parsed = RefreshRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }
        accounts.revokeRefreshToken(hashRefreshToken(parsed.data.refreshToken))
        return c.json({ ok: true })
    })

    return app
}

/**
 * Authenticated account endpoints (mounted behind the JWT middleware).
 * Changing the password requires the current one and revokes every refresh
 * token; the caller receives a fresh one so it stays signed in.
 */
export function createAccountRoutes(options: AuthRouteOptions): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const limiter = options.limiter ?? new LoginRateLimiter()
    const accounts = options.store.adminAccount

    app.post('/auth/password', async (c) => {
        const address = clientAddress(c, options.trustProxy ?? false, options.clientIpHeader)
        const decision = limiter.check(address)
        if (!decision.allowed) {
            const retryAfter = Math.max(1, Math.ceil(decision.retryAfterMs / 1000))
            c.header('Retry-After', String(retryAfter))
            return c.json({ error: 'Too many attempts. Try again later.', code: 'rate_limited', retryAfter }, 429)
        }
        const parsed = ChangePasswordRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }
        const account = accounts.getAccount()
        if (!account) {
            return c.json({ error: SETUP_REQUIRED_MESSAGE, code: SETUP_REQUIRED_CODE }, 503)
        }
        const passwordError = validatePassword(parsed.data.newPassword)
        if (passwordError) {
            return c.json({ error: passwordError, code: 'weak_password' }, 400)
        }
        limiter.recordAttempt(address)
        const check = await checkCredentials(accounts, account.username, parsed.data.currentPassword)
        if (check !== 'ok') {
            limiter.recordFailure(address)
            return c.json({ error: 'Current password is incorrect', code: 'invalid_current_password' }, 403)
        }
        limiter.recordSuccess(address)

        accounts.setAccount(account.username, await hashPassword(parsed.data.newPassword))
        const issued = issueRefreshToken(accounts, parsed.data.client ?? null)
        const token = await signWebJwt(options.jwtSecret, ADMIN_USER_ID, DEFAULT_NAMESPACE, issued.id)
        return c.json({ token, refreshToken: issued.token, user: authUser() })
    })

    // Signed-in clients (one per refresh token) with a revoke action.
    app.get('/auth/sessions', (c) => {
        const current = c.get('authSessionId')
        const sessions: AuthSessionSummary[] = accounts.listRefreshTokens(Date.now()).map((row) => ({
            id: row.id,
            client: row.client,
            createdAt: row.createdAt,
            lastUsedAt: row.lastUsedAt,
            expiresAt: row.expiresAt,
            current: row.id === current
        }))
        return c.json({ sessions })
    })

    // Signs out every browser and app, the caller included.
    app.delete('/auth/sessions', (c) => {
        const revoked = accounts.revokeAllRefreshTokens()
        return c.json({ ok: true, revoked })
    })

    app.delete('/auth/sessions/:id', (c) => {
        const removed = accounts.revokeRefreshTokenById(c.req.param('id'))
        if (!removed) {
            return c.json({ error: 'Session not found' }, 404)
        }
        return c.json({ ok: true })
    })

    return app
}
