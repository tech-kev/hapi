import { expect, it, spyOn } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '.'

it('adds preferences_json to fcm_devices when upgrading a v37 database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hapi-push-prefs-v38-migration-'))
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
        const path = join(dir, 'hub.db')
        const seed = new Store(path)
        const pushKey = Buffer.alloc(32, 7).toString('base64')
        seed.fcm.upsertDevice('default', {
            token: 'apns-existing',
            platform: 'ios' as never,
            deviceId: 'iphone-existing',
            pushKey
        })
        seed.close()
        expect(log).not.toHaveBeenCalled()

        const legacy = new Database(path)
        legacy.exec('ALTER TABLE fcm_devices DROP COLUMN preferences_json; PRAGMA user_version = 37;')
        legacy.close()

        const migrated = new Store(path)
        try {
            expect(log.mock.calls).toEqual([
                ['[Store] Migrating database schema from v37 to v41...'],
                ['[Store] Database schema migration complete (v37 to v41).']
            ])
            const internalDb = (migrated as unknown as { db: Database }).db
            expect((internalDb.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(41)

            const devices = migrated.fcm.getDevicesByNamespace('default', ['ios' as never])
            expect(devices).toHaveLength(1)
            expect(devices[0]).toMatchObject({
                token: 'apns-existing',
                deviceId: 'iphone-existing',
                pushKey,
                preferences: null
            })

            migrated.fcm.upsertDevice('default', {
                token: 'apns-existing',
                platform: 'ios' as never,
                deviceId: 'iphone-existing',
                pushKey,
                preferences: { ready: false, modelError: true }
            })
            expect(migrated.fcm.getDevicesByNamespace('default', ['ios' as never])[0].preferences).toEqual({
                ready: false,
                permissionRequest: true,
                inputRequest: true,
                modelError: true
            })
        } finally {
            migrated.close()
        }
    } finally {
        log.mockRestore()
        Bun.gc(true)
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
})

function planUsesUninvokedLocalIndex(db: Database): boolean {
    const plan = db.prepare(`
        EXPLAIN QUERY PLAN
        SELECT * FROM messages
        WHERE session_id = ? AND invoked_at IS NULL AND local_id IS NOT NULL
        ORDER BY seq ASC
    `).all('s') as Array<{ detail: string }>
    return plan.some((row) => row.detail.includes('idx_messages_uninvoked_local'))
}

function userVersion(db: Database): number {
    return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
}

// Upstream #2342: the partial index is unversioned, so it must appear on a
// fresh database, after an upgrade, and on a database already at the current
// schema version that never had it. `null` stands for the current version.
it.each([
    ['v26', 26],
    ['v37', 37],
    ['v38', 38],
    ['v40', 40],
    ['current-version', null],
] as const)('indexes the uninvoked-local-message lookup on a fresh database and on reopening a %s database without it', (_label, version) => {
    const dir = mkdtempSync(join(tmpdir(), 'hapi-uninvoked-local-index-'))
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
        const path = join(dir, 'hub.db')
        const fresh = new Store(path)
        let schemaVersion: number
        try {
            const db = (fresh as unknown as { db: Database }).db
            schemaVersion = userVersion(db)
            expect(planUsesUninvokedLocalIndex(db)).toBe(true)
        } finally {
            fresh.close()
        }

        const legacy = new Database(path)
        legacy.exec(`DROP INDEX idx_messages_uninvoked_local; PRAGMA user_version = ${version ?? schemaVersion};`)
        legacy.close()

        const reopened = new Store(path)
        try {
            const db = (reopened as unknown as { db: Database }).db
            expect(userVersion(db)).toBe(schemaVersion)
            expect(planUsesUninvokedLocalIndex(db)).toBe(true)
        } finally {
            reopened.close()
        }
    } finally {
        log.mockRestore()
        Bun.gc(true)
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
})
