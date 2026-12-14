import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const ioMock = vi.hoisted(() => vi.fn())
const listOpencodeModelsForCwdMock = vi.hoisted(() => vi.fn())
const listOpencodeModelVariantsMock = vi.hoisted(() => vi.fn())
const listGrokModelsForCwdMock = vi.hoisted(() => vi.fn())
const listCopilotModelsForCwdMock = vi.hoisted(() => vi.fn())
const listKimiModelsForCwdMock = vi.hoisted(() => vi.fn())
const inspectCursorChatStoreMock = vi.hoisted(() => vi.fn())

vi.mock('socket.io-client', () => ({
    io: ioMock
}))

vi.mock('@/api/auth', () => ({
    getAuthToken: () => 'cli-token'
}))

vi.mock('../modules/common/opencodeModels', () => ({
    listOpencodeModelsForCwd: listOpencodeModelsForCwdMock
}))

vi.mock('../modules/common/opencodeModelVariants', () => ({
    listOpencodeModelVariants: listOpencodeModelVariantsMock
}))

vi.mock('../modules/common/grokModels', () => ({
    listGrokModelsForCwd: listGrokModelsForCwdMock
}))

vi.mock('../modules/common/copilotModels', () => ({
    listCopilotModelsForCwd: listCopilotModelsForCwdMock
}))

vi.mock('../modules/common/kimiModels', () => ({
    listKimiModelsForCwd: listKimiModelsForCwdMock
}))

vi.mock('@/cursor/cursorChatStoreStatus', () => ({
    inspectCursorChatStore: inspectCursorChatStoreMock
}))

vi.mock('../modules/common/opencodeSessions', () => ({
    listLocalOpencodeSessionSummaries: vi.fn().mockResolvedValue([
        { id: 'opencode-wired', title: 'Wired opencode session', lastUserMessage: null, cwd: '/tmp/wired', file: '/tmp/wired.db', modifiedAt: 1 }
    ]),
    listLocalOpencodeSessionsWithMessagesByIds: vi.fn().mockResolvedValue([])
}))

import { ApiMachineClient, normalizeWindowsDriveRoot } from './apiMachine'
import { registerLocalSessionSource } from '../modules/common/localSessions/registry'
import { claudeLocalSessionSource } from '../modules/common/localSessions/sources/claude'
import type { Machine } from './types'

function makeMachine(id: string): Machine {
    return {
        id,
        namespace: 'default',
        seq: 1,
        createdAt: 0,
        updatedAt: 0,
        active: true,
        activeAt: 0,
        metadata: null,
        metadataVersion: 0,
        runnerState: null,
        runnerStateVersion: 0
    }
}

function callListLocalSessions(client: ApiMachineClient, machineId: string, params: { flavor: string; cwd?: string | null; sessionIds?: string[] }): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    return manager.handleRequest({
        method: `${machineId}:listLocalSessions`,
        params: JSON.stringify(params)
    }).then((raw) => JSON.parse(raw) as unknown)
}

