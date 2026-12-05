import { describe, expect, it, vi } from 'vitest'
import {
    CLEANUP_OUTDATED_CACHES_MESSAGE,
    HUB_WEB_BUILD_STORAGE_KEY,
    STATIC_CACHE_VERSION_STORAGE_KEY,
    cleanupClientStaticCachesOnVersionChange,
    cleanupOutdatedStaticCaches,
    fetchPublicHubHealth,
    getSyntaxGrammarsCacheName,
    isOutdatedStaticCacheName,
    recordHubWebBuildId,
    shouldCheckSwUpdateForHubHealth,
} from './swStaticCache'

function memoryStorage(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial))
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => { data.set(key, value) },
        data,
    }
}

function fakeCacheStorage(names: string[]) {
    const current = new Set(names)
    return {
        keys: vi.fn(async () => [...current]),
        delete: vi.fn(async (name: string) => current.delete(name)),
        current,
    }
}

describe('grammar cache naming', () => {
    it('is stable for the same manifest and changes with its content', () => {
        const a = getSyntaxGrammarsCacheName(['/index.html', { url: '/assets/a.js', revision: null }])
        const b = getSyntaxGrammarsCacheName([{ url: '/assets/a.js', revision: null }, '/index.html'])
        const c = getSyntaxGrammarsCacheName(['/index.html', { url: '/assets/b.js', revision: null }])
        expect(a).toBe(b)
        expect(a).not.toBe(c)
        expect(a).toMatch(/^syntax-grammars-[0-9a-f]{8}$/)
    })

    it('treats the legacy and other-build grammar caches as outdated, nothing else', () => {
        const current = 'syntax-grammars-aaaaaaaa'
        expect(isOutdatedStaticCacheName('syntax-grammars', current)).toBe(true)
        expect(isOutdatedStaticCacheName('syntax-grammars-bbbbbbbb', current)).toBe(true)
        expect(isOutdatedStaticCacheName(current, current)).toBe(false)
        expect(isOutdatedStaticCacheName('workbox-precache-v2-https://hub/', current)).toBe(false)
        expect(isOutdatedStaticCacheName('api-sessions', current)).toBe(false)
    })
})

describe('cleanupOutdatedStaticCaches', () => {
    it('deletes outdated grammar caches and keeps the rest', async () => {
        const storage = fakeCacheStorage(['syntax-grammars', 'syntax-grammars-old', 'syntax-grammars-new', 'api-sessions'])
        const deleted = await cleanupOutdatedStaticCaches(storage, 'syntax-grammars-new')
        expect(deleted).toEqual(['syntax-grammars', 'syntax-grammars-old'])
        expect([...storage.current]).toEqual(['syntax-grammars-new', 'api-sessions'])
    })

    it('is a no-op without CacheStorage', async () => {
        expect(await cleanupOutdatedStaticCaches(undefined, 'syntax-grammars-new')).toEqual([])
    })
})

describe('cleanupClientStaticCachesOnVersionChange', () => {
    it('asks the active worker to clean up once per version', async () => {
        const postMessage = vi.fn()
        const serviceWorker = {
            controller: { postMessage } as unknown as ServiceWorker,
            getRegistration: vi.fn(),
        }
        const storage = memoryStorage({ [STATIC_CACHE_VERSION_STORAGE_KEY]: '1.0.0' })

        expect(await cleanupClientStaticCachesOnVersionChange({ appVersion: '1.0.1', storage, serviceWorker })).toBe(true)
        expect(postMessage).toHaveBeenCalledWith({ type: CLEANUP_OUTDATED_CACHES_MESSAGE })
        expect(storage.data.get(STATIC_CACHE_VERSION_STORAGE_KEY)).toBe('1.0.1')

        expect(await cleanupClientStaticCachesOnVersionChange({ appVersion: '1.0.1', storage, serviceWorker })).toBe(false)
        expect(postMessage).toHaveBeenCalledTimes(1)
    })

    it('falls back to the registration active worker when the page is uncontrolled', async () => {
        const postMessage = vi.fn()
        const serviceWorker = {
            controller: null,
            getRegistration: vi.fn(async () => ({ active: { postMessage } }) as unknown as ServiceWorkerRegistration),
        }
        expect(await cleanupClientStaticCachesOnVersionChange({ appVersion: '2.0.0', storage: memoryStorage(), serviceWorker })).toBe(true)
        expect(postMessage).toHaveBeenCalledTimes(1)
    })

    it('records the version even without a worker', async () => {
        const storage = memoryStorage()
        expect(await cleanupClientStaticCachesOnVersionChange({ appVersion: '2.0.0', storage, serviceWorker: null })).toBe(false)
        expect(storage.data.get(STATIC_CACHE_VERSION_STORAGE_KEY)).toBe('2.0.0')
    })
})

describe('shouldCheckSwUpdateForHubHealth', () => {
    const base = { baseUrl: '', windowOrigin: 'https://hub.example', appVersion: '1.0.0' }

    it('checks when the hub version differs from this client', () => {
        expect(shouldCheckSwUpdateForHubHealth({ ...base, health: { version: '1.0.1' }, storage: memoryStorage() })).toBe(true)
    })

    it('checks on a new web build id until it is recorded', () => {
        const storage = memoryStorage()
        const health = { version: '1.0.0', webBuildId: 'abc123abc123' }
        expect(shouldCheckSwUpdateForHubHealth({ ...base, health, storage })).toBe(true)
        recordHubWebBuildId(storage, health.webBuildId)
        expect(storage.data.get(HUB_WEB_BUILD_STORAGE_KEY)).toBe('abc123abc123')
        expect(shouldCheckSwUpdateForHubHealth({ ...base, health, storage })).toBe(false)
    })

    it('does not check for an older hub without version fields', () => {
        expect(shouldCheckSwUpdateForHubHealth({ ...base, health: {}, storage: memoryStorage() })).toBe(false)
    })

    it('ignores hubs on another origin (they do not serve this app)', () => {
        expect(shouldCheckSwUpdateForHubHealth({
            ...base,
            baseUrl: 'https://other.example',
            health: { version: '9.9.9' },
            storage: memoryStorage(),
        })).toBe(false)
    })
})

describe('fetchPublicHubHealth', () => {
    it('fetches same-origin /health without cache', async () => {
        const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ version: '1.0.0' }), { status: 200 }))
        const health = await fetchPublicHubHealth({ baseUrl: '', windowOrigin: 'https://hub.example', fetchImpl })
        expect(health).toEqual({ version: '1.0.0' })
        expect(fetchImpl).toHaveBeenCalledWith('/health', { cache: 'no-store' })
    })

    it('skips foreign hubs and failed responses', async () => {
        const fetchImpl = vi.fn(async () => new Response('nope', { status: 500 }))
        expect(await fetchPublicHubHealth({ baseUrl: 'https://other.example', windowOrigin: 'https://hub.example', fetchImpl })).toBeNull()
        expect(fetchImpl).not.toHaveBeenCalled()
        expect(await fetchPublicHubHealth({ baseUrl: '', windowOrigin: 'https://hub.example', fetchImpl })).toBeNull()
    })
})
