import {
    AssistantRuntimeProvider,
    type ChatModelAdapter,
    useLocalRuntime,
} from '@assistant-ui/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HappyComposer, resolveComposerEnterKeyAction } from './HappyComposer'

describe('resolveComposerEnterKeyAction', () => {
    it('forces newline semantics while expanded even when Settings prefer send', () => {
        expect(resolveComposerEnterKeyAction({
            composerEnterBehavior: 'send',
            isExpanded: true,
            ctrlOrMeta: false,
            altKey: false,
        })).toBe('newline')
    })

    it('sends on Ctrl/Cmd+Enter while expanded', () => {
        expect(resolveComposerEnterKeyAction({
            composerEnterBehavior: 'send',
            isExpanded: true,
            ctrlOrMeta: true,
            altKey: false,
        })).toBe('send')
    })

    it('keeps Alt+Enter ignored while expanded in send mode', () => {
        expect(resolveComposerEnterKeyAction({
            composerEnterBehavior: 'send',
            isExpanded: true,
            ctrlOrMeta: false,
            altKey: true,
        })).toBe('ignore')
    })

    it('preserves newline-mode Alt+Enter behavior while expanded', () => {
        expect(resolveComposerEnterKeyAction({
            composerEnterBehavior: 'newline',
            isExpanded: true,
            ctrlOrMeta: false,
            altKey: true,
        })).toBe('newline')
    })

    it('honors the collapsed send preference', () => {
        expect(resolveComposerEnterKeyAction({
            composerEnterBehavior: 'send',
            isExpanded: false,
            ctrlOrMeta: false,
            altKey: false,
        })).toBe('send')
        expect(resolveComposerEnterKeyAction({
            composerEnterBehavior: 'send',
            isExpanded: false,
            ctrlOrMeta: true,
            altKey: false,
        })).toBe('ignore')
    })

    it('honors the collapsed newline preference for plain Enter and Ctrl/Cmd+Enter', () => {
        expect(resolveComposerEnterKeyAction({
            composerEnterBehavior: 'newline',
            isExpanded: false,
            ctrlOrMeta: false,
            altKey: false,
        })).toBe('newline')
        expect(resolveComposerEnterKeyAction({
            composerEnterBehavior: 'newline',
            isExpanded: false,
            ctrlOrMeta: true,
            altKey: false,
        })).toBe('send')
    })
})

vi.mock('@/components/AssistantChat/ComposerButtons', () => ({
    ComposerButtons: (props: {
        expanded: boolean
        onExpandedToggle: () => void
    }) => (
        <button
            type="button"
            aria-label={props.expanded ? 'Collapse message editor' : 'Expand message editor'}
            onClick={props.onExpandedToggle}
        />
    ),
    UnifiedButton: () => null,
    isComposerPrimaryFillHeight: () => true,
}))

vi.mock('@/components/AssistantChat/StatusBar', () => ({ StatusBar: () => null }))
vi.mock('@/hooks/useComposerDraft', () => ({
    useComposerDraft: () => ({ sessionId: undefined, complete: true, restoredAny: false, hasStoredAttachments: false }),
}))
vi.mock('@/hooks/useComposerEnterBehavior', () => ({
    useComposerEnterBehavior: () => ({ composerEnterBehavior: 'send' }),
}))
vi.mock('@/hooks/usePlatform', () => ({
    usePlatform: () => ({
        isTouch: false,
        haptic: {
            impact: () => {},
            notification: () => {},
            selection: () => {},
        },
    }),
}))
vi.mock('@/hooks/usePWAInstall', () => ({
    usePWAInstall: () => ({
        installState: 'idle',
        canInstall: false,
        canInstallIOS: false,
        isStandalone: false,
        isIOS: false,
        promptInstall: async () => false,
        dismissInstall: () => {},
    }),
}))
vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({
        t: (key: string) => key === 'misc.typeAMessage' ? 'Type a message' : key,
    }),
}))

const run = vi.fn()
const adapter: ChatModelAdapter = {
    async *run(options) {
        run(options)
    },
}

function TestRuntime() {
    const runtime = useLocalRuntime(adapter)
    return (
        <AssistantRuntimeProvider runtime={runtime}>
            <HappyComposer />
        </AssistantRuntimeProvider>
    )
}

function typeDraft(text: string): void {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
}

async function expand(): Promise<void> {
    fireEvent.click(screen.getByRole('button', { name: 'Expand message editor' }))
    await waitFor(() => {
        expect(screen.getByTestId('composer-shell')).toHaveAttribute('data-expanded')
    })
}

describe('HappyComposer expanded Enter (Settings Enter=send)', () => {
    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem('hapi.composer.richMentions', '0')
        run.mockClear()
    })

    afterEach(() => {
        cleanup()
    })

    it('does not send on plain Enter while expanded; Ctrl+Enter sends', async () => {
        render(<TestRuntime />)
        typeDraft('long form draft')
        await expand()

        const enter = fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
        // Not prevented: the textarea inserts the line break itself.
        expect(enter).toBe(true)
        expect(screen.getByRole('textbox')).toHaveValue('long form draft')
        expect(run).not.toHaveBeenCalled()

        fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ctrlKey: true })
        await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    })

    it('sends on Cmd+Enter while expanded', async () => {
        render(<TestRuntime />)
        typeDraft('mac draft')
        await expand()

        fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', metaKey: true })
        await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    })

    it('still sends on plain Enter when collapsed', async () => {
        render(<TestRuntime />)
        typeDraft('collapsed send')

        const enter = fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
        expect(enter).toBe(false)
        await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    })
})