describe('ApiMachineClient ListLocalSessions wiring', () => {
    it('routes the Claude flavor through the registry handler', async () => {
        const claudeHome = mkdtempSync(join(tmpdir(), 'hapi-lls-claude-'))
        const original = {
            CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR
        }
        process.env.CLAUDE_CONFIG_DIR = claudeHome
        const projectDir = join(claudeHome, 'projects', '-tmp-wired')
        mkdirSync(projectDir, { recursive: true })
        writeFileSync(join(projectDir, 'claude-wired.jsonl'), [
            JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-11-13T00:00:00.000Z', cwd: '/tmp/wired', message: { role: 'user', content: 'wired claude' } })
        ].join('\n'))

        const machine = makeMachine('wiring-machine')
        const client = new ApiMachineClient('cli-token', machine)
        try {
            const claude = await callListLocalSessions(client, machine.id, { flavor: 'claude' }) as { success: boolean; sessions: Array<Record<string, unknown>> }
            expect(claude.success).toBe(true)
            expect(claude.sessions[0]).toMatchObject({ id: 'claude-wired', flavor: 'claude' })
        } finally {
            client.shutdown()
            if (original.CLAUDE_CONFIG_DIR === undefined) delete process.env.CLAUDE_CONFIG_DIR
            else process.env.CLAUDE_CONFIG_DIR = original.CLAUDE_CONFIG_DIR
            rmSync(claudeHome, { recursive: true, force: true })
        }
    })

    it('maps a thrown source error to a failed ListLocalSessions response', async () => {
        const machine = makeMachine('throwing-machine')
        const client = new ApiMachineClient('cli-token', machine)
        registerLocalSessionSource({
            flavor: 'claude',
            list: async () => { throw new Error('disk on fire') }
        } as typeof claudeLocalSessionSource)
        try {
            const result = await callListLocalSessions(client, machine.id, { flavor: 'claude' }) as { success?: boolean; error?: string }
            expect(result).toMatchObject({ success: false, error: 'disk on fire' })
        } finally {
            registerLocalSessionSource(claudeLocalSessionSource)
            client.shutdown()
        }
    })
})

describe('normalizeWindowsDriveRoot', () => {
    it('restores the trailing separator when Windows realpath returns a bare drive', () => {
        expect(normalizeWindowsDriveRoot('C:')).toBe('C:\\')
        expect(normalizeWindowsDriveRoot('D:')).toBe('D:\\')
    })

    it('leaves non-drive-root paths unchanged', () => {
        expect(normalizeWindowsDriveRoot('C:\\Users')).toBe('C:\\Users')
        expect(normalizeWindowsDriveRoot('/tmp/workspace')).toBe('/tmp/workspace')
    })
})

async function callListOpencodeModels(client: ApiMachineClient, machineId: string, cwd: string): Promise<unknown> {
    // Reach into the private rpc handler manager to dispatch a request.
    // Mirrors how the on-socket 'rpc-request' listener invokes handleRequest.
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:listOpencodeModelsForCwd`,
        params: JSON.stringify({ cwd })
    })
    return JSON.parse(raw) as unknown
}

async function callListOpencodeModelVariants(client: ApiMachineClient, machineId: string, cwd: string): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:listOpencodeModelVariants`,
        params: JSON.stringify({ cwd })
    })
    return JSON.parse(raw) as unknown
}

async function callListGrokModels(client: ApiMachineClient, machineId: string, cwd: string): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:listGrokModelsForCwd`,
        params: JSON.stringify({ cwd })
    })
    return JSON.parse(raw) as unknown
}

async function callListCopilotModels(client: ApiMachineClient, machineId: string, cwd: string): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:listCopilotModelsForCwd`,
        params: JSON.stringify({ cwd })
    })
    return JSON.parse(raw) as unknown
}

async function callListKimiModels(client: ApiMachineClient, machineId: string, cwd: string): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:listKimiModelsForCwd`,
        params: JSON.stringify({ cwd })
    })
    return JSON.parse(raw) as unknown
}

async function callCursorChatStoreStatus(
    client: ApiMachineClient,
    machineId: string,
    params: { workspacePath: string; cursorSessionId: string; homeDir?: string }
): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:cursor-chat-store-status`,
        params: JSON.stringify(params)
    })
    return JSON.parse(raw) as unknown
}

async function callListCodexSessions(client: ApiMachineClient, machineId: string, params: { cwd?: string | null; sessionIds?: string[] }): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:listCodexSessions`,
        params: JSON.stringify(params)
    })
    return JSON.parse(raw) as unknown
}

async function callListPiSessions(client: ApiMachineClient, machineId: string, params: { cwd?: string | null; sessionIds?: string[] }): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:listPiSessions`,
        params: JSON.stringify(params)
    })
    return JSON.parse(raw) as unknown
}

async function callArchiveCodexSession(client: ApiMachineClient, machineId: string, sessionId: string): Promise<unknown> {
    const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
    const raw = await manager.handleRequest({
        method: `${machineId}:archiveCodexSession`,
        params: JSON.stringify({ sessionId })
    })
    return JSON.parse(raw) as unknown
}

