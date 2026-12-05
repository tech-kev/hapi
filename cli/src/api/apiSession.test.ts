import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from './types'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { MessageQueue2 } from '../utils/MessageQueue2'
import { getProcessStartMarker } from '../utils/process'

const socketHarness = vi.hoisted(() => ({
    /** The options every `io()` call was made with, in order. */
    ioOptions: [] as Array<Record<string, unknown>>,
    sockets: [] as Array<{
        connected: boolean
        connectCalls: number
        connectImmediately: boolean
        emitted: Array<{ event: string; args: unknown[] }>
        listeners: Map<string, Array<(...args: any[]) => void>>
        trigger: (event: string, ...args: any[]) => void
        triggerConnect: () => void
        triggerConnectError: () => void
        timeoutEmits: Array<{ event: string; ms: number }>
        emitWithAckImpl: (event: string, ...args: unknown[]) => Promise<unknown>
    }>
}))

const axiosHarness = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn()
}))

vi.mock('socket.io-client', () => ({
    io: (_url: string, options: Record<string, unknown>) => {
        socketHarness.ioOptions.push(options)
        const state: (typeof socketHarness.sockets)[number] = {
            connected: false,
            connectCalls: 0,
            connectImmediately: true,
            emitted: [] as Array<{ event: string; args: unknown[] }>,
            listeners: new Map<string, Array<(...args: any[]) => void>>(),
            trigger: () => {},
            triggerConnect: () => {},
            triggerConnectError: () => {},
            timeoutEmits: [] as Array<{ event: string; ms: number }>,
            emitWithAckImpl: async () => ({})
        }
        state.trigger = (event: string, ...args: any[]) => {
            for (const listener of state.listeners.get(event) ?? []) {
                listener(...args)
            }
        }
        const triggerConnect = () => {
            state.connected = true
            state.trigger('connect')
        }
        state.triggerConnect = triggerConnect
        state.triggerConnectError = () => {
            state.trigger('connect_error', new Error('connect failed'))
        }
        const socket = {
            get connected() {
                return state.connected
            },
            on: (event: string, listener: (...args: any[]) => void) => {
                const listeners = state.listeners.get(event) ?? []
                listeners.push(listener)
                state.listeners.set(event, listeners)
                return socket
            },
            off: (event: string, listener: (...args: any[]) => void) => {
                const listeners = state.listeners.get(event) ?? []
                state.listeners.set(event, listeners.filter((candidate) => candidate !== listener))
                return socket
            },
            emit: (event: string, ...args: unknown[]) => {
                state.emitted.push({ event, args })
                return socket
            },
            emitWithAck: async (event: string, ...args: unknown[]) => state.emitWithAckImpl(event, ...args),
            timeout: (ms: number) => ({
                emitWithAck: async (event: string, ...args: unknown[]) => {
                    state.timeoutEmits.push({ event, ms })
                    let timer: ReturnType<typeof setTimeout> | undefined
                    try {
                        return await Promise.race([
                            state.emitWithAckImpl(event, ...args),
                            new Promise<never>((_, reject) => {
                                timer = setTimeout(() => reject(new Error('operation has timed out')), ms)
                            })
                        ])
                    } finally {
                        if (timer !== undefined) {
                            clearTimeout(timer)
                        }
                    }
                }
            }),
            connect: () => {
                state.connectCalls += 1
                if (state.connectImmediately) {
                    triggerConnect()
                }
                return socket
            },
            disconnect: () => {
                state.connected = false
                return socket
            }
        }
        Object.assign(socket, {
            volatile: socket,
            io: { opts: { reconnection: true } }
        })
        socketHarness.sockets.push(state)
        return socket
    }
}))

vi.mock('axios', () => ({
    default: {
        get: axiosHarness.get,
        post: axiosHarness.post,
        isAxiosError: (error: unknown) => (
            typeof error === 'object'
            && error !== null
            && 'isAxiosError' in error
            && error.isAxiosError === true
        )
    }
}))

import { ApiSessionClient, isExternalUserMessage, IncomingMessageFilter } from './apiSession'

function createSession(overrides: Partial<Session> = {}): Session {
    return {
        id: '11111111-1111-4111-8111-111111111111',
        namespace: 'pending',
        seq: 0,
        createdAt: 1,
        updatedAt: 1,
        active: false,
        activeAt: 1,
        metadata: null,
        metadataVersion: 0,
        agentState: { controlledByUser: false },
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 1,
        todos: [],
        model: null,
        modelReasoningEffort: null,
        effort: null,
        serviceTier: null,
        permissionMode: undefined,
        collaborationMode: undefined,
        ...overrides
    }
}

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((promiseResolve, promiseReject) => {
        resolve = promiseResolve
        reject = promiseReject
    })
    return { promise, resolve, reject }
}

function triggerIncomingUserMessage(
    socket: (typeof socketHarness.sockets)[number],
    message: {
        id?: string
        seq: number
        text: string
        sentFrom: 'cli' | 'webapp' | 'telegram-bot'
    }
): void {
    socket.trigger('update', {
        body: {
            t: 'new-message',
            message: {
                id: message.id,
                seq: message.seq,
                localId: null,
                content: {
                    role: 'user',
                    content: {
                        type: 'text',
                        text: message.text
                    },
                    meta: {
                        sentFrom: message.sentFrom
                    }
                }
            }
        }
    })
}

describe('ApiSessionClient input buffered during initialization', () => {
    function message(text: string, localId: string, seq: number) {
        return {
            id: `message-${seq}`, seq, localId,
            content: { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'webapp' } },
        }
    }

    it.each([false, true])('cancels buffered input before a user-message handler is ready (callback=%s)', async (withCallback) => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession({ namespace: 'default' }))
        const socket = socketHarness.sockets[0]!
        const update = socket.listeners.get('update')![0]!
        const cancel = vi.fn(() => false)
        if (withCallback) client.onCancelQueuedMessage(cancel)
        await update({ body: { t: 'new-message', message: message('cancel me', 'local-1', 1) } })
        await update({ body: { t: 'new-message', message: message('keep me', 'local-2', 2) } })
        const ack = vi.fn()

        await update({ body: { t: 'cancel-queued-message', localId: 'local-1' } }, ack)
        expect(ack).toHaveBeenCalledWith({ removed: true, inFlight: false, indeterminate: false, consumed: false })
        expect(cancel).not.toHaveBeenCalled()
        const onMessage = vi.fn()
        client.onUserMessage(onMessage)
        expect(onMessage).toHaveBeenCalledTimes(1)
        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({ content: { type: 'text', text: 'keep me' } }), 'local-2')
        client.close()
    })

    it.each([false, true])('replaces buffered input on retry without flushing twice (callback=%s)', async (withCallback) => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession({ namespace: 'default' }))
        const socket = socketHarness.sockets[0]!
        const update = socket.listeners.get('update')![0]!
        const cancel = vi.fn(() => 'consumed' as const)
        if (withCallback) client.onCancelQueuedMessage(cancel)
        await update({ body: { t: 'new-message', message: message('original', 'local-1', 1) } })
        const ack = vi.fn()
        await update({ body: { t: 'retry-queued-message', localId: 'local-1', message: message('replacement', 'local-1', 1) } }, ack)
        expect(ack).toHaveBeenCalledWith({ removed: false, accepted: true })
        expect(cancel).not.toHaveBeenCalled()
        const onMessage = vi.fn()
        client.onUserMessage(onMessage)
        expect(onMessage).toHaveBeenCalledTimes(1)
        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({ content: { type: 'text', text: 'replacement' } }), 'local-1')
        client.close()
    })

    it.each(['in-flight', 'consumed', 'indeterminate'] as const)('keeps %s cancellation semantics after input leaves the buffer', async (result) => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession({ namespace: 'default' }))
        const update = socketHarness.sockets[0]!.listeners.get('update')![0]!
        const cancel = vi.fn(async () => result)
        client.onCancelQueuedMessage(cancel)
        const ack = vi.fn()
        await update({ body: { t: 'cancel-queued-message', localId: 'local-1' } }, ack)
        expect(cancel).toHaveBeenCalledWith('local-1')
        expect(ack).toHaveBeenCalledWith({
            removed: false, inFlight: result === 'in-flight', indeterminate: result === 'indeterminate', consumed: result === 'consumed',
        })
        client.close()
    })
})

