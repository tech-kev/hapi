import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { SessionTask } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import { I18nProvider } from '@/lib/i18n-context'
import { ScheduleTimePicker } from './ScheduleTimePicker'
import { SessionTasksBar, buildTaskUpdate } from './SessionTasksBar'

function task(overrides: Partial<SessionTask> = {}): SessionTask {
    return {
        id: 't1',
        sessionId: 's1',
        kind: 'repeat',
        paused: false,
        items: [{ text: 'check the build' }],
        intervalMs: 60 * 60_000,
        maxRuns: null,
        runCount: 2,
        totalRuns: null,
        nextRunAt: Date.now() + 30 * 60_000,
        pending: false,
        startAt: Date.now() - 60 * 60_000,
        lastRunAt: null,
        heldUntil: null,
        lastError: null,
        createdAt: 1,
        updatedAt: 1,
        ...overrides
    }
}

function renderBar(tasks: SessionTask[], api: Partial<ApiClient>) {
    const client = new QueryClient()
    return render(
        <QueryClientProvider client={client}>
            <I18nProvider>
                <SessionTasksBar api={api as ApiClient} sessionId="s1" tasks={tasks} sessionBusy={false} />
            </I18nProvider>
        </QueryClientProvider>
    )
}

describe('clock panel modes (SOF-65)', () => {
    it('offers only "send later" without task support', () => {
        render(
            <I18nProvider>
                <ScheduleTimePicker anchorRef={{ current: document.createElement('button') }} onSchedule={vi.fn()} onClose={vi.fn()} />
            </I18nProvider>
        )
        expect(screen.queryByRole('radio', { name: /repeat/i })).toBeNull()
    })

    it('creates a repeat task from the composer draft and clears the draft', async () => {
        const onCreate = vi.fn(async () => {})
        const onDraftConsumed = vi.fn()
        const onClose = vi.fn()
        render(
            <I18nProvider>
                <ScheduleTimePicker
                    anchorRef={{ current: document.createElement('button') }}
                    onSchedule={vi.fn()}
                    onClose={onClose}
                    tasks={{ draftText: 'run the tests', onCreate, onDraftConsumed }}
                />
            </I18nProvider>
        )
        fireEvent.click(screen.getByRole('radio', { name: /repeat/i }))
        expect(screen.getByDisplayValue('run the tests')).toBeTruthy()
        fireEvent.change(screen.getByRole('spinbutton', { name: /every/i }), { target: { value: '30' } })
        fireEvent.change(screen.getByRole('combobox', { name: /unit/i }), { target: { value: 'm' } })
        fireEvent.click(screen.getByRole('button', { name: /create task/i }))
        await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ kind: 'repeat', text: 'run the tests', intervalMs: 30 * 60_000 }))
        expect(onDraftConsumed).toHaveBeenCalled()
        expect(onClose).toHaveBeenCalled()
    })

    it('creates a queue with one prompt per row and keeps the panel open on an error', async () => {
        const onCreate = vi.fn(async () => { throw new Error('nope') })
        render(
            <I18nProvider>
                <ScheduleTimePicker
                    anchorRef={{ current: document.createElement('button') }}
                    onSchedule={vi.fn()}
                    onClose={vi.fn()}
                    tasks={{ draftText: '', onCreate, onDraftConsumed: vi.fn() }}
                />
            </I18nProvider>
        )
        fireEvent.click(screen.getByRole('radio', { name: /queue/i }))
        fireEvent.change(screen.getByRole('textbox', { name: 'Prompt 1' }), { target: { value: 'first' } })
        fireEvent.click(screen.getByRole('button', { name: /add prompt/i }))
        fireEvent.change(screen.getByRole('textbox', { name: 'Prompt 2' }), { target: { value: 'second\nline' } })
        fireEvent.click(screen.getByRole('button', { name: /create task/i }))
        await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('nope'))
        expect(onCreate).toHaveBeenCalledWith({ kind: 'queue', items: [{ text: 'first' }, { text: 'second\nline' }], intervalMs: 0 })
    })

    it('refuses a repeat interval below a minute', async () => {
        const onCreate = vi.fn(async () => {})
        render(
            <I18nProvider>
                <ScheduleTimePicker
                    anchorRef={{ current: document.createElement('button') }}
                    onSchedule={vi.fn()}
                    onClose={vi.fn()}
                    tasks={{ draftText: 'x', onCreate, onDraftConsumed: vi.fn() }}
                />
            </I18nProvider>
        )
        fireEvent.click(screen.getByRole('radio', { name: /repeat/i }))
        fireEvent.change(screen.getByRole('spinbutton', { name: /every/i }), { target: { value: '0' } })
        fireEvent.click(screen.getByRole('button', { name: /create task/i }))
        await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
        expect(onCreate).not.toHaveBeenCalled()
    })
})

