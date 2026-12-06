import { afterEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import type { EnhancedMode } from './loop'

// SOF-98: Hintergrund-Tasks gehören zum Claude-Prozess. Endet er (Stopp), ist
// die Liste im Hub veraltet und nichts kann die Tasks mehr beenden.
const harness = vi.hoisted(() => ({
    turns: [] as string[],
    stopped: [] as string[]
}))

vi.mock('./claudeRemote', () => ({
    claudeRemote: async (opts: any) => {
        const initial = await opts.nextMessage()
        if (!initial) return
        harness.turns.push(initial.message)
        let closed = false
        opts.setTaskStopper?.(async (taskId: string) => {
            if (closed) throw new Error('Claude is not running')
            harness.stopped.push(taskId)
        })
        opts.onMessage({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bg-1' }] })
        await new Promise<void>((resolve) => {
            opts.signal.addEventListener('abort', () => resolve(), { once: true })
        })
        closed = true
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
        convert(message: { type?: string; subtype?: string }) {
            return message.type === 'system' && message.subtype === 'background_tasks_changed' ? message : null
        }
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

import { claudeRemoteLauncher } from './claudeRemoteLauncher'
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
        sendClaudeSessionMessage: vi.fn(),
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
    queue.push('Start the agents', DEFAULT_MODE, 'first')
    const launched = claudeRemoteLauncher(session as any)
    await vi.waitFor(() => expect(harness.turns).toEqual(['Start the agents']))
    const rpc = (method: string, payload?: unknown) => client.rpcHandlers.get(method)!(payload)
    const stop = async () => {
        client.rpcHandlers.get(RPC_METHODS.Switch)?.()
        await launched
        session.stopKeepAlive()
    }
    return { client, rpc, stop }
}

const emptySnapshots = (client: ReturnType<typeof createClientStub>) => client.sendClaudeSessionMessage.mock.calls
    .map((call) => call[0] as { subtype?: string; tasks?: unknown[] })
    .filter((message) => message.subtype === 'background_tasks_changed' && message.tasks?.length === 0)

describe('Hintergrund-Tasks nach einem Stopp (SOF-98)', () => {
    afterEach(() => {
        harness.turns = []
        harness.stopped = []
    })

    it('stoppt einen Task, solange Claude läuft', async () => {
        const { rpc, stop } = await startTurn()
        try {
            expect(await rpc(RPC_METHODS.StopBackgroundTask, { taskId: 'bg-1' })).toEqual({ stopped: true })
            expect(harness.stopped).toEqual(['bg-1'])
        } finally {
            await stop()
        }
    })

    it('meldet dem Hub eine leere Liste, sobald der Claude-Prozess beim Stopp endet, und sagt danach „läuft nicht“', async () => {
        const { client, rpc, stop } = await startTurn()
        try {
            expect(emptySnapshots(client)).toEqual([])
            await rpc(RPC_METHODS.Abort, { continueQueue: false })
            await vi.waitFor(() => expect(emptySnapshots(client)).toHaveLength(1))
            expect(await rpc(RPC_METHODS.StopBackgroundTask, { taskId: 'bg-1' })).toEqual({
                stopped: false,
                error: 'Claude is not running',
                notRunning: true
            })
            expect(harness.stopped).toEqual([])
        } finally {
            await stop()
        }
        // Nur einmal, nicht bei jedem weiteren Ende ohne Tasks
        expect(emptySnapshots(client)).toHaveLength(1)
    })
})
