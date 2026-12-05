import type { Database } from 'bun:sqlite'

/**
 * Second factors of the admin account (fork, SOF-48): TOTP with one-time
 * recovery codes. Created by the v39→v40 migration and by createSchema.
 * Passkeys reuse the older `passkey_credentials` table (see below).
 */
export const ADMIN_MFA_TABLES_SQL = `
    CREATE TABLE IF NOT EXISTS admin_totp (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        secret TEXT,
        enabled_at INTEGER,
        last_used_step INTEGER,
        pending_secret TEXT,
        pending_created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS admin_recovery_codes (
        code_hash TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        used_at INTEGER
    );
`

/**
 * Rows of `passkey_credentials` written by this fork carry this marker in
 * `token_fingerprint`. Rows from the removed upstream passkey feature (bound
 * to the CLI token and the `auth.hapi.run` relying party) never match it.
 */
export const ADMIN_PASSKEY_MARKER = 'admin-account'
const ADMIN_PASSKEY_NAMESPACE = 'default'

export type TotpState = {
    secret: string | null
    enabledAt: number | null
    lastUsedStep: number | null
    pendingSecret: string | null
    pendingCreatedAt: number | null
}

type TotpRow = {
    secret: string | null
    enabled_at: number | null
    last_used_step: number | null
    pending_secret: string | null
    pending_created_at: number | null
}

export type AdminPasskey = {
    id: string
    rpId: string
    publicKey: Uint8Array<ArrayBuffer>
    counter: number
    transports: string[]
    name: string | null
    createdAt: number
    lastUsedAt: number | null
}

type PasskeyRow = {
    id: string
    rp_id: string
    public_key: Uint8Array
    counter: number
    transports: string | null
    name: string | null
    created_at: number
    last_used_at: number | null
}

function parseTransports(raw: string | null): string[] {
    if (!raw) return []
    try {
        const parsed: unknown = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : []
    } catch {
        return []
    }
}

function toPasskey(row: PasskeyRow): AdminPasskey {
    return {
        id: row.id,
        rpId: row.rp_id,
        publicKey: new Uint8Array(row.public_key),
        counter: row.counter,
        transports: parseTransports(row.transports),
        name: row.name,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at
    }
}

export class AdminMfaStore {
    constructor(private readonly db: Database) {}

    getTotp(): TotpState {
        const row = this.db.prepare(
            'SELECT secret, enabled_at, last_used_step, pending_secret, pending_created_at FROM admin_totp WHERE id = 1'
        ).get() as TotpRow | null
        return {
            secret: row?.secret ?? null,
            enabledAt: row?.enabled_at ?? null,
            lastUsedStep: row?.last_used_step ?? null,
            pendingSecret: row?.pending_secret ?? null,
            pendingCreatedAt: row?.pending_created_at ?? null
        }
    }

    isTotpEnabled(): boolean {
        return this.getTotp().secret !== null
    }

    private ensureTotpRow(): void {
        this.db.prepare('INSERT OR IGNORE INTO admin_totp (id) VALUES (1)').run()
    }

    setPendingTotp(secret: string, now: number): void {
        this.ensureTotpRow()
        this.db.prepare('UPDATE admin_totp SET pending_secret = ?, pending_created_at = ? WHERE id = 1').run(secret, now)
    }

    /** Activates TOTP with `secret` and replaces the recovery codes, atomically. */
    enableTotp(secret: string, step: number, recoveryCodeHashes: string[], now: number): void {
        const tx = this.db.transaction(() => {
            this.ensureTotpRow()
            this.db.prepare(`
                UPDATE admin_totp SET secret = ?, enabled_at = ?, last_used_step = ?,
                    pending_secret = NULL, pending_created_at = NULL
                WHERE id = 1
            `).run(secret, now, step)
            this.replaceRecoveryCodesInTx(recoveryCodeHashes, now)
        })
        tx()
    }

