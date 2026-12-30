import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { I18nProvider } from '@/lib/i18n-context'
import type { DecryptedMessage } from '@/types/api'
import { AgentOutputDialog, buildAgentOutputBlocks } from './AgentOutputDialog'

function row(seq: number, content: unknown[], type: 'assistant' | 'user' = 'assistant'): DecryptedMessage {
    return {
        id: `m${seq}`, seq, localId: null, createdAt: seq * 1_000, invokedAt: null,
        content: {
            role: 'agent',
            content: {
                type: 'output',
                data: { type, uuid: `u${seq}`, isSidechain: true, parentToolUseId: 'call-1', message: { role: type, content } }
            }
        }
    } as DecryptedMessage
}

const text = (seq: number, value: string) => row(seq, [{ type: 'text', text: value }])
const page = (messages: DecryptedMessage[], older: { at: number; seq: number } | null = null) => ({
    messages, page: { hasMore: older !== null, nextBeforeAt: older?.at ?? null, nextBeforeSeq: older?.seq ?? null }
})

function dialog(getMessages: ReturnType<typeof vi.fn>, running: boolean) {
    return (
        <I18nProvider>
            <AgentOutputDialog
                api={{ getMessages } as unknown as ApiClient}
                sessionId="s1"
                metadata={null}
                target={{ callId: 'call-1', title: 'Review backend' }}
                running={running}
                onClose={() => {}}
            />
        </I18nProvider>
    )
}

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('AgentOutputDialog', () => {
    it('renders an agent\'s texts and tool calls without its Agent card', () => {
        const blocks = buildAgentOutputBlocks([
            text(1, 'Ich lese den Code.'),
            row(2, [{ type: 'tool_use', id: 'bash-1', name: 'Bash', input: { command: 'ls' } }]),
            row(3, [{ type: 'tool_result', tool_use_id: 'bash-1', content: 'a.ts' }], 'user')
        ])
        expect(blocks.map((block) => block.kind)).toEqual(['agent-text', 'tool-call'])
        expect(blocks[1]).toMatchObject({ tool: { state: 'completed' } })
    })

    it('follows a running agent and reads once more after it ends', async () => {
        const getMessages = vi.fn()
            .mockResolvedValueOnce(page([text(1, 'Erster Schritt')]))
            .mockResolvedValueOnce(page([text(1, 'Erster Schritt'), text(2, 'Zweiter Schritt')]))
            .mockResolvedValue(page([text(3, 'Fertig')]))
        const view = render(dialog(getMessages, true))
        await settle()
        expect(getMessages).toHaveBeenCalledWith('s1', { parentToolUseId: 'call-1', limit: 100 })
        expect(screen.getByText('Erster Schritt')).toBeTruthy()

        await settle(3_000)
        expect(screen.getByText('Zweiter Schritt')).toBeTruthy()

        view.rerender(dialog(getMessages, false))
        await settle()
        expect(screen.getByText('Fertig')).toBeTruthy()
        await settle(30_000)
        expect(getMessages).toHaveBeenCalledTimes(3)
    })

    it('loads earlier steps from the first cursor', async () => {
        const getMessages = vi.fn()
            .mockResolvedValueOnce(page([text(5, 'Neu')], { at: 5_000, seq: 5 }))
            .mockResolvedValueOnce(page([text(1, 'Alt')]))
        render(dialog(getMessages, false))
        await settle()
        fireEvent.click(screen.getByRole('button', { name: 'Load earlier steps' }))
        await settle()
        expect(getMessages).toHaveBeenLastCalledWith('s1', { parentToolUseId: 'call-1', limit: 100, beforeAt: 5_000, beforeSeq: 5 })
        expect(screen.getByTestId('agent-output').textContent).toMatch(/Alt.*Neu/)
        expect(screen.queryByRole('button', { name: 'Load earlier steps' })).toBeNull()
    })

    it('offers a retry when nothing could be loaded', async () => {
        const getMessages = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(page([text(1, 'Da')]))
        render(dialog(getMessages, false))
        await settle()
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        await settle()
        expect(screen.getByText('Da')).toBeTruthy()
    })
})