describe('ApiSessionClient lazy materialization', () => {
    it('does not connect or materialize without a real user message', async () => {
        socketHarness.sockets.length = 0
        const materialize = vi.fn(async () => createSession())
        const client = new ApiSessionClient('token', createSession(), { materialize })

        client.updateMetadata(() => ({ path: '/tmp/project', host: 'localhost', codexSessionId: 'codex-thread' }))
        client.sendSessionEvent({ type: 'ready' })
        client.keepAlive(false, 'local')
        await client.flush({ timeoutMs: 100 })

        expect(client.getState()).toBe('pending')
        expect(materialize).not.toHaveBeenCalled()
        expect(socketHarness.sockets[0]?.connectCalls).toBe(0)
        expect(socketHarness.sockets[0]?.emitted).toEqual([])
        client.close()
    })

    it('materializes on the first user message and replays queued events', async () => {
        socketHarness.sockets.length = 0
        const materialize = vi.fn(async (snapshot) => createSession({
            namespace: 'default',
            metadata: snapshot.metadata,
            metadataVersion: 1,
            agentState: snapshot.agentState,
            agentStateVersion: 1
        }))
        const client = new ApiSessionClient('token', createSession(), { materialize })
        client.updateMetadata(() => ({ path: '/tmp/project', host: 'localhost', codexSessionId: 'codex-thread' }))
        client.sendSessionEvent({ type: 'ready' })

        client.sendUserMessage('hello')
        expect(await client.materialize()).toBe(true)

        expect(materialize).toHaveBeenCalledWith({
            metadata: { path: '/tmp/project', host: 'localhost', codexSessionId: 'codex-thread' },
            agentState: { controlledByUser: false }
        }, expect.any(AbortSignal))
        expect(client.getState()).toBe('active')
        expect(socketHarness.sockets[0]?.connectCalls).toBe(1)
        expect(socketHarness.sockets[0]?.emitted.map((entry) => entry.event)).toEqual([
            'message',
            'message',
            'session-alive'
        ])
        client.close()
    })

    it('materializes on non-text user activity and preserves following agent events', async () => {
        socketHarness.sockets.length = 0
        const pendingMaterialization = deferred<Session>()
        const materialize = vi.fn(async () => await pendingMaterialization.promise)
        const client = new ApiSessionClient('token', createSession(), { materialize })

        client.notifyUserActivity()
        client.sendAgentMessage({ type: 'message', message: 'image response' })
        expect(client.getState()).toBe('materializing')

        pendingMaterialization.resolve(createSession({ namespace: 'default' }))
        expect(await client.materialize()).toBe(true)

        expect(materialize).toHaveBeenCalledTimes(1)
        const messages = socketHarness.sockets[0]?.emitted.filter((entry) => entry.event === 'message')
        expect(messages).toHaveLength(1)
        client.close()
    })

    it('preserves all replayed transcript messages while materialization is in flight', async () => {
        socketHarness.sockets.length = 0
        const pendingMaterialization = deferred<Session>()
        const client = new ApiSessionClient('token', createSession(), {
            materialize: async () => await pendingMaterialization.promise
        })
        const expectedMessages: string[] = []

        for (let index = 0; index < 150; index += 1) {
            const userMessage = `user-${index}`
            const agentMessage = `agent-${index}`
            expectedMessages.push(userMessage, agentMessage)
            client.sendUserMessage(userMessage)
            client.sendAgentMessage({ type: 'message', message: agentMessage })
        }

        pendingMaterialization.resolve(createSession({ namespace: 'default' }))
        expect(await client.materialize()).toBe(true)

        const emittedMessages = socketHarness.sockets[0]?.emitted
            .filter((entry) => entry.event === 'message')
            .map((entry) => {
                const payload = entry.args[0] as {
                    message: {
                        role: 'user' | 'agent'
                        content: { text?: string; data?: { message?: string } }
                    }
                }
                return payload.message.role === 'user'
                    ? payload.message.content.text
                    : payload.message.content.data?.message
            })

        expect(emittedMessages).toEqual(expectedMessages)
        client.close()
    })

    it('keeps an error event when the pending droppable queue overflows during materialization', async () => {
        socketHarness.sockets.length = 0
        const pendingMaterialization = deferred<Session>()
        const client = new ApiSessionClient('token', createSession(), {
            materialize: async () => await pendingMaterialization.promise
        })

        client.notifyUserActivity()
        client.sendSessionEvent({ type: 'error', message: 'Antigravity quota reached' })
        for (let index = 0; index < 300; index += 1) {
            client.sendSessionEvent({ type: 'ready' })
        }

        pendingMaterialization.resolve(createSession({ namespace: 'default' }))
        expect(await client.materialize()).toBe(true)

        const events = socketHarness.sockets[0]?.emitted
            .filter((entry) => entry.event === 'message')
            .map((entry) => (entry.args[0] as { message: { content: { data: { type: string; message?: string } } } }).message.content.data)
        expect(events).toContainEqual({ type: 'error', message: 'Antigravity quota reached' })
        client.close()
    })

    it('drains in-flight materialization and initial socket delivery before closing', async () => {
        socketHarness.sockets.length = 0
        const pendingMaterialization = deferred<Session>()
        const client = new ApiSessionClient('token', createSession(), {
            materialize: async () => await pendingMaterialization.promise
        })
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')
        socket.connectImmediately = false

        client.sendUserMessage('persist me')
        client.sendAgentMessage({ type: 'message', message: 'persist response' })
        client.sendSessionDeath('completed')

        let flushed = false
        const flushTask = client.flush({ timeoutMs: 1_000 }).then(() => {
            flushed = true
        })
        await Promise.resolve()
        expect(flushed).toBe(false)

        pendingMaterialization.resolve(createSession({ namespace: 'default' }))
        await vi.waitFor(() => expect(socket.connectCalls).toBe(1))
        expect(flushed).toBe(false)

        socket.triggerConnectError()
        await Promise.resolve()
        expect(flushed).toBe(false)

        socket.triggerConnect()
        await flushTask

        // The connect that flushes the queue must not follow session-end
        // with a session-alive, which would mark the ended session active.
        expect(socket.emitted.map((entry) => entry.event)).toEqual([
            'message',
            'message',
            'session-end'
        ])
        client.close()
    })

    it('skips materialization backoff and performs one final attempt during shutdown drain', async () => {
        socketHarness.sockets.length = 0
        const materialize = vi.fn(async () => {
            if (materialize.mock.calls.length === 1) {
                throw Object.assign(new Error('hub unavailable'), { isAxiosError: true })
            }
            return createSession({ namespace: 'default' })
        })
        const client = new ApiSessionClient('token', createSession(), { materialize })

        client.sendUserMessage('hello')
        await vi.waitFor(() => expect(materialize).toHaveBeenCalledTimes(1))
        await Promise.resolve()

        await client.flush({ timeoutMs: 500 })

        expect(materialize).toHaveBeenCalledTimes(2)
        expect(client.getState()).toBe('active')
        expect(socketHarness.sockets[0]?.emitted.some((entry) => entry.event === 'message')).toBe(true)
        client.close()
    })

    it('aborts in-flight materialization when closed', async () => {
        socketHarness.sockets.length = 0
        const observedSignals: AbortSignal[] = []
        const materialize = vi.fn(async (_snapshot, signal: AbortSignal) => {
            observedSignals.push(signal)
            return await new Promise<Session>((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            })
        })
        const client = new ApiSessionClient('token', createSession(), { materialize })

        const task = client.materialize()
        await Promise.resolve()
        client.close()

        expect(await task).toBe(false)
        expect(observedSignals[0]?.aborted).toBe(true)
        expect(client.getState()).toBe('closed')
    })

    it('reconnects a disconnected active session during final flush', async () => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession({ namespace: 'default' }))
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')
        socket.connected = false
        socket.connectImmediately = false
        client.sendSessionDeath('completed')

        let flushed = false
        const flushTask = client.flush({ timeoutMs: 500 }).then(() => {
            flushed = true
        })
        await vi.waitFor(() => expect(socket.connectCalls).toBe(2))
        expect(flushed).toBe(false)

        socket.triggerConnect()
        await flushTask

        expect(socket.emitted.some((entry) => entry.event === 'session-end')).toBe(true)
        client.close()
    })

    it('reports an unconfirmed final flush when the socket cannot reconnect before the deadline', async () => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession({ namespace: 'default' }))
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')
        socket.connected = false
        socket.connectImmediately = false
        client.sendSessionDeath('cleared')

        await expect(client.flush({ timeoutMs: 20 })).resolves.toBe(false)

        expect(socket.connectCalls).toBeGreaterThan(0)
        client.close()
    })

    it('emits hub-archived from update-session metadata (#1910)', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
        const session = createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
            metadataVersion: 1
        })
        const client = new ApiSessionClient('token', session)
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')

        let archived = false
        client.on('hub-archived', () => { archived = true })

        socket.trigger('update', {
            body: {
                t: 'update-session',
                sid: session.id,
                metadata: {
                    version: 2,
                    value: {
                        path: '/tmp',
                        host: 'h',
                        flavor: 'claude',
                        lifecycleState: 'archived',
                        archivedBy: 'hub',
                        archiveReason: 'Archived from hub (CLI unreachable)'
                    }
                },
                agentState: null
            }
        })

        expect(archived).toBe(true)
        expect(client.getMetadata()?.lifecycleState).toBe('archived')
        client.close()
    })

    it('stops metadata CAS when hub returns archived on version-mismatch (#1911 M1)', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
        const session = createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude', lifecycleState: 'running' },
            metadataVersion: 1
        })
        const client = new ApiSessionClient('token', session)
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')

        let ackCalls = 0
        let archived = false
        client.on('hub-archived', () => { archived = true })
        socket.emitWithAckImpl = async (event) => {
            if (event !== 'update-metadata') return {}
            ackCalls += 1
            return {
                result: 'version-mismatch',
                version: 2,
                metadata: {
                    path: '/tmp',
                    host: 'h',
                    flavor: 'claude',
                    lifecycleState: 'archived',
                    archivedBy: 'hub',
                    archiveReason: 'Archived from hub'
                }
            }
        }

        client.updateMetadata((meta) => ({ ...meta, lifecycleState: 'running', hostPid: 42 }))

        await vi.waitFor(() => {
            expect(client.getMetadata()?.lifecycleState).toBe('archived')
            expect(archived).toBe(true)
        })
        await new Promise((r) => setTimeout(r, 50))
        expect(ackCalls).toBe(1)
        client.close()
    })

    it('exits via hub-archived on success+merge-preserve ack (#1911 criterion 6)', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
        const session = createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude', lifecycleState: 'running' },
            metadataVersion: 1
        })
        const client = new ApiSessionClient('token', session)
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')

        let ackCalls = 0
        let archived = false
        client.on('hub-archived', () => { archived = true })
        socket.emitWithAckImpl = async (event) => {
            if (event !== 'update-metadata') return {}
            ackCalls += 1
            // Hub merge-preserved archive fields and returned success.
            return {
                result: 'success',
                version: 2,
                metadata: {
                    path: '/tmp',
                    host: 'h',
                    flavor: 'claude',
                    lifecycleState: 'archived',
                    archivedBy: 'hub',
                    archiveReason: 'Archived from hub',
                    hostPid: 42
                }
            }
        }

        client.updateMetadata((meta) => ({ ...meta, lifecycleState: 'running', hostPid: 42 }))

        await vi.waitFor(() => {
            expect(archived).toBe(true)
            expect(client.getMetadata()?.lifecycleState).toBe('archived')
        })
        await new Promise((r) => setTimeout(r, 50))
        expect(ackCalls).toBe(1)
        client.close()
    })

    it('reconciles hub-archived metadata on reconnect (#1910)', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockResolvedValue({
            data: {
                session: {
                    metadataVersion: 1,
                    metadata: { path: '/tmp', host: 'h', flavor: 'claude' }
                },
                messages: []
            }
        })

        const client = new ApiSessionClient('token', createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
            metadataVersion: 1
        }))
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')

        let archived = false
        client.on('hub-archived', () => { archived = true })

        // Establish first connection so hasConnectedOnce is true.
        socket.triggerConnect()
        await vi.waitFor(() => expect(axiosHarness.get).toHaveBeenCalled())

        axiosHarness.get.mockImplementation(async (url: string) => {
            if (String(url).includes('/messages')) {
                return { data: { messages: [] } }
            }
            return {
                data: {
                    session: {
                        metadataVersion: 5,
                        metadata: {
                            path: '/tmp',
                            host: 'h',
                            flavor: 'claude',
                            lifecycleState: 'archived',
                            archivedBy: 'hub',
                            archiveReason: 'Archived from hub (CLI unreachable)'
                        }
                    }
                }
            }
        })
        socket.connected = false
        socket.trigger('disconnect', 'transport close')
        socket.triggerConnect()

        await vi.waitFor(() => expect(archived).toBe(true))
        expect(client.getMetadata()?.archivedBy).toBe('hub')
        client.close()
    })
})