    /** Turns TOTP off and drops every recovery code. */
    disableTotp(): void {
        const tx = this.db.transaction(() => {
            this.db.prepare('DELETE FROM admin_totp').run()
            this.db.prepare('DELETE FROM admin_recovery_codes').run()
        })
        tx()
    }

    /**
     * Records a used step. Only moves forward, and only one caller can claim a
     * given step, so two concurrent logins cannot both use the same code.
     */
    claimTotpStep(step: number): boolean {
        const result = this.db.prepare(`
            UPDATE admin_totp SET last_used_step = ?
            WHERE id = 1 AND secret IS NOT NULL AND (last_used_step IS NULL OR last_used_step < ?)
        `).run(step, step)
        return result.changes > 0
    }

    replaceRecoveryCodes(hashes: string[], now: number): void {
        const tx = this.db.transaction(() => this.replaceRecoveryCodesInTx(hashes, now))
        tx()
    }

    private replaceRecoveryCodesInTx(hashes: string[], now: number): void {
        this.db.prepare('DELETE FROM admin_recovery_codes').run()
        const insert = this.db.prepare('INSERT INTO admin_recovery_codes (code_hash, created_at, used_at) VALUES (?, ?, NULL)')
        for (const hash of hashes) insert.run(hash, now)
    }

    /** Marks an unused recovery code as used; false when unknown or already used. */
    useRecoveryCode(hash: string, now: number): boolean {
        const result = this.db.prepare(
            'UPDATE admin_recovery_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL'
        ).run(now, hash)
        return result.changes > 0
    }

    countUnusedRecoveryCodes(): number {
        const row = this.db.prepare('SELECT COUNT(*) AS n FROM admin_recovery_codes WHERE used_at IS NULL').get() as { n: number }
        return row.n
    }

    addPasskey(input: Omit<AdminPasskey, 'lastUsedAt'>): void {
        this.db.prepare(`
            INSERT INTO passkey_credentials (
                id, namespace, rp_id, public_key, counter, transports,
                token_fingerprint, name, created_at, last_used_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        `).run(
            input.id,
            ADMIN_PASSKEY_NAMESPACE,
            input.rpId,
            input.publicKey,
            input.counter,
            JSON.stringify(input.transports),
            ADMIN_PASSKEY_MARKER,
            input.name,
            input.createdAt
        )
    }

    getPasskey(id: string): AdminPasskey | null {
        const row = this.db.prepare(
            'SELECT * FROM passkey_credentials WHERE id = ? AND token_fingerprint = ?'
        ).get(id, ADMIN_PASSKEY_MARKER) as PasskeyRow | null
        return row ? toPasskey(row) : null
    }

    listPasskeys(rpId?: string): AdminPasskey[] {
        const rows = (rpId === undefined
            ? this.db.prepare('SELECT * FROM passkey_credentials WHERE token_fingerprint = ? ORDER BY created_at ASC').all(ADMIN_PASSKEY_MARKER)
            : this.db.prepare('SELECT * FROM passkey_credentials WHERE token_fingerprint = ? AND rp_id = ? ORDER BY created_at ASC').all(ADMIN_PASSKEY_MARKER, rpId)
        ) as PasskeyRow[]
        return rows.map(toPasskey)
    }

    recordPasskeyUse(id: string, counter: number, now: number): void {
        this.db.prepare('UPDATE passkey_credentials SET counter = ?, last_used_at = ? WHERE id = ? AND token_fingerprint = ?')
            .run(counter, now, id, ADMIN_PASSKEY_MARKER)
    }

    removePasskey(id: string): boolean {
        return this.db.prepare('DELETE FROM passkey_credentials WHERE id = ? AND token_fingerprint = ?')
            .run(id, ADMIN_PASSKEY_MARKER).changes > 0
    }

    removeAllPasskeys(): number {
        return this.db.prepare('DELETE FROM passkey_credentials WHERE token_fingerprint = ?').run(ADMIN_PASSKEY_MARKER).changes
    }
}
