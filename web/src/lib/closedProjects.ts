import { CLOSED_PROJECTS_SETTINGS_KEY } from '@hapi/protocol/apiTypes'

/**
 * Projektordner, die der User in der Session-Liste von Hand eingeklappt hat:
 * JSON-Array aus `<machineId>::<pfad>`. Lokal je Hub und Namespace getrennt,
 * auf dem Hub unter CLOSED_PROJECTS_SETTINGS_KEY (SOF-230).
 */
export function closedProjectsStorageKey(identity: string): string {
    return `${CLOSED_PROJECTS_SETTINGS_KEY}:${identity}`
}

/** Liest ein gespeichertes Array aus Schlüsseln; Unlesbares zählt als leer. */
export function parseFoldKeys(raw: string | null): Set<string> {
    try {
        const stored: unknown = JSON.parse(raw ?? '[]')
        return new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string') : [])
    } catch { return new Set() }
}