describe('ApiMachineClient SpawnHappySession handler', () => {
    let workspaceRoot: string

    beforeEach(() => {
        ioMock.mockReset()
        workspaceRoot = mkdtempSync(join(tmpdir(), 'hapi-machine-spawn-'))
    })

    afterEach(() => {
        rmSync(workspaceRoot, { recursive: true, force: true })
    })

    async function callSpawnHappySession(
        client: ApiMachineClient,
        machineId: string,
        params: Record<string, unknown>
    ): Promise<unknown> {
        const manager = (client as unknown as {
            rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> }
        }).rpcHandlerManager
        const raw = await manager.handleRequest({
            method: `${machineId}:spawn-happy-session`,
            params: JSON.stringify(params)
        })
        return JSON.parse(raw) as unknown
    }

    it('forwards collaborationMode and serviceTier to spawnSession', async () => {
        const machine = makeMachine('machine-spawn-1')
        const client = new ApiMachineClient('cli-token', machine, [workspaceRoot])
        const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'session-1' }))

        client.setRPCHandlers({
            spawnSession,
            stopSession: vi.fn(async () => 'stopped' as const),
            requestShutdown: vi.fn()
        })

        try {
            const result = await callSpawnHappySession(client, machine.id, {
                directory: workspaceRoot,
                agent: 'codex',
                serviceTier: 'fast',
                collaborationMode: 'plan'
            })

            expect(result).toEqual({ type: 'success', sessionId: 'session-1' })
            expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
                directory: workspaceRoot,
                agent: 'codex',
                serviceTier: 'fast',
                collaborationMode: 'plan'
            }))
        } finally {
            client.shutdown()
        }
    })

    it('returns childStarted:false on outside_workspace_roots so hub deletes the stub', async () => {
        const machine = makeMachine('machine-spawn-outside')
        const client = new ApiMachineClient('cli-token', machine, [workspaceRoot])
        const spawnSession = vi.fn()

        client.setRPCHandlers({
            spawnSession,
            stopSession: vi.fn(async () => 'stopped' as const),
            requestShutdown: vi.fn()
        })

        try {
            const result = await callSpawnHappySession(client, machine.id, {
                directory: '/tmp/definitely-outside-roots',
                agent: 'claude',
            })

            expect(result).toEqual({
                type: 'error',
                errorMessage: "Directory is outside this machine's workspace roots",
                code: 'outside_workspace_roots',
                childStarted: false,
            })
            expect(spawnSession).not.toHaveBeenCalled()
        } finally {
            client.shutdown()
        }
    })

    it.each([
        ['a runner rejection before exec', { childStarted: false }, { childStarted: false }],
        ['an ambiguous runner failure', {}, {}],
    ])('forwards childStarted for %s', async (_name, runnerExtra, expectedExtra) => {
        const machine = makeMachine('machine-spawn-runner-error')
        const client = new ApiMachineClient('cli-token', machine, [workspaceRoot])
        const spawnSession = vi.fn(async () => ({
            type: 'error' as const,
            errorMessage: 'Path is not a Git repository',
            ...runnerExtra,
        }))

        client.setRPCHandlers({
            spawnSession,
            stopSession: vi.fn(async () => 'stopped' as const),
            requestShutdown: vi.fn()
        })

        try {
            const result = await callSpawnHappySession(client, machine.id, {
                directory: workspaceRoot,
                agent: 'claude',
                sessionType: 'worktree',
            })

            expect(result).toEqual({
                type: 'error',
                errorMessage: 'Path is not a Git repository',
                ...expectedExtra,
            })
        } finally {
            client.shutdown()
        }
    })
})

