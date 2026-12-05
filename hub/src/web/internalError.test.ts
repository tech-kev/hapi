import { describe, expect, it, spyOn } from 'bun:test'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { handleUnhandledError } from './internalError'

function createApp(error: Error) {
    const app = new Hono()
    app.onError(handleUnhandledError)
    const api = new Hono()
    api.get('/boom', () => {
        throw error
    })
    app.route('/api', api)
    return app
}

describe('handleUnhandledError', () => {
    it('returns a generic 500 for unhandled errors and logs the details', async () => {
        const consoleError = spyOn(console, 'error').mockImplementation(() => {})
        try {
            const secret = "ENOENT: no such file or directory, open '/var/lib/hapi/dev/settings.json'"
            const response = await createApp(new Error(secret)).request('/api/boom?token=abc')

            expect(response.status).toBe(500)
            const body = await response.text()
            expect(JSON.parse(body)).toEqual({ error: 'Internal server error' })
            expect(body).not.toContain('/var/lib/hapi')
            expect(consoleError).toHaveBeenCalledTimes(1)
            const logged = consoleError.mock.calls[0]!.map(String).join(' ')
            expect(logged).toContain('GET /api/boom')
            expect(logged).toContain(secret)
            expect(logged).not.toContain('token=abc')
        } finally {
            consoleError.mockRestore()
        }
    })

    it('keeps the response of an HTTPException', async () => {
        const response = await createApp(new HTTPException(413, { message: 'Payload too large' })).request('/api/boom')

        expect(response.status).toBe(413)
        expect(await response.text()).toBe('Payload too large')
    })
})