describe('ApiSessionClient incoming user messages', () => {

    describe('committed Claude rewind cursor', () => {
        const intent = { targetLocalId: 'cut', truncateFromLocalId: 'cut', keepBoundary: 'boundary', droppedPrompts: ['p1'] }
        const base = { path: '/tmp', host: 'test', flavor: 'claude' as const }
        const prompt = (id: string, seq: number) => ({ id, seq, createdAt: seq, localId: id, invokedAt: null,
            content: { role: 'user', content: { type: 'text', text: id }, meta: { sentFrom: 'webapp' } } })

        // Hub truncation after a Claude rewind lets later prompts reuse seqs below
        // the CLI's retained cursor; reconnect backfill must still retrieve them.
        it.each(['intent still pending', 'intent cleared after native proof'] as const)(
            'delivers a prompt that reuses a truncated seq after reconnect (%s)', async phase => {
                socketHarness.sockets.length = 0
                axiosHarness.get.mockReset()
                const hubMessages = [prompt('queued-low', 4)]
                const hubMetadata = { current: { ...base, claudeRewind: intent } as Record<string, unknown>, version: 2 }
                axiosHarness.get.mockImplementation(async (url: string, config: { params?: { afterSeq: number } }) =>
                    url.endsWith('/messages')
                        ? { data: { messages: hubMessages.filter(m => m.seq > config.params!.afterSeq) } }
                        : { data: { session: { metadataVersion: hubMetadata.version, metadata: hubMetadata.current } } })
                const client = new ApiSessionClient('token', createSession({ metadataVersion: 1, metadata: base }))
                const socket = socketHarness.sockets[0]
                const received = vi.fn()
                client.onUserMessage(received)
                await Promise.resolve()
                triggerIncomingUserMessage(socket, { id: 'old-tail', seq: 9, text: 'pre-rewind tail', sentFrom: 'webapp' })
                socket.trigger('update', { body: { t: 'update-session', metadata: { version: 2, value: hubMetadata.current } } })
                if (phase === 'intent cleared after native proof') {
                    hubMetadata.current = { ...base }
                    hubMetadata.version = 3
                    socket.trigger('update', { body: { t: 'update-session', metadata: { version: 3, value: hubMetadata.current } } })
                }
                received.mockClear()
                try {
                    socket.connected = false
                    socket.trigger('disconnect', 'transport close')
                    socket.triggerConnect()
                    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(1))
                    expect(received.mock.calls.map(([, id]) => id)).toEqual(['queued-low'])
                    expect(axiosHarness.get).toHaveBeenCalledWith(expect.stringContaining('/messages'),
                        expect.objectContaining({ params: { afterSeq: 0, limit: 200 } }))
                    // A second reconnect must not deliver the prompt again.
                    socket.connected = false
                    socket.trigger('disconnect', 'transport close')
                    socket.triggerConnect()
                    await vi.waitFor(() => expect((client as unknown as { backfillInFlight: Promise<void> | null })
                        .backfillInFlight).toBeNull())
                    expect(received).toHaveBeenCalledTimes(1)
                } finally { client.close() }
            })
    })

    it.each([true, false])('replays explicitly marked native queue input only for shared sessions (%s)', shared => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession({
            metadata: { path: '/tmp', host: 'test', capabilities: { concurrentClients: shared } }
        }))
        const socket = socketHarness.sockets[0]
        const received = vi.fn()
        client.onUserMessage(received)
        const message = { id: 'native-queued', seq: 10, localId: 'native-client-id', content: {
            role: 'user', content: { type: 'text', text: 'queued before exit' },
            meta: { sentFrom: 'cli', isNativeQueuedMessage: true }
        } }
        socket.trigger('update', { body: { t: 'new-message', message } })
        socket.trigger('update', { body: { t: 'new-message', message } })
        expect(received).toHaveBeenCalledTimes(shared ? 1 : 0)
        if (shared) expect(received).toHaveBeenCalledWith(expect.objectContaining({
            content: { type: 'text', text: 'queued before exit' }
        }), 'native-client-id')
        client.close()
    })
    it('ignores CLI-originated transcript messages while advancing the incoming cursor', () => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession({ namespace: 'default' }))
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')
        const onUserMessage = vi.fn()
        client.onUserMessage(onUserMessage)

        triggerIncomingUserMessage(socket, {
            id: 'historical-cli-message',
            seq: 10,
            text: 'historical prompt from the local transcript',
            sentFrom: 'cli'
        })
        triggerIncomingUserMessage(socket, {
            seq: 10,
            text: 'legacy duplicate at the filtered cursor',
            sentFrom: 'webapp'
        })
        triggerIncomingUserMessage(socket, {
            id: 'live-web-message',
            seq: 11,
            text: 'new prompt from the phone',
            sentFrom: 'webapp'
        })

        expect(onUserMessage).toHaveBeenCalledTimes(1)
        expect(onUserMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                content: expect.objectContaining({ text: 'new prompt from the phone' })
            }),
            undefined
        )
        client.close()
    })

    it('delivers only remote prompts from a mixed reconnect backfill', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockReset()
        axiosHarness.get.mockResolvedValue({
            data: {
                messages: [
                    {
                        id: 'backfilled-cli-message',
                        seq: 2,
                        createdAt: 2,
                        localId: null,
                        content: {
                            role: 'user',
                            content: { type: 'text', text: 'historical local prompt' },
                            meta: { sentFrom: 'cli' }
                        }
                    },
                    {
                        id: 'backfilled-web-message',
                        seq: 3,
                        createdAt: 3,
                        localId: null,
                        content: {
                            role: 'user',
                            content: { type: 'text', text: 'remote prompt after reconnect' },
                            meta: { sentFrom: 'webapp' }
                        }
                    }
                ]
            }
        })
        const client = new ApiSessionClient('token', createSession({ namespace: 'default' }))
        const socket = socketHarness.sockets[0]
        if (!socket) throw new Error('expected socket')
        const receivedTexts: string[] = []
        client.onUserMessage((message) => {
            receivedTexts.push(message.content.text)
        })
        triggerIncomingUserMessage(socket, {
            id: 'initial-web-message',
            seq: 1,
            text: 'initial remote prompt',
            sentFrom: 'webapp'
        })

        socket.connected = false
        socket.trigger('disconnect', 'transport close')
        socket.triggerConnect()

        await vi.waitFor(() => expect(axiosHarness.get).toHaveBeenCalledOnce())
        await vi.waitFor(() => expect(receivedTexts).toEqual([
            'initial remote prompt',
            'remote prompt after reconnect'
        ]))
        expect(axiosHarness.get).toHaveBeenCalledWith(
            expect.stringContaining('/cli/sessions/'),
            expect.objectContaining({
                params: { afterSeq: 1, limit: 200 }
            })
        )
        client.close()
    })

    it.each(['webapp', 'telegram-bot'] as const)(
        'delivers %s-originated user messages',
        (sentFrom) => {
            socketHarness.sockets.length = 0
            const client = new ApiSessionClient('token', createSession({ namespace: 'default' }))
            const socket = socketHarness.sockets[0]
            if (!socket) throw new Error('expected socket')
            const onUserMessage = vi.fn()
            client.onUserMessage(onUserMessage)

            triggerIncomingUserMessage(socket, {
                id: `${sentFrom}-message`,
                seq: 1,
                text: `prompt from ${sentFrom}`,
                sentFrom
            })

            expect(onUserMessage).toHaveBeenCalledOnce()
            expect(onUserMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    meta: { sentFrom }
                }),
                undefined
            )
            client.close()
        }
    )
})