describe('ApiMachineClient keepAlive lifecycle', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('clears priming timeout on shutdown before first machine-alive emit', () => {
        const machine = makeMachine('machine-keepalive')
        const client = new ApiMachineClient('cli-token', machine)
        const emit = vi.fn()
        ;(client as unknown as { socket: { emit: typeof emit; close: () => void } }).socket = {
            emit,
            close: vi.fn(),
        } as never

        const priv = client as unknown as {
            startKeepAlive: () => void
            keepAliveInterval: NodeJS.Timeout | null
            keepAliveStartTimeout: ReturnType<typeof setTimeout> | null
        }

        priv.startKeepAlive()
        client.shutdown()
        vi.advanceTimersByTime(100)

        expect(emit).not.toHaveBeenCalled()
        expect(priv.keepAliveInterval).toBeNull()
        expect(priv.keepAliveStartTimeout).toBeNull()
    })

    it('clears running keepAlive interval on shutdown', () => {
        const machine = makeMachine('machine-keepalive-2')
        const client = new ApiMachineClient('cli-token', machine)
        const emit = vi.fn()
        ;(client as unknown as { socket: { emit: typeof emit; close: () => void } }).socket = {
            emit,
            close: vi.fn(),
        } as never

        const priv = client as unknown as {
            startKeepAlive: () => void
            keepAliveInterval: NodeJS.Timeout | null
        }

        priv.startKeepAlive()
        vi.advanceTimersByTime(50)
        expect(emit).toHaveBeenCalledTimes(1)

        client.shutdown()
        vi.advanceTimersByTime(20_000)

        expect(emit).toHaveBeenCalledTimes(1)
        expect(priv.keepAliveInterval).toBeNull()
    })
})

describe('ApiMachineClient list-directory handler', () => {
    let workspaceRoot: string

    beforeEach(() => {
        ioMock.mockReset()
        workspaceRoot = mkdtempSync(join(tmpdir(), 'hapi-machine-ls-'))
        mkdirSync(join(workspaceRoot, 'visible-dir'))
        mkdirSync(join(workspaceRoot, '.hidden-dir'))
        writeFileSync(join(workspaceRoot, 'plain.txt'), 'x')
        writeFileSync(join(workspaceRoot, '.hidden-file'), 'x')
    })

    afterEach(() => {
        rmSync(workspaceRoot, { recursive: true, force: true })
    })

    async function callListDirectory(client: ApiMachineClient, machineId: string, params: { path: string; includeHidden?: boolean }): Promise<unknown> {
        const manager = (client as unknown as { rpcHandlerManager: { handleRequest: (req: { method: string; params: string }) => Promise<string> } }).rpcHandlerManager
        const raw = await manager.handleRequest({
            method: `${machineId}:list-directory`,
            params: JSON.stringify(params)
        })
        return JSON.parse(raw) as unknown
    }

    function entryNames(result: unknown): string[] {
        const entries = (result as { success: boolean; entries?: { name: string }[] }).entries ?? []
        return entries.map((entry) => entry.name).sort()
    }

    it('browses outside the home directory when no workspace roots are configured', async () => {
        const machine = makeMachine('machine-ls-unrestricted')
        const client = new ApiMachineClient('cli-token', machine)
        try {
            const result = await callListDirectory(client, machine.id, { path: workspaceRoot })
            expect((result as { success: boolean }).success).toBe(true)
            expect(entryNames(result)).toEqual(['plain.txt', 'visible-dir'])
        } finally {
            client.shutdown()
        }
    })

    it('lists in-root directory links and rejects links escaping explicit workspace roots', async () => {
        const outside = mkdtempSync(join(tmpdir(), 'hapi-machine-ls-outside-'))
        mkdirSync(join(workspaceRoot, 'visible-dir', '.git'))
        symlinkSync(join(workspaceRoot, 'visible-dir'), join(workspaceRoot, 'linked-repo'), 'dir')
        symlinkSync(outside, join(workspaceRoot, 'escape'), 'dir')
        const machine = makeMachine('machine-ls-links')
        const client = new ApiMachineClient('cli-token', machine, [workspaceRoot])
        try {
            const result = await callListDirectory(client, machine.id, { path: workspaceRoot })
            expect(result).toMatchObject({
                success: true,
                entries: expect.arrayContaining([
                    expect.objectContaining({ name: 'linked-repo', type: 'directory', isGitRepo: true }),
                ]),
            })
            expect(entryNames(result)).not.toContain('escape')
            expect(await callListDirectory(client, machine.id, { path: join(workspaceRoot, 'escape') }))
                .toEqual({ success: false, error: 'Path is outside workspace roots' })
            expect(await callListDirectory(client, machine.id, { path: join(workspaceRoot, '..') }))
                .toEqual({ success: false, error: 'Path is outside workspace roots' })
            expect(await callListDirectory(client, machine.id, { path: join(workspaceRoot, 'linked-repo') }))
                .toMatchObject({ success: true })
        } finally {
            client.shutdown()
            rmSync(outside, { recursive: true, force: true })
        }
    })

    it('filters dot-prefixed entries by default', async () => {
        const machine = makeMachine('machine-ls-1')
        const client = new ApiMachineClient('cli-token', machine, [workspaceRoot])

        try {
            const result = await callListDirectory(client, machine.id, { path: workspaceRoot })
            expect((result as { success: boolean }).success).toBe(true)
            expect(entryNames(result)).toEqual(['plain.txt', 'visible-dir'])
        } finally {
            client.shutdown()
        }
    })

    it('includes dot-prefixed entries when includeHidden is true', async () => {
        const machine = makeMachine('machine-ls-2')
        const client = new ApiMachineClient('cli-token', machine, [workspaceRoot])

        try {
            const result = await callListDirectory(client, machine.id, { path: workspaceRoot, includeHidden: true })
            expect((result as { success: boolean }).success).toBe(true)
            expect(entryNames(result)).toEqual(['.hidden-dir', '.hidden-file', 'plain.txt', 'visible-dir'])
        } finally {
            client.shutdown()
        }
    })
})

