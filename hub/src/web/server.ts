import { Hono } from 'hono'
import { compress } from 'hono/compress'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { serveStatic } from 'hono/bun'
import { getConfiguration } from '../configuration'
import { APP_VERSION, FOLLOW_SESSION_REDIRECTS_HEADER, PROTOCOL_VERSION } from '@hapi/protocol'
import { readTitleProviderConfig } from '../sync/titleSuggestion'
import type { SyncEngine } from '../sync/syncEngine'
import { handleUnhandledError } from './internalError'
import { createSecurityHeadersMiddleware, HTML_PREVIEW_HOST_PATH } from './securityHeaders'
import { createAuthMiddleware, type WebAppEnv } from './middleware/auth'
import { createAccountRoutes, createAuthRoutes, createGlobalLoginLimiter } from './routes/auth'
import { createPasskeyLoginRoutes, createSecondFactorRoutes } from './routes/authFactors'
import { LoginRateLimiter } from '../auth/adminAuth'
import { PasskeyChallenges, assetLinks, readAndroidAppIdentity } from '../auth/passkeys'
import { createEventsRoutes } from './routes/events'
import { createFeaturesRoutes } from './routes/features'
import { createSessionsRoutes } from './routes/sessions'
import { createSessionTaskRoutes } from './routes/sessionTasks'
import { createMessagesRoutes } from './routes/messages'
import { createPermissionsRoutes } from './routes/permissions'
import { createMachinesRoutes } from './routes/machines'
import { createStorageRoutes } from './routes/storage'
import { createUsageRoutes } from './routes/usage'
import { createActivityRoutes } from './routes/activity'
import { createGitRoutes } from './routes/git'
import { createCliRoutes } from './routes/cli'
import { createLocalSessionRoutes } from './routes/localSessions/createLocalSessionRoutes'
import { CLAUDE_LOCAL_SESSION_SOURCE } from './routes/localSessions/sources'
import { createPushRoutes } from './routes/push'
import { createDevicesRoutes } from './routes/devices'
import { createHubSettingsRoutes } from './routes/hubSettings'
import { createWebSettingsRoutes } from './routes/webSettings'
import type { SSEManager } from '../sse/sseManager'
import type { VisibilityTracker } from '../visibility/visibilityTracker'
import type { Server as BunServer, ServerWebSocket } from 'bun'
import { applyDefaultWsCompression } from './wsCompression'
import { acceptsGzip } from './sseCompression'
import type { Server as SocketEngine } from '@socket.io/bun-engine'
import type { WebSocketData } from '@socket.io/bun-engine'
import { loadEmbeddedAssetMap, type EmbeddedWebAsset } from './embeddedAssets'
import { isBunCompiled } from '../utils/bunCompiled'
import { createWebBuildIdProvider } from './webBuildId'
import type { Store } from '../store'

function findWebappDistDir(): { distDir: string; indexHtmlPath: string } {
    const candidates = [
        join(process.cwd(), '..', 'web', 'dist'),
        join(import.meta.dir, '..', '..', '..', 'web', 'dist'),
        join(process.cwd(), 'web', 'dist')
    ]

    for (const distDir of candidates) {
        const indexHtmlPath = join(distDir, 'index.html')
        if (existsSync(indexHtmlPath)) {
            return { distDir, indexHtmlPath }
        }
    }

    const distDir = candidates[0]
    return { distDir, indexHtmlPath: join(distDir, 'index.html') }
}

/**
 * The SSE stream carries its JWT in `?token=` (EventSource cannot send
 * headers). Keep bearer tokens out of the request log.
 */
export function redactLogLine(line: string): string {
    return line.replace(/([?&]token=)[^&\s]+/g, '$1<redacted>')
}

