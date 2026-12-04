import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store'
import { hashPassword, validatePassword, validateUsername } from './auth/adminAuth'

/** HAPI_HOME / DB_PATH resolution, identical to the hub configuration. */
export function resolveHubPaths(env: NodeJS.ProcessEnv = process.env): { dataDir: string; dbPath: string } {
    const dataDir = env.HAPI_HOME
        ? env.HAPI_HOME.replace(/^~/, homedir())
        : join(homedir(), '.hapi')
    const dbPath = env.DB_PATH
        ? env.DB_PATH.replace(/^~/, homedir())
        : join(dataDir, 'hapi.db')
    return { dataDir, dbPath }
}

export type AdminAccountStatus = { dataDir: string; dbPath: string; username: string | null }

function openStore(env: NodeJS.ProcessEnv): { store: Store; dataDir: string; dbPath: string } {
    const { dataDir, dbPath } = resolveHubPaths(env)
    if (!existsSync(dataDir)) {
        mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    }
    return { store: new Store(dbPath), dataDir, dbPath }
}

export function readAdminAccountStatus(env: NodeJS.ProcessEnv = process.env): AdminAccountStatus {
    const { store, dataDir, dbPath } = openStore(env)
    try {
        return { dataDir, dbPath, username: store.adminAccount.getAccount()?.username ?? null }
    } finally {
        store.close()
    }
}

/**
 * Create or replace the admin account in the hub database. Works whether or
 * not the hub is running (SQLite WAL). Replacing the password revokes every
 * web/app refresh token.
 */
export async function writeAdminAccount(
    input: { username: string; password: string },
    env: NodeJS.ProcessEnv = process.env
): Promise<AdminAccountStatus & { replaced: boolean }> {
    const usernameError = validateUsername(input.username)
    if (usernameError) throw new Error(usernameError)
    const passwordError = validatePassword(input.password)
    if (passwordError) throw new Error(passwordError)
    const passwordHash = await hashPassword(input.password)
    const { store, dataDir, dbPath } = openStore(env)
    try {
        const replaced = store.adminAccount.hasAccount()
        store.adminAccount.setAccount(input.username, passwordHash)
        return { dataDir, dbPath, username: input.username, replaced }
    } finally {
        store.close()
    }
}
