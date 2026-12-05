import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { createConfiguration } from '../configuration'
import { APP_VERSION } from '@hapi/protocol'
import { Store } from '../store'
import type { EmbeddedWebAsset } from './embeddedAssets'
import { createWebApp } from './server'

const JWT_SECRET = new Uint8Array(randomBytes(32))

const HTML_BODY = `<!doctype html><html><head><title>HAPI</title></head><body><div id="root">${'<span>hapi-shell</span>'.repeat(160)}</div></body></html>`
const JS_BODY = `// main bundle\nexport const payload = ${JSON.stringify('abcdef0123456789'.repeat(200))};\nconsole.log(payload.length);\n`
const CSS_BODY = `/* styles */\n${'.app-shell { color: #111; background: #fff; padding: 12px; }\n'.repeat(80)}`
const SW_BODY = `// service worker\nself.addEventListener('fetch', () => {});\n${'// cache-entry\n'.repeat(180)}`
const MANIFEST_BODY = JSON.stringify({
    name: 'HAPI',
    short_name: 'HAPI',
    description: 'remote agent interface '.repeat(120),
    display: 'standalone'
})
const PNG_BYTES = new Uint8Array(3000).fill(0x89)
const WOFF2_BYTES = new Uint8Array(3000).fill(0x77)
const PREVIEW_HOST_BODY = '<!doctype html><html><head><title>HTML preview</title></head><body></body></html>'

const stores: Store[] = []
function newStore(): Store {
    const store = new Store(':memory:')
    stores.push(store)
    return store
}

let homeDir = ''
let previousHapiHome: string | undefined
let distDir = ''
let embeddedAssetMap = new Map<string, EmbeddedWebAsset>()

