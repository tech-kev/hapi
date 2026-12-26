import type { MiddlewareHandler } from 'hono'
import { verifyWebJwt, type WebSessionCheck } from '../authTokens'

export type WebAppEnv = {
    Bindings: {
        disableRequestIdleTimeout?: (request: Request) => void
    }
    Variables: {
        userId: number
        namespace: string
        /** Id of the sign-in (refresh token) the request's JWT is bound to. */
        authSessionId: string
    }
}

/** Login flow endpoints that run before a JWT exists. */
const PUBLIC_AUTH_PATHS = new Set([
    '/api/auth/status',
    '/api/auth/login',
    '/api/auth/refresh',
    '/api/auth/logout',
    '/api/auth/passkey/login/options',
    '/api/auth/passkey/login/verify'
])

export function isPublicAuthPath(path: string): boolean {
    return PUBLIC_AUTH_PATHS.has(path)
}

export function createAuthMiddleware(jwtSecret: Uint8Array, isSessionActive: WebSessionCheck): MiddlewareHandler<WebAppEnv> {
    return async (c, next) => {
        const path = c.req.path
        if (isPublicAuthPath(path)) {
            await next()
            return
        }

        const authorization = c.req.header('authorization')
        const tokenFromHeader = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined
        const tokenFromQuery = path === '/api/events' ? c.req.query().token : undefined
        const token = tokenFromHeader ?? tokenFromQuery

        if (!token) {
            return c.json({ error: 'Missing authorization token' }, 401)
        }

        const claims = await verifyWebJwt(jwtSecret, token, isSessionActive)
        if (!claims) {
            return c.json({ error: 'Invalid token' }, 401)
        }
        c.set('userId', claims.uid)
        c.set('namespace', claims.ns)
        c.set('authSessionId', claims.sid)
        await next()
        return
    }
}
