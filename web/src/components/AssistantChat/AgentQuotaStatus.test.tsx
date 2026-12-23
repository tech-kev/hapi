import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentQuotaBucket, AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import { I18nProvider } from '@/lib/i18n-context'
import {
    AgentQuotaStatus,
    clearPassedReset,
    formatCompactCountdown,
    formatLongCountdown,
    QuotaResetProbe,
    selectComposerQuotaBuckets,
    selectLimitResetAt,
    selectNextResetAt
} from './AgentQuotaStatus'

const getMachineAgentQuotasMock = vi.fn<(machineId: string, refresh?: boolean) => Promise<AgentQuotasResponse>>()
// Stable like the app's ApiClient instance, so effects depending on it do not re-run on every render.
const apiMock = { getMachineAgentQuotas: getMachineAgentQuotasMock }

vi.mock('@/lib/app-context', () => ({
    useAppContext: () => ({
        api: apiMock,
        token: 't',
        baseUrl: 'http://localhost'
    })
}))

function bucket(overrides: Partial<AgentQuotaBucket> & Pick<AgentQuotaBucket, 'id'>): AgentQuotaBucket {
    return {
        label: overrides.id,
        group: null,
        window: null,
        usedPercent: 0,
        remainingPercent: 100,
        resetsAt: null,
        ...overrides
    }
}

const response: AgentQuotasResponse = {
    fetchedAt: 0,
    accounts: [
        {
            agent: 'claude',
            available: true,
            status: 'ok',
            buckets: [
                bucket({ id: 'claude-seven_day', label: 'Weekly (7d)', window: 'weekly', usedPercent: 40.4, remainingPercent: 59.6 }),
                bucket({ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: 12, remainingPercent: 88 }),
                bucket({ id: 'claude-seven_day_opus', window: 'seven_day_opus', usedPercent: 99, remainingPercent: 1 })
            ],
            updatedAt: 0
        },
        {
            agent: 'codex' as never,
            available: true,
            status: 'ok',
            buckets: [
                bucket({ id: 'gpt-primary', group: 'GPT-5 Pro', window: '5h', usedPercent: 70, remainingPercent: 30 }),
                bucket({ id: 'codex-primary', label: 'Weekly (7d)', window: 'weekly', usedPercent: 21, remainingPercent: 79 })
            ],
            updatedAt: 0
        },
        { agent: 'agy' as never, available: false, status: 'unavailable', buckets: [], updatedAt: 0 }
    ]
}

describe('selectComposerQuotaBuckets', () => {
    it('picks the ungrouped 5h then weekly windows of the session agent', () => {
        expect(selectComposerQuotaBuckets(response, 'claude').map((b) => b.id))
            .toEqual(['claude-five_hour', 'claude-seven_day'])
        expect(selectComposerQuotaBuckets(response, 'codex').map((b) => b.id))
            .toEqual(['codex-primary'])
    })

    it('returns nothing for agents without an ok account', () => {
        expect(selectComposerQuotaBuckets(response, 'agy')).toEqual([])
        expect(selectComposerQuotaBuckets(response, 'pi')).toEqual([])
        expect(selectComposerQuotaBuckets(response, null)).toEqual([])
        expect(selectComposerQuotaBuckets(undefined, 'claude')).toEqual([])
    })
})

function staleResponse(resetsAt: number): AgentQuotasResponse {
    return {
        fetchedAt: 0,
        accounts: [{
            agent: 'claude',
            available: true,
            status: 'error',
            note: 'Claude status probe timed out',
            buckets: [bucket({ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: 97, remainingPercent: 3, resetsAt })],
            stale: true,
            bucketsUpdatedAt: 1_000,
            updatedAt: 0
        }]
    }
}

describe('selectComposerQuotaBuckets with a failed probe (SOF-95)', () => {
    it('uses the last known windows the hub filled into a failed probe', () => {
        expect(selectComposerQuotaBuckets(staleResponse(5_000), 'claude').map((b) => b.id)).toEqual(['claude-five_hour'])
    })

    it('returns nothing for a failed probe without windows', () => {
        const failed: AgentQuotasResponse = {
            fetchedAt: 0,
            accounts: [{ agent: 'claude', available: true, status: 'error', note: 'timed out', buckets: [], updatedAt: 0 }]
        }
        expect(selectComposerQuotaBuckets(failed, 'claude')).toEqual([])
    })
})