function writeFixture(relPath: string, content: string | Uint8Array): string {
    const fullPath = join(distDir, relPath.replace(/^\//, ''))
    mkdirSync(join(fullPath, '..'), { recursive: true })
    writeFileSync(fullPath, content)
    return fullPath
}

beforeAll(async () => {
    previousHapiHome = process.env.HAPI_HOME
    homeDir = mkdtempSync(join(tmpdir(), 'hapi-web-server-home-'))
    process.env.HAPI_HOME = homeDir
    await createConfiguration()

    distDir = mkdtempSync(join(tmpdir(), 'hapi-web-server-dist-'))
    const indexPath = writeFixture('/index.html', HTML_BODY)
    const jsPath = writeFixture('/assets/index-test.js', JS_BODY)
    const cssPath = writeFixture('/assets/index-test.css', CSS_BODY)
    const swPath = writeFixture('/sw.js', SW_BODY)
    const manifestPath = writeFixture('/manifest.webmanifest', MANIFEST_BODY)
    const pngPath = writeFixture('/pwa-192x192.png', PNG_BYTES)
    const woff2Path = writeFixture('/assets/fonts/test.woff2', WOFF2_BYTES)
    const previewHostPath = writeFixture('/html-preview.html', PREVIEW_HOST_BODY)

    embeddedAssetMap = new Map<string, EmbeddedWebAsset>([
        ['/index.html', { path: '/index.html', sourcePath: indexPath, mimeType: 'text/html; charset=utf-8' }],
        ['/assets/index-test.js', { path: '/assets/index-test.js', sourcePath: jsPath, mimeType: 'text/javascript; charset=utf-8' }],
        ['/assets/index-test.css', { path: '/assets/index-test.css', sourcePath: cssPath, mimeType: 'text/css; charset=utf-8' }],
        ['/sw.js', { path: '/sw.js', sourcePath: swPath, mimeType: 'text/javascript; charset=utf-8' }],
        ['/manifest.webmanifest', { path: '/manifest.webmanifest', sourcePath: manifestPath, mimeType: 'application/manifest+json; charset=utf-8' }],
        ['/pwa-192x192.png', { path: '/pwa-192x192.png', sourcePath: pngPath, mimeType: 'image/png' }],
        ['/assets/fonts/test.woff2', { path: '/assets/fonts/test.woff2', sourcePath: woff2Path, mimeType: 'font/woff2' }],
        ['/html-preview.html', { path: '/html-preview.html', sourcePath: previewHostPath, mimeType: 'text/html; charset=utf-8' }]
    ])
})

afterEach(() => {
    for (const store of stores.splice(0)) {
        store.close()
    }
})

afterAll(() => {
    if (previousHapiHome === undefined) {
        delete process.env.HAPI_HOME
    } else {
        process.env.HAPI_HOME = previousHapiHome
    }
    // homeDir is deliberately left in place. createConfiguration() is a
    // process-wide singleton and bun runs every test file in one process, so
    // test files that run after this one still write settings under homeDir;
    // removing it made routes/cli.test.ts fail with ENOENT whenever it ran later.
    if (distDir) {
        rmSync(distDir, { recursive: true, force: true })
    }
})

function buildApp(mode: 'embeddedAssetMap' | 'distDir') {
    return createWebApp({
        getSyncEngine: () => null,
        getSseManager: () => null,
        getVisibilityTracker: () => null,
        jwtSecret: JWT_SECRET,
        store: newStore(),
        vapidPublicKey: 'test-vapid-public-key',
        embeddedAssetMap: mode === 'embeddedAssetMap' ? embeddedAssetMap : null,
        distDir: mode === 'distDir' ? distDir : undefined
    })
}

describe.each(['embeddedAssetMap', 'distDir'] as const)('web static asset serving (%s)', (mode) => {
    it('gzips HTML, JS, CSS, manifest, sw.js, and SPA fallback when client accepts gzip', async () => {
        const app = buildApp(mode)
        const cases: Array<{ path: string; expected: string }> = [
            { path: '/', expected: HTML_BODY },
            { path: '/assets/index-test.js', expected: JS_BODY },
            { path: '/assets/index-test.css', expected: CSS_BODY },
            { path: '/sw.js', expected: SW_BODY },
            { path: '/manifest.webmanifest', expected: MANIFEST_BODY },
            { path: '/sessions/abc', expected: HTML_BODY }
        ]

        for (const testCase of cases) {
            const res = await app.request(testCase.path, {
                headers: { 'Accept-Encoding': 'gzip, br' }
            })
            expect(res.status).toBe(200)
            expect(res.headers.get('Content-Encoding')).toBe('gzip')
            expect((res.headers.get('Vary') ?? '').toLowerCase()).toContain('accept-encoding')

            const compressed = Buffer.from(await res.arrayBuffer())
            expect(compressed.byteLength).toBeLessThan(Buffer.byteLength(testCase.expected))
            expect(zlib.gunzipSync(compressed).toString('utf8')).toBe(testCase.expected)
        }
    })

    it('honors gzip;q=0 and omitted Accept-Encoding while still sending Vary: Accept-Encoding', async () => {
        const app = buildApp(mode)

        const refused = await app.request('/assets/index-test.js', {
            headers: { 'Accept-Encoding': 'gzip;q=0' }
        })
        expect(refused.status).toBe(200)
        expect(refused.headers.get('Content-Encoding')).toBeNull()
        expect((refused.headers.get('Vary') ?? '').toLowerCase()).toContain('accept-encoding')
        expect(await refused.text()).toBe(JS_BODY)

        const plain = await app.request('/assets/index-test.js')
        expect(plain.status).toBe(200)
        expect(plain.headers.get('Content-Encoding')).toBeNull()
        expect((plain.headers.get('Vary') ?? '').toLowerCase()).toContain('accept-encoding')
        expect(await plain.text()).toBe(JS_BODY)
    })

    it('leaves already-compressed binary PNG and WOFF2 assets uncompressed', async () => {
        const app = buildApp(mode)

        const pngRes = await app.request('/pwa-192x192.png', {
            headers: { 'Accept-Encoding': 'gzip' }
        })
        expect(pngRes.status).toBe(200)
        expect(pngRes.headers.get('Content-Encoding')).toBeNull()
        expect(new Uint8Array(await pngRes.arrayBuffer())).toEqual(PNG_BYTES)

        const woffRes = await app.request('/assets/fonts/test.woff2', {
            headers: { 'Accept-Encoding': 'gzip' }
        })
        expect(woffRes.status).toBe(200)
        expect(woffRes.headers.get('Content-Encoding')).toBeNull()
        expect(new Uint8Array(await woffRes.arrayBuffer())).toEqual(WOFF2_BYTES)
    })

    it('sets immutable cache for /assets/*, no-store for /sw.js, and no-cache for HTML and manifest', async () => {
        const app = buildApp(mode)

        const swRes = await app.request('/sw.js')
        expect(swRes.status).toBe(200)
        expect(swRes.headers.get('Cache-Control')).toBe('no-store, no-cache, must-revalidate')
        expect(swRes.headers.get('CDN-Cache-Control')).toBe('no-store')
        expect(swRes.headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store')

        const jsRes = await app.request('/assets/index-test.js')
        expect(jsRes.status).toBe(200)
        expect(jsRes.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')

        for (const path of ['/', '/index.html', '/manifest.webmanifest', '/sessions/abc']) {
            const res = await app.request(path)
            expect(res.status).toBe(200)
            expect(res.headers.get('Cache-Control')).toBe('no-cache')
        }
    })

    it('returns 404 for missing /assets/* on GET and HEAD instead of falling through to index.html', async () => {
        const app = buildApp(mode)

        for (const method of ['GET', 'HEAD'] as const) {
            const missingAsset = await app.request('/assets/stale-chunk.js', { method })
            expect(missingAsset.status).toBe(404)

            const spaRoute = await app.request('/sessions/abc', { method })
            expect(spaRoute.status).toBe(200)
            expect(spaRoute.headers.get('Content-Type')).toContain('text/html')
            expect(spaRoute.headers.get('Cache-Control')).toBe('no-cache')
        }
    })
})

function cspDirectives(response: Response): Map<string, string> {
    const header = response.headers.get('Content-Security-Policy') ?? ''
    const directives = new Map<string, string>()
    for (const part of header.split(';')) {
        const [name, ...values] = part.trim().split(/\s+/)
        if (name) directives.set(name, values.join(' '))
    }
    return directives
}

function expectBaseSecurityHeaders(response: Response): void {
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    const permissions = response.headers.get('Permissions-Policy') ?? ''
    for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) {
        expect(permissions).toContain(`${feature}=()`)
    }
    expect(permissions).not.toContain('fullscreen')
    // HSTS comes from Cloudflare, not from the hub.
    expect(response.headers.get('Strict-Transport-Security')).toBeNull()
}

function expectAppShellPolicy(response: Response): void {
    expectBaseSecurityHeaders(response)
    expect(response.headers.get('X-Frame-Options')).toBe('DENY')
    const csp = cspDirectives(response)
    expect(csp.get('default-src')).toBe("'self'")
    expect(csp.get('script-src')).toBe("'self'")
    expect(csp.get('style-src')).toBe("'self' 'unsafe-inline'")
    expect(csp.get('img-src')).toBe("'self' data: blob: https:")
    expect(csp.get('font-src')).toBe("'self' data:")
    expect(csp.get('connect-src')).toBe("'self' blob: data: ws://hub.test:3006 wss://hub.test:3006")
    expect(csp.get('worker-src')).toBe("'self'")
    expect(csp.get('manifest-src')).toBe("'self'")
    expect(csp.get('object-src')).toBe("'none'")
    expect(csp.get('base-uri')).toBe("'self'")
    expect(csp.get('form-action')).toBe("'self'")
    expect(csp.get('frame-ancestors')).toBe("'none'")
}

describe.each(['embeddedAssetMap', 'distDir'] as const)('security headers (%s)', (mode) => {
    const host = { Host: 'hub.test:3006' }

    it('sets the app shell policy on the SPA shell and static assets', async () => {
        const app = buildApp(mode)
        for (const path of ['/', '/sessions/abc', '/assets/index-test.js', '/sw.js', '/manifest.webmanifest']) {
            const res = await app.request(path, { headers: host })
            expect(res.status).toBe(200)
            expectAppShellPolicy(res)
        }
    })

    it('sets the same headers on API responses, including errors', async () => {
        const app = buildApp(mode)

        const health = await app.request('/health', { headers: host })
        expect(health.status).toBe(200)
        expectAppShellPolicy(health)

        const unauthorized = await app.request('/api/sessions', { headers: host })
        expect(unauthorized.status).toBe(401)
        expect(unauthorized.headers.get('Content-Type')).toContain('application/json')
        expectAppShellPolicy(unauthorized)
    })

    it('keeps assetlinks.json a plain JSON document', async () => {
        const app = buildApp(mode)
        const res = await app.request('/.well-known/assetlinks.json', { headers: host })
        expect(res.status).toBe(200)
        expect(res.headers.get('Content-Type')).toContain('application/json')
        expect(Array.isArray(await res.json())).toBe(true)
        expectAppShellPolicy(res)
    })

    it('serves the HTML preview host sandboxed and frameable by HAPI only', async () => {
        const app = buildApp(mode)
        const res = await app.request('/html-preview.html', { headers: host })
        expect(res.status).toBe(200)
        expect(await res.text()).toBe(PREVIEW_HOST_BODY)
        expectBaseSecurityHeaders(res)
        expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN')
        expect(res.headers.get('Cache-Control')).toBe('no-cache')
        const csp = cspDirectives(res)
        expect(csp.get('sandbox')).toBe('allow-scripts')
        expect(csp.get('frame-ancestors')).toBe("'self'")
        // Previewed pages keep their own scripts: no script-src restriction.
        expect(csp.has('script-src')).toBe(false)
        expect(csp.has('default-src')).toBe(false)
    })
})

describe.each(['embeddedAssetMap', 'distDir'] as const)('health version probe (%s)', (mode) => {
    it('reports version and web build id with no-store and nothing else new', async () => {
        const app = buildApp(mode)
        const res = await app.request('/health')
        expect(res.status).toBe(200)
        expect(res.headers.get('Cache-Control')).toBe('no-store')
        const body = await res.json() as Record<string, unknown>
        expect(body.version).toBe(APP_VERSION)
        expect(body.webBuildId).toMatch(/^[0-9a-f]{12}$/)
        expect(Object.keys(body).sort()).toEqual(['capabilities', 'protocolVersion', 'status', 'version', 'webBuildId'])
    })

    it('marks missing /assets/* 404s as no-store', async () => {
        const app = buildApp(mode)
        const res = await app.request('/assets/missing-chunk.js')
        expect(res.status).toBe(404)
        expect(res.headers.get('Cache-Control')).toBe('no-store')
    })
})

describe('health web build id', () => {
    it('changes when the dist build changes', async () => {
        const app = buildApp('distDir')
        const first = (await (await app.request('/health')).json() as { webBuildId: string }).webBuildId
        const again = (await (await app.request('/health')).json() as { webBuildId: string }).webBuildId
        expect(again).toBe(first)

        const extra = writeFixture('/assets/index-next.js', JS_BODY)
        try {
            const next = (await (await app.request('/health')).json() as { webBuildId: string }).webBuildId
            expect(next).not.toBe(first)
        } finally {
            rmSync(extra)
        }
    })

    it('differs between builds with different embedded assets', async () => {
        const app = buildApp('embeddedAssetMap')
        const first = (await (await app.request('/health')).json() as { webBuildId: string }).webBuildId
        const extended = new Map(embeddedAssetMap)
        extended.set('/assets/extra.js', { path: '/assets/extra.js', sourcePath: embeddedAssetMap.get('/assets/index-test.js')!.sourcePath, mimeType: 'text/javascript' })
        const other = createWebApp({
            getSyncEngine: () => null,
            getSseManager: () => null,
            getVisibilityTracker: () => null,
            jwtSecret: JWT_SECRET,
            store: newStore(),
            vapidPublicKey: 'test-vapid-public-key',
            embeddedAssetMap: extended
        })
        const second = (await (await other.request('/health')).json() as { webBuildId: string }).webBuildId
        expect(second).not.toBe(first)
    })
})
