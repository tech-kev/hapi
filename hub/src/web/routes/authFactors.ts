import { Hono, type Context } from 'hono'
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
    type AuthenticationResponseJSON,
    type AuthenticatorTransport,
    type RegistrationResponseJSON
} from '@simplewebauthn/server'
import {
    PasskeyLoginVerifyRequestSchema,
    PasskeyRegisterVerifyRequestSchema,
    PasswordConfirmRequestSchema,
    TotpEnableRequestSchema,
    type AuthFactorsResponse,
    type PasskeySummary
} from '@hapi/protocol'
import type { Store } from '../../store'
import type { AdminMfaStore } from '../../store/adminMfaStore'
import type { WebAppEnv } from '../middleware/auth'
import { signWebJwt } from '../authTokens'
import {
    ADMIN_USER_ID,
    DEFAULT_NAMESPACE,
    LoginRateLimiter,
    SETUP_REQUIRED_CODE,
    SETUP_REQUIRED_MESSAGE,
    checkCredentials,
    issueRefreshToken
} from '../../auth/adminAuth'
import {
    generateRecoveryCodes,
    generateTotpSecret,
    hashRecoveryCode,
    looksLikeRecoveryCode,
    otpauthUri,
    verifyTotp
} from '../../auth/totp'
import {
    PasskeyChallenges,
    challengeOfResponse,
    isPasskeyContextError,
    readAndroidAppIdentity,
    resolvePasskeyContext,
    type AndroidAppIdentity,
    type PasskeyContext,
    type PasskeyContextError
} from '../../auth/passkeys'
import { clientAddress } from './auth'

/** A pending TOTP secret must be confirmed within this time. */
const PENDING_TOTP_TTL_MS = 15 * 60 * 1000
const RP_NAME = 'HAPI'
/** WebAuthn user handle of the single admin account. */
const ADMIN_USER_HANDLE = new TextEncoder().encode('hapi-admin')
const GLOBAL_LIMITER_KEY = '*'

export type SecondFactorOptions = {
    jwtSecret: Uint8Array
    store: Store
    /** Per-address limiter shared with the password login. */
    limiter: LoginRateLimiter
    /** Global limiter shared with the password login. */
    globalLimiter: LoginRateLimiter
    trustProxy?: boolean
    clientIpHeader?: string
    /** CORS origins of the hub; a browser on one of them may use passkeys too. */
    allowedOrigins: string[]
    challenges: PasskeyChallenges
    android?: AndroidAppIdentity
}

/**
 * Checks a TOTP or recovery code for the password login. A TOTP step and a
 * recovery code can each be used once.
 */
export function verifySecondFactor(mfa: AdminMfaStore, code: string, now = Date.now()): boolean {
    const totp = mfa.getTotp()
    if (!totp.secret) return false
    const trimmed = code.trim()
    if (/^\d[\d\s]*$/.test(trimmed)) {
        const step = verifyTotp(totp.secret, trimmed, now, totp.lastUsedStep)
        return step !== null && mfa.claimTotpStep(step)
    }
    if (looksLikeRecoveryCode(trimmed)) {
        return mfa.useRecoveryCode(hashRecoveryCode(trimmed), now)
    }
    return false
}

function passkeySummary(passkey: { id: string; name: string | null; rpId: string; createdAt: number; lastUsedAt: number | null }): PasskeySummary {
    return { id: passkey.id, name: passkey.name, rpId: passkey.rpId, createdAt: passkey.createdAt, lastUsedAt: passkey.lastUsedAt }
}

function passkeyContextFor(c: Context, options: SecondFactorOptions): PasskeyContext | PasskeyContextError {
    return resolvePasskeyContext({
        origin: c.req.header('origin'),
        host: c.req.header('host'),
        allowedOrigins: options.allowedOrigins,
        android: options.android ?? readAndroidAppIdentity()
    })
}

