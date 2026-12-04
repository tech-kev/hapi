import { describe, expect, it } from 'vitest'
import { getEventPresentation } from '@/chat/presentation'

describe('model error chat event labels', () => {
    it('renders modelError and modelErrorBridged labels', () => {
        expect(getEventPresentation({
            type: 'modelError',
            kind: 'transport_closed',
            transient: true
        } as never).text).toContain('transport_closed')

        expect(getEventPresentation({
            type: 'modelErrorBridged',
            kind: 'transport_closed',
            auto: true,
            eventId: 'evt-1'
        } as never).text).toContain('auto-bridged')

        expect(getEventPresentation({
            type: 'modelErrorBridged',
            kind: 'transport_closed',
            auto: false,
            eventId: 'evt-1'
        } as never).text).toMatch(/HAPI bridged after/)
    })
})
