import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { ScheduledStop } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { ScheduleStopDialog, parseStopPercent, stopQuotaConditionMet } from './ScheduleStopDialog'
import { ScheduledStopChip, describeScheduledStop } from './ScheduledStopChip'

const translate = (key: string, params?: Record<string, string | number>) => (
    params ? `${key}(${Object.entries(params).map(([name, value]) => `${name}=${value}`).join(',')})` : key
)

vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: translate })
}))

function wrap(children: ReactNode) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

function quotaApi(usedPercent: number): ApiClient {
    return {
        getMachineAgentQuotas: vi.fn(async () => ({
            fetchedAt: Date.now(),
            accounts: [{
                agent: 'claude',
                available: true,
                status: 'ok',
                updatedAt: Date.now(),
                buckets: [{ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent, remainingPercent: 100 - usedPercent }]
            }]
        }))
    } as unknown as ApiClient
}

function renderDialog(props: Partial<Parameters<typeof ScheduleStopDialog>[0]> = {}) {
    const onSchedule = vi.fn(async () => {})
    const onCancelStop = vi.fn(async () => {})
    const onClose = vi.fn()
    render(wrap(
        <ScheduleStopDialog
            isOpen
            onClose={onClose}
            api={quotaApi(30)}
            machineId="machine-1"
            agentFlavor="claude"
            scheduledStop={null}
            onSchedule={onSchedule}
            onCancelStop={onCancelStop}
            {...props}
        />
    ))
    return { onSchedule, onCancelStop, onClose }
}

describe('ScheduleStopDialog (SOF-103)', () => {
    it('parses whole percentages from 1 to 99', () => {
        expect(parseStopPercent('40')).toBe(40)
        expect(parseStopPercent(' 1 ')).toBe(1)
        for (const bad of ['0', '100', '4.5', '', 'x', '-3']) expect(parseStopPercent(bad)).toBeNull()
    })

    it('mirrors the hub condition', () => {
        expect(stopQuotaConditionMet('used', 60, 60)).toBe(true)
        expect(stopQuotaConditionMet('used', 60, 59)).toBe(false)
        expect(stopQuotaConditionMet('remaining', 40, 60)).toBe(true)
        expect(stopQuotaConditionMet('remaining', 40, 59)).toBe(false)
    })

    it('a preset schedules a stop that many minutes from now', async () => {
        const { onSchedule, onClose } = renderDialog()
        const before = Date.now()
        fireEvent.click(screen.getByRole('button', { name: '+30m' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        const trigger = (onSchedule.mock.calls[0] as unknown as [{ type: string; at: number }])[0]
        expect(trigger.type).toBe('time')
        expect(trigger.at - before).toBeGreaterThanOrEqual(30 * 60_000)
        expect(trigger.at - before).toBeLessThan(31 * 60_000)
    })

    it('the limit tab arms a quota stop and shows the current usage', async () => {
        const { onSchedule } = renderDialog()
        fireEvent.click(screen.getByRole('tab', { name: 'scheduledStop.tabLimit' }))
        expect(await screen.findByText(/scheduledStop\.current\(used=30,left=70\)/)).toBeTruthy()
        fireEvent.change(screen.getByLabelText('scheduledStop.mode'), { target: { value: 'used' } })
        fireEvent.change(screen.getByLabelText('scheduledStop.percent'), { target: { value: '60' } })
        fireEvent.click(screen.getByRole('button', { name: 'scheduledStop.apply' }))
        await waitFor(() => expect(onSchedule).toHaveBeenCalledWith({ type: 'quota', window: '5h', mode: 'used', percent: 60 }))
    })

    it('warns when the limit is already reached and refuses a bad percentage', async () => {
        const { onSchedule } = renderDialog()
        fireEvent.click(screen.getByRole('tab', { name: 'scheduledStop.tabLimit' }))
        await screen.findByText(/scheduledStop\.current/)
        fireEvent.change(screen.getByLabelText('scheduledStop.percent'), { target: { value: '80' } })
        expect(screen.getByText('scheduledStop.limitAlreadyMet')).toBeTruthy()
        fireEvent.change(screen.getByLabelText('scheduledStop.percent'), { target: { value: '0' } })
        fireEvent.click(screen.getByRole('button', { name: 'scheduledStop.apply' }))
        expect(screen.getByText('scheduledStop.errorPercent')).toBeTruthy()
        expect(onSchedule).not.toHaveBeenCalled()
    })

    it('opens on the armed stop and can cancel it', async () => {
        const armed: ScheduledStop = {
            sessionId: 's1',
            trigger: { type: 'quota', window: 'weekly', mode: 'remaining', percent: 25 },
            createdAt: 1
        }
        const { onCancelStop, onClose } = renderDialog({ scheduledStop: armed })
        expect((screen.getByLabelText('scheduledStop.window') as HTMLSelectElement).value).toBe('weekly')
        expect((screen.getByLabelText('scheduledStop.percent') as HTMLInputElement).value).toBe('25')
        fireEvent.click(screen.getByRole('button', { name: 'scheduledStop.cancel' }))
        await waitFor(() => expect(onCancelStop).toHaveBeenCalled())
        await waitFor(() => expect(onClose).toHaveBeenCalled())
    })
})

describe('ScheduledStopChip (SOF-103)', () => {
    const t = translate as never

    it('describes what the stop waits for', () => {
        expect(describeScheduledStop({
            sessionId: 's1',
            trigger: { type: 'quota', window: '5h', mode: 'remaining', percent: 40 },
            createdAt: 1,
            lastReading: { usedPercent: 34.4, at: 2 }
        }, t)).toBe('scheduledStop.chipRemaining(window=scheduledStop.window5hShort,percent=40) · scheduledStop.chipReadingLeft(value=66)')
        expect(describeScheduledStop({
            sessionId: 's1',
            trigger: { type: 'quota', window: 'weekly', mode: 'used', percent: 80 },
            createdAt: 1
        }, t)).toBe('scheduledStop.chipUsed(window=scheduledStop.windowWeeklyShort,percent=80)')
        expect(describeScheduledStop({ sessionId: 's1', trigger: { type: 'time', at: Date.now() + 60_000 }, createdAt: 1 }, t))
            .toMatch(/^scheduledStop\.chipTime\(time=/)
    })

    it('opens the dialog and cancels from the chip', () => {
        const onOpen = vi.fn()
        const onCancel = vi.fn()
        render(<ScheduledStopChip
            stop={{ sessionId: 's1', trigger: { type: 'time', at: Date.now() + 60_000 }, createdAt: 1 }}
            onOpen={onOpen}
            onCancel={onCancel}
        />)
        fireEvent.click(screen.getByRole('button', { name: 'scheduledStop.cancel' }))
        expect(onCancel).toHaveBeenCalled()
        fireEvent.click(screen.getByText(/scheduledStop\.chipTime/))
        expect(onOpen).toHaveBeenCalled()
    })
})