describe('isExternalUserMessage', () => {
    const baseUserMsg = {
        type: 'user' as const,
        uuid: 'test-uuid',
        userType: 'external' as const,
        isSidechain: false,
        message: { role: 'user', content: 'hello' },
    }

    it('returns true for a real user text message', () => {
        expect(isExternalUserMessage(baseUserMsg)).toBe(true)
    })

    it('returns false when isMeta is true (skill injections)', () => {
        expect(isExternalUserMessage({ ...baseUserMsg, isMeta: true })).toBe(false)
    })

    it('returns false when isSidechain is true', () => {
        expect(isExternalUserMessage({ ...baseUserMsg, isSidechain: true })).toBe(false)
    })

    it('returns true when content is an array of text blocks', () => {
        expect(
            isExternalUserMessage({
                ...baseUserMsg,
                message: { role: 'user', content: [{ type: 'text', text: 'hello array' }] },
            } as never)
        ).toBe(true)
    })

    it('returns false when content is a non-text array (tool results)', () => {
        expect(
            isExternalUserMessage({
                ...baseUserMsg,
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'y' }] },
            } as never)
        ).toBe(false)
    })

    it('returns false for assistant messages', () => {
        expect(
            isExternalUserMessage({
                type: 'assistant',
                uuid: 'test-uuid',
                message: { role: 'assistant', content: 'hi' },
            } as never)
        ).toBe(false)
    })

    // System-injected content detection
    it('returns false for <task-notification> messages', () => {
        expect(
            isExternalUserMessage({
                ...baseUserMsg,
                message: { role: 'user', content: '<task-notification>\n<task-id>abc123</task-id>\n</task-notification>' },
            })
        ).toBe(false)
    })

    it('returns false for <command-name> messages', () => {
        expect(
            isExternalUserMessage({
                ...baseUserMsg,
                message: { role: 'user', content: '<command-name>/clear</command-name>' },
            })
        ).toBe(false)
    })

    it('returns false for <local-command-caveat> messages', () => {
        expect(
            isExternalUserMessage({
                ...baseUserMsg,
                message: { role: 'user', content: '<local-command-caveat>Caveat: ...</local-command-caveat>' },
            })
        ).toBe(false)
    })

    it('returns false for <system-reminder> messages', () => {
        expect(
            isExternalUserMessage({
                ...baseUserMsg,
                message: { role: 'user', content: '<system-reminder>\nToday is 2026.\n</system-reminder>' },
            })
        ).toBe(false)
    })

    it('returns true for user text that mentions XML-like strings but is not injected', () => {
        expect(
            isExternalUserMessage({
                ...baseUserMsg,
                message: { role: 'user', content: 'How do I use the <task-notification> tag?' },
            })
        ).toBe(true)
    })

    it('returns false for <task-notification> with leading whitespace', () => {
        expect(
            isExternalUserMessage({
                ...baseUserMsg,
                message: { role: 'user', content: '  \n<task-notification>\n<task-id>x</task-id>\n</task-notification>' },
            })
        ).toBe(false)
    })
})

describe('IncomingMessageFilter (HAPI Bot R3 finding #1)', () => {
    it('accepts a mature scheduled message whose seq is below the latest cursor', () => {
        // schedule seq=10, immediate seq=11 acks first → cursor=11.
        // seq=10 matures: seq-only dedup would drop it; id-based dedup must accept.
        const filter = new IncomingMessageFilter()
        expect(filter.accept({ id: 'msg-imm', seq: 11 })).toBe(true)
        expect(filter.accept({ id: 'msg-sched', seq: 10 })).toBe(true)
    })

    it('rejects an exact id duplicate (re-emit on the next mature tick)', () => {
        const filter = new IncomingMessageFilter()
        expect(filter.accept({ id: 'msg-1', seq: 1 })).toBe(true)
        expect(filter.accept({ id: 'msg-1', seq: 1 })).toBe(false)
    })

    it('falls back to seq-only dedup for messages without an id', () => {
        const filter = new IncomingMessageFilter()
        expect(filter.accept({ seq: 5 })).toBe(true)
        // seq <= cursor and no id → drop (legacy behaviour preserved).
        expect(filter.accept({ seq: 4 })).toBe(false)
        expect(filter.accept({ seq: 5 })).toBe(false)
    })

    it('advances cursorSeq monotonically regardless of arrival order', () => {
        const filter = new IncomingMessageFilter()
        filter.accept({ id: 'a', seq: 11 })
        filter.accept({ id: 'b', seq: 10 })
        expect(filter.cursorSeq()).toBe(11)
    })

    it('rewinds only the sequence cursor and preserves seen IDs, including an empty retained prefix', () => {
        const filter = new IncomingMessageFilter()
        filter.accept({ id: 'old-tail', seq: 9 })
        filter.rewindCursor(2)
        expect(filter.cursorSeq()).toBe(2)
        expect(filter.accept({ id: 'old-tail', seq: 9 })).toBe(false)
        expect(filter.accept({ id: 'new-prompt', seq: 3 })).toBe(true)
        filter.rewindCursor(8)
        expect(filter.cursorSeq()).toBe(3)
        filter.rewindCursor(0)
        expect(filter.cursorSeq()).toBe(0)
        expect(filter.accept({ id: 'first-new-turn', seq: 1 })).toBe(true)
        expect(filter.accept({ id: 'new-prompt', seq: 3 })).toBe(false)
    })

    it('bounds the seen-id set to the configured capacity (LRU eviction)', () => {
        const filter = new IncomingMessageFilter(3)
        filter.accept({ id: 'a', seq: 1 })
        filter.accept({ id: 'b', seq: 2 })
        filter.accept({ id: 'c', seq: 3 })
        filter.accept({ id: 'd', seq: 4 })
        // 'a' should have been evicted — re-presenting it is treated as new.
        expect(filter.accept({ id: 'a', seq: 5 })).toBe(true)
        // 'd' is still in the set.
        expect(filter.accept({ id: 'd', seq: 6 })).toBe(false)
    })

    it('refreshes recency on dedup hit so re-emits survive bursts of unrelated ids', () => {
        // Models the documented contract: the hub re-emits the same id every 5 s
        // until the CLI acks.  If the dedup were FIFO (insert-order only), a
        // burst of capacity-many unrelated ids between re-emits would evict the
        // pending id and the next re-emit would double-deliver.
        const filter = new IncomingMessageFilter(3)
        // Pre-fill so 'pending' is not at the head.
        filter.accept({ id: 'a', seq: 1 })
        filter.accept({ id: 'pending', seq: 2 })
        filter.accept({ id: 'b', seq: 3 })
        // Re-emit pending → recency refresh moves it to the tail.
        expect(filter.accept({ id: 'pending', seq: 4 })).toBe(false)
        // Burst that evicts oldest entries.  Without the refresh 'pending' would
        // be at insert position 2 and would be evicted; with the refresh it is
        // now the newest entry and survives.
        filter.accept({ id: 'c', seq: 5 })
        filter.accept({ id: 'd', seq: 6 })
        // 'a' (oldest) and then 'b' should have been evicted; 'pending' must
        // still dedup.
        expect(filter.accept({ id: 'pending', seq: 7 })).toBe(false)
        expect(filter.accept({ id: 'a', seq: 8 })).toBe(true)
        expect(filter.accept({ id: 'b', seq: 9 })).toBe(true)
    })
})

