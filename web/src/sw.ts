/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching'
import { registerRoute } from 'workbox-routing'
import { CacheFirst, NetworkFirst } from 'workbox-strategies'
import { CacheExpiration, ExpirationPlugin } from 'workbox-expiration'
import {
    cleanupExpiredShareTransfers,
    ingestShareRequest,
    putShareTransfer,
} from './lib/shareTransfer'
import { shareTargetPathname } from './lib/sharePath'
import { cacheOkResponsesOnly, cacheJavaScriptOnly } from './lib/swCachePolicy'
import { focusOrOpenNotificationClient, resolveNotificationTarget } from './lib/notificationClick'
import {
    CLEANUP_OUTDATED_CACHES_MESSAGE,
    cleanupOutdatedStaticCaches,
    getSyntaxGrammarsCacheName,
} from './lib/swStaticCache'

const sharePath = shareTargetPathname()

declare const self: ServiceWorkerGlobalScope & {
    __WB_MANIFEST: Array<string | { url: string; revision?: string | null }>
}

// Grammar cache is versioned per build, so files of older builds are dropped
// (SOF-62) instead of being served from a cache that outlives updates.
// workbox-build injects the manifest at exactly one place, so read it once.
const precacheManifest = self.__WB_MANIFEST
const SYNTAX_GRAMMARS_CACHE_NAME = getSyntaxGrammarsCacheName(precacheManifest)

function cleanupStaticCaches(): Promise<void> {
    return cleanupOutdatedStaticCaches(self.caches, SYNTAX_GRAMMARS_CACHE_NAME)
        // Also drop the expiration bookkeeping (IndexedDB) of deleted caches.
        .then((deleted) => Promise.all(deleted.map((name) =>
            new CacheExpiration(name, { maxEntries: 1 }).delete())))
        .then(() => undefined)
        .catch((error) => {
            console.warn('static-cache cleanup failed', error)
        })
}

type PushPayload = {
    title: string
    body?: string
    icon?: string
    badge?: string
    tag?: string
    data?: {
        type?: string
        sessionId?: string
        url?: string
    }
}

// Drops precaches left behind by older Workbox versions.
cleanupOutdatedCaches()
precacheAndRoute(precacheManifest)

registerRoute(
    ({ url }) => url.origin === self.location.origin && /\/assets\/shiki-[^/]+\.js$/.test(url.pathname),
    new CacheFirst({
        cacheName: SYNTAX_GRAMMARS_CACHE_NAME,
        plugins: [
            cacheJavaScriptOnly,
            new ExpirationPlugin({ maxEntries: 64, maxAgeSeconds: 60 * 60 * 24 * 30 }),
        ],
    }),
)

registerRoute(
    ({ url }) => url.pathname === '/api/sessions',
    new NetworkFirst({
        cacheName: 'api-sessions',
        networkTimeoutSeconds: 10,
        plugins: [
            cacheOkResponsesOnly,
            new ExpirationPlugin({
                maxEntries: 10,
                maxAgeSeconds: 60 * 5
            })
        ]
    })
)

registerRoute(
    ({ url }) => /^\/api\/sessions\/[^/]+$/.test(url.pathname),
    new NetworkFirst({
        cacheName: 'api-session-detail',
        networkTimeoutSeconds: 10,
        plugins: [
            cacheOkResponsesOnly,
            new ExpirationPlugin({
                maxEntries: 20,
                maxAgeSeconds: 60 * 5
            })
        ]
    })
)

registerRoute(
    ({ url }) => url.pathname === '/api/machines',
    new NetworkFirst({
        cacheName: 'api-machines',
        networkTimeoutSeconds: 10,
        plugins: [
            cacheOkResponsesOnly,
            new ExpirationPlugin({
                maxEntries: 5,
                maxAgeSeconds: 60 * 10
            })
        ]
    })
)

registerRoute(
    /^https:\/\/cdn\.socket\.io\/.*/,
    new CacheFirst({
        cacheName: 'cdn-socketio',
        plugins: [
            new ExpirationPlugin({
                maxEntries: 5,
                maxAgeSeconds: 60 * 60 * 24 * 30
            })
        ]
    })
)

self.addEventListener('message', (event) => {
    if (event.data?.type === 'SKIP_WAITING') {
        self.skipWaiting()
        return
    }
    if (event.data?.type === CLEANUP_OUTDATED_CACHES_MESSAGE) {
        event.waitUntil(cleanupStaticCaches())
    }
})

self.addEventListener('activate', (event) => {
    event.waitUntil(Promise.all([self.clients.claim(), cleanupStaticCaches()]))
})

self.addEventListener('push', (event) => {
    const payload = event.data?.json() as PushPayload | undefined
    if (!payload) {
        return
    }

    const title = payload.title || 'HAPI'
    const body = payload.body ?? ''
    const icon = payload.icon ?? '/pwa-192x192.png'
    const badge = payload.badge ?? '/pwa-64x64.png'
    const data = payload.data
    const tag = payload.tag

    event.waitUntil(
        self.registration.showNotification(title, {
            body,
            icon,
            badge,
            data,
            tag
        })
    )
})

self.addEventListener('notificationclick', (event) => {
    event.notification.close()
    const data = event.notification.data as { url?: string } | undefined
    const url = resolveNotificationTarget(data?.url, self.registration.scope)
    event.waitUntil(focusOrOpenNotificationClient(self.clients, url, self.registration.scope))
})

// Web Share Target — manifest declares POST /share, Android Chrome posts a
// multipart form with title/text/url/files. Stash in IDB so the SPA route
// can read it after the 303 redirect (which converts POST -> GET).
self.addEventListener('fetch', (event) => {
    const request = event.request
    if (request.method !== 'POST') return
    const url = new URL(request.url)
    if (url.pathname !== sharePath) return

    event.respondWith(handleShareTarget(request))
})

async function handleShareTarget(request: Request): Promise<Response> {
    // Resolve to absolute URLs because Response.redirect throws on relative
    // input per the Fetch spec; Chrome currently tolerates relative paths
    // but the SW spec is explicit and the cost of resolving is one line.
    const origin = self.location.origin
    try {
        const { redirectTo } = await ingestShareRequest(request, { put: putShareTransfer })
        return Response.redirect(new URL(redirectTo, origin).toString(), 303)
    } catch (error) {
        // Surface a minimal page if IDB write fails — don't 5xx silently or
        // the user gets a Chrome error sheet instead of useful UI.
        console.error('share-target ingest failed', error)
        return Response.redirect(new URL(`${sharePath}?error=ingest`, origin).toString(), 303)
    }
}

// Best-effort GC for stale share transfers (TTL-only — never blocks
// anything else). 1h TTL is set in shareTransfer.ts.
self.addEventListener('activate', (event) => {
    event.waitUntil(
        cleanupExpiredShareTransfers().catch((error) => {
            console.warn('share-transfer cleanup failed', error)
        })
    )
})