const COMPRESSIBLE_CONTENT_TYPE_REGEX =
    /^\s*(?:text\/(?!event-stream(?:[;\s]|$))[^;\s]+|application\/(?:javascript|json|xml|xml-dtd|ecmascript|dart|postscript|rtf|tar|toml|vnd\.dart|vnd\.ms-fontobject|vnd\.ms-opentype|wasm|x-httpd-php|x-javascript|x-ns-proxy-autoconfig|x-sh|x-tar|x-virtualbox-hdd|x-virtualbox-ova|x-virtualbox-ovf|x-virtualbox-vbox|x-virtualbox-vdi|x-virtualbox-vhd|x-virtualbox-vmdk|x-www-form-urlencoded)|font\/(?:otf|ttf)|image\/(?:bmp|vnd\.adobe\.photoshop|vnd\.microsoft\.icon|vnd\.ms-dds|x-icon|x-ms-bmp)|message\/rfc822|model\/gltf-binary|x-shader\/x-fragment|x-shader\/x-vertex|[^;\s]+?\+(?:json|text|xml|yaml))(?:[;\s]|$)/i

function isCompressibleContentType(contentType: string | null): boolean {
    return Boolean(contentType && COMPRESSIBLE_CONTENT_TYPE_REGEX.test(contentType))
}

function withVaryAcceptEncoding(response: Response): Response {
    const existing = response.headers.get('Vary')
    if (
        existing?.trim() === '*' ||
        existing?.split(',').some((part) => part.trim().toLowerCase() === 'accept-encoding')
    ) {
        return response
    }
    const nextVary = existing ? `${existing}, Accept-Encoding` : 'Accept-Encoding'
    try {
        response.headers.set('Vary', nextVary)
        return response
    } catch {
        const headers = new Headers(response.headers)
        headers.set('Vary', nextVary)
        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers
        })
    }
}

export function getStaticCacheHeaders(requestPath: string, options?: { spaFallback?: boolean }): Record<string, string> {
    if (!options?.spaFallback && requestPath === '/sw.js') {
        return {
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'CDN-Cache-Control': 'no-store',
            'Cloudflare-CDN-Cache-Control': 'no-store'
        }
    }
    if (!options?.spaFallback && requestPath.startsWith('/assets/fonts/')) {
        // copyKaTeXFonts (web/vite.config.ts) copies the katex fonts into
        // assets/fonts/ under their original, non-content-hashed names — the
        // only non-hashed family under /assets/ — so they must not get the
        // blanket immutable rule: a katex upgrade can revise a same-named
        // font, and immutable would pin stale bytes for up to a year in the
        // browser HTTP cache, the SW precache (vite-plugin-pwa's default
        // dontCacheBustURLsMatching ^assets/ leaves these entries without a
        // revision, so workbox installs fetch them through the HTTP cache)
        // and any CDN edge that respects origin max-age.
        return {
            'Cache-Control': 'public, max-age=86400'
        }
    }
    if (!options?.spaFallback && requestPath.startsWith('/assets/')) {
        return {
            'Cache-Control': 'public, max-age=31536000, immutable'
        }
    }
    if (
        options?.spaFallback ||
        requestPath === '/' ||
        requestPath === '/index.html' ||
        requestPath === '/404.html' ||
        requestPath === '/manifest.webmanifest' ||
        // Non-hashed scripts/pages from web/public (formerly inline in HTML).
        requestPath === '/boot.js' ||
        requestPath === '/404-redirect.js' ||
        requestPath === HTML_PREVIEW_HOST_PATH
    ) {
        return {
            'Cache-Control': 'no-cache'
        }
    }
    return {}
}

function isApiOrCliPath(path: string): boolean {
    return path === '/api' || path.startsWith('/api/') || path === '/cli' || path.startsWith('/cli/')
}

function isAssetsPath(path: string): boolean {
    return path === '/assets' || path.startsWith('/assets/')
}

function serveEmbeddedAsset(
    asset: EmbeddedWebAsset,
    method: string,
    options?: { spaFallback?: boolean }
): Response {
    const headers: Record<string, string> = {
        'Content-Type': asset.mimeType,
        ...getStaticCacheHeaders(asset.path, options)
    }

    if (method === 'HEAD') {
        return new Response(null, { status: 200, headers })
    }

    return new Response(Bun.file(asset.sourcePath), {
        headers
    })
}

