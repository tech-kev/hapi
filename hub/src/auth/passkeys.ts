import { isIP } from 'node:net'

/**
 * Passkeys (WebAuthn) for the admin account (fork, SOF-48). The hub is its
 * own relying party: the RP ID is the host name the client reached the hub
 * under (the browser's `Origin`, or `Host` for the Android app). WebAuthn
 * needs a domain over HTTPS (or `localhost`), so a hub opened by LAN IP over
 * plain HTTP cannot use passkeys.
 */

/** Signing certificate of the fork's Android builds (release and dev flavour). */
export const DEFAULT_ANDROID_CERT_SHA256 = ['8E:B3:95:84:47:FC:90:F8:C3:AC:EE:A0:C5:28:EE:4D:42:D2:C8:03:28:72:60:F7:AF:C0:52:4A:DE:FC:61:34']
export const DEFAULT_ANDROID_PACKAGES = ['de.techkev.hapi', 'de.techkev.hapi.dev']

export type AndroidAppIdentity = { packages: string[]; certSha256: string[] }

function normalizeFingerprint(raw: string): string | null {
    const hex = raw.replace(/[:\s]/g, '').toUpperCase()
    if (!/^[0-9A-F]{64}$/.test(hex)) return null
    return hex.match(/.{2}/g)!.join(':')
}

/**
 * Android identity for Digital Asset Links and the `android:apk-key-hash:`
 * origins. `HAPI_ANDROID_CERT_SHA256` / `HAPI_ANDROID_PACKAGES` (comma
 * separated) override the fork's defaults, e.g. for a self-signed build.
 */
export function readAndroidAppIdentity(env: NodeJS.ProcessEnv = process.env): AndroidAppIdentity {
    const certs = env.HAPI_ANDROID_CERT_SHA256?.split(',').map((v) => normalizeFingerprint(v.trim())).filter((v): v is string => v !== null)
    const packages = env.HAPI_ANDROID_PACKAGES?.split(',').map((v) => v.trim()).filter(Boolean)
    return {
        packages: packages && packages.length > 0 ? packages : DEFAULT_ANDROID_PACKAGES,
        certSha256: certs && certs.length > 0 ? certs : DEFAULT_ANDROID_CERT_SHA256
    }
}

/** WebAuthn origins Credential Manager reports for apps signed with these certificates. */
export function androidOrigins(identity: AndroidAppIdentity): string[] {
    return identity.certSha256.map((fingerprint) => {
        const bytes = Buffer.from(fingerprint.replace(/:/g, ''), 'hex')
        return `android:apk-key-hash:${bytes.toString('base64url')}`
    })
}

/** `/.well-known/assetlinks.json`: lets the app use passkeys of this hub's domain. */
export function assetLinks(identity: AndroidAppIdentity): unknown[] {
    return identity.packages.map((packageName) => ({
        relation: ['delegate_permission/common.get_login_creds'],
        target: {
            namespace: 'android_app',
            package_name: packageName,
            sha256_cert_fingerprints: identity.certSha256
        }
    }))
}

export type PasskeyContext = {
    rpId: string
    /** Origins a ceremony from this client may report in its client data. */
    origins: string[]
}

export type PasskeyContextError = { error: string; code: 'passkey_unavailable' }

const UNAVAILABLE_MESSAGE = 'Passkeys need the hub to be opened under a domain name over HTTPS (or localhost).'

function isLocalhost(hostname: string): boolean {
    return hostname === 'localhost' || hostname.endsWith('.localhost')
}

function hostnameOf(host: string): string | null {
    try {
        return new URL(`http://${host}`).hostname
    } catch {
        return null
    }
}

/**
 * Relying party for a request. Browsers send `Origin`; it must be the hub's
 * own origin (same host as `Host`) or a configured CORS origin. The Android
 * app sends no `Origin`; then the `Host` name is the RP ID and only the app's
 * `android:apk-key-hash:` origins (plus the HTTPS origin) are accepted.
 */
export function resolvePasskeyContext(input: {
    origin: string | null | undefined
    host: string | null | undefined
    allowedOrigins: string[]
    android: AndroidAppIdentity
}): PasskeyContext | PasskeyContextError {
    const unavailable: PasskeyContextError = { error: UNAVAILABLE_MESSAGE, code: 'passkey_unavailable' }
    const appOrigins = androidOrigins(input.android)

    if (input.origin) {
        let url: URL
        try {
            url = new URL(input.origin)
        } catch {
            return unavailable
        }
        const host = input.host?.trim().toLowerCase() ?? ''
        const sameHost = url.host.toLowerCase() === host
        if (!sameHost && !input.allowedOrigins.includes(url.origin)) {
            return { error: 'Origin not allowed for passkeys.', code: 'passkey_unavailable' }
        }
        const hostname = url.hostname.toLowerCase()
        if (isIP(hostname.replace(/^\[|\]$/g, '')) !== 0) return unavailable
        if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost(hostname))) return unavailable
        return { rpId: hostname, origins: [url.origin, ...appOrigins] }
    }

    const hostname = input.host ? hostnameOf(input.host.trim())?.toLowerCase() : null
    if (!hostname || isIP(hostname.replace(/^\[|\]$/g, '')) !== 0) return unavailable
    return { rpId: hostname, origins: [`https://${hostname}`, ...appOrigins] }
}

export function isPasskeyContextError(value: PasskeyContext | PasskeyContextError): value is PasskeyContextError {
    return 'error' in value
}

type PendingChallenge = {
    kind: 'register' | 'login'
    context: PasskeyContext
    expiresAt: number
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000
const MAX_PENDING_CHALLENGES = 500

/** Single-use ceremony challenges, in memory (a hub restart just needs a retry). */
export class PasskeyChallenges {
    private readonly pending = new Map<string, PendingChallenge>()

    remember(challenge: string, kind: PendingChallenge['kind'], context: PasskeyContext, now = Date.now()): void {
        this.prune(now)
        if (this.pending.size >= MAX_PENDING_CHALLENGES) {
            const oldest = this.pending.keys().next().value
            if (oldest !== undefined) this.pending.delete(oldest)
        }
        this.pending.set(challenge, { kind, context, expiresAt: now + CHALLENGE_TTL_MS })
    }

    /** Removes and returns the challenge when it exists, matches `kind` and has not expired. */
    take(challenge: string, kind: PendingChallenge['kind'], now = Date.now()): PasskeyContext | null {
        const entry = this.pending.get(challenge)
        if (!entry) return null
        this.pending.delete(challenge)
        if (entry.kind !== kind || entry.expiresAt <= now) return null
        return entry.context
    }

    private prune(now: number): void {
        for (const [key, entry] of this.pending) {
            if (entry.expiresAt <= now) this.pending.delete(key)
        }
    }
}

/** The challenge a WebAuthn response answers (base64url, from its clientDataJSON). */
export function challengeOfResponse(response: { response?: { clientDataJSON?: unknown } }): string | null {
    const raw = response.response?.clientDataJSON
    if (typeof raw !== 'string' || raw.length > 4096) return null
    try {
        const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { challenge?: unknown }
        return typeof parsed.challenge === 'string' ? parsed.challenge : null
    } catch {
        return null
    }
}