describe('selectLimitResetAt (SOF-119)', () => {
    const fiveHour = (usedPercent: number, resetsAt: number | null) =>
        bucket({ id: '5h', window: '5h', usedPercent, remainingPercent: 100 - usedPercent, resetsAt })
    const weekly = (usedPercent: number, resetsAt: number | null) =>
        bucket({ id: 'weekly', window: 'weekly', usedPercent, remainingPercent: 100 - usedPercent, resetsAt })

    it('uses the weekly reset when the weekly window is full and the 5h one has none', () => {
        expect(selectLimitResetAt([fiveHour(0, null), weekly(100, 50_000)], 1_000)).toBe(50_000)
    })

    it('takes the later reset when both are ahead', () => {
        expect(selectLimitResetAt([fiveHour(100, 60_000), weekly(100, 50_000)], 1_000)).toBe(60_000)
        expect(selectLimitResetAt([fiveHour(100, 20_000), weekly(100, 50_000)], 1_000)).toBe(50_000)
    })

    it('keeps the 5h reset while the weekly window has room or its reset has passed', () => {
        expect(selectLimitResetAt([fiveHour(40, 9_000), weekly(99, 50_000)], 1_000)).toBe(9_000)
        expect(selectLimitResetAt([fiveHour(0, null), weekly(100, 500)], 1_000)).toBeNull()
    })
})

describe('window resets (SOF-191)', () => {
    const fiveHour = (usedPercent: number, resetsAt: number | null) =>
        bucket({ id: '5h', window: '5h', usedPercent, remainingPercent: 100 - usedPercent, resetsAt })

    it('picks the earliest reset still ahead', () => {
        expect(selectNextResetAt([fiveHour(100, 9_000), fiveHour(40, 5_000), fiveHour(0, null)], 1_000)).toBe(5_000)
        expect(selectNextResetAt([fiveHour(100, 500), fiveHour(0, null)], 1_000)).toBeNull()
    })

    it('empties a window whose reset has passed and keeps the others', () => {
        expect(clearPassedReset(fiveHour(100, 500), 1_000)).toMatchObject({ usedPercent: 0, remainingPercent: 100, resetsAt: null })
        const ahead = fiveHour(100, 5_000)
        expect(clearPassedReset(ahead, 1_000)).toBe(ahead)
    })
})

describe('QuotaResetProbe (SOF-95)', () => {
    afterEach(() => {
        cleanup()
        getMachineAgentQuotasMock.mockReset()
    })

    function renderProbe(onChange: (resetsAt: number | null) => void, queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
        render(
            <QueryClientProvider client={queryClient}>
                <QuotaResetProbe machineId="machine-1" agentFlavor="claude" onChange={onChange} />
            </QueryClientProvider>
        )
        return queryClient
    }

    it('reports the reset time from stale hub data', async () => {
        const resetsAt = Date.now() + 3_600_000
        getMachineAgentQuotasMock.mockResolvedValue(staleResponse(resetsAt))
        const onChange = vi.fn()
        renderProbe(onChange)
        await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(resetsAt))
    })

    it('keeps the last reset time when a refetch fails', async () => {
        const resetsAt = Date.now() + 3_600_000
        getMachineAgentQuotasMock.mockResolvedValueOnce(staleResponse(resetsAt))
        const onChange = vi.fn()
        const queryClient = renderProbe(onChange)
        await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(resetsAt))

        getMachineAgentQuotasMock.mockRejectedValueOnce(new Error('Runner offline'))
        await queryClient.refetchQueries()
        expect(onChange).toHaveBeenLastCalledWith(resetsAt)
    })
})

describe('quota countdown formatting', () => {
    const minute = 60_000
    const hour = 60 * minute
    const day = 24 * hour

    it('keeps the two most significant units and drops a zero tail', () => {
        expect(formatCompactCountdown(2 * day + 14 * hour + 5 * minute)).toBe('2d14h')
        expect(formatCompactCountdown(2 * hour + 13 * minute)).toBe('2h13m')
        expect(formatCompactCountdown(3 * hour)).toBe('3h')
        expect(formatCompactCountdown(35 * minute)).toBe('35m')
        expect(formatCompactCountdown(10_000)).toBe('1m')
    })

    it('spells units out per locale', () => {
        expect(formatLongCountdown(2 * day + 14 * hour, 'zh-CN')).toBe('2天14小时')
        expect(formatLongCountdown(35 * minute, 'zh-CN')).toBe('35分钟')
        expect(formatLongCountdown(2 * day + 14 * hour, 'en')).toBe('2 days 14 hours')
        expect(formatLongCountdown(1 * hour + 1 * minute, 'en')).toBe('1 hour 1 minute')
    })
})

