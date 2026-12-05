import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './index'

describe('migration v38 → v39 (admin account)', () => {
    it('adds the admin account and refresh token tables without touching existing rows', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-admin-v39-migration-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            // Build a current database, then roll it back to v38 without the new tables.
            new Store(dbPath).close()
            const db = new Database(dbPath)
            db.exec('DROP TABLE admin_account; DROP TABLE auth_refresh_tokens; PRAGMA user_version = 38;')
            db.exec("INSERT INTO session_redirects (old_id, new_id, namespace, created_at) VALUES ('a', 'b', 'default', 1)")
            db.close()

            const store = new Store(dbPath)
            try {
                expect(store.adminAccount.hasAccount()).toBe(false)
                store.adminAccount.setAccount('admin', 'hash')
                expect(store.adminAccount.getAccount()?.username).toBe('admin')
                const version = (store as unknown as { db: Database }).db.prepare('PRAGMA user_version').get() as { user_version: number }
                expect(version.user_version).toBe(40)
                const redirects = (store as unknown as { db: Database }).db.prepare('SELECT COUNT(*) AS n FROM session_redirects').get() as { n: number }
                expect(redirects.n).toBe(1)
            } finally {
                store.close()
            }
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})
