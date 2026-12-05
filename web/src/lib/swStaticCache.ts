/**
 * Static-cache hygiene for the PWA after a version change (SOF-62).
 *
 * - The service worker keeps syntax grammars in a cache named after the
 *   current build (`syntax-grammars-<hash>`) and deletes older grammar caches
 *   on activate or when a client asks via CLEANUP_OUTDATED_CACHES_MESSAGE.
 * - On start the client compares the app version with the last one it saw and
 *   asks the active worker to clean up.
 * - `/health` reports the hub's `version` and `webBuildId`; when either
 *   differs from this client, it re-checks the service worker at once.
 *
 * Shared by the app and sw.ts, so no DOM-only APIs at module level.
 */

export const SYNTAX_GRAMMARS_LEGACY_CACHE_NAME = 'syntax-grammars'
export const SYNTAX_GRAMMARS_CACHE_PREFIX = 'syntax-grammars-'
export const STATIC_CACHE_VERSION_STORAGE_KEY = 'hapi:static-cache-version'
export const HUB_WEB_BUILD_STORAGE_KEY = 'hapi:hub-web-build'
export const CLEANUP_OUTDATED_CACHES_MESSAGE = 'CLEANUP_OUTDATED_CACHES'

export type PrecacheManifestEntry = string | { url: string; revision?: string | null }
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>
type CacheStorageLike = Pick<CacheStorage, 'keys' | 'delete'>

function fnv1aHex(input: string): string {
    let hash = 0x811c9dc5
    for (let i = 0; i < input.length; i += 1) {
        hash ^= input.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0).toString(16).padStart(8, '0')
}

export function getSafeLocalStorage(): StorageLike | null {
    try {
        return typeof window !== 'undefined' ? window.localStorage : null
    } catch {
        return null
    }
}

function readStorage(storage: StorageLike | null | undefined, key: string): string | null {
    try {
        return storage?.getItem(key) ?? null
    } catch {
        return null
    }
}

function writeStorage(storage: StorageLike | null | undefined, key: string, value: string): void {
    try {
        storage?.setItem(key, value)
    } catch {
        // Private mode / quota: the next start simply repeats the check.
    }
}

/** Build fingerprint from the precache manifest (revisions change with content). */
export function getSyntaxGrammarsCacheName(manifest: ReadonlyArray<PrecacheManifestEntry>): string {
    const entries = manifest
        .map((entry) => (typeof entry === 'string' ? entry : `${entry.url}::${entry.revision ?? ''}`))
        .sort()
    return `${SYNTAX_GRAMMARS_CACHE_PREFIX}${fnv1aHex(entries.join('\n'))}`
}

export function isOutdatedStaticCacheName(cacheName: string, currentGrammarsCacheName: string): boolean {
    if (cacheName === SYNTAX_GRAMMARS_LEGACY_CACHE_NAME) {
        return true
    }
    return cacheName.startsWith(SYNTAX_GRAMMARS_CACHE_PREFIX) && cacheName !== currentGrammarsCacheName
}

/** Deletes grammar caches of older builds; returns the deleted names. */
export async function cleanupOutdatedStaticCaches(
    cacheStorage: CacheStorageLike | undefined,
    currentGrammarsCacheName: string,
): Promise<string[]> {
    if (!cacheStorage) {
        return []
    }
    const outdated = (await cacheStorage.keys())
        .filter((name) => isOutdatedStaticCacheName(name, currentGrammarsCacheName))
    for (const name of outdated) {
        await cacheStorage.delete(name)
    }
    return outdated
}

/**
 * On an app version change, ask the active service worker to drop outdated
 * caches (only the worker knows its current cache names). Without a worker
 * there is nothing cached to clean. Returns true when a cleanup was requested.
 */
export async function cleanupClientStaticCachesOnVersionChange(options: {
    appVersion: string
    storage?: StorageLike | null
    serviceWorker?: Pick<ServiceWorkerContainer, 'controller' | 'getRegistration'> | null
}): Promise<boolean> {
    const version = options.appVersion.trim() || '0.0.0'
    if (readStorage(options.storage, STATIC_CACHE_VERSION_STORAGE_KEY) === version) {
        return false
    }

    let requested = false
    const sw = options.serviceWorker
    if (sw) {
        try {
            const worker = sw.controller ?? (await sw.getRegistration())?.active ?? null
            if (worker) {
                worker.postMessage({ type: CLEANUP_OUTDATED_CACHES_MESSAGE })
                requested = true
            }
        } catch {
            // Lookup failed: the next worker activation cleans up anyway.
        }
    }

    writeStorage(options.storage, STATIC_CACHE_VERSION_STORAGE_KEY, version)
    return requested
}

export type HubHealthProbe = {
    version?: string
    webBuildId?: string | null
    capabilities?: {
        titleSuggestion?: boolean
    }
}

export function isSameOriginUrl(targetUrl: string, windowOrigin: string): boolean {
    if (!targetUrl) {
        return true
    }
    try {
        return new URL(targetUrl, windowOrigin).origin === windowOrigin
    } catch {
        return false
    }
}

/** Unauthenticated `/health` probe (login screen); only for the hub that served this app. */
export async function fetchPublicHubHealth(options: {
    baseUrl: string
    windowOrigin: string
    fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>
}): Promise<HubHealthProbe | null> {
    if (!isSameOriginUrl(options.baseUrl, options.windowOrigin)) {
        return null
    }
    let url = '/health'
    if (options.baseUrl) {
        try {
            url = new URL('/health', options.baseUrl).toString()
        } catch {
            url = '/health'
        }
    }
    const response = await (options.fetchImpl ?? fetch)(url, { cache: 'no-store' })
    if (!response.ok) {
        return null
    }
    const payload = await response.json() as unknown
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return null
    }
    return payload as HubHealthProbe
}

/**
 * True when the hub that served this app runs another version or web build
 * than this client last confirmed: then the service worker is re-checked.
 * Hubs on another origin do not serve this app's files and are ignored.
 */
export function shouldCheckSwUpdateForHubHealth(options: {
    baseUrl: string
    windowOrigin: string
    appVersion: string
    health: HubHealthProbe
    storage?: StorageLike | null
}): boolean {
    if (!isSameOriginUrl(options.baseUrl, options.windowOrigin)) {
        return false
    }
    const hubVersion = typeof options.health.version === 'string' ? options.health.version.trim() : ''
    if (hubVersion && hubVersion !== (options.appVersion.trim() || '0.0.0')) {
        return true
    }
    const hubBuildId = typeof options.health.webBuildId === 'string' ? options.health.webBuildId.trim() : ''
    return Boolean(hubBuildId) && readStorage(options.storage, HUB_WEB_BUILD_STORAGE_KEY) !== hubBuildId
}

export function recordHubWebBuildId(storage: StorageLike | null | undefined, webBuildId: string | null | undefined): void {
    const normalized = typeof webBuildId === 'string' ? webBuildId.trim() : ''
    if (normalized) {
        writeStorage(storage, HUB_WEB_BUILD_STORAGE_KEY, normalized)
    }
}
