/**
 * Hub HTTP helpers for CLI commands that read the hub's `/cli` routes
 * (e.g. `hapi usage` activity) with CLI_API_TOKEN as bearer.
 */

import { configuration } from '@/configuration'
import { getAuthToken } from '@/api/auth'
import { buildHubRequestHeaders } from '@/api/hubExtraHeaders'

export type HubHttpErrorCode = 'bad_args' | 'auth_failed'

export class HubHttpError extends Error {
    readonly code: HubHttpErrorCode

    constructor(code: HubHttpErrorCode, message: string) {
        super(message)
        this.name = 'HubHttpError'
        this.code = code
    }
}

const AUTH_RECOVERY_HINT =
    'On a remote runner, set HAPI_API_URL to the runner hub, and set CLI_API_TOKEN ' +
    'or run `hapi auth login` to save the token.'

export function resolveApiUrl(apiUrl?: string): string {
    const raw = (apiUrl ?? configuration.apiUrl).trim().replace(/\/+$/, '')
    if (!raw) {
        throw new HubHttpError('bad_args', `HAPI API URL is empty. ${AUTH_RECOVERY_HINT}`)
    }
    return raw
}

export function resolveAccessToken(accessToken?: string): string {
    let token = ''
    try {
        token = (accessToken ?? getAuthToken()).trim()
    } catch {
        token = (accessToken ?? '').trim()
    }
    if (!token) {
        throw new HubHttpError(
            'bad_args',
            `CLI_API_TOKEN is required (run \`hapi auth login\`). ${AUTH_RECOVERY_HINT}`
        )
    }
    return token
}

export function authHeaders(accessToken: string): Record<string, string> {
    return buildHubRequestHeaders({
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
    })
}
