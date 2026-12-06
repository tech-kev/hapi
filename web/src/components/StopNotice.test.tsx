import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StopPhase } from '@/hooks/useStopSession'
import { stopNoticeFor } from './StopNotice'

const t = (key: string) => key
const actions = { force: vi.fn(), retry: vi.fn() }
const view = (phase: StopPhase) => stopNoticeFor(phase, actions, t)

describe('Hinweis zu einem Stopp (SOF-60)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it.each([
        ['stopping', 'stopNotice.stopping', 'stopNotice.stoppingBody', 'stopNotice.force', 'force'],
        ['forcing', 'stopNotice.forcing', '', undefined, undefined],
        ['failed', 'stopNotice.failed', '', 'stopNotice.retry', 'retry'],
    ] as const)('solange %s: bleibt stehen und bietet an, was es zu tun gibt', (phase, title, body, label, handler) => {
        const notice = view(phase)
        expect(notice.title).toBe(title)
        expect(notice.body).toBe(body)
        expect(notice.durationMs).toBeNull()
        if (label === undefined || handler === undefined) {
            expect(notice.action).toBeUndefined()
            return
        }
        expect(notice.action?.label).toBe(label)
        notice.action?.onClick()
        expect(actions[handler]).toHaveBeenCalledTimes(1)
    })

    it.each([
        ['stopped', 'stopNotice.stopped', '', 2_000],
        ['forced', 'stopNotice.forced', 'stopNotice.forcedBody', 8_000],
        ['detached', 'stopNotice.detached', 'stopNotice.detachedBody', 8_000],
    ] as const)('ist die Session %s, sagt er das und geht von selbst', (phase, title, body, durationMs) => {
        expect(view(phase)).toEqual({ title, body, durationMs })
    })
})
