import { getFlavorLabel } from '@hapi/protocol'
import type { Session } from '../sync/syncEngine'

export function getSessionName(session: Session): string {
    if (session.metadata?.name) return session.metadata.name
    if (session.metadata?.summary?.text) return session.metadata.summary.text
    if (session.metadata?.path) {
        const parts = session.metadata.path.split('/').filter(Boolean)
        return parts.length > 0 ? parts[parts.length - 1] : session.id.slice(0, 8)
    }
    return session.id.slice(0, 8)
}

export function getAgentName(session: Session): string {
    const flavor = session.metadata?.flavor
    if (!flavor) return 'Agent'
    // Known and legacy (removed) agents have labels; anything else is generic.
    const label = getFlavorLabel(flavor)
    return label === 'Unknown' ? 'Agent' : label
}
