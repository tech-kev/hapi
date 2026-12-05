import { afterEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import type { EnhancedMode } from './loop'

// SOF-57: a user stop either continues with the queue (default) or keeps the
// queued messages waiting until the next new message arrives. Each scripted
// attempt takes one prompt from the queue and runs until it is aborted.
const harness = vi.hoisted(() => ({
    turns: [] as string[]
}))

vi.mock('./claudeRemote', () => ({
    claudeRemote: async (opts: any) => {
        const initial = await opts.nextMessage()
        if (!initial) return
        harness.turns.push(initial.message)
        await new Promise<void>((resolve) => {
            opts.signal.addEventListener('abort', () => resolve(), { once: true })
        })
    }
}))

vi.mock('./utils/permissionHandler', () => ({
    PermissionHandler: class {
        setOnPermissionRequest(): void {}
        getResponses(): Map<string, unknown> { return new Map() }
        onMessage(): void {}
        handleToolCall = async () => ({ behavior: 'allow', updatedInput: {} })
        reset(): void {}
        isAborted(): boolean { return false }
        handleModeChange(): void {}
        denyPendingForSteer(): void {}
        hasPendingRequests = () => false
    }
}))

vi.mock('./utils/sdkToLogConverter', () => ({
    SDKToLogConverter: class {
        currentContextWindow(): undefined { return undefined }
        updateSessionId(): void {}
        resetParentChain(): void {}
        convert(): null { return null }
        convertSidechainUserMessage(): null { return null }
        updateSelectedModel(): void {}
        generateInterruptedToolResult(): null { return null }
    }
}))

vi.mock('./utils/OutgoingMessageQueue', () => ({
    OutgoingMessageQueue: class {
        releaseToolCall(): void {}
        enqueue(): void {}
        async flush(): Promise<void> {}
        destroy(): void {}
    }
}))

import { claudeRemoteLauncher, shouldHoldQueueAfterStop } from './claudeRemoteLauncher'
import { Session } from './session'

type Handler = (payload?: unknown) => unknown

function createClientStub() {
    const rpcHandlers = new Map<string, Handler>()
    let agentState: Record<string, unknown> = {}
    let metadata: Record<string, any> = {}
    return {
        rpcHandlerManager: {
            registerHandler: (method: string, handler: Handler) => {
                rpcHandlers.set(method, handler)
            }
        },
        rpcHandlers,
        agentState: () => agentState,
        keepAlive: () => {},
        getMetadata: () => metadata,
        updateMetadata: (mutator: (current: any) => any) => { metadata = mutator(metadata) },
        updateAgentState: (mutator: (state: any) => any) => { agentState = mutator(agentState) },
        emitMessagesConsumed: vi.fn(),
        emitSteerIndeterminate: vi.fn(),
        setSteerDeliveryState: vi.fn(async () => true),
        sendClaudeSessionMessage: () => {},
        sendSessionEvent: (_event: unknown) => {},
        sendAgentMessage: vi.fn(),
        notePendingHubPromptEcho: vi.fn(),
        discardPendingHubPromptEcho: vi.fn(),
        discardPendingHubPromptEchoText: () => {}
    }
}

const DEFAULT_MODE: EnhancedMode = { permissionMode: 'default' }

async function startTurn() {
    const client = createClientStub()
    const queue = new MessageQueue2<EnhancedMode>((mode) => JSON.stringify(mode))
    const session = new Session({
        api: {} as any,
        client: client as any,
        path: '/tmp/test',
        logPath: '/tmp/test.log',
        sessionId: null,
        claudeEnvVars: {},
        claudeArgs: [],
        mcpServers: {},
        messageQueue: queue,
        onModeChange: () => {},
        allowedTools: [],
        mode: 'remote',
        startedBy: 'runner',
        startingMode: 'remote',
        hookSettingsPath: '/tmp/hook.json',
        permissionMode: 'default'
    })
    queue.push('Run the tests', DEFAULT_MODE, 'first')
    const launched = claudeRemoteLauncher(session as any)
    await vi.waitFor(() => expect(harness.turns).toEqual(['Run the tests']))
    const abort = (payload?: unknown) => client.rpcHandlers.get(RPC_METHODS.Abort)!(payload)
    const stop = async () => {
        client.rpcHandlers.get(RPC_METHODS.Switch)?.()
        await launched
        session.stopKeepAlive()
    }
    return { queue, abort, stop }
}

describe('shouldHoldQueueAfterStop', () => {
    it('holds only on an explicit continueQueue: false', () => {
        expect(shouldHoldQueueAfterStop({ continueQueue: false })).toBe(true)
        expect(shouldHoldQueueAfterStop({ continueQueue: true })).toBe(false)
        expect(shouldHoldQueueAfterStop({ reason: 'old hub' })).toBe(false)
        expect(shouldHoldQueueAfterStop(undefined)).toBe(false)
    })
})

describe('claudeRemoteLauncher stop and the queue (SOF-57)', () => {
    afterEach(() => {
        harness.turns = []
    })

    it('continues with the queued message after a stop by default', async () => {
        const { queue, abort, stop } = await startTurn()
        try {
            queue.push('Also run lint', DEFAULT_MODE, 'second')
            await abort({ continueQueue: true })
            await vi.waitFor(() => expect(harness.turns).toEqual(['Run the tests', 'Also run lint']))
        } finally {
            await stop()
        }
    })

    it('keeps queued messages waiting after a stop until a new message arrives', async () => {
        const { queue, abort, stop } = await startTurn()
        try {
            queue.push('Also run lint', DEFAULT_MODE, 'second')
            await abort({ continueQueue: false })

            await new Promise((resolve) => setTimeout(resolve, 30))
            expect(harness.turns).toEqual(['Run the tests'])
            // Still queued: visible and cancelable from the hub.
            expect(queue.pendingLocalIds()).toEqual(['second'])

            queue.push('Then typecheck', DEFAULT_MODE, 'third')
            await vi.waitFor(() => expect(harness.turns).toEqual([
                'Run the tests',
                'Also run lint\nThen typecheck'
            ]))
        } finally {
            await stop()
        }
    })

    it('a cancelled waiting message is not sent once the queue resumes', async () => {
        const { queue, abort, stop } = await startTurn()
        try {
            queue.push('Also run lint', DEFAULT_MODE, 'second')
            await abort({ continueQueue: false })
            expect(queue.cancelByLocalId('second')).toBe(true)

            queue.push('Then typecheck', DEFAULT_MODE, 'third')
            await vi.waitFor(() => expect(harness.turns).toEqual(['Run the tests', 'Then typecheck']))
        } finally {
            await stop()
        }
    })
})
