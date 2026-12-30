import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionStatusSubagent } from '@/chat/sessionStatus'
import { SessionStatusPanel } from './SessionStatusPanel'

vi.mock('@/lib/use-translation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

afterEach(() => { cleanup(); vi.useRealTimers() })

function panel(subagent: Partial<SessionStatusSubagent>) {
    return render(<SessionStatusPanel data={{ goal: null, tasks: [], terminals: [], subagents: [{
        id: 'child', title: 'Recovered agent', detail: null, state: 'running', startedAt: null, endedAt: null, ...subagent
    }] }} />)
}

describe('SessionStatusPanel elapsed time', () => {
    it.each([
        { state: 'running' as const, startedAt: null, endedAt: null },
        { state: 'error' as const, startedAt: 1_000, endedAt: null }
    ])('omits unknown duration without a ticking timer: %j', subagent => {
        vi.useFakeTimers(); vi.setSystemTime(60_000)
        panel(subagent)
        expect(screen.getByText(`session.status.subagent.${subagent.state}`, { exact: true })).toBeTruthy()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('keeps a known failed duration fixed', () => {
        vi.useFakeTimers(); vi.setSystemTime(60_000)
        panel({ state: 'error', startedAt: 1_000, endedAt: 2_000 })
        const status = screen.getByText(/session.status.subagent.error · /)
        const before = status.textContent
        act(() => { vi.advanceTimersByTime(60_000) })
        expect(status.textContent).toBe(before)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('continues updating a known active duration', () => {
        vi.useFakeTimers(); vi.setSystemTime(60_000)
        panel({ startedAt: 1_000 })
        const status = screen.getByText(/session.status.subagent.running · /)
        const before = status.textContent
        act(() => { vi.advanceTimersByTime(1_000) })
        expect(status.textContent).not.toBe(before)
    })
})

describe('SessionStatusPanel agent output', () => {
    it('opens the output of agents, but not of shell commands', () => {
        const onOpenAgent = vi.fn()
        render(<SessionStatusPanel onOpenAgent={onOpenAgent} data={{ goal: null, tasks: [], subagents: [], terminals: [
            { id: 'a1', type: 'local_agent', command: 'Review backend', cwd: null, startedAt: 1_000, agentCallId: 'call-1' },
            { id: 'b1', type: 'local_bash', command: 'bun run dev', cwd: null, startedAt: 1_000 }
        ] }} />)
        const buttons = screen.getAllByTitle('agentOutput.open')
        expect(buttons).toHaveLength(1)
        fireEvent.click(buttons[0]!)
        expect(onOpenAgent).toHaveBeenCalledWith({ callId: 'call-1', title: 'Review backend' })
    })
})
