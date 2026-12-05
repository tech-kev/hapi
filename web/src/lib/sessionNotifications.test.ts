import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeSessionNotifications, configureSessionViewedReporter, reportSessionViewed } from './sessionNotifications'

function stubServiceWorker(notifications: Array<{ data: unknown; close: () => void }>) {
    Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: { getRegistration: async () => ({ getNotifications: async () => notifications }) },
    })
}

afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('sessionNotifications (SOF-80)', () => {
    it('schließt nur die Web-Push-Benachrichtigungen dieser Session', async () => {
        const own = { data: { sessionId: 's1', type: 'ready' }, close: vi.fn() }
        const other = { data: { sessionId: 's2' }, close: vi.fn() }
        const bare = { data: null, close: vi.fn() }
        stubServiceWorker([own, other, bare])

        await closeSessionNotifications('s1')

        expect(own.close).toHaveBeenCalledTimes(1)
        expect(other.close).not.toHaveBeenCalled()
        expect(bare.close).not.toHaveBeenCalled()
    })

    it('kommt ohne Service Worker aus', async () => {
        Reflect.deleteProperty(navigator, 'serviceWorker')
        await expect(closeSessionNotifications('s1')).resolves.toBeUndefined()
    })

    it('meldet an den Hub-Sender und schluckt Fehler', async () => {
        const send = vi.fn(async () => { throw new Error('offline') })
        const stop = configureSessionViewedReporter(send)
        reportSessionViewed('s1')
        reportSessionViewed('')
        expect(send).toHaveBeenCalledTimes(1)
        expect(send).toHaveBeenCalledWith('s1')
        stop()
        reportSessionViewed('s1')
        expect(send).toHaveBeenCalledTimes(1)
        await Promise.resolve()
    })
})
