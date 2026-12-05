import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Store } from './index'

describe('AdminMfaStore', () => {
    it('claims each TOTP step once and only forward', () => {
        const store = new Store(':memory:')
        try {
            expect(store.adminMfa.claimTotpStep(10)).toBe(false)
            store.adminMfa.setPendingTotp('PENDING', 1)
            expect(store.adminMfa.getTotp().pendingSecret).toBe('PENDING')
            store.adminMfa.enableTotp('SECRET', 10, ['h1', 'h2'], 2)
            expect(store.adminMfa.getTotp()).toMatchObject({ secret: 'SECRET', lastUsedStep: 10, pendingSecret: null })
            expect(store.adminMfa.claimTotpStep(10)).toBe(false)
            expect(store.adminMfa.claimTotpStep(11)).toBe(true)
            expect(store.adminMfa.claimTotpStep(11)).toBe(false)
            expect(store.adminMfa.useRecoveryCode('h1', 3)).toBe(true)
            expect(store.adminMfa.useRecoveryCode('h1', 3)).toBe(false)
            expect(store.adminMfa.countUnusedRecoveryCodes()).toBe(1)
            store.adminMfa.disableTotp()
            expect(store.adminMfa.isTotpEnabled()).toBe(false)
            expect(store.adminMfa.countUnusedRecoveryCodes()).toBe(0)
        } finally {
            store.close()
        }
    })

    it('only sees its own passkeys, not rows of the removed upstream feature', () => {
        const store = new Store(':memory:')
        try {
            const db = (store as unknown as { db: Database }).db
            db.prepare(`INSERT INTO passkey_credentials (id, namespace, rp_id, public_key, counter, transports, token_fingerprint, name, created_at)
                VALUES ('legacy', 'default', 'auth.hapi.run', x'00', 0, '[]', 'hmac-of-cli-token', NULL, 1)`).run()
            store.adminMfa.addPasskey({ id: 'pk1', rpId: 'hub.example', publicKey: new Uint8Array([1, 2]), counter: 0, transports: ['internal'], name: 'Laptop', createdAt: 2 })
            expect(store.adminMfa.listPasskeys().map((p) => p.id)).toEqual(['pk1'])
            expect(store.adminMfa.listPasskeys('other.example')).toEqual([])
            expect(store.adminMfa.getPasskey('legacy')).toBeNull()
            expect(store.adminMfa.removePasskey('legacy')).toBe(false)
            store.adminMfa.recordPasskeyUse('pk1', 7, 9)
            expect(store.adminMfa.getPasskey('pk1')).toMatchObject({ counter: 7, lastUsedAt: 9, transports: ['internal'] })
            expect(store.adminMfa.removePasskey('pk1')).toBe(true)
        } finally {
            store.close()
        }
    })
})