function rateLimited(c: Context, retryAfterMs: number) {
    const retryAfter = Math.max(1, Math.ceil(retryAfterMs / 1000))
    c.header('Retry-After', String(retryAfter))
    return c.json({ error: 'Too many attempts. Try again later.', code: 'rate_limited', retryAfter }, 429)
}

/**
 * Second factors under Settings → Account (behind the JWT middleware).
 * Turning a factor on or off, new recovery codes and adding a passkey need
 * the password again, so a leaked JWT alone cannot plant a lasting login.
 */
export function createSecondFactorRoutes(options: SecondFactorOptions): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const accounts = options.store.adminAccount
    const mfa = options.store.adminMfa

    /** null when the password is right, otherwise the error response. */
    async function confirmPassword(c: Context, password: string): Promise<Response | null> {
        const address = clientAddress(c, options.trustProxy ?? false, options.clientIpHeader)
        const decision = options.limiter.check(address)
        if (!decision.allowed) return rateLimited(c, decision.retryAfterMs)
        const account = accounts.getAccount()
        if (!account) return c.json({ error: SETUP_REQUIRED_MESSAGE, code: SETUP_REQUIRED_CODE }, 503)
        options.limiter.recordAttempt(address)
        if (await checkCredentials(accounts, account.username, password) !== 'ok') {
            options.limiter.recordFailure(address)
            return c.json({ error: 'Current password is incorrect', code: 'invalid_current_password' }, 403)
        }
        options.limiter.recordSuccess(address)
        return null
    }

    async function readPasswordConfirm(c: Context): Promise<{ ok: true } | { ok: false; response: Response }> {
        const parsed = PasswordConfirmRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return { ok: false, response: c.json({ error: 'Invalid body' }, 400) }
        const failure = await confirmPassword(c, parsed.data.currentPassword)
        return failure ? { ok: false, response: failure } : { ok: true }
    }

    app.get('/auth/factors', (c) => {
        const totp = mfa.getTotp()
        const context = passkeyContextFor(c, options)
        const body: AuthFactorsResponse = {
            totp: { enabled: totp.secret !== null, recoveryCodesLeft: mfa.countUnusedRecoveryCodes() },
            passkeys: mfa.listPasskeys().map(passkeySummary),
            passkeyAvailability: isPasskeyContextError(context)
                ? { available: false, reason: context.error }
                : { available: true, rpId: context.rpId }
        }
        return c.json(body)
    })

    app.post('/auth/totp/setup', async (c) => {
        const confirmed = await readPasswordConfirm(c)
        if (!confirmed.ok) return confirmed.response
        if (mfa.isTotpEnabled()) {
            return c.json({ error: 'Two-factor authentication is already on.', code: 'totp_already_enabled' }, 409)
        }
        const secret = generateTotpSecret()
        mfa.setPendingTotp(secret, Date.now())
        const account = accounts.getAccount()
        const host = c.req.header('host')?.split(':')[0] || 'hub'
        return c.json({ secret, otpauthUri: otpauthUri(secret, account?.username ?? 'admin', `HAPI (${host})`) })
    })

    app.post('/auth/totp/enable', async (c) => {
        const parsed = TotpEnableRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const address = clientAddress(c, options.trustProxy ?? false, options.clientIpHeader)
        const decision = options.limiter.check(address)
        if (!decision.allowed) return rateLimited(c, decision.retryAfterMs)

        const now = Date.now()
        const totp = mfa.getTotp()
        if (totp.secret) {
            return c.json({ error: 'Two-factor authentication is already on.', code: 'totp_already_enabled' }, 409)
        }
        if (!totp.pendingSecret || totp.pendingCreatedAt === null || now - totp.pendingCreatedAt > PENDING_TOTP_TTL_MS) {
            return c.json({ error: 'Setup expired. Start again.', code: 'totp_setup_expired' }, 409)
        }
        options.limiter.recordAttempt(address)
        const step = verifyTotp(totp.pendingSecret, parsed.data.code, now, null)
        if (step === null) {
            options.limiter.recordFailure(address)
            return c.json({ error: 'The code is not valid. Check the time on your device.', code: 'invalid_totp' }, 400)
        }
        options.limiter.recordSuccess(address)
        const recoveryCodes = generateRecoveryCodes()
        mfa.enableTotp(totp.pendingSecret, step, recoveryCodes.map(hashRecoveryCode), now)
        return c.json({ recoveryCodes })
    })

    app.post('/auth/totp/disable', async (c) => {
        const confirmed = await readPasswordConfirm(c)
        if (!confirmed.ok) return confirmed.response
        mfa.disableTotp()
        return c.json({ ok: true })
    })

    app.post('/auth/totp/recovery-codes', async (c) => {
        const confirmed = await readPasswordConfirm(c)
        if (!confirmed.ok) return confirmed.response
        if (!mfa.isTotpEnabled()) {
            return c.json({ error: 'Two-factor authentication is off.', code: 'totp_disabled' }, 409)
        }
        const recoveryCodes = generateRecoveryCodes()
        mfa.replaceRecoveryCodes(recoveryCodes.map(hashRecoveryCode), Date.now())
        return c.json({ recoveryCodes })
    })

    app.post('/auth/passkeys/register/options', async (c) => {
        const confirmed = await readPasswordConfirm(c)
        if (!confirmed.ok) return confirmed.response
        const context = passkeyContextFor(c, options)
        if (isPasskeyContextError(context)) return c.json(context, 400)
        const account = accounts.getAccount()
        const registrationOptions = await generateRegistrationOptions({
            rpName: RP_NAME,
            rpID: context.rpId,
            userID: ADMIN_USER_HANDLE,
            userName: account?.username ?? 'admin',
            userDisplayName: `HAPI ${account?.username ?? 'admin'}`,
            attestationType: 'none',
            excludeCredentials: mfa.listPasskeys(context.rpId).map((passkey) => ({
                id: passkey.id,
                transports: passkey.transports
            })),
            authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
        })
        options.challenges.remember(registrationOptions.challenge, 'register', context)
        return c.json(registrationOptions)
    })

    app.post('/auth/passkeys/register/verify', async (c) => {
        const parsed = PasskeyRegisterVerifyRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const response = parsed.data.response as unknown as RegistrationResponseJSON
        const challenge = challengeOfResponse(response)
        const context = challenge ? options.challenges.take(challenge, 'register') : null
        if (!challenge || !context) {
            return c.json({ error: 'The passkey request expired. Try again.', code: 'passkey_challenge_expired' }, 400)
        }
        let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
        try {
            verification = await verifyRegistrationResponse({
                response,
                expectedChallenge: challenge,
                expectedOrigin: context.origins,
                expectedRPID: context.rpId,
                requireUserVerification: true
            })
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : 'Passkey verification failed', code: 'passkey_invalid' }, 400)
        }
        if (!verification.verified) {
            return c.json({ error: 'Passkey verification failed', code: 'passkey_invalid' }, 400)
        }
        const credential = verification.registrationInfo.credential
        if (mfa.getPasskey(credential.id)) {
            return c.json({ error: 'This passkey is already registered.', code: 'passkey_exists' }, 409)
        }
        const now = Date.now()
        const name = parsed.data.name?.trim() || null
        mfa.addPasskey({
            id: credential.id,
            rpId: context.rpId,
            publicKey: new Uint8Array(credential.publicKey),
            counter: credential.counter,
            transports: credential.transports ?? [],
            name,
            createdAt: now
        })
        return c.json({ passkey: passkeySummary({ id: credential.id, name, rpId: context.rpId, createdAt: now, lastUsedAt: null }) })
    })

    app.delete('/auth/passkeys/:id', (c) => {
        if (!mfa.removePasskey(c.req.param('id'))) {
            return c.json({ error: 'Passkey not found' }, 404)
        }
        return c.json({ ok: true })
    })

    return app
}

