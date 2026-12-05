import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { AdminAccountStore } from '../store/adminAccountStore'
import { constantTimeEquals } from '../utils/crypto'

/** Minimum admin password length (stage 5 requirement). */
export const MIN_PASSWORD_LENGTH = 12
/** Sliding lifetime of a web/app refresh token. */
export const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000
/** Hard limit since issue: after this a client must sign in again, however active it is. */
export const REFRESH_TOKEN_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000
/** The only namespace web and app logins use. */
export const DEFAULT_NAMESPACE = 'default'
/** Owner id carried in every web JWT (single admin account). */
export const ADMIN_USER_ID = 1

export const SETUP_REQUIRED_CODE = 'setup_required' as const
export const SETUP_REQUIRED_MESSAGE =
    'No admin account is set up on this hub. Run `hapi setup` on the hub host (with the hub\'s HAPI_HOME), then sign in.'

const USERNAME_PATTERN = /^[A-Za-z0-9._@-]{1,64}$/

export function validateUsername(username: string): string | null {
    if (!USERNAME_PATTERN.test(username)) {
        return 'Username must be 1-64 characters: letters, digits, dot, underscore, @ or dash.'
    }
    return null
}

export function validatePassword(password: string): string | null {
    if (password.length < MIN_PASSWORD_LENGTH) {
        return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
    }
    if (password.length > 1024) {
        return 'Password is too long.'
    }
    return null
}

export async function hashPassword(password: string): Promise<string> {
    return await Bun.password.hash(password, { algorithm: 'argon2id' })
}

// Verified against when the username does not match, so a wrong username
// costs as much time as a wrong password.
let dummyHash: Promise<string> | null = null
function getDummyHash(): Promise<string> {
    dummyHash ??= Bun.password.hash(randomBytes(24).toString('base64'), { algorithm: 'argon2id' })
    return dummyHash
}

export type CredentialCheck = 'ok' | 'invalid' | typeof SETUP_REQUIRED_CODE

export async function checkCredentials(
    store: AdminAccountStore,
    username: string,
    password: string
): Promise<CredentialCheck> {
    const account = store.getAccount()
    if (!account) {
        return SETUP_REQUIRED_CODE
    }
    const usernameMatches = constantTimeEquals(username, account.username)
    const hash = usernameMatches ? account.passwordHash : await getDummyHash()
    let passwordMatches = false
    try {
        passwordMatches = await Bun.password.verify(password, hash)
    } catch {
        passwordMatches = false
    }
    return usernameMatches && passwordMatches ? 'ok' : 'invalid'
}

export function hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex')
}

/** A new refresh token plus the id of its row; web JWTs carry the id as `sid`. */
export type IssuedRefreshToken = { token: string; id: string }

export function issueRefreshToken(store: AdminAccountStore, client: string | null, now = Date.now()): IssuedRefreshToken {
    const token = randomBytes(32).toString('base64url')
    const id = randomUUID()
    store.createRefreshToken({
        id,
        tokenHash: hashRefreshToken(token),
        client: client ? client.slice(0, 120) : null,
        now,
        expiresAt: now + REFRESH_TOKEN_TTL_MS
    })
    return { token, id }
}

/** Returns the token's id when it is valid (and extends its lifetime), otherwise null. */
export function redeemRefreshToken(store: AdminAccountStore, token: string, now = Date.now()): string | null {
    if (!token || token.length > 200) return null
    if (!store.hasAccount()) return null
    return store.useRefreshToken(hashRefreshToken(token), now, now + REFRESH_TOKEN_TTL_MS, REFRESH_TOKEN_MAX_AGE_MS)?.id ?? null
}

type LimiterEntry = {
    windowStart: number
    attempts: number
    failures: number
    lockedUntil: number
}

export type LimiterDecision = { allowed: true } | { allowed: false; retryAfterMs: number }

/**
 * Login throttling. Per key (client IP) at most `maxAttempts` login attempts
 * per window, and after `freeFailures` consecutive failures a lockout that
 * doubles with every further failure (capped). A success resets the
 * failure streak. A global key applies the same rules with looser limits,
 * so many addresses together cannot brute-force the single account quickly.
 */
export class LoginRateLimiter {
    private readonly entries = new Map<string, LimiterEntry>()

    constructor(private readonly options: {
        windowMs: number
        maxAttempts: number
        freeFailures: number
        baseLockMs: number
        maxLockMs: number
    } = {
        windowMs: 15 * 60 * 1000,
        maxAttempts: 30,
        freeFailures: 3,
        baseLockMs: 2000,
        maxLockMs: 15 * 60 * 1000
    }) {}

    check(key: string, now = Date.now()): LimiterDecision {
        const entry = this.entries.get(key)
        if (!entry) return { allowed: true }
        if (entry.lockedUntil > now) {
            return { allowed: false, retryAfterMs: entry.lockedUntil - now }
        }
        if (now - entry.windowStart < this.options.windowMs && entry.attempts >= this.options.maxAttempts) {
            return { allowed: false, retryAfterMs: entry.windowStart + this.options.windowMs - now }
        }
        return { allowed: true }
    }

    recordAttempt(key: string, now = Date.now()): void {
        const entry = this.getEntry(key, now)
        entry.attempts += 1
    }

    recordFailure(key: string, now = Date.now()): void {
        const entry = this.getEntry(key, now)
        entry.failures += 1
        const over = entry.failures - this.options.freeFailures
        if (over > 0) {
            const lockMs = Math.min(this.options.baseLockMs * 2 ** (over - 1), this.options.maxLockMs)
            entry.lockedUntil = now + lockMs
        }
    }

    recordSuccess(key: string): void {
        const entry = this.entries.get(key)
        if (!entry) return
        entry.failures = 0
        entry.lockedUntil = 0
    }

    private getEntry(key: string, now: number): LimiterEntry {
        let entry = this.entries.get(key)
        if (!entry) {
            entry = { windowStart: now, attempts: 0, failures: 0, lockedUntil: 0 }
            this.entries.set(key, entry)
        } else if (now - entry.windowStart >= this.options.windowMs) {
            entry.windowStart = now
            entry.attempts = 0
        }
        this.prune(now)
        return entry
    }

    private prune(now: number): void {
        if (this.entries.size < 1000) return
        for (const [key, entry] of this.entries) {
            if (entry.lockedUntil <= now && now - entry.windowStart >= this.options.windowMs) {
                this.entries.delete(key)
            }
        }
    }
}