describe('ApiMachineClient connect runner-state advertisement', () => {
    beforeEach(() => {
        ioMock.mockReset()
    })

    it('advertises piExistingSessionResume with the running state on connect', async () => {
        const machine = makeMachine('capability-machine')
        let connectHandler: () => void = () => {}
        const emitWithAck = vi.fn().mockResolvedValue({
            result: 'success',
            version: 2,
            runnerState: { status: 'running', capabilities: { piExistingSessionResume: true } }
        })
        const socket = {
            on: vi.fn((event: string, handler: () => void) => {
                if (event === 'connect') connectHandler = handler
            }),
            emit: vi.fn(),
            emitWithAck,
            close: vi.fn()
        }
        ioMock.mockReturnValue(socket)

        const client = new ApiMachineClient('cli-token', machine)
        try {
            client.connect()
            connectHandler()
            await vi.waitFor(() => {
                expect(emitWithAck).toHaveBeenCalled()
            })
            expect(emitWithAck).toHaveBeenCalledWith('machine-update-state', expect.objectContaining({
                runnerState: expect.objectContaining({
                    status: 'running',
                    capabilities: expect.objectContaining({ piExistingSessionResume: true })
                })
            }))
        } finally {
            client.shutdown()
        }
    })
})

describe('ApiMachineClient child-exit notices', () => {
    beforeEach(() => {
        ioMock.mockReset()
    })

    it('reports a dead child on the machine socket with its process generation', () => {
        const machine = makeMachine('machine-child-exit')
        const socket = {
            on: vi.fn(),
            emit: vi.fn(),
            emitWithAck: vi.fn().mockResolvedValue({ result: 'success', version: 1 }),
            close: vi.fn()
        }
        ioMock.mockReturnValue(socket)

        const client = new ApiMachineClient('cli-token', machine)
        try {
            client.connect()
            client.reportSessionChildExited({
                sid: 'session-1',
                pid: 4321,
                processStartMarker: 'Mon Jan  1 00:00:00 2024'
            })

            expect(socket.emit).toHaveBeenCalledWith('session-child-exited', {
                machineId: machine.id,
                sid: 'session-1',
                pid: 4321,
                processStartMarker: 'Mon Jan  1 00:00:00 2024',
                time: expect.any(Number)
            })
        } finally {
            client.shutdown()
        }
    })
})
