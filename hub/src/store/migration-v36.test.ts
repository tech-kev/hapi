import { expect, it, spyOn } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '.'

it('adds passkey_credentials when upgrading a v35 database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hapi-passkey-v36-migration-'))
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
        const path = join(dir, 'hub.db')
        new Store(path).close()
        expect(log).not.toHaveBeenCalled()
        const legacy = new Database(path)
        legacy.exec('DROP TABLE passkey_credentials; PRAGMA user_version = 35;')
        legacy.close()
        const migrated = new Store(path)
        try {
            expect(log.mock.calls).toEqual([
                ['[Store] Migrating database schema from v35 to v41...'],
                ['[Store] Database schema migration complete (v35 to v41).']
            ])
            const internalDb = (migrated as unknown as { db: Database }).db
            expect((internalDb.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(41)
            // Passkeys are gone from the fork, but the migration still creates the table.
            const table = internalDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'passkey_credentials'").get()
            expect(table).toEqual({ name: 'passkey_credentials' })
        } finally { migrated.close() }
        log.mockClear()
        new Store(path).close()
        expect(log).not.toHaveBeenCalled()
    } finally {
        log.mockRestore()
        Bun.gc(true)
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
})