export function createWebApp(options: {
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
    getVisibilityTracker: () => VisibilityTracker | null
    jwtSecret: Uint8Array
    store: Store
    vapidPublicKey: string
    corsOrigins?: string[]
    embeddedAssetMap: Map<string, EmbeddedWebAsset> | null
    distDir?: string
    hubId?: string
}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    // Unhandled route errors: details go to the hub log, never to the client
    // (exception texts can carry filesystem paths). Sub-apps mounted via
    // app.route() inherit this handler.
    app.onError(handleUnhandledError)

    // Outermost middleware: CSP, frame protection, nosniff, Referrer- and
    // Permissions-Policy on every response (app shell, assets, API, errors).
    app.use('*', createSecurityHeadersMiddleware())

    app.use('*', logger((message, ...rest) => console.log(redactLogLine(message), ...rest)))

    const configuration = getConfiguration()
    const corsOrigins = options.corsOrigins ?? configuration.corsOrigins
    const corsOriginOption = corsOrigins.includes('*') ? '*' : corsOrigins
    const corsMiddleware = cors({
        origin: corsOriginOption,
        allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        // last-event-id: browsers attach it to EventSource reconnects for
        // SSE replay; allow it in case a browser preflights the request.
        allowHeaders: ['authorization', 'content-type', 'last-event-id', FOLLOW_SESSION_REDIRECTS_HEADER]
    })
    app.use('/health', corsMiddleware)
    app.use('/api/*', corsMiddleware)
    app.use('/cli/*', corsMiddleware)

    // Gzip JSON API and Web static asset responses (HTML, JS, CSS, SVG, TTF,
    // manifest). /cli/* stays uncompressed and /api/events uses sync-flushed
    // compression in compressSseResponse while skipping hono/compress via
    // Transfer-Encoding. Gated on acceptsGzip so `gzip;q=0` refusals are honored,
    // and adds Vary: Accept-Encoding so caches never mix representations.
    const gzipCompress = compress({ encoding: 'gzip' })
    app.use('*', async (c, next) => {
        if (c.req.path === '/cli' || c.req.path.startsWith('/cli/')) {
            return next()
        }
        if (acceptsGzip(c.req.header('Accept-Encoding'))) {
            await gzipCompress(c, next)
        } else {
            await next()
        }

        const contentEncoding = c.res.headers.get('Content-Encoding')
        const shouldVary = contentEncoding === 'gzip' || (
            !contentEncoding &&
            !c.res.headers.has('Transfer-Encoding') &&
            isCompressibleContentType(c.res.headers.get('Content-Type'))
        )
        if (shouldVary) {
            c.res = withVaryAcceptEncoding(c.res)
        }
    })

    // Health check endpoint (no auth required).
    // Capabilities are additive so older clients can ignore unknown fields.
    // version + webBuildId let the PWA detect a new hub build immediately and
    // re-check its service worker (SOF-62); no-store keeps the probe fresh.
    const getWebBuildId = createWebBuildIdProvider({
        embeddedAssetMap: options.embeddedAssetMap,
        distDir: options.distDir ?? findWebappDistDir().distDir
    })
    app.get('/health', (c) => {
        const webBuildId = getWebBuildId()
        c.header('Cache-Control', 'no-store')
        return c.json({
            status: 'ok',
            version: APP_VERSION,
            ...(webBuildId ? { webBuildId } : {}),
            protocolVersion: PROTOCOL_VERSION,
            ...(options.hubId ? { hubId: options.hubId } : {}),
            capabilities: {
                titleSuggestion: readTitleProviderConfig() !== null
            }
        })
    })

    app.route('/cli', createCliRoutes(options.getSyncEngine, options.store))

    const androidIdentity = readAndroidAppIdentity()
    // Digital Asset Links: lets the Android app use passkeys of this domain.
    app.get('/.well-known/assetlinks.json', (c) => c.json(assetLinks(androidIdentity)))

    const authOptions = {
        jwtSecret: options.jwtSecret,
        store: options.store,
        limiter: new LoginRateLimiter(),
        globalLimiter: createGlobalLoginLimiter(),
        trustProxy: process.env.HAPI_TRUST_PROXY === '1',
        clientIpHeader: process.env.HAPI_CLIENT_IP_HEADER?.trim().toLowerCase() || undefined
    }
    const secondFactorOptions = {
        ...authOptions,
        allowedOrigins: corsOrigins.filter((origin) => origin !== '*'),
        challenges: new PasskeyChallenges(),
        android: androidIdentity
    }
    app.route('/api', createAuthRoutes(authOptions))
    app.route('/api', createPasskeyLoginRoutes(secondFactorOptions))

    app.use('/api/*', createAuthMiddleware(
        options.jwtSecret,
        (sessionId) => options.store.adminAccount.isRefreshTokenActive(sessionId, Date.now())
    ))
    app.route('/api', createAccountRoutes(authOptions))
    app.route('/api', createSecondFactorRoutes(secondFactorOptions))
    app.route('/api', createFeaturesRoutes())
    app.route('/api', createEventsRoutes(options.getSseManager, options.getSyncEngine, options.getVisibilityTracker))
    app.route('/api', createSessionsRoutes(options.getSyncEngine))
    app.route('/api', createSessionTaskRoutes(options.getSyncEngine))
    app.route('/api', createMessagesRoutes(options.getSyncEngine))
    app.route('/api', createPermissionsRoutes(options.getSyncEngine))
    app.route('/api', createMachinesRoutes(options.getSyncEngine, { dataDir: configuration.dataDir }))
    app.route('/api', createStorageRoutes(configuration.dbPath))
    app.route('/api', createHubSettingsRoutes(configuration.dataDir, options.getSyncEngine))
    app.route('/api', createWebSettingsRoutes(configuration.dataDir))
    app.route('/api', createUsageRoutes(options.store, options.getSyncEngine))
    app.route('/api', createActivityRoutes(options.store))
    app.route('/api', createGitRoutes(options.getSyncEngine))
    // Local-session import for Claude transcripts; the generic importer owns
    // target matching, atomic persistence and launch config.
    app.route('/api', createLocalSessionRoutes({
        store: options.store,
        getSyncEngine: options.getSyncEngine,
        sources: [CLAUDE_LOCAL_SESSION_SOURCE]
    }))
    app.route('/api', createPushRoutes(options.store, options.vapidPublicKey))
    app.route('/api', createDevicesRoutes(options.store, options.hubId))
    // Path is intentionally NOT `/api/events` — that route is the SSE stream.


    if (options.embeddedAssetMap) {
        const embeddedAssetMap = options.embeddedAssetMap
        const indexHtmlAsset = embeddedAssetMap.get('/index.html')

        if (!indexHtmlAsset) {
            app.get('*', (c) => {
                return c.text(
                    'Embedded Mini App is missing index.html. Rebuild the executable after running bun run build:web.',
                    503
                )
            })
            return app
        }

        app.use('*', async (c, next) => {
            if (isApiOrCliPath(c.req.path)) {
                return await next()
            }

            if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
                return await next()
            }

            const lookupPath = c.req.path === '/' ? '/index.html' : c.req.path
            const asset = embeddedAssetMap.get(lookupPath)
            if (asset) {
                return serveEmbeddedAsset(asset, c.req.method)
            }

            if (isAssetsPath(c.req.path)) {
                c.header('Cache-Control', 'no-store')
                return c.notFound()
            }

            return await next()
        })

        app.get('*', async (c, next) => {
            if (isApiOrCliPath(c.req.path)) {
                await next()
                return
            }

            if (isAssetsPath(c.req.path)) {
                c.header('Cache-Control', 'no-store')
                return c.notFound()
            }

            return serveEmbeddedAsset(indexHtmlAsset, c.req.method, { spaFallback: true })
        })

        return app
    }

    const { distDir, indexHtmlPath } = options.distDir
        ? { distDir: options.distDir, indexHtmlPath: join(options.distDir, 'index.html') }
        : findWebappDistDir()

    if (!existsSync(indexHtmlPath)) {
        app.get('/', (c) => {
            return c.text(
                'Mini App is not built.\n\nRun:\n  cd web\n  bun install\n  bun run build\n',
                503
            )
        })
        return app
    }

    const serveDistStatic = serveStatic({
        root: distDir,
        onFound: (_filePath, ctx) => {
            for (const [key, value] of Object.entries(getStaticCacheHeaders(ctx.req.path))) {
                ctx.header(key, value)
            }
        }
    })
    const serveDistSpaFallback = serveStatic({
        root: distDir,
        path: 'index.html',
        onFound: (_filePath, ctx) => {
            for (const [key, value] of Object.entries(getStaticCacheHeaders('/index.html', { spaFallback: true }))) {
                ctx.header(key, value)
            }
        }
    })

    app.use('*', async (c, next) => {
        if (isApiOrCliPath(c.req.path)) {
            await next()
            return
        }

        if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
            await next()
            return
        }

        const response = await serveDistStatic(c, next)
        if (!response && !c.finalized && isAssetsPath(c.req.path)) {
            c.header('Cache-Control', 'no-store')
            return c.notFound()
        }
        return response
    })

    app.get('*', async (c, next) => {
        if (isApiOrCliPath(c.req.path)) {
            await next()
            return
        }

        if (isAssetsPath(c.req.path)) {
            c.header('Cache-Control', 'no-store')
            return c.notFound()
        }

        return await serveDistSpaFallback(c, next)
    })

    return app
}

