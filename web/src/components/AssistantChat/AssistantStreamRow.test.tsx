import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { resetAssistantStreamsForTests, setAssistantStream } from '@/lib/assistant-stream-store'
import { AssistantStreamRow } from './AssistantStreamRow'

afterEach(() => {
    resetAssistantStreamsForTests()
    localStorage.clear()
})

const text = (value: string) => ({ id: 'msg_1:0', messageId: 'msg_1', kind: 'text' as const, text: value })

function Harness(props: { visible?: boolean; hideReasoning?: boolean; counts: { sibling: number } }) {
    return (
        <I18nProvider>
            <Sibling counts={props.counts} />
            <AssistantStreamRow sessionId="s1" visible={props.visible ?? true} hideReasoning={props.hideReasoning} />
        </I18nProvider>
    )
}

function Sibling(props: { counts: { sibling: number } }) {
    props.counts.sibling += 1
    return <div>thread rows</div>
}

describe('AssistantStreamRow', () => {
    it('renders nothing without a stream and follows snapshots without re-rendering siblings', () => {
        const counts = { sibling: 0 }
        render(<Harness counts={counts} />)
        expect(screen.queryByTestId('assistant-stream-row')).toBeNull()

        act(() => setAssistantStream('s1', text('Hallo')))
        expect(screen.getByTestId('assistant-stream-row').textContent).toContain('Hallo')
        act(() => setAssistantStream('s1', text('Hallo Welt')))
        act(() => setAssistantStream('s1', text('Hallo Welt, wie geht')))
        act(() => setAssistantStream('other', text('fremd')))
        expect(screen.getByTestId('assistant-stream-row').getAttribute('data-hapi-stream-id')).toBe('msg_1:0')
        // Streaming updates touch only the live row (SOF-77 invariant).
        expect(counts.sibling).toBe(1)

        act(() => setAssistantStream('s1', null))
        expect(screen.queryByTestId('assistant-stream-row')).toBeNull()
    })

    // SOF-160: the snapshot is dropped when its final message is ingested,
    // but the thread renders that message later. Without a hand-off the chat
    // loses a whole answer's height for that moment and jumps.
    it('keeps the last snapshot until the thread has rendered the final message', () => {
        const { rerender } = render(
            <I18nProvider>
                <AssistantStreamRow sessionId="s1" visible renderedMessagesVersion={4} />
            </I18nProvider>
        )
        act(() => setAssistantStream('s1', text('Die ganze Antwort')))
        act(() => setAssistantStream('s1', null))
        expect(screen.getByTestId('assistant-stream-row').textContent).toContain('Die ganze Antwort')

        rerender(
            <I18nProvider>
                <AssistantStreamRow sessionId="s1" visible renderedMessagesVersion={5} />
            </I18nProvider>
        )
        expect(screen.queryByTestId('assistant-stream-row')).toBeNull()
    })

    it('drops a held snapshot when no final message renders', () => {
        vi.useFakeTimers()
        try {
            render(
                <I18nProvider>
                    <AssistantStreamRow sessionId="s1" visible renderedMessagesVersion={4} />
                </I18nProvider>
            )
            act(() => setAssistantStream('s1', text('Abgebrochen')))
            act(() => setAssistantStream('s1', null))
            expect(screen.getByTestId('assistant-stream-row')).not.toBeNull()

            act(() => {
                vi.advanceTimersByTime(2_000)
            })
            expect(screen.queryByTestId('assistant-stream-row')).toBeNull()
        } finally {
            vi.useRealTimers()
        }
    })

    it('stays hidden while the session is not live', () => {
        setAssistantStream('s1', text('Hallo'))
        render(<Harness counts={{ sibling: 0 }} visible={false} />)
        expect(screen.queryByTestId('assistant-stream-row')).toBeNull()
    })

    it('streams reasoning in a group that honours the collapse setting and concise view', () => {
        const reasoning = { id: 'msg_1:0', messageId: 'msg_1', kind: 'reasoning' as const, text: 'Ich überlege' }
        localStorage.setItem('hapi-reasoning-collapsed', 'true')
        setAssistantStream('s1', reasoning)
        const { unmount } = render(<Harness counts={{ sibling: 0 }} />)
        const row = screen.getByTestId('assistant-stream-row')
        expect(row.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
        expect(row.textContent).not.toContain('Ich überlege')
        unmount()

        render(<Harness counts={{ sibling: 0 }} hideReasoning />)
        expect(screen.queryByTestId('assistant-stream-row')).toBeNull()
    })
})
