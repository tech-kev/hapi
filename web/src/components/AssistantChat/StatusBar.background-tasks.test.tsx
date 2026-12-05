import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import type { SessionStatusTerminal } from '@/chat/sessionStatus'
import { StatusBar } from './StatusBar'

const TASKS: SessionStatusTerminal[] = [
    { id: 'bg-1', type: 'local_bash', command: 'bun run dev', cwd: '/repo/web', startedAt: null },
    { id: 'agent-1', type: 'local_agent', command: 'Review the diff', cwd: null, startedAt: null },
]

function renderStatus(props: {
    thinking?: boolean
    onStop?: (taskId: string) => Promise<void>
    workingSince?: number | null
    tasks?: SessionStatusTerminal[]
    taskCount?: number
} = {}) {
    render(
        <I18nProvider>
            <StatusBar
                active
                thinking={props.thinking ?? false}
                agentState={null}
                backgroundTaskCount={props.taskCount ?? TASKS.length}
                backgroundTasks={props.tasks ?? TASKS}
                onStopBackgroundTask={props.onStop}
                workingSince={props.workingSince}
            />
        </I18nProvider>
    )
}

describe('StatusBar background tasks (SOF-49)', () => {
    it('lists the running tasks when the status is clicked', () => {
        renderStatus()
        fireEvent.click(screen.getByRole('button', { name: '2 background tasks running' }))
        expect(screen.getByRole('dialog')).toBeInTheDocument()
        expect(screen.getByText('bun run dev')).toBeInTheDocument()
        expect(screen.getByText('Shell · /repo/web')).toBeInTheDocument()
        expect(screen.getByText('Review the diff')).toBeInTheDocument()
        expect(screen.getByText('Agent')).toBeInTheDocument()
    })

    it('stops a single task and shows a failure next to it', async () => {
        const onStop = vi.fn()
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error('Claude is not running'))
        renderStatus({ onStop })
        fireEvent.click(screen.getByRole('button', { name: '2 background tasks running' }))
        const [first, second] = screen.getAllByRole('button', { name: 'Stop' })
        await act(async () => { fireEvent.click(first!) })
        expect(onStop).toHaveBeenNthCalledWith(1, 'bg-1')
        expect(screen.getByRole('button', { name: 'Stopping…' })).toBeDisabled()
        await act(async () => { fireEvent.click(second!) })
        expect(onStop).toHaveBeenNthCalledWith(2, 'agent-1')
        expect(screen.getByText('Could not stop: Claude is not running')).toBeInTheDocument()
    })

    it('keeps the working status while a turn runs', () => {
        renderStatus({ thinking: true })
        expect(screen.queryByRole('button', { name: /background tasks running/ })).not.toBeInTheDocument()
    })

    it('shows how long the background work has been running (SOF-82)', () => {
        renderStatus({ workingSince: Date.now() - 45_000 })
        const status = screen.getByRole('button', { name: '2 background tasks running' })
        expect(status).toHaveTextContent('45s')
    })

    it('shows the duration also before the task list arrives', () => {
        renderStatus({ workingSince: Date.now() - 45_000, tasks: [], taskCount: 1 })
        expect(screen.getByTestId('working-duration')).toHaveTextContent('45s')
    })

    it('shows no duration once nothing runs', () => {
        renderStatus({ workingSince: Date.now() - 45_000, tasks: [], taskCount: 0 })
        expect(screen.queryByTestId('working-duration')).not.toBeInTheDocument()
    })
})
