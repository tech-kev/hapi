import { getFlavorLabel, isRemovedFlavor } from '@hapi/protocol'

/**
 * Legacy read-only gate. Sessions created with an agent this fork no longer
 * ships (Codex, Cursor, OpenCode, ...) stay listed and readable, but every
 * path that would start, resume, fork, rewind or branch them refuses with
 * this code (HTTP 409).
 */
export const FLAVOR_REMOVED_CODE = 'flavor_removed' as const

export type FlavorRemovedCode = typeof FLAVOR_REMOVED_CODE

type FlavorCarrier = { metadata?: { flavor?: string | null } | null } | null | undefined

export function removedFlavorMessage(flavor: string | null | undefined): string {
    return `This session was created with ${getFlavorLabel(flavor)}, which this HAPI build no longer supports. It is read-only.`
}

/** The stored flavor when it belongs to a removed agent, otherwise null. */
export function getRemovedSessionFlavor(session: FlavorCarrier): string | null {
    const flavor = session?.metadata?.flavor
    return isRemovedFlavor(flavor) ? flavor ?? null : null
}

export class SessionFlavorRemovedError extends Error {
    readonly code = FLAVOR_REMOVED_CODE

    constructor(flavor: string | null | undefined) {
        super(removedFlavorMessage(flavor))
        this.name = 'SessionFlavorRemovedError'
    }
}

/** Throws SessionFlavorRemovedError for a legacy session of a removed agent. */
export function assertRunnableSession(session: FlavorCarrier): void {
    const removed = getRemovedSessionFlavor(session)
    if (removed !== null) {
        throw new SessionFlavorRemovedError(removed)
    }
}