describe('strict OpenCode rewind metadata and socket entry', () => {
    type StrictReader = { readRewindMetadata(): Promise<{ metadata: NonNullable<Session['metadata']>; version: number } | null> };
    it('returns the parsed equal-version REST snapshot itself without rewriting the equal-version cache', async () => {
        const cached = { path: '/cached', host: 'test', name: 'cached' };
        const authoritative = { path: '/fresh', host: 'test', name: 'fresh' };
        const client = new ApiSessionClient('test-token', createSession({ metadataVersion: 10, metadata: cached }));
        try {
            axiosHarness.get.mockResolvedValue({ data: { session: { metadataVersion: 10, metadata: authoritative } } });
            expect(await (client as unknown as StrictReader).readRewindMetadata()).toEqual({ metadata: authoritative, version: 10 });
            expect(client.getMetadata()).toMatchObject(cached);
        } finally { client.close(); }
    });

    it('rejects null, malformed, stale and failed strict metadata snapshots', async () => {
        const client = new ApiSessionClient('test-token', createSession({ metadataVersion: 10, metadata: { path: '/cached', host: 'test' } }));
        try {
            for (const session of [{ metadataVersion: 11, metadata: null }, { metadataVersion: 11, metadata: { titleLocked: true } },
                { metadataVersion: 9, metadata: { path: '/stale', host: 'test' } }]) {
                axiosHarness.get.mockResolvedValue({ data: { session } });
                expect(await (client as unknown as StrictReader).readRewindMetadata()).toBeNull();
            }
            axiosHarness.get.mockRejectedValue(new Error('offline'));
            expect(await (client as unknown as StrictReader).readRewindMetadata()).toBeNull();
        } finally { client.close(); }
    });

    it('rejects a snapshot superseded by a socket version while REST is in flight', async () => {
        const client = new ApiSessionClient('test-token', createSession({ metadataVersion: 10, metadata: { path: '/old', host: 'test' } }));
        const socket = socketHarness.sockets.at(-1)!; const held = deferred<unknown>();
        try {
            axiosHarness.get.mockReturnValue(held.promise);
            const reading = (client as unknown as StrictReader).readRewindMetadata();
            socket.trigger('update', { body: { t: 'update-session', metadata: { version: 12, value: { path: '/new', host: 'test' } } } });
            held.resolve({ data: { session: { metadataVersion: 11, metadata: { path: '/stale', host: 'test' } } } });
            expect(await reading).toBeNull();
            expect(client.getMetadata()).toMatchObject({ path: '/new' });
        } finally { client.close(); }
    });

    it('does not invent authoritative absence or materialize a lazy pending session', async () => {
        const materialize = vi.fn(async () => createSession());
        const client = new ApiSessionClient('test-token', createSession(), { materialize });
        try {
            axiosHarness.get.mockClear();
            expect(await client.readRewindMetadata()).toBeNull();
            expect(axiosHarness.get).not.toHaveBeenCalled();
            expect(materialize).not.toHaveBeenCalled();
        } finally { client.close(); }
    });

});

describe('explicit title action metadata refresh', () => {
    it('observes user lock changes without rolling back a newer socket metadata version', async () => {
        const client = new ApiSessionClient('test-token', createSession({
            metadataVersion: 10, metadata: { path: '/tmp', host: 'test', name: 'Pinned', titleLocked: true }
        }))
        try {
            axiosHarness.get.mockResolvedValue({ data: { session: {
                metadataVersion: 11, metadata: { path: '/tmp', host: 'test', name: 'Pinned', titleLocked: false }
            } } })
            expect(await client.refreshMetadata()).toBe(true)
            expect(client.getMetadata()?.titleLocked).toBe(false)
            axiosHarness.get.mockResolvedValue({ data: { session: {
                metadataVersion: 9, metadata: { path: '/tmp', host: 'test', name: 'Old', titleLocked: true }
            } } })
            expect(await client.refreshMetadata()).toBe(true)
            expect(client.getMetadata()).toMatchObject({ name: 'Pinned', titleLocked: false })
        } finally { client.close() }
    })

    it('reports an unavailable or malformed Hub response instead of trusting cached lock state', async () => {
        const client = new ApiSessionClient('test-token', createSession())
        try {
            axiosHarness.get.mockRejectedValue(new Error('Offline'))
            expect(await client.refreshMetadata()).toBe(false)
            axiosHarness.get.mockResolvedValue({ data: { session: { metadataVersion: 99, metadata: { titleLocked: true } } } })
            expect(await client.refreshMetadata()).toBe(false)
        } finally { client.close() }
    })
})

describe('ApiSessionClient runtime heartbeat', () => {
    it('replays the latest runtime when the socket connects (#2053)', () => {
        const client = new ApiSessionClient('token', createSession())
        const socket = socketHarness.sockets.at(-1)!
        socket.connected = false
        socket.emitted.length = 0

        client.keepAlive(true, 'remote', { permissionMode: 'bypassPermissions' })
        expect(socket.emitted).toEqual([])

        socket.triggerConnect()
        expect(socket.emitted.filter((entry) => entry.event === 'session-alive').map((entry) => entry.args[0])).toEqual([
            { sid: client.sessionId, time: expect.any(Number), thinking: true, mode: 'remote', permissionMode: 'bypassPermissions' }
        ])
        client.close()
    })

    it('releases queued messages, latestKeepAlive, and terminal replay buffer on close()', () => {
        const client = new ApiSessionClient('token', createSession())
        client.emitAgentTerminalOutput('x'.repeat(4096))
        client.keepAlive(true, 'remote', { model: 'gpt-5' })
        const internals = client as unknown as {
            pendingMessages: unknown[]
            pendingHubPromptEchoes: unknown[]
            agentTerminalLocalBuffer: string
            latestKeepAlive: unknown
        }
        internals.pendingMessages.push({ message: { role: 'user', content: { type: 'text', text: 'queued' } } })
        internals.pendingHubPromptEchoes.push({ text: 'echo', localIds: ['loc-1'] })

        client.close()

        expect(internals.agentTerminalLocalBuffer).toBe('')
        expect(internals.pendingMessages).toEqual([])
        expect(internals.pendingHubPromptEchoes).toEqual([])
        expect(internals.latestKeepAlive).toBeNull()
    })
})


describe('ApiSessionClient durable status identity', () => {
    it('preserves an explicit Hub localId independently of the inner event ID', () => {
        socketHarness.sockets.length = 0;
        const client = new ApiSessionClient('token', createSession({ namespace: 'default' }));
        client.sendSessionEvent({ type: 'message', message: 'Compaction started' }, 'event-id', { localId: 'native-apply:started' });
        const sent = socketHarness.sockets[0]!.emitted.find(entry => entry.event === 'message');
        expect(sent?.args[0]).toMatchObject({ localId: 'native-apply:started', message: { content: { id: 'event-id', type: 'event', data: { type: 'message', message: 'Compaction started' } } } });
        client.close();
    });
});

