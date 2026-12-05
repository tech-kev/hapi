import { createHash, createHmac, randomBytes } from 'node:crypto'

/**
 * TOTP (RFC 6238, HMAC-SHA1, 30 s, 6 digits) as the second factor of the
 * admin password login, plus one-time recovery codes.
 */
export const TOTP_PERIOD_SECONDS = 30
export const TOTP_DIGITS = 6
/** Accepted clock drift in steps on either side of now. */
const TOTP_WINDOW = 1
export const RECOVERY_CODE_COUNT = 10

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Encode(bytes: Uint8Array): string {
    let bits = 0
    let value = 0
    let out = ''
    for (const byte of bytes) {
        value = (value << 8) | byte
        bits += 8
        while (bits >= 5) {
            out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
            bits -= 5
        }
    }
    if (bits > 0) {
        out += BASE32_ALPHABET[(value << (5 - bits)) & 31]
    }
    return out
}

export function base32Decode(input: string): Uint8Array {
    const clean = input.toUpperCase().replace(/[\s=-]/g, '')
    let bits = 0
    let value = 0
    const out: number[] = []
    for (const char of clean) {
        const index = BASE32_ALPHABET.indexOf(char)
        if (index === -1) throw new Error('Invalid base32')
        value = (value << 5) | index
        bits += 5
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 0xff)
            bits -= 8
        }
    }
    return new Uint8Array(out)
}

/** A fresh 160-bit secret, base32 as authenticator apps expect it. */
export function generateTotpSecret(): string {
    return base32Encode(randomBytes(20))
}

export function totpStep(nowMs: number): number {
    return Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS)
}

export function totpCodeAt(secret: string, step: number): string {
    const counter = Buffer.alloc(8)
    counter.writeBigUInt64BE(BigInt(step))
    const digest = createHmac('sha1', Buffer.from(base32Decode(secret))).update(counter).digest()
    const offset = digest[digest.length - 1] & 0x0f
    const binary = ((digest[offset] & 0x7f) << 24)
        | (digest[offset + 1] << 16)
        | (digest[offset + 2] << 8)
        | digest[offset + 3]
    return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0')
}

/**
 * Returns the matching step, or null. Steps at or before `lastUsedStep` are
 * refused, so a code (or an older one) cannot be replayed.
 */
export function verifyTotp(secret: string, code: string, nowMs: number, lastUsedStep: number | null): number | null {
    const normalized = code.replace(/\s/g, '')
    if (!/^\d{6}$/.test(normalized)) return null
    const current = totpStep(nowMs)
    let matched: number | null = null
    for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step++) {
        // Compare every candidate so timing does not reveal which one matched.
        if (totpCodeAt(secret, step) === normalized && matched === null) {
            matched = step
        }
    }
    if (matched === null) return null
    if (lastUsedStep !== null && matched <= lastUsedStep) return null
    return matched
}

export function otpauthUri(secret: string, accountName: string, issuer: string): string {
    const label = encodeURIComponent(`${issuer}:${accountName}`)
    const params = new URLSearchParams({
        secret,
        issuer,
        algorithm: 'SHA1',
        digits: String(TOTP_DIGITS),
        period: String(TOTP_PERIOD_SECONDS)
    })
    return `otpauth://totp/${label}?${params.toString()}`
}

/** Recovery codes look like `k7p2-x9qm`; compare case- and dash-insensitively. */
export function normalizeRecoveryCode(code: string): string {
    return code.toLowerCase().replace(/[\s-]/g, '')
}

export function looksLikeRecoveryCode(code: string): boolean {
    return /^[a-z2-7]{8}$/.test(normalizeRecoveryCode(code))
}

export function hashRecoveryCode(code: string): string {
    return createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex')
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
    const codes: string[] = []
    while (codes.length < count) {
        const raw = base32Encode(randomBytes(5)).toLowerCase().slice(0, 8)
        const code = `${raw.slice(0, 4)}-${raw.slice(4)}`
        if (!codes.includes(code)) codes.push(code)
    }
    return codes
}
