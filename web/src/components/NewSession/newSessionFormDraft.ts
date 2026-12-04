import {
    getPermissionModesForFlavor,
    type PermissionMode
} from '@hapi/protocol'
import type { LaunchEffort, SessionType } from './types'

const DRAFT_STORAGE_KEY = 'hapi:new-session-form-draft'

export type NewSessionFormDraft = {
    model: string
    machineId: string | null
    effort: LaunchEffort
    permissionMode: PermissionMode
    sessionType: SessionType
    worktreeName: string
}

export function saveNewSessionFormDraft(draft: NewSessionFormDraft): void {
    try {
        sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft))
    } catch {
        // sessionStorage may be unavailable (private mode, quota)
    }
}

export function loadNewSessionFormDraft(): NewSessionFormDraft | null {
    try {
        const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY)
        if (!raw) {
            return null
        }
        const parsed = JSON.parse(raw) as Partial<NewSessionFormDraft> & { agent?: unknown }
        if (typeof parsed.model !== 'string') {
            return null
        }
        // A draft written for another agent by a multi-agent build must not
        // carry that agent's model or effort into a Claude launch.
        const foreignAgent = typeof parsed.agent === 'string' && parsed.agent !== 'claude'
        const permissionMode = parsed.permissionMode
        return {
            model: foreignAgent ? 'auto' : parsed.model,
            machineId: typeof parsed.machineId === 'string' ? parsed.machineId : null,
            effort: !foreignAgent && typeof parsed.effort === 'string' ? parsed.effort : 'auto',
            permissionMode: permissionMode && getPermissionModesForFlavor('claude').includes(permissionMode)
                ? permissionMode
                : 'default',
            sessionType: parsed.sessionType === 'worktree' ? 'worktree' : 'simple',
            worktreeName: typeof parsed.worktreeName === 'string' ? parsed.worktreeName : ''
        }
    } catch {
        return null
    }
}

export function clearNewSessionFormDraft(): void {
    try {
        sessionStorage.removeItem(DRAFT_STORAGE_KEY)
    } catch {
        // ignore
    }
}

/** Restore draft after Browse → /sessions/new?directory=… remount. */
export function shouldRestoreNewSessionFormDraft(args: {
    initialDirectory?: string
    initialMachineId?: string
}): boolean {
    return Boolean(args.initialDirectory?.trim())
}

export function newSessionDraftMatchesMachine(
    draft: NewSessionFormDraft,
    machineId: string | null | undefined
): boolean {
    if (!draft.machineId || !machineId) {
        return true
    }
    return draft.machineId === machineId
}