describe('ApiSessionClient metadata cancellation and reconnect ordering', () => {
    it('abandons a retrying updateMetadata write without sending when signal aborts', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
        const client = new ApiSessionClient('token', createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
            metadataVersion: 1
        }))
        const socket = socketHarness.sockets[0]!
        let attempts = 0
        const abortController = new AbortController()
        socket.emitWithAckImpl = async (event) => {
            if (event !== 'update-metadata') return {}
            attempts += 1
            abortController.abort()
            throw new Error('transient failure')
        }

        client.updateMetadata((meta) => ({ ...meta, name: 'pending' }), { signal: abortController.signal })
        await vi.waitFor(() => expect(attempts).toBe(1))

        expect(await client.flushMetadata(5_000)).toBe(true)
        expect(attempts).toBe(1)
        expect(client.getMetadata()?.name).toBeUndefined()
        client.close()
    })

    it('does not emit update-metadata while disconnected and skips if aborted before reconnect', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
        const client = new ApiSessionClient('token', createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
            metadataVersion: 1
        }))
        const socket = socketHarness.sockets[0]!
        socket.connected = false
        let emitCalls = 0
        const abortController = new AbortController()
        socket.emitWithAckImpl = async (event) => {
            if (event === 'update-metadata') emitCalls += 1
            return { result: 'success', version: 2, metadata: { path: '/tmp', host: 'h', flavor: 'claude' } }
        }

        client.updateMetadata((meta) => ({ ...meta, name: 'pending' }), { signal: abortController.signal })
        await new Promise((r) => setTimeout(r, 50))
        expect(emitCalls).toBe(0)

        abortController.abort()
        socket.triggerConnect()
        expect(await client.flushMetadata(5_000)).toBe(true)
        expect(emitCalls).toBe(0)
        client.close()
    })

    it('invokes onReconnect after refreshMetadata completes on reconnect', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockClear()
        const client = new ApiSessionClient('token', createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
            metadataVersion: 1
        }))
        const socket = socketHarness.sockets[0]!

        const refreshDeferred = deferred<{ data: { session: { metadataVersion: number; metadata: Record<string, unknown> } } }>()
        axiosHarness.get.mockImplementation(async (url: string) => {
            if (String(url).includes('/messages')) return { data: { messages: [] } }
            return await refreshDeferred.promise
        })

        let observedName: unknown = 'not-called'
        client.onReconnect(() => {
            observedName = client.getMetadata()?.name ?? null
        })

        socket.connected = false
        socket.trigger('disconnect', 'transport close')
        socket.triggerConnect()

        await new Promise((r) => setTimeout(r, 20))
        expect(observedName).toBe('not-called')

        refreshDeferred.resolve({
            data: {
                session: {
                    metadataVersion: 2,
                    metadata: { path: '/tmp', host: 'h', flavor: 'claude', name: 'Refreshed' }
                }
            }
        })

        await vi.waitFor(() => expect(observedName).toBe('Refreshed'))
        client.close()
    })

    it('does not apply a delayed ack locally after AbortSignal aborts (item 2)', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
        const client = new ApiSessionClient('token', createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
            metadataVersion: 1
        }))
        const socket = socketHarness.sockets[0]!
        const ackDeferred = deferred<Record<string, unknown>>()
        let emitCalls = 0
        socket.emitWithAckImpl = async (event, payload) => {
            if (event !== 'update-metadata') return {}
            emitCalls += 1
            if (emitCalls === 1) {
                return await ackDeferred.promise
            }
            const req = payload as { expectedVersion: number }
            // Hub already cleared claudeRewind at version 3 via rejected RPC.
            if (req.expectedVersion < 3) {
                return {
                    result: 'version-mismatch',
                    version: 3,
                    metadata: { path: '/tmp', host: 'h', flavor: 'claude' }
                }
            }
            return {
                result: 'success',
                version: 4,
                metadata: { ...(payload as { metadata: Record<string, unknown> }).metadata }
            }
        }

        const abortController = new AbortController()
        client.updateMetadata(
            (meta) => ({
                ...meta,
                claudeRewind: {
                    targetLocalId: 'm1',
                    truncateFromLocalId: 'm1',
                    keepBoundary: 'uuid-0',
                    droppedPrompts: ['uuid-1']
                }
            }),
            { signal: abortController.signal }
        )

        await vi.waitFor(() => expect(emitCalls).toBe(1))
        abortController.abort()
        // The delayed ack for the aborted write arrives after abort.
        ackDeferred.resolve({
            result: 'success',
            version: 2,
            metadata: {
                path: '/tmp',
                host: 'h',
                flavor: 'claude',
                claudeRewind: {
                    targetLocalId: 'm1',
                    truncateFromLocalId: 'm1',
                    keepBoundary: 'uuid-0',
                    droppedPrompts: ['uuid-1']
                }
            }
        })

        expect(await client.flushMetadata(5_000)).toBe(true)
        // Must NOT regain claudeRewind locally after abort.
        expect(client.getMetadata()?.claudeRewind).toBeUndefined()

        // Subsequent write recovers via version-mismatch without resurrecting claudeRewind.
        client.updateMetadata((meta) => ({ ...meta, name: 'AfterClear' }))
        expect(await client.flushMetadata(5_000)).toBe(true)
        expect(client.getMetadata()?.claudeRewind).toBeUndefined()
        expect(client.getMetadata()?.name).toBe('AfterClear')
        client.close()
    })

    it('passes metadataRefreshed flag to onReconnect handler on success vs failure (item 3a)', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockClear()
        const client = new ApiSessionClient('token', createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
            metadataVersion: 1
        }))
        const socket = socketHarness.sockets[0]!
        const seenFlags: Array<boolean | undefined> = []
        client.onReconnect((refreshed?: boolean) => {
            seenFlags.push(refreshed)
        })

        axiosHarness.get.mockImplementation(async (url: string) => {
            if (String(url).includes('/messages')) return { data: { messages: [] } }
            return { data: { session: { metadataVersion: 2, metadata: { path: '/tmp', host: 'h', flavor: 'claude' } } } }
        })
        socket.connected = false
        socket.trigger('disconnect', 'transport close')
        socket.triggerConnect()
        await vi.waitFor(() => expect(seenFlags).toEqual([true]))

        axiosHarness.get.mockImplementation(async (url: string) => {
            if (String(url).includes('/messages')) return { data: { messages: [] } }
            throw new Error('network down')
        })
        socket.connected = false
        socket.trigger('disconnect', 'transport close')
        socket.triggerConnect()
        await vi.waitFor(() => expect(seenFlags).toEqual([true, false]))
        client.close()
    })

    it('stops retrying updateMetadata when close() transitions state to closed (item 4)', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
        const client = new ApiSessionClient('token', createSession({
            namespace: 'default',
            metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
            metadataVersion: 1
        }))
        const socket = socketHarness.sockets[0]!
        socket.connected = false
        let handlerCalls = 0
        client.updateMetadata((meta) => {
            handlerCalls += 1
            return { ...meta, name: 'pending' }
        })

        await vi.waitFor(() => expect(handlerCalls).toBeGreaterThanOrEqual(1))
        client.close()
        const callsAtClose = handlerCalls

        // Without stopping on closed state, backoff keeps retrying every 250-1000ms forever.
        await new Promise((r) => setTimeout(r, 1_100))
        expect(handlerCalls).toBe(callsAtClose)
    })

    it('retries timed-out updateMetadata ack, releases metadataLock, and allows subsequent writes', async () => {
        vi.useFakeTimers()
        try {
            socketHarness.sockets.length = 0
            axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
            const client = new ApiSessionClient('token', createSession({
                namespace: 'default',
                metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
                metadataVersion: 1
            }))
            const socket = socketHarness.sockets[0]!
            const firstEmitStarted = deferred<void>()
            let secondEmitAcked = false
            let thirdEmitAcked = false
            const seenNames: Array<unknown> = []

            let emitCalls = 0
            socket.emitWithAckImpl = async (event, payload) => {
                if (event !== 'update-metadata') return {}
                emitCalls += 1
                const req = payload as { expectedVersion: number; metadata: Record<string, unknown> }
                seenNames.push(req.metadata.name)
                if (emitCalls === 1) {
                    firstEmitStarted.resolve()
                    return await new Promise<never>(() => {})
                }
                if (emitCalls === 2) {
                    secondEmitAcked = true
                    return {
                        result: 'success',
                        version: req.expectedVersion + 1,
                        metadata: req.metadata
                    }
                }
                thirdEmitAcked = true
                return {
                    result: 'success',
                    version: req.expectedVersion + 1,
                    metadata: req.metadata
                }
            }

            client.updateMetadata((meta) => ({ ...meta, name: 'first' }))
            client.updateMetadata((meta) => ({ ...meta, name: 'second' }))

            await firstEmitStarted.promise
            // Before the fix, update-metadata uses untimed emitWithAck, so advancing past 5s + backoff never retries.
            await vi.advanceTimersByTimeAsync(5_000)
            await vi.advanceTimersByTimeAsync(1_100)
            await vi.advanceTimersByTimeAsync(10)

            expect(socket.timeoutEmits.filter((entry) => entry.event === 'update-metadata')).toEqual([
                { event: 'update-metadata', ms: 5_000 },
                { event: 'update-metadata', ms: 5_000 },
                { event: 'update-metadata', ms: 5_000 }
            ])
            expect(secondEmitAcked).toBe(true)
            expect(thirdEmitAcked).toBe(true)
            expect(seenNames).toEqual(['first', 'first', 'second'])
            expect(client.getMetadata()?.name).toBe('second')
            client.close()
        } finally {
            vi.useRealTimers()
        }
    })

    it('stops retrying an aborted updateMetadata write after ack timeout and releases metadataLock', async () => {
        vi.useFakeTimers()
        try {
            socketHarness.sockets.length = 0
            axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
            const client = new ApiSessionClient('token', createSession({
                namespace: 'default',
                metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
                metadataVersion: 1
            }))
            const socket = socketHarness.sockets[0]!
            const firstEmitStarted = deferred<void>()
            let subsequentAcked = false
            const emittedNames: Array<unknown> = []

            let emitCalls = 0
            socket.emitWithAckImpl = async (event, payload) => {
                if (event !== 'update-metadata') return {}
                emitCalls += 1
                const req = payload as { expectedVersion: number; metadata: Record<string, unknown> }
                emittedNames.push(req.metadata.name)
                if (emitCalls === 1) {
                    firstEmitStarted.resolve()
                    return await new Promise<never>(() => {})
                }
                subsequentAcked = true
                return {
                    result: 'success',
                    version: req.expectedVersion + 1,
                    metadata: req.metadata
                }
            }

            const abortController = new AbortController()
            client.updateMetadata(
                (meta) => ({ ...meta, name: 'aborted-intent' }),
                { signal: abortController.signal }
            )

            await firstEmitStarted.promise
            abortController.abort()
            client.updateMetadata((meta) => ({ ...meta, name: 'after-abort' }))

            await vi.advanceTimersByTimeAsync(5_000)
            await vi.advanceTimersByTimeAsync(1_100)
            await vi.advanceTimersByTimeAsync(10)

            expect(subsequentAcked).toBe(true)
            expect(socket.timeoutEmits.filter((entry) => entry.event === 'update-metadata')).toEqual([
                { event: 'update-metadata', ms: 5_000 },
                { event: 'update-metadata', ms: 5_000 }
            ])
            expect(emittedNames).toEqual(['aborted-intent', 'after-abort'])
            expect(client.getMetadata()?.name).toBe('after-abort')
            client.close()
        } finally {
            vi.useRealTimers()
        }
    })
})

