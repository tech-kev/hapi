// Passkeys were removed from this fork. The table definition stays because the
// schema (createSchema) and the v35→v36 migration still create it; existing
// rows are left untouched.
export const PASSKEY_CREDENTIALS_TABLE_SQL = `
    CREATE TABLE IF NOT EXISTS passkey_credentials (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        public_key BLOB NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT,
        token_fingerprint TEXT NOT NULL,
        name TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_passkey_credentials_namespace
        ON passkey_credentials(namespace, created_at);
`