export async function startWebServer(options: {
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
    getVisibilityTracker: () => VisibilityTracker | null
    jwtSecret: Uint8Array
    store: Store
    vapidPublicKey: string
    socketEngine: SocketEngine
    corsOrigins?: string[]
    hubId?: string
}): Promise<BunServer<WebSocketData>> {
    const isCompiled = isBunCompiled()
    const embeddedAssetMap = isCompiled ? await loadEmbeddedAssetMap() : null
    const app = createWebApp({
        getSyncEngine: options.getSyncEngine,
        getSseManager: options.getSseManager,
        getVisibilityTracker: options.getVisibilityTracker,
        jwtSecret: options.jwtSecret,
        store: options.store,
        vapidPublicKey: options.vapidPublicKey,
        corsOrigins: options.corsOrigins,
        embeddedAssetMap,
        hubId: options.hubId
    })

    const configuration = getConfiguration()
    const socketHandler = options.socketEngine.handler()

    const originalWsHandler = socketHandler.websocket

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const server = (Bun.serve as any)({
        hostname: configuration.listenHost,
        port: configuration.listenPort,
        idleTimeout: Math.max(30, socketHandler.idleTimeout),
        maxRequestBodySize: Math.max(socketHandler.maxRequestBodySize, 68 * 1024 * 1024),
        websocket: {
            ...originalWsHandler,
            // Advertise permessage-deflate. Negotiation alone compresses
            // nothing in Bun — each send() opts in — so open() below also
            // makes compression the default for flagless sends. See
            // wsCompression.ts for the contract.
            perMessageDeflate: true,
            open(ws: unknown) {
                applyDefaultWsCompression(ws as ServerWebSocket<unknown>)
                originalWsHandler.open?.(ws as never)
            }
        },
        fetch: async (req: Request, server: BunServer<WebSocketData>) => {
            const url = new URL(req.url)
            if (url.pathname.startsWith('/socket.io/')) {
                return socketHandler.fetch(req, server as never)
            }

            return app.fetch(req, {
                // The client address feeds the login rate limiter.
                requestIP: server.requestIP(req)?.address,
                disableRequestIdleTimeout: (request: Request) => server.timeout(request, 0)
            })
        }
    })

    console.log(`[Web] hub listening on ${configuration.listenHost}:${configuration.listenPort}`)
    console.log(`[Web] public URL: ${configuration.publicUrl}`)

    return server
}
