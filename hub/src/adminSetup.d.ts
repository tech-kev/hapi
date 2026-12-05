export type AdminAccountStatus = {
    dataDir: string
    dbPath: string
    username: string | null
    totpEnabled: boolean
    passkeyCount: number
}

export function resolveHubPaths(env?: NodeJS.ProcessEnv): { dataDir: string; dbPath: string }

export function readAdminAccountStatus(env?: NodeJS.ProcessEnv): AdminAccountStatus

export function writeAdminAccount(
    input: { username: string; password: string },
    env?: NodeJS.ProcessEnv
): Promise<AdminAccountStatus & { replaced: boolean }>

export function resetSecondFactors(
    input: { totp: boolean; passkeys: boolean },
    env?: NodeJS.ProcessEnv
): { dbPath: string; totpDisabled: boolean; passkeysRemoved: number }
