export type AdminAccountStatus = { dataDir: string; dbPath: string; username: string | null }

export function resolveHubPaths(env?: NodeJS.ProcessEnv): { dataDir: string; dbPath: string }

export function readAdminAccountStatus(env?: NodeJS.ProcessEnv): AdminAccountStatus

export function writeAdminAccount(
    input: { username: string; password: string },
    env?: NodeJS.ProcessEnv
): Promise<AdminAccountStatus & { replaced: boolean }>
