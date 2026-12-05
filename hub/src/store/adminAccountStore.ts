import type { Database } from 'bun:sqlite'

/**
 * Single admin account for web and app login (fork, stage 5) plus the
 * refresh tokens issued to logged-in clients. Created by the v38→v39
 * migration and by createSchema.
 */
export const ADMIN_AUTH_TABLES_SQL = `
    CREATE TABLE IF NOT EXISTS admin_account (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        client TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_expires
        ON auth_refresh_tokens(expires_at);
`

export type AdminAccount = {
    username: string
    passwordHash: string
    createdAt: number
    updatedAt: number
}

export type StoredRefreshToken = {
    id: string
    client: string | null
    createdAt: number
    lastUsedAt: number
    expiresAt: number
}

type AdminRow = {
    username: string
    password_hash: string
    created_at: number
    updated_at: number
}

type RefreshRow = {
    id: string
    client: string | null
    created_at: number
    last_used_at: number
    expires_at: number
}

export class AdminAccountStore {
    constructor(private readonly db: Database) {}

    getAccount(): AdminAccount | null {
        const row = this.db.prepare(
            'SELECT username, password_hash, created_at, updated_at FROM admin_account WHERE id = 1'
        ).get() as AdminRow | null
        if (!row) return null
        return {
            username: row.username,
            passwordHash: row.password_hash,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        }
    }

    hasAccount(): boolean {
        return this.getAccount() !== null
    }

    /**
     * Create or replace the admin account. Replacing it (new username or new
     * password) always revokes every refresh token.
     */
    setAccount(username: string, passwordHash: string, now = Date.now()): void {
        const tx = this.db.transaction(() => {
            this.db.prepare(`
                INSERT INTO admin_account (id, username, password_hash, created_at, updated_at)
                VALUES (1, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    username = excluded.username,
                    password_hash = excluded.password_hash,
                    updated_at = excluded.updated_at
            `).run(username, passwordHash, now, now)
            this.db.prepare('DELETE FROM auth_refresh_tokens').run()
        })
        tx()
    }

    createRefreshToken(input: { id: string; tokenHash: string; client: string | null; now: number; expiresAt: number }): void {
        this.db.prepare(`
            INSERT INTO auth_refresh_tokens (id, token_hash, client, created_at, last_used_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(input.id, input.tokenHash, input.client, input.now, input.now, input.expiresAt)
    }

    /**
     * Returns the token when it exists and has not expired; extends its
     * sliding expiry, but never past `createdAt + maxAgeMs`.
     */
    useRefreshToken(tokenHash: string, now: number, nextExpiresAt: number, maxAgeMs: number): StoredRefreshToken | null {
        const row = this.db.prepare(`
            SELECT id, client, created_at, last_used_at, expires_at
            FROM auth_refresh_tokens WHERE token_hash = ?
        `).get(tokenHash) as RefreshRow | null
        if (!row) return null
        const hardLimit = row.created_at + maxAgeMs
        if (row.expires_at <= now || hardLimit <= now) {
            this.db.prepare('DELETE FROM auth_refresh_tokens WHERE id = ?').run(row.id)
            return null
        }
        const expiresAt = Math.min(nextExpiresAt, hardLimit)
        this.db.prepare('UPDATE auth_refresh_tokens SET last_used_at = ?, expires_at = ? WHERE id = ?')
            .run(now, expiresAt, row.id)
        return {
            id: row.id,
            client: row.client,
            createdAt: row.created_at,
            lastUsedAt: now,
            expiresAt
        }
    }

    /** True while the refresh token with this id exists and has not expired (web JWTs are bound to it). */
    isRefreshTokenActive(id: string, now: number): boolean {
        const row = this.db.prepare('SELECT expires_at FROM auth_refresh_tokens WHERE id = ?')
            .get(id) as { expires_at: number } | null
        return row !== null && row.expires_at > now
    }

    /** Signed-in clients (unexpired refresh tokens), most recently used first. */
    listRefreshTokens(now: number): StoredRefreshToken[] {
        const rows = this.db.prepare(`
            SELECT id, client, created_at, last_used_at, expires_at
            FROM auth_refresh_tokens WHERE expires_at > ?
            ORDER BY last_used_at DESC
        `).all(now) as RefreshRow[]
        return rows.map((row) => ({
            id: row.id,
            client: row.client,
            createdAt: row.created_at,
            lastUsedAt: row.last_used_at,
            expiresAt: row.expires_at
        }))
    }

    revokeRefreshTokenById(id: string): boolean {
        return this.db.prepare('DELETE FROM auth_refresh_tokens WHERE id = ?').run(id).changes > 0
    }

    revokeRefreshToken(tokenHash: string): boolean {
        const result = this.db.prepare('DELETE FROM auth_refresh_tokens WHERE token_hash = ?').run(tokenHash)
        return result.changes > 0
    }

    revokeAllRefreshTokens(): number {
        return this.db.prepare('DELETE FROM auth_refresh_tokens').run().changes
    }

    pruneExpiredRefreshTokens(now = Date.now()): number {
        return this.db.prepare('DELETE FROM auth_refresh_tokens WHERE expires_at <= ?').run(now).changes
    }

    countRefreshTokens(): number {
        const row = this.db.prepare('SELECT COUNT(*) AS n FROM auth_refresh_tokens').get() as { n: number }
        return row.n
    }
}
