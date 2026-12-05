import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './index'

describe('migration v39 → v40 (TOTP and recovery codes)', () => {
    it('adds the second-factor tables and keeps the account and its sign-ins', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-admin-v40-migration-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            const first = new Store(dbPath)
            first.adminAccount.setAccount('admin', 'hash')
            first.adminAccount.createRefreshToken({ id: 'r1', tokenHash: 'h1', client: 'web', now: 1, expiresAt: Date.now() + 60_000 })
            first.close()
            const db = new Database(dbPath)
            db.exec('DROP TABLE admin_totp; DROP TABLE admin_recovery_codes; PRAGMA user_version = 39;')
            db.close()

            const store = new Store(dbPath)
            try {
                expect(store.adminAccount.getAccount()?.username).toBe('admin')
                expect(store.adminAccount.isRefreshTokenActive('r1', Date.now())).toBe(true)
                expect(store.adminMfa.isTotpEnabled()).toBe(false)
                store.adminMfa.enableTotp('SECRET', 5, ['a', 'b'], 1)
                expect(store.adminMfa.isTotpEnabled()).toBe(true)
                expect(store.adminMfa.countUnusedRecoveryCodes()).toBe(2)
                const version = (store as unknown as { db: Database }).db.prepare('PRAGMA user_version').get() as { user_version: number }
                expect(version.user_version).toBe(40)
            } finally {
                store.close()
            }
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})
