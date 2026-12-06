import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type ApiClient } from '@/api/client'
import type { ForceStopResponse } from '@hapi/protocol/schemas'
import { STOP_FORCE_AFTER_MS, stopIsOver, useStopSession, type UseStopSessionInput } from './useStopSession'

type Toast = { key?: string; title: string; body: string; action?: { label: string; onClick: () => void }; durationMs: number | null }

const mocks = vi.hoisted(() => ({
    addToast: vi.fn(),
    dismissToast: vi.fn(),
    toasts: [] as Toast[],
    translate: vi.fn((key: string, params?: Record<string, string | number>) => (
        params ? `${key}:${JSON.stringify(params)}` : key
    )),
}))

vi.mock('@/lib/use-translation', () => ({ useTranslation: () => ({ t: mocks.translate }) }))
vi.mock('@/lib/toast-context', () => ({
    useOptionalToast: () => ({ toasts: mocks.toasts, addToast: mocks.addToast, dismissToast: mocks.dismissToast }),
}))

const abortFailsWith = (status: number, code: string) => {
    const api = { abortSession: vi.fn(), forceStopSession: vi.fn() } as unknown as ApiClient
    vi.mocked(api.abortSession).mockRejectedValue(new ApiError(`HTTP ${status}`, status, code))
    return api
}
const stopped: ForceStopResponse = { ok: true, outcome: 'aborted' }

/** Was der Hub über die Session sagt: `running` ist sein Wort dafür, ob der Turn läuft. */
function setup(overrides: Partial<UseStopSessionInput> = {}, apiOverride?: ApiClient) {
    const api = apiOverride ?? {
        abortSession: vi.fn().mockResolvedValue(undefined),
        forceStopSession: vi.fn().mockResolvedValue(stopped),
    } as unknown as ApiClient
    const onAborted = vi.fn()
    const view = renderHook((props: Partial<UseStopSessionInput>) => useStopSession({
        api,
        sessionId: 'session-1',
        running: true,
        canKill: true,
        onAborted,
        ...props,
    }), { initialProps: overrides })
    const rerender = (props: Partial<UseStopSessionInput>) => act(() => { view.rerender({ ...overrides, ...props }) })
    const settled = async () => { await act(async () => {}) }
    const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    return { ...view, api, onAborted, rerender, settled, pass }
}

const notice = (): Toast | undefined => mocks.addToast.mock.calls.at(-1)?.[0] as Toast | undefined

