import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'

export const INTERNAL_SERVER_ERROR_MESSAGE = 'Internal server error'

/**
 * Log an unexpected hub-side failure with full details. The request path is
 * logged without its query string, so `?token=` never reaches the log.
 */
export function logInternalError(c: Context, error: unknown): void {
    console.error(`[Web] ${c.req.method} ${c.req.path} failed:`, error)
}

/**
 * 500 response for unexpected hub-side failures. Raw exception texts can
 * carry filesystem paths or internals, so they stay in the hub log and the
 * client only sees a generic message.
 */
export function internalErrorResponse(
    c: Context,
    error: unknown,
    message: string = INTERNAL_SERVER_ERROR_MESSAGE,
    extra?: Record<string, unknown>
): Response {
    logInternalError(c, error)
    return c.json({ ...extra, error: message }, 500)
}

/**
 * `app.onError` handler for unhandled route errors. HTTPExceptions keep their
 * intended response (e.g. 413 from bodyLimit); everything else becomes a
 * generic 500 with the details in the hub log.
 */
export function handleUnhandledError(error: Error, c: Context): Response {
    if (error instanceof HTTPException) {
        return error.getResponse()
    }
    return internalErrorResponse(c, error)
}