/** Public passkey sign-in (no JWT yet). */
export function createPasskeyLoginRoutes(options: SecondFactorOptions): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const accounts = options.store.adminAccount
    const mfa = options.store.adminMfa

    app.post('/auth/passkey/login/options', async (c) => {
        const address = clientAddress(c, options.trustProxy ?? false, options.clientIpHeader)
        const decision = options.limiter.check(address)
        if (!decision.allowed) return rateLimited(c, decision.retryAfterMs)
        if (!accounts.hasAccount()) return c.json({ error: SETUP_REQUIRED_MESSAGE, code: SETUP_REQUIRED_CODE }, 503)
        const context = passkeyContextFor(c, options)
        if (isPasskeyContextError(context)) return c.json(context, 400)
        // Discoverable credentials: the authenticator offers this domain's passkeys itself.
        const loginOptions = await generateAuthenticationOptions({ rpID: context.rpId, userVerification: 'required' })
        options.challenges.remember(loginOptions.challenge, 'login', context)
        return c.json(loginOptions)
    })

    app.post('/auth/passkey/login/verify', async (c) => {
        const address = clientAddress(c, options.trustProxy ?? false, options.clientIpHeader)
        for (const [key, limiter] of [[address, options.limiter], [GLOBAL_LIMITER_KEY, options.globalLimiter]] as const) {
            const decision = limiter.check(key)
            if (!decision.allowed) return rateLimited(c, decision.retryAfterMs)
        }
        options.limiter.recordAttempt(address)
        options.globalLimiter.recordAttempt(GLOBAL_LIMITER_KEY)
        const fail = (error: string, code: string) => {
            options.limiter.recordFailure(address)
            options.globalLimiter.recordFailure(GLOBAL_LIMITER_KEY)
            return c.json({ error, code }, 401)
        }

        const parsed = PasskeyLoginVerifyRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        if (!accounts.hasAccount()) return c.json({ error: SETUP_REQUIRED_MESSAGE, code: SETUP_REQUIRED_CODE }, 503)

        const response = parsed.data.response as unknown as AuthenticationResponseJSON
        const challenge = challengeOfResponse(response)
        const context = challenge ? options.challenges.take(challenge, 'login') : null
        if (!challenge || !context) {
            return c.json({ error: 'The passkey request expired. Try again.', code: 'passkey_challenge_expired' }, 400)
        }
        const passkey = mfa.getPasskey(response.id)
        if (!passkey || passkey.rpId !== context.rpId) {
            return fail('This passkey is not registered on this hub.', 'passkey_unknown')
        }
        let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
        try {
            verification = await verifyAuthenticationResponse({
                response,
                expectedChallenge: challenge,
                expectedOrigin: context.origins,
                expectedRPID: context.rpId,
                credential: {
                    id: passkey.id,
                    publicKey: passkey.publicKey,
                    counter: passkey.counter,
                    transports: passkey.transports as AuthenticatorTransport[]
                },
                requireUserVerification: true
            })
        } catch {
            return fail('Passkey sign-in failed.', 'passkey_invalid')
        }
        if (!verification.verified) {
            return fail('Passkey sign-in failed.', 'passkey_invalid')
        }
        const now = Date.now()
        mfa.recordPasskeyUse(passkey.id, verification.authenticationInfo.newCounter, now)
        options.limiter.recordSuccess(address)
        options.globalLimiter.recordSuccess(GLOBAL_LIMITER_KEY)

        const issued = issueRefreshToken(accounts, parsed.data.client ?? null, now)
        const token = await signWebJwt(options.jwtSecret, ADMIN_USER_ID, DEFAULT_NAMESPACE, issued.id)
        return c.json({ token, refreshToken: issued.token, user: { id: ADMIN_USER_ID, firstName: 'Admin' } })
    })

    return app
}
