import { describe, expect, it } from 'bun:test'
import type { Server, Socket } from 'socket.io'
import { getSessionStopPreparationMethod, PERMISSION_REQUEST_NOT_FOUND_MESSAGE, RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { RpcRegistry } from '../socket/rpcRegistry'
import { PermissionRequestNotFoundError, RpcGateway, RpcTargetMissingError, RpcTimeoutError } from './rpcGateway'

function createGateway() {
    const timeouts: number[] = []
    const calls: Array<{ method: string; params: string }> = []
    const socket = {
        timeout(timeoutMs: number) {
            timeouts.push(timeoutMs)
            return {
                async emitWithAck(_event: string, payload: { method: string; params: string }) {
                    calls.push(payload)
                    if (payload.method.endsWith(':stop-session')) return JSON.stringify({ status: 'already_gone' })
                    if (payload.method.endsWith(':cursor-chat-store-status')) {
                        return JSON.stringify({ onDisk: false, store: null })
                    }
                    if (payload.method.endsWith(':preview-fork-boundary')) {
                        return JSON.stringify({ nativeTurnId: 'turn-2', cutBeforeLocalId: 'u2' })
                    }
                    return JSON.stringify({
                        success: true,
                        method: payload.method,
                        params: JSON.parse(payload.params) as unknown
                    })
                }
            }
        }
    }

    const io = {
        of() {
            return {
                sockets: {
                    get() {
                        return socket
                    }
                }
            }
        }
    } as unknown as Server

    const rpcRegistry = {
        getSocketIdForMethod() {
            return 'socket-1'
        }
    } as unknown as RpcRegistry

    return {
        gateway: new RpcGateway(io, rpcRegistry),
        timeouts,
        calls
    }
}

describe('RpcGateway RPC timeouts', () => {

    it('uses the archive stop budget without putting timeout options on the wire', async () => {
        const { gateway, timeouts, calls } = createGateway()
        expect(await gateway.stopRunnerSession('machine-1', 'session-1', { timeoutMs: 75_000 })).toBe('already_gone')
        expect(timeouts).toEqual([75_000])
        expect(JSON.parse(calls[0].params)).toEqual({ sessionId: 'session-1' })
    })

    it('retains the normal stop timeout for unrelated callers', async () => {
        const { gateway, timeouts } = createGateway()
        await gateway.stopRunnerSession('machine-1', 'session-1')
        expect(timeouts).toEqual([30_000])
    })
    it('uses the default RPC timeout for regular machine RPCs', async () => {
        const { gateway, timeouts } = createGateway()

        await gateway.listMachineDirectory('machine-1', 'C:\\workspace')

        expect(timeouts).toEqual([30_000])
    })

    it('uses machine-scoped RPCs for workspace file operations', async () => {
        const { gateway, calls } = createGateway()

        await gateway.readWorkspaceFile('machine-1', { cwd: '/workspace/project', path: 'src/index.ts' })
        await gateway.listWorkspaceDirectory('machine-1', { cwd: '/workspace/project', path: 'src' })
        await gateway.statWorkspaceFiles('machine-1', { cwd: '/workspace/project', paths: ['src/index.ts'] })
        await gateway.getWorkspaceGitStatus('machine-1', { cwd: '/workspace/project' })
        await gateway.getWorkspaceGitDiffNumstat('machine-1', { cwd: '/workspace/project', staged: true })
        await gateway.getWorkspaceGitDiffFile('machine-1', {
            cwd: '/workspace/project',
            filePath: 'src/index.ts',
            staged: false
        })
        await gateway.runWorkspaceRipgrep('machine-1', {
            args: ['--files'],
            cwd: '/workspace/project',
            fileSearch: { query: '*.ts', limit: 20 }
        })

        expect(calls.map((call) => call.method)).toEqual([
            'machine-1:workspace-read-file',
            'machine-1:workspace-list-directory',
            'machine-1:workspace-stat-files',
            'machine-1:workspace-git-status',
            'machine-1:workspace-git-diff-numstat',
            'machine-1:workspace-git-diff-file',
            'machine-1:workspace-ripgrep'
        ])
        expect(JSON.parse(calls[0].params)).toEqual({
            cwd: '/workspace/project',
            path: 'src/index.ts'
        })
        expect(JSON.parse(calls[5].params)).toEqual({
            cwd: '/workspace/project',
            filePath: 'src/index.ts',
            staged: false
        })
    })
})

// tiann/hapi#916: rpcCall throws a typed `RpcTargetMissingError` when the
// target CLI is unreachable, so syncEngine.archiveSession can narrow on it
// and treat the kill as a benign no-op.
describe('RpcGateway no-target diagnostics (tiann/hapi#916)', () => {
    it('targets an older process alias while the generic session method belongs to a newer wrapper', async () => {
        const registry = new RpcRegistry()
        const calls: string[] = []
        const fixture = (id: string, pid: number) => ({ id, timeout: () => ({ emitWithAck: async (_event: string, request: { params: string }) => {
            calls.push(id)
            const params = JSON.parse(request.params)
            return JSON.stringify({ success: true, pid, machineId: params.expectedMachineId,
                processStartMarker: params.expectedProcessStartMarker, preparationLease: params.preparationLease })
        } }) })
        const old = fixture('old', 42)
        const newer = fixture('new', 43)
        registry.register(old as unknown as Socket, `session-1:${RPC_METHODS.KillSession}`)
        registry.register(newer as unknown as Socket, `session-1:${RPC_METHODS.KillSession}`)
        registry.register(old as unknown as Socket, `session-1:${getSessionStopPreparationMethod('machine-1', 42)}`)
        registry.register(newer as unknown as Socket, `session-1:${getSessionStopPreparationMethod('machine-1', 43)}`)
        const sockets = new Map([['old', old], ['new', newer]])
        const gateway = new RpcGateway({ of: () => ({ sockets }) } as unknown as Server, registry)
        const options = { prepareOnly: true, expectedMachineId: 'machine-1', expectedPid: 42, expectedProcessStartMarker: 'old-generation' }
        expect((await gateway.killSession('session-1', options)).pid).toBe(42)
        registry.unregisterAll(newer as unknown as Socket)
        sockets.delete('new')
        expect((await gateway.killSession('session-1', options)).pid).toBe(42)
        expect(calls).toEqual(['old', 'old'])
    })

    it('does not fall back to the newer generic wrapper when an older process alias is unavailable', async () => {
        const registry = new RpcRegistry()
        const newer = { id: 'new' } as Socket
        registry.register(newer, `session-1:${RPC_METHODS.KillSession}`)
        const gateway = new RpcGateway({ of: () => { throw new Error('must not call generic socket') } } as unknown as Server, registry)
        await expect(gateway.killSession('session-1', { prepareOnly: true, expectedMachineId: 'machine-1',
            expectedPid: 42, expectedProcessStartMarker: 'old-generation' })).rejects.toBeInstanceOf(RpcTargetMissingError)
    })

    it('rejects a KillSession error envelope instead of allowing runner force termination', async () => {
        const io = { of: () => ({ sockets: { get: () => ({ timeout: () => ({
            emitWithAck: async () => JSON.stringify({ error: 'publication drain failed' })
        }) }) } }) } as unknown as Server
        const registry = { getSocketIdForMethod: () => 'socket-1' } as unknown as RpcRegistry
        await expect(new RpcGateway(io, registry).killSession('session-1')).rejects.toThrow('publication drain failed')
    })

    it('throws RpcTargetMissingError(handler-not-registered) when no socket is registered for the method', async () => {
        const io = {
            of() {
                return {
                    sockets: {
                        get() { return undefined }
                    }
                }
            }
        } as unknown as Server
        const rpcRegistry = {
            getSocketIdForMethod() { return undefined }
        } as unknown as RpcRegistry
        const gateway = new RpcGateway(io, rpcRegistry)

        const error = await gateway.killSession('session-1').catch((e: unknown) => e)
        expect(error).toBeInstanceOf(RpcTargetMissingError)
        expect((error as RpcTargetMissingError).code).toBe('handler-not-registered')
    })

    it('throws RpcTargetMissingError(socket-disconnected) when the socket id is registered but no socket exists', async () => {
        const io = {
            of() {
                return {
                    sockets: {
                        get() { return undefined }
                    }
                }
            }
        } as unknown as Server
        const rpcRegistry = {
            getSocketIdForMethod() { return 'socket-1' }
        } as unknown as RpcRegistry
        const gateway = new RpcGateway(io, rpcRegistry)

        const error = await gateway.killSession('session-1').catch((e: unknown) => e)
        expect(error).toBeInstanceOf(RpcTargetMissingError)
        expect((error as RpcTargetMissingError).code).toBe('socket-disconnected')
    })
})

describe('RpcGateway cancellation', () => {
    function createCancellableGateway() {
        const emitted: Array<{ event: string; data: unknown }> = []
        let resolveAck!: (value: string) => void
        const socket = {
            emit(event: string, data: unknown) {
                emitted.push({ event, data })
            },
            timeout() {
                return {
                    emitWithAck: () => new Promise<string>((resolve) => {
                        resolveAck = resolve
                    })
                }
            }
        }
        const io = {
            of() {
                return { sockets: { get: () => socket } }
            }
        } as unknown as Server
        const rpcRegistry = {
            getSocketIdForMethod() { return 'socket-1' }
        } as unknown as RpcRegistry
        return {
            gateway: new RpcGateway(io, rpcRegistry),
            emitted,
            resolveAck: (value: string) => resolveAck(value)
        }
    }

    it('sends a cancel event and rejects the aborted session RPC', async () => {
        const { gateway, emitted, resolveAck } = createCancellableGateway()
        const controller = new AbortController()

        const pending = gateway.runRipgrep(
            'session-1',
            ['--files'],
            '/workspace',
            { query: 'src', limit: 200 },
            controller.signal,
        )
        controller.abort()

        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        expect(emitted).toHaveLength(1)
        expect(emitted[0]).toMatchObject({
            event: 'rpc-cancel',
            data: { requestId: expect.any(String) },
        })

        // Let the underlying ack promise settle too; the caller has already
        // observed the abort, but the socket operation remains in flight until
        // the CLI finishes handling the cancellation.
        resolveAck(JSON.stringify({ success: true }))
    })

    it('cancels an aborted workspace RPC used by inactive-session fallback', async () => {
        const { gateway, emitted, resolveAck } = createCancellableGateway()
        const controller = new AbortController()

        const pending = gateway.runWorkspaceRipgrep(
            'machine-1',
            {
                args: ['--files'],
                cwd: '/workspace',
                fileSearch: { query: 'src', limit: 200 }
            },
            controller.signal,
        )
        controller.abort()

        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        expect(emitted).toHaveLength(1)
        expect(emitted[0]).toMatchObject({
            event: 'rpc-cancel',
            data: { requestId: expect.any(String) },
        })

        resolveAck(JSON.stringify({ success: true }))
    })
})

// tiann/hapi#1735: a stale/canceled permission request answer must surface as
// a real error, not resolve as if it had been accepted.
describe('RpcGateway permission RPC error surfacing (tiann/hapi#1735)', () => {
    function createGatewayWithResponse(errorMessage: string) {
        const socket = {
            timeout() {
                return {
                    async emitWithAck() {
                        return JSON.stringify({ error: errorMessage })
                    }
                }
            }
        }
        const io = {
            of() {
                return { sockets: { get() { return socket } } }
            }
        } as unknown as Server
        const rpcRegistry = {
            getSocketIdForMethod() { return 'socket-1' }
        } as unknown as RpcRegistry
        return new RpcGateway(io, rpcRegistry)
    }

    it('throws PermissionRequestNotFoundError when the CLI reports no pending request for approve', async () => {
        const gateway = createGatewayWithResponse(PERMISSION_REQUEST_NOT_FOUND_MESSAGE)
        const error = await gateway.approvePermission('session-1', 'request-1').catch((e: unknown) => e)
        expect(error).toBeInstanceOf(PermissionRequestNotFoundError)
    })

    it('throws PermissionRequestNotFoundError when the CLI reports no pending request for deny', async () => {
        const gateway = createGatewayWithResponse(PERMISSION_REQUEST_NOT_FOUND_MESSAGE)
        const error = await gateway.denyPermission('session-1', 'request-1').catch((e: unknown) => e)
        expect(error).toBeInstanceOf(PermissionRequestNotFoundError)
    })

    it('propagates rejected replies without reporting a stale request', async () => {
        const message = 'Select an option offered by Cursor, or skip the question'
        const gateway = createGatewayWithResponse(message)
        await expect(gateway.approvePermission('session-1', 'request-1')).rejects.toThrow(message)
        await expect(gateway.denyPermission('session-1', 'request-1')).rejects.toThrow(message)
    })

    it('resolves normally when the CLI accepts the answer', async () => {
        const { gateway } = createGateway()
        await expect(gateway.approvePermission('session-1', 'request-1')).resolves.toBeUndefined()
    })
})

describe('RpcGateway preview boundary error surfacing', () => {

})

// SOF-60: a CLI that takes an Abort and never acknowledges it is a different
// failure from a CLI that is gone: the HTTP layer answers them differently.
describe('RpcGateway abort acknowledgement (SOF-60)', () => {
    function gatewayAnswering(emitWithAck: () => Promise<unknown>) {
        const timeouts: number[] = []
        const socket = {
            data: { namespace: 'default' },
            timeout(timeoutMs: number) {
                timeouts.push(timeoutMs)
                return { emitWithAck }
            }
        }
        const io = { of() { return { sockets: { get() { return socket } } } } } as unknown as Server
        const rpcRegistry = { getSocketIdForMethod() { return 'socket-1' } } as unknown as RpcRegistry
        return { gateway: new RpcGateway(io, rpcRegistry), timeouts }
    }

    it('waits the timeout the caller names for the acknowledgement', async () => {
        const { gateway, timeouts } = gatewayAnswering(async () => JSON.stringify({ success: true }))
        await gateway.abortSession('session-1', { timeoutMs: 8_000 })
        expect(timeouts).toEqual([8_000])
    })

    it('reports a CLI that never acknowledges as RpcTimeoutError', async () => {
        const { gateway } = gatewayAnswering(async () => { throw new Error('operation has timed out') })
        const error = await gateway.abortSession('session-1', { timeoutMs: 8_000 }).catch((e: unknown) => e)
        expect(error).toBeInstanceOf(RpcTimeoutError)
        expect((error as RpcTimeoutError).timeoutMs).toBe(8_000)
        expect((error as RpcTimeoutError).method).toBe(`session-1:${RPC_METHODS.Abort}`)
    })

    it('lets any other failure through as it is', async () => {
        const { gateway } = gatewayAnswering(async () => { throw new Error('connection closed') })
        const error = await gateway.abortSession('session-1', { timeoutMs: 8_000 }).catch((e: unknown) => e)
        expect(error).not.toBeInstanceOf(RpcTimeoutError)
        expect((error as Error).message).toBe('connection closed')
    })
})

// SOF-98: stopping a background task waits a bounded time, and says when no
// Claude process is there to own the task.
describe('RpcGateway background task stop (SOF-98)', () => {
    function gatewayAnswering(emitWithAck: () => Promise<unknown>) {
        const timeouts: number[] = []
        const socket = {
            data: { namespace: 'default' },
            timeout(timeoutMs: number) {
                timeouts.push(timeoutMs)
                return { emitWithAck }
            }
        }
        const io = { of() { return { sockets: { get() { return socket } } } } } as unknown as Server
        const rpcRegistry = { getSocketIdForMethod() { return 'socket-1' } } as unknown as RpcRegistry
        return { gateway: new RpcGateway(io, rpcRegistry), timeouts }
    }

    it('waits 15 s, not the general 30 s, and reports a CLI that lets it pass as RpcTimeoutError', async () => {
        const { gateway, timeouts } = gatewayAnswering(async () => { throw new Error('operation has timed out') })
        const error = await gateway.stopBackgroundTask('session-1', 'bg-1').catch((e: unknown) => e)
        expect(timeouts).toEqual([15_000])
        expect(error).toBeInstanceOf(RpcTimeoutError)
    })

    it('flags notRunning from the new field and from the words of older CLIs', async () => {
        for (const answer of [
            { stopped: false, error: 'Claude is not running', notRunning: true },
            { stopped: false, error: 'Claude is not running' }
        ]) {
            const { gateway } = gatewayAnswering(async () => JSON.stringify(answer))
            expect(await gateway.stopBackgroundTask('session-1', 'bg-1')).toEqual({ stopped: false, error: 'Claude is not running', notRunning: true })
        }
        const { gateway } = gatewayAnswering(async () => JSON.stringify({ stopped: false, error: 'No such task' }))
        expect(await gateway.stopBackgroundTask('session-1', 'bg-1')).toEqual({ stopped: false, error: 'No such task' })
    })
})

// SOF-60: a machine's methods are registered by whichever socket says so. A
// call that names its namespace is not sent to a socket of another one.
describe('RpcGateway machine RPC namespace (SOF-60)', () => {
    function gatewayWithRunner(socketNamespace: string) {
        const calls: Array<{ method: string; params: string }> = []
        const socket = {
            id: 'runner-socket',
            data: { namespace: socketNamespace },
            timeout() {
                return {
                    async emitWithAck(_event: string, payload: { method: string; params: string }) {
                        calls.push(payload)
                        return JSON.stringify({ status: 'stopped' })
                    }
                }
            }
        }
        const io = { of() { return { sockets: { get() { return socket } } } } } as unknown as Server
        const registry = new RpcRegistry()
        registry.register(socket as unknown as Socket, 'machine-1:stop-session')
        return { gateway: new RpcGateway(io, registry), calls }
    }

    it('sends to a Runner that authenticated for the namespace the call names', async () => {
        const { gateway, calls } = gatewayWithRunner('tenant-a')
        expect(await gateway.stopRunnerSession('machine-1', 'session-1', { namespace: 'tenant-a' })).toBe('stopped')
        expect(calls).toHaveLength(1)
    })

    it('does not send to one that authenticated for another namespace', async () => {
        const { gateway, calls } = gatewayWithRunner('tenant-b')
        const error = await gateway.stopRunnerSession('machine-1', 'session-1', { namespace: 'tenant-a' }).catch((e: unknown) => e)
        expect(error).toBeInstanceOf(RpcTargetMissingError)
        expect((error as RpcTargetMissingError).code).toBe('foreign-namespace')
        expect(calls).toEqual([])
    })

    it('sends as before to a call that names no namespace', async () => {
        const { gateway, calls } = gatewayWithRunner('tenant-b')
        await gateway.stopRunnerSession('machine-1', 'session-1')
        expect(calls).toHaveLength(1)
    })
})
