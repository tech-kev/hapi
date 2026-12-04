import {
    getPermissionModesForFlavor,
    type PermissionMode
} from '@hapi/protocol'
import {
    resolvePermissionModeForFlavor,
    type ResolvedPeerSpawnDefaults
} from '@hapi/protocol/peerSpawnDefaults'
import {
    CLAUDE_EFFORT_OPTIONS,
    type LaunchEffort
} from './types'

const LAUNCH_SETTINGS_STORAGE_PREFIX = 'hapi:newSession:launchSettings:v1'

/** Last-used launch knobs per machine. Model and permission mode are not
 * remembered: they always seed from hub peerSpawnDefaults (#2063). */
export type PreferredLaunchSettings = {
    effort: LaunchEffort
}

export type ResolvedLaunchSettings = PreferredLaunchSettings & {
    permissionMode: PermissionMode
}

/**
 * Map hub Settings → General peerSpawnDefaults into New Session form seeds
 * so UI create and agent spawn share one authoritative default.
 */
export function seedNewSessionFromPeerSpawnDefaults(
    defaults: ResolvedPeerSpawnDefaults
): {
    permissionMode: PermissionMode
    model: string | undefined
} {
    return {
        permissionMode: resolvePermissionModeForFlavor(defaults.permissionMode, 'claude'),
        model: defaults.models.claude?.trim() || undefined
    }
}

// The `:claude` suffix keeps launch settings saved by multi-agent builds.
function launchSettingsStorageKey(machineId: string): string {
    return `${LAUNCH_SETTINGS_STORAGE_PREFIX}:${encodeURIComponent(machineId)}:claude`
}

export function loadPreferredLaunchSettings(machineId: string): PreferredLaunchSettings | null {
    try {
        const raw = localStorage.getItem(launchSettingsStorageKey(machineId))
        if (!raw) {
            return null
        }
        const parsed = JSON.parse(raw) as Partial<PreferredLaunchSettings>
        if (!parsed || typeof parsed !== 'object') {
            return null
        }
        return {
            effort: typeof parsed.effort === 'string' ? parsed.effort : 'auto'
        }
    } catch {
        return null
    }
}

export function savePreferredLaunchSettings(
    machineId: string,
    settings: PreferredLaunchSettings
): void {
    try {
        localStorage.setItem(
            launchSettingsStorageKey(machineId),
            JSON.stringify(settings)
        )
    } catch {
        // Ignore storage errors
    }
}

export function resolvePreferredLaunchSettings(
    preferred: PreferredLaunchSettings | null,
    hubPermissionMode?: PermissionMode
): ResolvedLaunchSettings {
    const preferredEffort = preferred?.effort ?? 'auto'
    const effort = CLAUDE_EFFORT_OPTIONS.some((option) => option.value === preferredEffort)
        ? preferredEffort
        : 'auto'
    const fallbackPermissionMode = resolvePermissionModeForFlavor('default', 'claude')
    const hubMode = hubPermissionMode
        ? resolvePermissionModeForFlavor(hubPermissionMode, 'claude')
        : undefined
    const permissionMode = hubMode && getPermissionModesForFlavor('claude').includes(hubMode)
        ? hubMode
        : fallbackPermissionMode

    return { effort, permissionMode }
}