describe('task bar (SOF-65)', () => {
    it('is hidden without tasks', () => {
        const { container } = renderBar([], {})
        expect(container.querySelector('[data-testid="session-tasks-bar"]')).toBeNull()
    })

    it('shows kind, schedule, progress, prompt and why a run is held', () => {
        renderBar([
            task(),
            task({ id: 't2', kind: 'queue', items: [{ text: 'a' }, { text: 'b' }, { text: 'c' }], runCount: 1, totalRuns: 3, intervalMs: 0, nextRunAt: null, lastError: 'machine_offline' })
        ], {})
        expect(screen.getByText('· every 1 h')).toBeTruthy()
        expect(screen.getByText('check the build')).toBeTruthy()
        expect(screen.getByText('· 1/3 done')).toBeTruthy()
        expect(screen.getByText('· one after another')).toBeTruthy()
        expect(screen.getByText('b')).toBeTruthy()
        expect(screen.getByText(/machine offline/i)).toBeTruthy()
    })

    it('pauses, runs now and deletes after asking', async () => {
        const updateSessionTask = vi.fn(async () => ({ task: task({ paused: true }) }))
        const runSessionTaskNow = vi.fn(async () => ({ task: task() }))
        const deleteSessionTask = vi.fn(async () => ({ ok: true as const, prompt: 'taken' as const }))
        renderBar([task()], { updateSessionTask, runSessionTaskNow, deleteSessionTask })

        fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
        await waitFor(() => expect(updateSessionTask).toHaveBeenCalledWith('s1', 't1', { paused: true }))
        fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
        await waitFor(() => expect(runSessionTaskNow).toHaveBeenCalledWith('s1', 't1'))

        fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
        expect(deleteSessionTask).not.toHaveBeenCalled()
        expect(screen.getByText('Delete this task?')).toBeTruthy()
        fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1])
        await waitFor(() => expect(deleteSessionTask).toHaveBeenCalledWith('s1', 't1'))
        await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/already taken/))
    })

    it('edits only what changed', () => {
        const repeat = task({ maxRuns: 5 })
        expect(buildTaskUpdate(repeat, { kind: 'repeat', text: 'check the build', items: [], intervalMs: repeat.intervalMs, startAt: null, maxRuns: 5 })).toBeNull()
        expect(buildTaskUpdate(repeat, { kind: 'repeat', text: 'new', items: [], intervalMs: 60_000, startAt: null, maxRuns: null }))
            .toEqual({ text: 'new', intervalMs: 60_000, maxRuns: null })
        const queue = task({ kind: 'queue', items: [{ text: 'a' }, { text: 'b' }], runCount: 0, pending: true })
        expect(buildTaskUpdate(queue, { kind: 'queue', text: '', items: ['b'], intervalMs: queue.intervalMs, startAt: null, maxRuns: null })).toBeNull()
        expect(buildTaskUpdate(queue, { kind: 'queue', text: '', items: ['b', 'c'], intervalMs: queue.intervalMs, startAt: null, maxRuns: null }))
            .toEqual({ items: [{ text: 'b' }, { text: 'c' }] })
    })
})
