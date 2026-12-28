import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { AgentTextBlock, ChatBlock, UserTextBlock } from '@/chat/types'
import { I18nProvider } from '@/lib/i18n-context'
import { useHappyRuntime } from '@/lib/assistant-runtime'
import type { Session } from '@/types/api'
import { NotifySummaryText } from './NotifySummaryText'

vi.mock('@/components/assistant-ui/markdown-text', () => ({
    MarkdownText: () => <div>text</div>
}))

function userText(id: string, createdAt: number): UserTextBlock {
    return { kind: 'user-text', id, localId: null, createdAt, text: 'hi' }
}

function agentText(id: string, createdAt: number): AgentTextBlock {
    return { kind: 'agent-text', id, localId: null, createdAt, text: id }
}

function AssistantMessage() {
    return (
        <MessagePrimitive.Root>
            <MessagePrimitive.Content components={{ Text: NotifySummaryText }} />
        </MessagePrimitive.Root>
    )
}

function Thread({ blocks }: { blocks: ChatBlock[] }) {
    const runtime = useHappyRuntime({
        session: { id: 's1', active: true, thinking: false } as Session,
        blocks,
        messagesVersion: 0,
        historyVersion: 0,
        isSending: false,
        isRunning: false,
        onSendMessage: () => {},
        onAbort: async () => {}
    })
    return (
        <AssistantRuntimeProvider runtime={runtime}>
            <ThreadPrimitive.Messages components={{ UserMessage: () => null, AssistantMessage }} />
        </AssistantRuntimeProvider>
    )
}

function shownTimes(): Array<string | null> {
    return screen.queryAllByTestId('message-part-timestamp')
        .map((element) => element.querySelector('time')!.getAttribute('datetime'))
}

describe('MessagePartTimestamp', () => {
    const t = (minute: number) => Date.UTC(2026, 11, 28, 10, minute)
    const iso = (minute: number) => new Date(t(minute)).toISOString()

    it('shows each intermediate text with its own arrival time, not the closing one', () => {
        render(
            <I18nProvider>
                <Thread blocks={[
                    userText('u1', t(0)), agentText('a1', t(1)), agentText('a2', t(5)), agentText('a3', t(9)),
                    userText('u2', t(10)), agentText('a4', t(11))
                ]} />
            </I18nProvider>
        )
        expect(shownTimes()).toEqual([iso(1), iso(5)])
        // Keeps the time out of shared cards.
        for (const element of screen.getAllByTestId('message-part-timestamp')) {
            expect(element).toHaveAttribute('data-hapi-share-exclude', 'true')
        }
    })

    it('adds the time once a later message follows', () => {
        const blocks = [userText('u1', t(0)), agentText('a1', t(1))]
        const view = render(<I18nProvider><Thread blocks={blocks} /></I18nProvider>)
        expect(shownTimes()).toEqual([])
        view.rerender(<I18nProvider><Thread blocks={[...blocks, agentText('a2', t(4))]} /></I18nProvider>)
        expect(shownTimes()).toEqual([iso(1)])
    })
})