describe('AgentQuotaStatus', () => {
    afterEach(() => {
        cleanup()
        getMachineAgentQuotasMock.mockReset()
    })

    function renderStatus(agentFlavor: string, queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
        return render(
            <QueryClientProvider client={queryClient}>
                <I18nProvider>
                    <AgentQuotaStatus machineId="machine-1" agentFlavor={agentFlavor} />
                </I18nProvider>
            </QueryClientProvider>
        )
    }

    it('shows used percent for the 5h and weekly windows of the session machine', async () => {
        getMachineAgentQuotasMock.mockResolvedValue(response)
        renderStatus('claude')
        const chip = await screen.findByRole('button', { name: '5h 12% · 7d 40%' })
        expect(getMachineAgentQuotasMock).toHaveBeenCalledWith('machine-1')
        // Narrow screens keep only the 5h window on the chip; 7d is sm+ only.
        expect(screen.getByText('5h 12%').className).toBe('')
        expect(chip.textContent).toContain('7d 40%')
        // Too-narrow rows clip the chip instead of letting it overlap neighbouring labels.
        expect(chip.className).toContain('overflow-x-clip')
        // ...and it, not the context meter, absorbs the shrinking.
        expect(chip.className).toContain('shrink-[1000]')
        expect(screen.getByText(/7d 40%/, { selector: 'span.hidden' }).className).toContain('sm:inline')
    })

    it('shows used percent with a reset countdown, and a readable reset time in the popover', async () => {
        const now = Date.now()
        getMachineAgentQuotasMock.mockResolvedValue({
            fetchedAt: now,
            accounts: [{
                agent: 'claude',
                available: true,
                status: 'ok',
                buckets: [
                    bucket({ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: 12, remainingPercent: 88, resetsAt: now + 35 * 60_000 + 1_000 }),
                    bucket({ id: 'claude-seven_day', label: 'Weekly (7d)', window: 'weekly', usedPercent: 40, remainingPercent: 60, resetsAt: now + (2 * 24 + 14) * 3_600_000 + 1_000 })
                ],
                updatedAt: now
            }]
        })
        renderStatus('claude')
        const chip = await screen.findByRole('button', { name: '5h 12% (36m) · 7d 40% (2d14h)' })

        fireEvent.click(chip)
        expect(await screen.findByText(/Resets in 36 minutes/)).toBeTruthy()
        expect(screen.getByText(/Resets in 2 days 14 hours/)).toBeTruthy()
        expect(screen.getByText('12% used')).toBeTruthy()
        expect(screen.getByText('40% used')).toBeTruthy()
    })

    it('shows last known windows with their age when the probe failed', async () => {
        getMachineAgentQuotasMock.mockResolvedValue(staleResponse(Date.now() + 3_600_000))
        renderStatus('claude')
        const chip = await screen.findByRole('button', { name: /^5h 97%/ })
        fireEvent.click(chip)
        expect(await screen.findByText(/the last query failed/)).toBeTruthy()
    })

    it('hides previously loaded quotas once a refetch fails', async () => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        getMachineAgentQuotasMock.mockResolvedValueOnce(response)
        renderStatus('claude', queryClient)
        expect(await screen.findByRole('button', { name: '5h 12% · 7d 40%' })).toBeTruthy()

        getMachineAgentQuotasMock.mockRejectedValueOnce(new Error('Runner offline'))
        await queryClient.refetchQueries()

        await vi.waitFor(() => expect(screen.queryByRole('button')).toBeNull())
    })

    it('re-reads the quotas bypassing the cache right after a reset (SOF-191)', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            const now = Date.now()
            const full: AgentQuotasResponse = {
                fetchedAt: now,
                accounts: [{
                    agent: 'claude',
                    available: true,
                    status: 'ok',
                    buckets: [bucket({ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: 100, remainingPercent: 0, resetsAt: now + 60_000 })],
                    updatedAt: now
                }]
            }
            const fresh: AgentQuotasResponse = {
                ...full,
                accounts: [{ ...full.accounts[0], buckets: [bucket({ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: 3, remainingPercent: 97, resetsAt: now + 60_000 + 5 * 3_600_000 })] }]
            }
            getMachineAgentQuotasMock.mockImplementation(async (_machineId, refresh) => refresh ? fresh : full)
            renderStatus('claude')
            expect(await screen.findByRole('button', { name: '5h 100% (1m)' })).toBeTruthy()
            expect(getMachineAgentQuotasMock).not.toHaveBeenCalledWith('machine-1', true)

            // Re-renders around the reset (the chip's 30 s countdown tick) must not drop the pending re-read.
            await vi.advanceTimersByTimeAsync(66_000)

            await vi.waitFor(() => expect(getMachineAgentQuotasMock).toHaveBeenCalledWith('machine-1', true))
            expect(await screen.findByRole('button', { name: '5h 3% (5h)' })).toBeTruthy()
        } finally {
            vi.useRealTimers()
        }
    })

    it('does not show a window as full once its reset has passed (SOF-191)', async () => {
        const now = Date.now()
        getMachineAgentQuotasMock.mockResolvedValue({
            fetchedAt: now,
            accounts: [{
                agent: 'claude',
                available: true,
                status: 'ok',
                buckets: [
                    bucket({ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: 100, remainingPercent: 0, resetsAt: now - 1_000 }),
                    bucket({ id: 'claude-seven_day', label: 'Weekly (7d)', window: 'weekly', usedPercent: 40, remainingPercent: 60 })
                ],
                updatedAt: now
            }]
        })
        renderStatus('claude')
        expect(await screen.findByRole('button', { name: '5h 0% · 7d 40%' })).toBeTruthy()
    })

    it('renders nothing when the runner cannot report quotas', async () => {
        getMachineAgentQuotasMock.mockRejectedValue(new Error('This runner does not support agent quota inspection yet'))
        const { container } = renderStatus('claude')
        await vi.waitFor(() => expect(getMachineAgentQuotasMock).toHaveBeenCalled())
        expect(container.textContent).toBe('')
    })
})
