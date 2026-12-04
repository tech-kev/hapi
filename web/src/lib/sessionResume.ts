import { isRemovedFlavor } from '@hapi/protocol'
import type { Session } from '@/types/api'

/** Transport liveness alone cannot tell whether the agent process has stopped. */
export function inactiveSessionBannerKey(session: Pick<Session, 'active' | 'metadata'>, checking: boolean, resumable: boolean) {
    if (session.active) return null
    if (isRemovedFlavor(session.metadata?.flavor)) return 'session.inactive.flavorRemoved'
    if (checking) return 'session.inactive.checking'
    if (session.metadata?.lifecycleState === 'archived') {
        return resumable ? 'session.inactive.autoResume' : 'session.inactive.cannotResume'
    }
    return resumable ? 'session.inactive.disconnectedResume' : 'session.inactive.disconnected'
}

/** Claude thread id used by hub `resolveAgentResumeId`. Sessions of removed
 *  agents (Codex, Cursor, …) never resume, so their ids are not consulted. */
export function resolveAgentSessionIdFromMetadata(
    metadata: Session['metadata'] | null | undefined,
): string | undefined {
    if (!metadata || isRemovedFlavor(metadata.flavor)) {
        return undefined
    }
    return metadata.claudeSessionId ?? undefined
}

/** Read-only legacy session of an agent this fork no longer ships. */
export function isLegacyFlavorSession(session: { metadata?: { flavor?: string | null } | null }): boolean {
    return isRemovedFlavor(session.metadata?.flavor)
}

/**
 * Whether an inactive session can be activated via resume (or fresh spawn on first send).
 * Matches hub: Claude resumes with its native id, recovers from stored messages
 * when user messages exist, or spawns fresh when nothing was sent yet — so a
 * Claude session with a path is always resumable. Sessions of removed agents
 * are read-only and never resume.
 */
export function inactiveSessionCanResume(
    session: Session,
    _userMessageCount?: number,
): boolean {
    if (session.active) {
        return true
    }
    if (isLegacyFlavorSession(session)) {
        return false
    }
    return Boolean(session.metadata?.path)
}
