import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

/**
 * Seiten und schwere Bereiche laden als eigene Chunks (SOF-76). Nach einem
 * Deploy kann ein noch offener Tab einen alten, gehashten Chunk anfordern,
 * den der Server nicht mehr hat. Statt einer Fehlerseite lädt die App dann
 * einmal neu und holt sich so die aktuelle index.html mit den neuen Chunks.
 * Ein zweiter Fehler innerhalb des Zeitfensters wird normal geworfen, damit
 * ein dauerhaft fehlender Chunk keine Reload-Schleife auslöst.
 */
const RELOAD_STORAGE_KEY = 'hapi-chunk-reload-at'
export const CHUNK_RELOAD_WINDOW_MS = 30_000

type ReloadDeps = {
    now?: () => number
    storage?: Pick<Storage, 'getItem' | 'setItem'> | null
    reload?: () => void
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
    try {
        return typeof sessionStorage === 'undefined' ? null : sessionStorage
    } catch {
        return null
    }
}

/** Lädt die Seite neu, sofern das im Zeitfenster noch nicht passiert ist. */
export function reloadOnceAfterChunkError(deps: ReloadDeps = {}): boolean {
    const storage = deps.storage === undefined ? defaultStorage() : deps.storage
    // Ohne Speicher lässt sich eine Schleife nicht ausschließen: kein Reload.
    if (!storage) return false
    const now = (deps.now ?? Date.now)()
    try {
        const last = Number(storage.getItem(RELOAD_STORAGE_KEY))
        if (Number.isFinite(last) && last > 0 && now - last < CHUNK_RELOAD_WINDOW_MS) {
            return false
        }
        storage.setItem(RELOAD_STORAGE_KEY, String(now))
    } catch {
        return false
    }
    ;(deps.reload ?? (() => window.location.reload()))()
    return true
}

/**
 * Umhüllt einen dynamischen Import: Schlägt das Laden fehl, lädt die Seite
 * einmal neu. Bis dahin bleibt das Promise offen, Suspense zeigt also weiter
 * den Platzhalter statt kurz eine Fehlerseite.
 */
export function importWithReload<T>(
    factory: () => Promise<T>,
    deps?: ReloadDeps
): () => Promise<T> {
    return () => factory().catch((error: unknown) => {
        if (reloadOnceAfterChunkError(deps)) {
            return new Promise<T>(() => {})
        }
        throw error
    })
}

/** `React.lazy` mit einmaligem Reload bei fehlgeschlagenem Chunk-Load. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- React.lazy akzeptiert beliebige Props
export function lazyWithReload<T extends ComponentType<any>>(
    factory: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
    return lazy(importWithReload(factory))
}