describe('ApiSessionClient after session-end (SOF-57)', () => {
    const lifecycleEvents = (socket: (typeof socketHarness.sockets)[number]) =>
        socket.emitted.map((entry) => entry.event).filter((event) => event === 'session-end' || event === 'session-alive')

    beforeEach(() => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockReset()
        axiosHarness.get.mockImplementation(async (url: string) => (
            String(url).endsWith('/messages')
                ? { data: { messages: [] } }
                : { data: { session: { metadataVersion: 0, metadata: null } } }
        ))
    })

    it('does not announce the session alive when it reconnects after session-end', () => {
        const client = new ApiSessionClient('token', createSession())
        const socket = socketHarness.sockets[0]!
        client.keepAlive(true, 'remote')

        // Transport drops; socket.io buffers session-end and flushes it before
        // the reconnect's 'connect' handler runs.
        socket.connected = false
        socket.trigger('disconnect', 'transport close')
        socket.emitted.length = 0
        client.sendSessionDeath('terminated')
        socket.triggerConnect()

        try {
            expect(lifecycleEvents(socket)).toEqual(['session-end'])
        } finally {
            client.close()
        }
    })

    it('drops a heartbeat sent after session-end', () => {
        const client = new ApiSessionClient('token', createSession())
        const socket = socketHarness.sockets[0]!
        client.keepAlive(true, 'remote')
        socket.emitted.length = 0

        client.sendSessionDeath('terminated')
        client.keepAlive(false, 'remote')

        try {
            expect(lifecycleEvents(socket)).toEqual(['session-end'])
        } finally {
            client.close()
        }
    })
})

describe('ApiSessionClient ACK closed loop and LRU isolation', () => {
    const remoteUser = (id: string, seq: number, localId: string, invokedAt?: number | null) => ({
        id,
        seq,
        createdAt: seq,
        localId,
        ...(invokedAt === undefined ? {} : { invokedAt }),
        content: {
            role: 'user',
            content: { type: 'text', text: `prompt-${localId}` },
            meta: { sentFrom: 'webapp' }
        }
    })
    const agentRow = (seq: number) => ({
        id: `agent-${seq}`,
        seq,
        createdAt: seq,
        localId: null,
        content: {
            role: 'agent',
            content: { type: 'output', data: { type: 'text', text: `out-${seq}` } }
        }
    })

    it('re-emits messages-consumed on duplicate replay of an already-consumed prompt, without re-enqueueing', () => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession())
        const socket = socketHarness.sockets[0]!
        const received = vi.fn()
        client.onUserMessage(received)
        try {
            const msg = remoteUser('hub-1', 1, 'lid-1')
            socket.trigger('update', { body: { t: 'new-message', message: msg } })
            expect(received).toHaveBeenCalledTimes(1)

            // Agent consumes M1 and emits messages-consumed (imagine this emit was lost on a half-open socket).
            client.emitMessagesConsumed(['lid-1'], { steered: true })
            socket.emitted.length = 0

            // Hub replays M1 on reconnect because it never received the ACK.
            socket.trigger('update', { body: { t: 'new-message', message: msg } })
            expect(received).toHaveBeenCalledTimes(1)
            expect(socket.emitted.filter((e) => e.event === 'messages-consumed').map((e) => e.args[0])).toEqual([
                { sid: '11111111-1111-4111-8111-111111111111', localIds: ['lid-1'], steered: true }
            ])
        } finally {
            client.close()
        }
    })

    it('does NOT emit messages-consumed on duplicate replay of a prompt still waiting locally (not yet consumed)', () => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession())
        const socket = socketHarness.sockets[0]!
        const received = vi.fn()
        client.onUserMessage(received)
        try {
            const msg = remoteUser('hub-2', 1, 'lid-2')
            socket.trigger('update', { body: { t: 'new-message', message: msg } })
            expect(received).toHaveBeenCalledTimes(1)
            socket.emitted.length = 0

            // Replayed before the agent has dequeued/consumed it: drop duplicate, do NOT falsely ACK.
            socket.trigger('update', { body: { t: 'new-message', message: msg } })
            expect(received).toHaveBeenCalledTimes(1)
            expect(socket.emitted.filter((e) => e.event === 'messages-consumed')).toHaveLength(0)
        } finally {
            client.close()
        }
    })

    it('does not let 270 agent rows in backfill evict a user prompt from the 256-entry LRU, and re-ACKs on replay', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockReset()
        const agentBurst = Array.from({ length: 270 }, (_, i) => agentRow(i + 2))
        axiosHarness.get.mockImplementation(async (url: string, config: { params?: { afterSeq: number; limit?: number } }) => {
            if (!url.endsWith('/messages')) {
                return { data: { session: { metadataVersion: 0, metadata: null } } }
            }
            const afterSeq = config.params?.afterSeq ?? 0
            const limit = config.params?.limit ?? 200
            return { data: { messages: agentBurst.filter((m) => m.seq > afterSeq).slice(0, limit) } }
        })
        const client = new ApiSessionClient('token', createSession())
        const socket = socketHarness.sockets[0]!
        const received = vi.fn()
        client.onUserMessage(received)
        try {
            const m1 = remoteUser('hub-m1', 1, 'lid-m1')
            socket.trigger('update', { body: { t: 'new-message', message: m1 } })
            expect(received).toHaveBeenCalledTimes(1)
            client.emitMessagesConsumed(['lid-m1'])

            // Reconnect against an older hub that still returns 270 agent rows on backfill.
            socket.emitted.length = 0
            socket.connected = false
            socket.trigger('disconnect', 'transport close')
            socket.triggerConnect()

            await vi.waitFor(() => expect(axiosHarness.get).toHaveBeenCalledWith(expect.stringContaining('/messages'), expect.anything()))
            await vi.waitFor(() => expect((client as unknown as { backfillInFlight: Promise<void> | null }).backfillInFlight).toBeNull())

            // Cursor advanced past all 270 agent rows, yet M1 was NOT evicted from seenIds.
            const filter = (client as unknown as { incomingFilter: { cursorSeq: () => number | null; seenIds: Set<string> } }).incomingFilter
            expect(filter.cursorSeq()).toBe(271)
            expect(filter.seenIds.has('hub-m1')).toBe(true)

            // Hub's session-alive replay arrives for M1: still deduped (runs=1) and re-ACKed.
            socket.trigger('update', { body: { t: 'new-message', message: m1 } })
            expect(received).toHaveBeenCalledTimes(1)
            expect(socket.emitted.filter((e) => e.event === 'messages-consumed').map((e) => e.args[0])).toEqual([
                { sid: '11111111-1111-4111-8111-111111111111', localIds: ['lid-m1'] }
            ])
        } finally {
            client.close()
        }
    })

    it('stops a second run and re-ACKs even if >256 later user prompts evicted the message id from seenIds', () => {
        socketHarness.sockets.length = 0
        const client = new ApiSessionClient('token', createSession())
        const socket = socketHarness.sockets[0]!
        const received = vi.fn()
        client.onUserMessage(received)
        try {
            const m1 = remoteUser('hub-old', 1, 'lid-old')
            socket.trigger('update', { body: { t: 'new-message', message: m1 } })
            client.emitMessagesConsumed(['lid-old'])

            // 260 distinct user prompts evict hub-old from the 256-entry seenIds LRU.
            for (let i = 2; i <= 261; i++) {
                socket.trigger('update', { body: { t: 'new-message', message: remoteUser(`hub-u-${i}`, i, `lid-u-${i}`) } })
            }
            const filter = (client as unknown as { incomingFilter: { seenIds: Set<string> } }).incomingFilter
            expect(filter.seenIds.has('hub-old')).toBe(false)
            expect(received).toHaveBeenCalledTimes(261)

            socket.emitted.length = 0
            socket.trigger('update', { body: { t: 'new-message', message: m1 } })
            expect(received).toHaveBeenCalledTimes(261)
            expect(socket.emitted.filter((e) => e.event === 'messages-consumed').map((e) => e.args[0])).toEqual([
                { sid: '11111111-1111-4111-8111-111111111111', localIds: ['lid-old'] }
            ])
        } finally {
            client.close()
        }
    })

    it('skips user rows with invokedAt != null during non-rewind backfill without occupying seenIds', async () => {
        socketHarness.sockets.length = 0
        axiosHarness.get.mockReset()
        const backfilled = [
            remoteUser('hub-invoked', 2, 'lid-invoked', 1700000000),
            remoteUser('hub-pending', 3, 'lid-pending', null)
        ]
        axiosHarness.get.mockImplementation(async (url: string, config: { params?: { afterSeq: number } }) =>
            url.endsWith('/messages')
                ? { data: { messages: backfilled.filter((m) => m.seq > (config.params?.afterSeq ?? 0)) } }
                : { data: { session: { metadataVersion: 0, metadata: null } } })

        const client = new ApiSessionClient('token', createSession())
        const socket = socketHarness.sockets[0]!
        const received = vi.fn()
        client.onUserMessage(received)
        try {
            socket.trigger('update', { body: { t: 'new-message', message: remoteUser('hub-1', 1, 'lid-1') } })
            socket.connected = false
            socket.trigger('disconnect', 'transport close')
            socket.triggerConnect()

            await vi.waitFor(() => expect(axiosHarness.get).toHaveBeenCalledWith(expect.stringContaining('/messages'), expect.anything()))
            await vi.waitFor(() => expect((client as unknown as { backfillInFlight: Promise<void> | null }).backfillInFlight).toBeNull())

            expect(received.mock.calls.map(([, lid]) => lid)).toEqual(['lid-1', 'lid-pending'])
            const filter = (client as unknown as { incomingFilter: { seenIds: Set<string> } }).incomingFilter
            expect(filter.seenIds.has('hub-invoked')).toBe(false)
            expect(filter.seenIds.has('hub-pending')).toBe(true)
        } finally {
            client.close()
        }
    })
})

