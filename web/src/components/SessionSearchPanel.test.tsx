import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import type { SessionContentMatchesResponse } from '@/types/api'
import { I18nProvider } from '@/lib/i18n-context'
import { SessionSearchPanel, splitSnippetHighlights } from './SessionSearchPanel'

afterEach(cleanup)

const response: SessionContentMatchesResponse = {
    matches: [
        { messageId: 'm-best', role: 'user', seq: 3, createdAt: Date.now() - 5 * 60_000, snippet: 'deploy deploy deploy', truncated: false },
        { messageId: 'm-other', role: 'assistant', seq: 9, createdAt: Date.now(), snippet: 'we deploy later', truncated: false },
    ],
    total: 7,
    hasPotentiallyIncompleteResults: false,
}

function renderPanel(overrides: Partial<Parameters<typeof SessionSearchPanel>[0]> = {}) {
    const search = vi.fn(async () => response)
    const api = { searchSessionContentMatches: search } as unknown as ApiClient
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const props = {
        api,
        sessionId: 'session-1',
        contentVersion: 1,
        focusRequest: 1,
        onSelect,
        onClose,
        ...overrides,
    }
    const view = render(
        <QueryClientProvider client={client}>
            <I18nProvider>
                <SessionSearchPanel {...props} />
            </I18nProvider>
        </QueryClientProvider>
    )
    const rerender = (next: Partial<typeof props>) => view.rerender(
        <QueryClientProvider client={client}>
            <I18nProvider>
                <SessionSearchPanel {...props} {...next} />
            </I18nProvider>
        </QueryClientProvider>
    )
    return { search, onSelect, onClose, rerender }
}

describe('SessionSearchPanel', () => {
    it('searches by relevance and lists role, age and snippet', async () => {
        const { search } = renderPanel()
        const input = screen.getByRole('combobox')
        expect(document.activeElement).toBe(input)

        fireEvent.change(input, { target: { value: '  deploy ' } })
        await waitFor(() => expect(screen.getAllByTestId('session-search-result')).toHaveLength(2))

        expect(search).toHaveBeenCalledWith('session-1', 'deploy', 50, expect.anything(), 'relevance')
        const [first, second] = screen.getAllByTestId('session-search-result')
        expect(first).toHaveTextContent('You')
        expect(first).toHaveTextContent('5m ago')
        expect(first?.querySelectorAll('mark')).toHaveLength(3)
        expect(second).toHaveTextContent('Assistant')
        expect(screen.getByText('Top 2 of 7 matches, most relevant first')).toBeInTheDocument()
    })

    it('restores the previous query when reopened', async () => {
        const onTextChange = vi.fn()
        const { search } = renderPanel({ initialText: 'deploy', onTextChange })
        expect(screen.getByRole('combobox')).toHaveValue('deploy')
        await waitFor(() => expect(screen.getAllByTestId('session-search-result')).toHaveLength(2))
        expect(search).toHaveBeenCalledTimes(1)
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'deploy now' } })
        expect(onTextChange).toHaveBeenCalledWith('deploy now')
    })

    it('does not query for a single character', async () => {
        const { search } = renderPanel()
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'd' } })
        expect(await screen.findByText('Enter at least 2 characters to search message content.')).toBeInTheDocument()
        expect(search).not.toHaveBeenCalled()
    })

    it('opens the active match with the keyboard and closes on Escape', async () => {
        const { onSelect, onClose } = renderPanel()
        const input = screen.getByRole('combobox')
        fireEvent.change(input, { target: { value: 'deploy' } })
        await waitFor(() => expect(screen.getAllByTestId('session-search-result')).toHaveLength(2))

        fireEvent.keyDown(input, { key: 'ArrowDown' })
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(onSelect).toHaveBeenCalledWith(response.matches[1], 'deploy')

        fireEvent.click(screen.getAllByTestId('session-search-result')[0]!)
        expect(onSelect).toHaveBeenLastCalledWith(response.matches[0], 'deploy')

        fireEvent.keyDown(input, { key: 'Escape' })
        expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('refetches after live transcript changes settle', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            const { search, rerender } = renderPanel()
            fireEvent.change(screen.getByRole('combobox'), { target: { value: 'deploy' } })
            await waitFor(() => expect(search).toHaveBeenCalledTimes(1))

            rerender({ contentVersion: 2 })
            rerender({ contentVersion: 3 })
            await vi.advanceTimersByTimeAsync(2000)
            await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
        } finally {
            vi.useRealTimers()
        }
    })

    it('closes on a pointer press outside the panel', () => {
        const { onClose } = renderPanel()
        fireEvent.pointerDown(document.body)
        expect(onClose).toHaveBeenCalledTimes(1)
        fireEvent.pointerDown(screen.getByRole('combobox'))
        expect(onClose).toHaveBeenCalledTimes(1)
    })
})

describe('splitSnippetHighlights', () => {
    it('marks every case-insensitive occurrence', () => {
        expect(splitSnippetHighlights('Deploy and deploy', 'deploy')).toEqual([
            { text: 'Deploy', match: true },
            { text: ' and ', match: false },
            { text: 'deploy', match: true },
        ])
        expect(splitSnippetHighlights('nothing here', 'deploy')).toEqual([{ text: 'nothing here', match: false }])
    })
})
