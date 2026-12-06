import { describe, expect, it } from 'vitest'
import { en } from '@/lib/locales'
import { ApiError, ApiTimeoutError } from '@/api/client'
import { isRequestCancelled, isRequestTimeout, requestFailureMessage } from './requestFailure'

const english: Record<string, string> = en

function t(key: string, params?: Record<string, string | number>): string {
    const template = english[key]
    if (template === undefined) throw new Error(`missing key ${key}`)
    return template.replace(/\{(\w+)\}/g, (_match: string, name: string) => String(params?.[name] ?? `{${name}}`))
}

describe('requestFailureMessage', () => {
    it('says in the page\'s words, and for how long it waited, of a request it stopped waiting for', () => {
        const error = new ApiTimeoutError('DELETE', 30_000)
        expect(isRequestTimeout(error)).toBe(true)
        expect(requestFailureMessage(error, 'fallback', t)).toBe(english['request.noAnswer']?.replace('{seconds}', '30'))
    })

    it('says the server could not be reached of what fetch reports as a TypeError, not fetch\'s own words', () => {
        expect(requestFailureMessage(new TypeError('Failed to fetch'), 'fallback', t)).toBe(english['request.unreachable'])
    })

    it('keeps the hub\'s own sentence when it refused', () => {
        const body = JSON.stringify({ error: 'Session is not connected to the hub, so the answer cannot be delivered.', code: 'rpc_target_missing' })
        const refused = new ApiError(`HTTP 503 Service Unavailable: ${body}`, 503, 'rpc_target_missing', body)
        expect(requestFailureMessage(refused, 'fallback', t)).toBe('Session is not connected to the hub, so the answer cannot be delivered.')
    })

    // SOF-98: a proxy in front of the hub (Cloudflare) answers a 502 with its own HTML page.
    it('never puts an HTML error page on screen, and says a short sentence for a 5xx without JSON', () => {
        const html = '<!DOCTYPE html><html><head><title>techkev.de | 502: Bad gateway</title></head></html>'
        const proxied = new ApiError(`HTTP 502 Bad Gateway: ${html}`, 502, undefined, html)
        const expected = english['request.serverError']?.replace('{status}', '502')
        expect(requestFailureMessage(proxied, 'fallback', t)).toBe(expected)
        // …also when the caller's fallback is the raw error itself
        expect(requestFailureMessage(proxied, String(proxied), t)).toBe(expected)
        const plain = new ApiError('HTTP 404 Not Found: <html>gone</html>', 404, undefined, '<html>gone</html>')
        expect(requestFailureMessage(plain, String(plain), t)).toBe(english['request.serverError']?.replace('{status}', '404'))
        expect(requestFailureMessage(plain, 'fallback', t)).toBe('fallback')
    })

    it('says nothing of a request the caller cancelled', () => {
        const cancelled = new DOMException('Aborted', 'AbortError')
        expect(isRequestCancelled(cancelled)).toBe(true)
        expect(requestFailureMessage(cancelled, 'fallback', t)).toBe('fallback')
    })

    it('keeps what other errors say of themselves, and the fallback when they say nothing', () => {
        expect(requestFailureMessage(new Error('Session expired. Please sign in again.'), 'fallback', t)).toBe('Session expired. Please sign in again.')
        expect(requestFailureMessage(undefined, 'fallback', t)).toBe('fallback')
    })
})