describe('ApiSessionClient updateAgentState ack timeout and reconnect', () => {
    it('retries timed-out updateAgentState ack, releases agentStateLock, and allows subsequent writes', async () => {
        vi.useFakeTimers()
        try {
            socketHarness.sockets.length = 0
            axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
            const client = new ApiSessionClient('token', createSession({
                namespace: 'default',
                metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
                agentState: { controlledByUser: false },
                agentStateVersion: 1
            }))
            const socket = socketHarness.sockets[0]!
            const firstEmitStarted = deferred<void>()
            let secondEmitAcked = false
            let thirdEmitAcked = false
            const seenProposals: Array<unknown> = []

            let emitCalls = 0
            socket.emitWithAckImpl = async (event, payload) => {
                if (event !== 'update-state') return {}
                emitCalls += 1
                const req = payload as { expectedVersion: number; agentState: Record<string, unknown> }
                seenProposals.push(req.agentState.codexPlanProposalId)
                if (emitCalls === 1) {
                    firstEmitStarted.resolve()
                    return await new Promise<never>(() => {})
                }
                if (emitCalls === 2) {
                    secondEmitAcked = true
                    return {
                        result: 'success',
                        version: req.expectedVersion + 1,
                        agentState: req.agentState
                    }
                }
                thirdEmitAcked = true
                return {
                    result: 'success',
                    version: req.expectedVersion + 1,
                    agentState: req.agentState
                }
            }

            client.updateAgentState((state) => ({ ...state, codexPlanProposalId: 'first' }))
            client.updateAgentState((state) => ({ ...state, codexPlanProposalId: 'second' }))

            await firstEmitStarted.promise
            // Before the fix, update-state used an untimed emitWithAck, so advancing past 5 s + backoff never
            // retried and agentStateLock stayed wedged forever.
            await vi.advanceTimersByTimeAsync(5_000)
            await vi.advanceTimersByTimeAsync(1_100)
            await vi.advanceTimersByTimeAsync(10)

            expect(socket.timeoutEmits.filter((entry) => entry.event === 'update-state')).toEqual([
                { event: 'update-state', ms: 5_000 },
                { event: 'update-state', ms: 5_000 },
                { event: 'update-state', ms: 5_000 }
            ])
            expect(secondEmitAcked).toBe(true)
            expect(thirdEmitAcked).toBe(true)
            expect(seenProposals).toEqual(['first', 'first', 'second'])
            expect(client.getAgentStateSnapshot()?.codexPlanProposalId).toBe('second')
            client.close()
        } finally {
            vi.useRealTimers()
        }
    })

    it('waits in backoff while disconnected and sends updateAgentState once the socket reconnects', async () => {
        vi.useFakeTimers()
        try {
            socketHarness.sockets.length = 0
            axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
            const client = new ApiSessionClient('token', createSession({
                namespace: 'default',
                metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
                agentState: { controlledByUser: false },
                agentStateVersion: 1
            }))
            const socket = socketHarness.sockets[0]!
            socket.connected = false

            let emitCalls = 0
            socket.emitWithAckImpl = async (event, payload) => {
                if (event !== 'update-state') return {}
                emitCalls += 1
                const req = payload as { expectedVersion: number; agentState: Record<string, unknown> }
                return {
                    result: 'success',
                    version: req.expectedVersion + 1,
                    agentState: req.agentState
                }
            }

            client.updateAgentState((state) => ({ ...state, steeringActive: true }))
            await vi.advanceTimersByTimeAsync(100)
            // Must not emit into a disconnected socket and wait forever for an ack.
            expect(emitCalls).toBe(0)

            socket.triggerConnect()
            await vi.advanceTimersByTimeAsync(1_100)

            expect(emitCalls).toBe(1)
            expect(socket.timeoutEmits.filter((entry) => entry.event === 'update-state')).toEqual([
                { event: 'update-state', ms: 5_000 }
            ])
            expect(client.getAgentStateSnapshot()?.steeringActive).toBe(true)
            client.close()
        } finally {
            vi.useRealTimers()
        }
    })

    it('stops retrying updateAgentState after timeout when close() transitions state to closed', async () => {
        vi.useFakeTimers()
        try {
            socketHarness.sockets.length = 0
            axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
            const client = new ApiSessionClient('token', createSession({
                namespace: 'default',
                metadata: { path: '/tmp', host: 'h', flavor: 'claude' },
                agentState: { controlledByUser: false },
                agentStateVersion: 1
            }))
            const socket = socketHarness.sockets[0]!
            const firstEmitStarted = deferred<void>()
            let handlerCalls = 0
            let emitCalls = 0

            socket.emitWithAckImpl = async (event) => {
                if (event !== 'update-state') return {}
                emitCalls += 1
                if (emitCalls === 1) {
                    firstEmitStarted.resolve()
                    return await new Promise<never>(() => {})
                }
                return { result: 'error', reason: 'should not retry after close' }
            }

            client.updateAgentState((state) => {
                handlerCalls += 1
                return { ...state, steeringActive: true }
            })

            await firstEmitStarted.promise
            client.close()
            const callsAtClose = handlerCalls

            await vi.advanceTimersByTimeAsync(15_000)

            expect(socket.timeoutEmits.filter((entry) => entry.event === 'update-state')).toEqual([
                { event: 'update-state', ms: 5_000 }
            ])
            expect(handlerCalls).toBe(callsAtClose)
            expect(emitCalls).toBe(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('skips updateAgentState and exits backoff when the session is hub-archived', async () => {
        vi.useFakeTimers()
        try {
            socketHarness.sockets.length = 0
            axiosHarness.get.mockResolvedValue({ data: { messages: [] } })
            const client = new ApiSessionClient('token', createSession({
                namespace: 'default',
                metadata: { path: '/tmp', host: 'h', flavor: 'claude', lifecycleState: 'archived', archivedBy: 'hub' },
                agentState: { controlledByUser: false },
                agentStateVersion: 1
            }))
            const socket = socketHarness.sockets[0]!
            let emitCalls = 0
            socket.emitWithAckImpl = async (event) => {
                if (event === 'update-state') emitCalls += 1
                return {}
            }

            client.updateAgentState((state) => ({ ...state, steeringActive: true }))
            await vi.advanceTimersByTimeAsync(2_000)

            expect(emitCalls).toBe(0)
            client.close()
        } finally {
            vi.useRealTimers()
        }
    })
})

describe('ApiSessionClient socket reconnection options', () => {
    it('configures session sockets with a 30s reconnect ceiling, explicit 0.5 jitter, and staggered initial delays', () => {
        const delays: number[] = []
        for (let i = 0; i < 24; i += 1) {
            socketHarness.sockets.length = 0
            const client = new ApiSessionClient('token', createSession())
            const opts = socketHarness.ioOptions.at(-1)!
            expect(opts.reconnection).toBe(true)
            expect(opts.reconnectionAttempts).toBe(Infinity)
            expect(opts.reconnectionDelayMax).toBe(30_000)
            expect(opts.randomizationFactor).toBe(0.5)
            expect(typeof opts.reconnectionDelay).toBe('number')
            expect(opts.reconnectionDelay as number).toBeGreaterThanOrEqual(1_000)
            expect(opts.reconnectionDelay as number).toBeLessThanOrEqual(2_000)
            delays.push(opts.reconnectionDelay as number)
            client.close()
        }
        // Multiple session sockets on the same runner must not all pick the exact same initial delay.
        expect(new Set(delays).size).toBeGreaterThan(1)
    })
})