describe('useStopSession (SOF-60)', () => {
    beforeEach(() => {
        mocks.addToast.mockReset()
        mocks.dismissToast.mockReset()
        mocks.toasts = []
        vi.useFakeTimers()
    })
    afterEach(() => {
        vi.useRealTimers()
    })

    it('zeigt „wird gestoppt“ sofort, bevor der Hub antwortet; ein zweites Stopp tut nichts', async () => {
        let answer!: () => void
        const api = { abortSession: vi.fn(() => new Promise<void>((resolve) => { answer = resolve })), forceStopSession: vi.fn() } as unknown as ApiClient
        const h = setup({}, api)
        expect(h.result.current.phase).toBeNull()
        expect(mocks.addToast).not.toHaveBeenCalled()

        act(() => { h.result.current.stop() })
        expect(h.result.current.phase).toBe('stopping')
        expect(h.result.current.busy).toBe(true)
        expect(notice()).toMatchObject({
            key: 'stop:session-1',
            title: 'stopNotice.stopping',
            body: 'stopNotice.stoppingBody',
            action: { label: 'stopNotice.force' },
            durationMs: null,
        })
        act(() => { h.result.current.stop() })
        expect(api.abortSession).toHaveBeenCalledTimes(1)

        // Der Hub hat den Abbruch angenommen. Das allein heißt noch nicht gestoppt.
        await act(async () => { answer() })
        expect(h.onAborted).toHaveBeenCalledTimes(1)
        expect(h.result.current.phase).toBe('stopping')
        expect(api.forceStopSession).not.toHaveBeenCalled()
    })

    it('ist gestoppt, wenn der Hub den Turn als beendet meldet; der Hinweis geht von selbst', async () => {
        const h = setup()
        act(() => { h.result.current.stop() })
        await h.settled()
        h.rerender({ running: false })
        expect(h.result.current.phase).toBe('stopped')
        expect(h.result.current.busy).toBe(false)
        expect(notice()).toMatchObject({ title: 'stopNotice.stopped', body: '', durationMs: 2_000 })
        expect(vi.mocked(h.api.forceStopSession)).not.toHaveBeenCalled()
    })

    it('erzwingt den Stopp nach fünf Sekunden', async () => {
        let answer!: (response: ForceStopResponse) => void
        const api = {
            abortSession: vi.fn().mockResolvedValue(undefined),
            forceStopSession: vi.fn(() => new Promise<ForceStopResponse>((resolve) => { answer = resolve })),
        } as unknown as ApiClient
        const h = setup({}, api)
        act(() => { h.result.current.stop() })
        await h.pass(STOP_FORCE_AFTER_MS - 1)
        expect(h.result.current.phase).toBe('stopping')
        await h.pass(1)
        expect(h.result.current.phase).toBe('forcing')
        expect(notice()).toMatchObject({ title: 'stopNotice.forcing', durationMs: null })
        expect(vi.mocked(h.api.forceStopSession)).toHaveBeenCalledWith('session-1', { kill: true })
        expect(h.result.current.busy).toBe(true)

        await act(async () => { answer({ ok: true, outcome: 'killed' }) })
        expect(h.result.current.phase).toBe('forced')
        expect(notice()).toMatchObject({ title: 'stopNotice.forced', body: 'stopNotice.forcedBody', durationMs: 8_000 })
    })

    it('beendet den Prozess nur, wenn die Session sich fortsetzen lässt', async () => {
        const h = setup({ canKill: false })
        act(() => { h.result.current.stop() })
        await h.pass(STOP_FORCE_AFTER_MS)
        expect(vi.mocked(h.api.forceStopSession)).toHaveBeenCalledWith('session-1', { kill: false })
    })

    it('erzwingt sofort, wenn der Abbruch die CLI nicht erreicht (503 rpc_target_missing / engine_unresponsive)', async () => {
        for (const code of ['rpc_target_missing', 'engine_unresponsive']) {
            const api = abortFailsWith(503, code)
            vi.mocked(api.forceStopSession).mockResolvedValue({ ok: true, outcome: 'killed' })
            const h = setup({}, api)
            act(() => { h.result.current.stop() })
            await h.settled()
            expect(h.result.current.phase).toBe('forced')
            expect(api.forceStopSession).toHaveBeenCalledTimes(1)
            h.unmount()
        }
    })

    it('eine Session, die der Hub schon inaktiv nennt, ist gestoppt', async () => {
        const api = abortFailsWith(409, 'session_inactive')
        const h = setup({}, api)
        act(() => { h.result.current.stop() })
        await h.settled()
        expect(h.result.current.phase).toBe('stopped')
        expect(api.forceStopSession).not.toHaveBeenCalled()
    })

    it('„Stopp erzwingen“ im Hinweis beendet den Prozess sofort, nur einmal', () => {
        const h = setup()
        act(() => { h.result.current.stop() })
        act(() => { h.result.current.force() })
        expect(h.result.current.phase).toBe('forcing')
        act(() => { h.result.current.force() })
        expect(vi.mocked(h.api.forceStopSession)).toHaveBeenCalledTimes(1)
    })

    it.each([
        ['already-idle', 'stopped', 2_000], ['aborted', 'stopped', 2_000], ['killed', 'forced', 8_000], ['detached', 'detached', 8_000],
    ] as const)('zeigt „%s“ des Hubs als %s', async (outcome, phase, durationMs) => {
        const h = setup()
        vi.mocked(h.api.forceStopSession).mockResolvedValue({ ok: true, outcome })
        act(() => { h.result.current.stop() })
        await h.pass(STOP_FORCE_AFTER_MS)
        await h.settled()
        expect(h.result.current.phase).toBe(phase)
        expect(notice()).toMatchObject({ title: `stopNotice.${phase}`, durationMs })
        expect(stopIsOver(phase)).toBe(true)
        expect(h.result.current.busy).toBe(false)
    })

    it('ein gescheiterter Stopp wird gemeldet, mit Grund, und lässt sich erneut anfordern', async () => {
        const h = setup()
        vi.mocked(h.api.forceStopSession).mockRejectedValueOnce(new Error('hub gone'))
        act(() => { h.result.current.stop() })
        await h.pass(STOP_FORCE_AFTER_MS)
        await h.settled()
        expect(h.result.current.phase).toBe('failed')
        expect(notice()).toMatchObject({ title: 'stopNotice.failed', body: 'hub gone', action: { label: 'stopNotice.retry' }, durationMs: null })

        act(() => { notice()?.action?.onClick() })
        expect(h.result.current.phase).toBe('forcing')
        await h.settled()
        expect(h.result.current.phase).toBe('stopped')
        expect(vi.mocked(h.api.forceStopSession)).toHaveBeenCalledTimes(2)
    })

    it('eine Session, die doch noch stoppt, bleibt nicht als gescheitert stehen', async () => {
        const api = abortFailsWith(503, 'rpc_target_missing')
        vi.mocked(api.forceStopSession).mockRejectedValue(new Error('hub gone'))
        const h = setup({}, api)
        act(() => { h.result.current.stop() })
        await h.settled()
        expect(h.result.current.phase).toBe('failed')
        h.rerender({ running: false })
        expect(h.result.current.phase).toBe('stopped')
    })

    it('„hier als gestoppt markiert“ bleibt stehen, wenn der Turn mit seiner Maschine zurückkommt', async () => {
        const api = abortFailsWith(503, 'rpc_target_missing')
        vi.mocked(api.forceStopSession).mockResolvedValue({ ok: true, outcome: 'detached' })
        const h = setup({}, api)
        act(() => { h.result.current.stop() })
        await h.settled()
        expect(h.result.current.phase).toBe('detached')
        mocks.dismissToast.mockClear()
        h.rerender({ running: false })
        h.rerender({ running: true })
        expect(h.result.current.phase).toBe('detached')
        expect(mocks.dismissToast).not.toHaveBeenCalled()
        act(() => { h.result.current.stop() })
        expect(h.result.current.phase).toBe('stopping')
    })

    it('der Hinweis einer gestoppten Session ist vorbei, sobald der Agent wieder arbeitet', async () => {
        const h = setup()
        act(() => { h.result.current.stop() })
        await h.settled()
        h.rerender({ running: false })
        mocks.dismissToast.mockClear()
        h.rerender({ running: true })
        expect(h.result.current.phase).toBeNull()
        expect(mocks.dismissToast).toHaveBeenCalledWith('stop:session-1')
    })

    it('ein weggeklickter Hinweis bleibt für diesen Stopp weg, ein Scheitern wird trotzdem gemeldet', async () => {
        let answer!: () => void
        const api = {
            abortSession: vi.fn(() => new Promise<void>((_resolve, reject) => { answer = () => reject(new ApiError('HTTP 503', 503, 'rpc_target_missing')) })),
            forceStopSession: vi.fn().mockRejectedValue(new Error('hub gone')),
        } as unknown as ApiClient
        const h = setup({}, api)
        act(() => { h.result.current.stop() })
        mocks.toasts = [{ key: 'stop:session-1', title: 'stopNotice.stopping', body: '', durationMs: null }]
        h.rerender({})
        mocks.toasts = []
        mocks.addToast.mockClear()
        h.rerender({})
        expect(mocks.addToast).not.toHaveBeenCalled()
        await act(async () => { answer() })
        await h.settled()
        expect(h.result.current.phase).toBe('failed')
        expect(notice()).toMatchObject({ title: 'stopNotice.failed', action: { label: 'stopNotice.retry' } })
    })

    it('behält den Hinweis, wenn sein eigener Button gedrückt wird', async () => {
        let answer!: (response: ForceStopResponse) => void
        const api = {
            abortSession: vi.fn().mockResolvedValue(undefined),
            forceStopSession: vi.fn(() => new Promise<ForceStopResponse>((resolve) => { answer = resolve })),
        } as unknown as ApiClient
        const h = setup({}, api)
        act(() => { h.result.current.stop() })
        mocks.toasts = [{ key: 'stop:session-1', title: 'stopNotice.stopping', body: '', durationMs: null }]
        h.rerender({})
        await act(async () => {
            mocks.toasts = []
            h.result.current.force()
        })
        expect(notice()?.title).toBe('stopNotice.forcing')
        await act(async () => { answer({ ok: true, outcome: 'killed' }) })
        expect(notice()?.title).toBe('stopNotice.forced')
    })

    it('ohne API scheitert der Stopp sofort', async () => {
        const h = setup({ api: null })
        act(() => { h.result.current.stop() })
        await h.settled()
        expect(h.result.current.phase).toBe('failed')
    })

    it('der Hinweis geht mit der Ansicht', () => {
        const h = setup()
        act(() => { h.result.current.stop() })
        h.unmount()
        expect(mocks.dismissToast).toHaveBeenCalledWith('stop:session-1')
    })
})
