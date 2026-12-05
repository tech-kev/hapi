import type { Context, MiddlewareHandler } from 'hono'
import { secureHeaders } from 'hono/secure-headers'

/**
 * Host page for workspace HTML previews (web/public/html-preview.html). It
 * runs untrusted page scripts in a nested srcdoc iframe, which inherits the
 * host's CSP, so it gets its own policy instead of the app shell's.
 */
export const HTML_PREVIEW_HOST_PATH = '/html-preview.html'

// Browser features HAPI never uses. Fullscreen (HTML preview), clipboard and
// WebAuthn stay at the browser default (self). Only features Chromium knows:
// unknown names (e.g. bluetooth, browsing-topics) log a console warning.
const PERMISSIONS_POLICY = {
    accelerometer: [],
    camera: [],
    displayCapture: [],
    geolocation: [],
    gyroscope: [],
    hid: [],
    magnetometer: [],
    microphone: [],
    midi: [],
    payment: [],
    serial: [],
    usb: []
}

/**
 * Same-origin WebSocket sources (Socket.IO terminal). CSP3 lets 'self' match
 * ws:/wss: on the same host, but older Safari releases did not, so list the
 * request host explicitly. Socket.IO also falls back to polling.
 */
function sameOriginWebSocketSources(c: Context): string {
    const host = c.req.header('host')
    if (!host || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) {
        return ''
    }
    return `ws://${host} wss://${host}`
}

const COMMON_OPTIONS = {
    // HSTS is set by Cloudflare in front of the hub; LAN access is plain HTTP.
    strictTransportSecurity: false,
    // Mixing origin- and site-keyed pages (SW-cached shell, preview host)
    // only produced console warnings; nothing here relies on it.
    originAgentCluster: false,
    xFrameOptions: 'DENY',
    referrerPolicy: 'strict-origin-when-cross-origin',
    permissionsPolicy: PERMISSIONS_POLICY
} as const

const appShellHeaders = secureHeaders({
    ...COMMON_OPTIONS,
    contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        // No inline scripts: web/index.html loads /boot.js instead.
        scriptSrc: ["'self'"],
        // React style attributes, KaTeX, Mermaid SVG and xterm set inline styles.
        styleSrc: ["'self'", "'unsafe-inline'"],
        // https: for remote images that chat/file markdown renders on purpose.
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        fontSrc: ["'self'", 'data:'],
        // blob:/data: for image inlining (share-as-image export).
        connectSrc: ["'self'", 'blob:', 'data:', sameOriginWebSocketSources],
        mediaSrc: ["'self'", 'blob:', 'data:'],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        frameSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"]
    }
})

const htmlPreviewHostHeaders = secureHeaders({
    ...COMMON_OPTIONS,
    // Framed by the HAPI app (and its about:blank preview tab) only.
    xFrameOptions: 'SAMEORIGIN',
    contentSecurityPolicy: {
        // Always an opaque origin, even when opened top-level: previewed
        // pages never get HAPI's origin, storage or cookies.
        sandbox: ['allow-scripts'],
        frameAncestors: ["'self'"]
    }
})

/** Global security headers for app shell, static assets and API responses. */
export function createSecurityHeadersMiddleware(): MiddlewareHandler {
    return async (c, next) => {
        if (c.req.path === HTML_PREVIEW_HOST_PATH) {
            return await htmlPreviewHostHeaders(c, next)
        }
        return await appShellHeaders(c, next)
    }
}
