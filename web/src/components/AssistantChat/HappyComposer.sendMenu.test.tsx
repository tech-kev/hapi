import {
    AssistantRuntimeProvider,
    type ChatModelAdapter,
    useLocalRuntime,
} from '@assistant-ui/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComposerSendIntent } from '@/lib/messageDelivery'
import { HappyComposer } from './HappyComposer'

vi.mock('@/components/AssistantChat/ComposerButtons', () => ({
    ComposerButtons: () => null,
    UnifiedButton: (props: {
        canSend: boolean
        sendMenu?: boolean
        onSend: (intent?: ComposerSendIntent) => void
    }) => (
        <div data-testid="send-button" data-send-menu={props.sendMenu ? 'on' : 'off'}>
            <button type="button" onClick={() => props.onSend('steer')}>steer</button>
            <button type="button" onClick={() => props.onSend('queue')}>queue</button>
        </div>
    ),
    isComposerPrimaryFillHeight: () => true,
}))

vi.mock('@/components/AssistantChat/StatusBar', () => ({ StatusBar: () => null }))
vi.mock('@/hooks/useComposerDraft', () => ({
    useComposerDraft: () => ({ sessionId: undefined, complete: true, restoredAny: false, hasStoredAttachments: false }),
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

const sentIntents: ComposerSendIntent[] = []
let intentRef: { current: ComposerSendIntent } | null = null

const adapter: ChatModelAdapter = {
    async *run() {
        // The real runtime consumes the one-shot intent from this ref in onNew.
        sentIntents.push(intentRef?.current ?? 'default')
    },
}

function TestRuntime(props: { thinking: boolean }) {
    const runtime = useLocalRuntime(adapter)
    const pendingSendIntentRef = useRef<ComposerSendIntent>('default')
    intentRef = pendingSendIntentRef
    return (
        <AssistantRuntimeProvider runtime={runtime}>
            <HappyComposer thinking={props.thinking} pendingSendIntentRef={pendingSendIntentRef} />
        </AssistantRuntimeProvider>
    )
}

describe('HappyComposer Steer / Queue send menu', () => {
    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem('hapi.composer.richMentions', '0')
        sentIntents.length = 0
    })

    afterEach(() => {
        cleanup()
        intentRef = null
    })

    it('offers the menu only while a turn is running', () => {
        const { rerender } = render(<TestRuntime thinking />)
        expect(screen.getByTestId('send-button')).toHaveAttribute('data-send-menu', 'on')

        rerender(<TestRuntime thinking={false} />)
        expect(screen.getByTestId('send-button')).toHaveAttribute('data-send-menu', 'off')
    })

    it.each(['steer', 'queue'] as const)('hands an explicit %s intent to the runtime', async (intent) => {
        render(<TestRuntime thinking />)
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'follow-up' } })

        fireEvent.click(screen.getByRole('button', { name: intent }))

        await waitFor(() => expect(sentIntents).toEqual([intent]))
    })
})
