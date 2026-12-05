import { describe, expect, it, vi } from 'vitest'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import { Session } from './session'
import { runClaude } from './runClaude'
import type { EnhancedMode } from './loop'

// SOF-92: `/plan` without a prompt is handled by the CLI alone, so no Claude
// turn ever reports thinking. The hub keeps a sent prompt thinking for its
// queued grace window until the CLI says otherwise; the command must drop that
// grace explicitly and report the current state, or the spinner keeps running.
const harness = vi.hoisted(() => {
    const calls: string[] = []
    let userMessageHandler: ((message: any, localId?: string) => void) | null = null
    const sessionStub: any = {
        rpcHandlerManager: { registerHandler: () => {} },
        updateMetadata: () => {},
        updateAgentState: () => {},
        getMetadata: () => ({}),
        flushMetadata: async () => true,
        refreshMetadata: async () => true,
        onReconnect: () => {},
        keepAlive: (thinking: boolean) => { calls.push(`keepAlive:${thinking}`) },
        sendSessionEvent: (event: { type: string }) => { calls.push(`event:${event.type}`) },
        sendAgentMessage: () => {},
        sendClaudeSessionMessage: () => {},
        sendSessionDeath: () => {},
        flush: async () => true,
        close: async () => {},
        emitMessagesConsumed: (localIds: string[], options?: { clearQueuedThinkingGrace?: boolean }) => {
            calls.push(`consumed:${localIds.join(',')}:${options?.clearQueuedThinkingGrace === true}`)
        },
        notePendingHubPromptEcho: () => {},
        discardPendingHubPromptEcho: () => {},
        discardPendingHubPromptEchoText: () => {},
        onUserMessage: (handler: (message: any, localId?: string) => void) => { userMessageHandler = handler },
        onCancelQueuedMessage: () => {}
    }
    return {
        calls,
        sessionStub,
        getUserMessageHandler: () => userMessageHandler,
        loopOpts: null as any
    }
})

vi.mock('@/agent/sessionFactory', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agent/sessionFactory')>()
    const bootstrap = async () => ({
        api: {},
        session: harness.sessionStub,
        sessionInfo: { id: 'hapi-plan-command-test', metadata: {} }
    })
    return { ...actual, bootstrapSession: bootstrap, bootstrapExistingSession: bootstrap }
})

vi.mock('@/claude/loop', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/claude/loop')>()
    return {
        ...actual,
        loop: async (opts: any) => {
            harness.loopOpts = opts
            return new Promise(() => {})
        }
    }
})

vi.mock('@/claude/utils/startHappyServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/claude/utils/startHappyServer')>()
    return {
        ...actual,
        startHappyServer: async () => ({ url: 'http://127.0.0.1:3997', toolNames: [], stop: async () => {} }),
        toClaudeAllowedHapiMcpTools: (names: string[]) => names
    }
})

vi.mock('@/claude/utils/startHookServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/claude/utils/startHookServer')>()
    return {
        ...actual,
        startHookServer: async () => ({ port: 3997, token: 'test-token', stop: async () => {} })
    }
})

vi.mock('@/modules/common/hooks/generateHookSettings', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/modules/common/hooks/generateHookSettings')>()
    return {
        ...actual,
        generateHookSettingsFile: () => '/tmp/hapi-plan-command-test-hook-settings.json',
        cleanupHookSettingsFile: () => {}
    }
})

vi.mock('@/claude/sdk/metadataExtractor', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/claude/sdk/metadataExtractor')>()
    return { ...actual, extractSDKMetadata: async () => ({ slashCommands: undefined }) }
})

vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:child_process')>()
    return { ...actual, execFileSync: () => '2.1.310 (Claude Code)' }
})

vi.mock('./sdk/utils', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./sdk/utils')>()
    return { ...actual, getDefaultClaudeCodePath: () => '/usr/bin/claude' }
})

const WORK_DIR = '/tmp/hapi-plan-command-test'

describe('runClaude /plan without prompt', () => {
    it('drops the hub queued-thinking grace and pushes the idle state', { timeout: 20_000 }, async () => {
        void runClaude({ workingDirectory: WORK_DIR, startedBy: 'runner', startingMode: 'remote' }).catch(() => {})
        await vi.waitFor(() => {
            expect(harness.loopOpts).toBeTruthy()
            expect(harness.getUserMessageHandler()).toBeTruthy()
        }, { timeout: 10_000, interval: 25 })

        const sessionInstance = new Session({
            api: {} as any,
            client: harness.sessionStub,
            path: WORK_DIR,
            logPath: '/tmp/hapi-plan-command-test.log',
            sessionId: null,
            claudeEnvVars: {},
            claudeArgs: undefined,
            mcpServers: {},
            messageQueue: new MessageQueue2<EnhancedMode>((mode) => JSON.stringify(mode)),
            onModeChange: () => {},
            allowedTools: [],
            mode: 'remote',
            startedBy: 'runner',
            startingMode: 'remote',
            hookSettingsPath: '/tmp/hapi-plan-command-test-hook-settings.json',
            permissionMode: 'default'
        })
        try {
            harness.loopOpts.onSessionReady(sessionInstance)
            harness.calls.length = 0

            harness.getUserMessageHandler()!(
                { role: 'user', content: { type: 'text', text: '/plan' } },
                'local-plan'
            )

            await vi.waitFor(() => {
                expect(harness.calls).toContain('consumed:local-plan:true')
            }, { timeout: 5_000, interval: 10 })
            const consumedAt = harness.calls.indexOf('consumed:local-plan:true')
            expect(harness.calls.slice(consumedAt + 1)).toContain('keepAlive:false')
            expect(sessionInstance.queue.size()).toBe(0)
        } finally {
            sessionInstance.stopKeepAlive()
        }
    })
})
