import type { Settings } from './settings'

/** null = muted until turned off; a number = muted until that epoch ms. */
export type MuteUntil = number | null

function isActive(until: MuteUntil | undefined, now: number): boolean {
    return until === null || (typeof until === 'number' && until > now)
}

/**
 * Whether notifications for a session are muted (SOF-39): the session itself
 * or a folder containing its working directory.
 */
export function isSessionMuted(
    settings: Settings,
    session: { id: string; path?: string | null },
    now: number = Date.now()
): boolean {
    if (isActive(settings.mutedSessions?.[session.id], now)) return true
    const path = session.path
    if (!path) return false
    for (const [folder, until] of Object.entries(settings.mutedFolders ?? {})) {
        const root = folder.length > 1 ? folder.replace(/\/+$/, '') : folder
        if ((path === root || path.startsWith(root === '/' ? '/' : `${root}/`)) && isActive(until, now)) {
            return true
        }
    }
    return false
}

/** Drops expired entries so the settings file does not grow forever. */
export function pruneExpiredMutes(entries: Record<string, MuteUntil> | undefined, now: number): Record<string, MuteUntil> {
    return Object.fromEntries(Object.entries(entries ?? {}).filter(([, until]) => isActive(until, now)))
}
