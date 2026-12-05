import { describe, expect, it } from 'bun:test'
import {
    base32Decode,
    base32Encode,
    generateRecoveryCodes,
    generateTotpSecret,
    hashRecoveryCode,
    looksLikeRecoveryCode,
    otpauthUri,
    totpCodeAt,
    totpStep,
    verifyTotp
} from './totp'

// RFC 6238 appendix B, SHA-1 seed "12345678901234567890".
const RFC_SECRET = base32Encode(new TextEncoder().encode('12345678901234567890'))

describe('totp', () => {
    it('matches the RFC 6238 test vectors (last 6 digits)', () => {
        const vectors: Array<[number, string]> = [
            [59, '287082'],
            [1111111109, '081804'],
            [1111111111, '050471'],
            [1234567890, '005924'],
            [2000000000, '279037'],
            [20000000000, '353130']
        ]
        for (const [seconds, code] of vectors) {
            expect(totpCodeAt(RFC_SECRET, totpStep(seconds * 1000))).toBe(code)
        }
    })

    it('round-trips base32', () => {
        const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255, 9])
        expect(Array.from(base32Decode(base32Encode(bytes)))).toEqual(Array.from(bytes))
        expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/)
    })

    it('accepts one step of drift and refuses replays', () => {
        const secret = generateTotpSecret()
        const now = 1_700_000_000_000
        const step = totpStep(now)
        expect(verifyTotp(secret, totpCodeAt(secret, step), now, null)).toBe(step)
        expect(verifyTotp(secret, totpCodeAt(secret, step - 1), now, null)).toBe(step - 1)
        expect(verifyTotp(secret, totpCodeAt(secret, step + 1), now, null)).toBe(step + 1)
        expect(verifyTotp(secret, totpCodeAt(secret, step - 2), now, null)).toBeNull()
        expect(verifyTotp(secret, totpCodeAt(secret, step), now, step)).toBeNull()
        expect(verifyTotp(secret, totpCodeAt(secret, step - 1), now, step - 1)).toBeNull()
        expect(verifyTotp(secret, 'abcdef', now, null)).toBeNull()
        expect(verifyTotp(secret, `${totpCodeAt(secret, step).slice(0, 3)} ${totpCodeAt(secret, step).slice(3)}`, now, null)).toBe(step)
    })

    it('builds an otpauth URI authenticator apps understand', () => {
        const uri = otpauthUri('JBSWY3DPEHPK3PXP', 'admin', 'HAPI (hub.example)')
        expect(uri.startsWith('otpauth://totp/HAPI%20(hub.example)%3Aadmin?')).toBe(true)
        const params = new URL(uri).searchParams
        expect(params.get('secret')).toBe('JBSWY3DPEHPK3PXP')
        expect(params.get('issuer')).toBe('HAPI (hub.example)')
    })

    it('makes distinct recovery codes that hash independent of case and dash', () => {
        const codes = generateRecoveryCodes()
        expect(new Set(codes).size).toBe(10)
        for (const code of codes) {
            expect(code).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}$/)
            expect(looksLikeRecoveryCode(code)).toBe(true)
            expect(hashRecoveryCode(code.toUpperCase().replace('-', ''))).toBe(hashRecoveryCode(code))
        }
        expect(looksLikeRecoveryCode('123456')).toBe(false)
    })
})
