import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store'
import { readAdminAccountStatus, resetSecondFactors, writeAdminAccount } from './adminSetup'

describe('adminSetup', () => {
    it('resets TOTP and passkeys from the host and signs everyone out, keeping the password', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-admin-setup-'))
        const env = { HAPI_HOME: dir }
        try {
            await writeAdminAccount({ username: 'admin', password: 'correct-horse-battery' }, env)
            const store = new Store(join(dir, 'hapi.db'))
            store.adminMfa.enableTotp('JBSWY3DPEHPK3PXP', 1, ['h'], 1)
            store.adminMfa.addPasskey({ id: 'pk', rpId: 'hub.example', publicKey: new Uint8Array([1]), counter: 0, transports: [], name: null, createdAt: 1 })
            store.adminAccount.createRefreshToken({ id: 'r', tokenHash: 'h', client: null, now: 1, expiresAt: Date.now() + 60_000 })
            const hash = store.adminAccount.getAccount()?.passwordHash
            store.close()

            expect(readAdminAccountStatus(env)).toMatchObject({ username: 'admin', totpEnabled: true, passkeyCount: 1 })
            expect(resetSecondFactors({ totp: true, passkeys: false }, env)).toMatchObject({ totpDisabled: true, passkeysRemoved: 0 })
            expect(resetSecondFactors({ totp: false, passkeys: true }, env)).toMatchObject({ totpDisabled: false, passkeysRemoved: 1 })
            expect(readAdminAccountStatus(env)).toMatchObject({ totpEnabled: false, passkeyCount: 0 })

            const after = new Store(join(dir, 'hapi.db'))
            expect(after.adminAccount.countRefreshTokens()).toBe(0)
            expect(after.adminAccount.getAccount()?.passwordHash).toBe(hash)
            after.close()
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})
