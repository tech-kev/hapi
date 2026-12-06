import { describe, expect, it } from 'bun:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { ABORT_RPC_TIMEOUT_MS, SyncEngine, type ForceStopResult } from './syncEngine'
import { RpcTargetMissingError } from './rpcGateway'

/**
 * SOF-60 (portiert aus tiann/hapi #2722): Force-Stop einer Session, die ein
 * Abbruch nicht gestoppt hat. Echte Engine, ein socket.io-Namespace, dessen
 * Räume sagen, wer da ist, und CLI und Runner, die antworten, wie der Test es will.
 */
describe('SyncEngine.forceStopSession', () => {
    const NAMESPACE = 'default'

    type StopStatus = 'stopped' | 'already_gone' | 'still_alive' | 'unknown'
    type StopCall = { machineId: string; target: string; processStartMarker?: string; timeoutMs?: number; namespace?: string }
    type AbortCall = { sessionId: string; timeoutMs?: number; continueQueue?: boolean }

    function harness() {
        const store = new Store(':memory:')
        const rooms = new Map<string, Set<string>>()
        const emitted: Array<{ room: string; event: string; payload: { body?: { message?: { localId?: string | null } } } }> = []
        const io = {
            of: () => ({
                to: (room: string) => ({
                    emit: (event: string, payload: unknown) => { emitted.push({ room, event, payload: payload as typeof emitted[number]['payload'] }) }
                }),
                adapter: { rooms },
                sockets: new Map()
            })
        }
        const events: SyncEvent[] = []
        const engine = new SyncEngine(store, io as never, new RpcRegistry(), {
            broadcast: (event: SyncEvent) => { events.push(event) }
        } as never)
        engine.forceStopWaits.abortGraceMs = 30
        engine.forceStopWaits.settleMs = 10
        engine.forceStopWaits.socketLeaveMs = 200
        engine.getOrCreateMachine('machine-1', { host: 'localhost', platform: 'linux' }, null, NAMESPACE)

        const aborts: AbortCall[] = []
        const stops: StopCall[] = []
        let abortAnswer: (call: AbortCall) => Promise<void> = async () => {}
        let stopAnswer: (call: StopCall) => Promise<StopStatus> = async () => 'stopped'
        const gateway = (engine as unknown as { rpcGateway: Record<string, unknown> }).rpcGateway
        gateway.abortSession = async (sessionId: string, options?: { continueQueue?: boolean; timeoutMs?: number }) => {
            const call: AbortCall = { sessionId, ...options }
            aborts.push(call)
            return abortAnswer(call)
        }
        gateway.stopRunnerSession = async (machineId: string, target: string, opts?: { processStartMarker?: string; timeoutMs?: number; namespace?: string }) => {
            const call: StopCall = { machineId, target, ...opts }
            stops.push(call)
            return stopAnswer(call)
        }

        let sessionCount = 0
        const makeSession = (tag: string, metadata: Record<string, unknown> = {}) => engine.getOrCreateSession(`force-stop-${tag}-${++sessionCount}`, {
            path: '/tmp/proj',
            host: 'localhost',
            flavor: 'claude',
            machineId: 'machine-1',
            startedBy: 'runner',
            startedFromRunner: true,
            hostPid: 4242,
            hostStartMarker: 'marker-1',
            claudeSessionId: `claude-${tag}`,
            ...metadata
        }, null, NAMESPACE)

        /** Eine Session mit laufendem Turn: das, was der Hub zeigt, wenn Stopp gedrückt wird. */
        const running = (tag: string, metadata?: Record<string, unknown>) => {
            const session = makeSession(tag, metadata)
            engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: true })
            return session
        }
        const session = (id: string) => engine.getSession(id)!
        const storedLifecycle = (id: string) =>
            (store.sessions.getSession(id)?.metadata ?? {}) as { lifecycleState?: string; archivedBy?: string }
        const memory = () => (engine as unknown as { stops: StopMemory }).stops
        const room = (id: string) => `session:${id}`
        const joinRoom = (id: string) => { rooms.set(room(id), new Set(['cli-socket'])) }
        const leaveRoom = (id: string) => { rooms.delete(room(id)) }
        /** Was eine CLI auf dem Weg nach draußen schreibt, wenn sie per SIGTERM endet. */
        const cliArchives = (id: string) => {
            const stored = store.sessions.getSession(id)!
            store.sessions.updateSessionMetadata(id, {
                ...stored.metadata as object,
                lifecycleState: 'archived',
                lifecycleStateSince: Date.now(),
                archivedBy: 'cli',
                archiveReason: 'Hub restart'
            }, stored.metadataVersion, NAMESPACE, { touchUpdatedAt: false })
            ;(engine as unknown as { sessionCache: { refreshSession: (id: string) => void } }).sessionCache.refreshSession(id)
        }
        /** Was der `session-end`-Handler tut: der Sweep, dann das Ende der Session. */
        const cliReportsEnd = (id: string) => {
            engine.sweepImmediateQueuedOnSessionEnd(id, Date.now())
            engine.handleSessionEnd({ sid: id, time: Date.now(), reason: 'terminated' })
        }
        const queue = (id: string, localId: string) =>
            store.messages.addMessage(id, { role: 'user', content: { type: 'text', text: localId } }, localId)
        const queued = (id: string) => store.messages.getImmediateQueuedLocalMessages(id).map((message) => message.localId)
        const replayed = (id: string) => emitted
            .filter((entry) => entry.room === room(id))
            .map((entry) => entry.payload.body?.message?.localId)
        const undoCliArchive = (id: string, notBefore: number) =>
            (engine as unknown as { undoCliArchive: (id: string, notBefore: number) => Promise<void> }).undoCliArchive(id, notBefore)

        return {
            store, engine, events, aborts, stops,
            setAbortAnswer: (answer: typeof abortAnswer) => { abortAnswer = answer },
            setStopAnswer: (answer: typeof stopAnswer) => { stopAnswer = answer },
            makeSession, running, session, storedLifecycle, memory, joinRoom, leaveRoom, cliArchives, cliReportsEnd,
            queue, queued, replayed, undoCliArchive
        }
    }

    type StopMemory = {
        pendingAbortArmedAt: Map<string, number>
        pendingAbortTimers: Map<string, unknown>
        queueProtectedUntil: Map<string, number>
        stopping: Map<string, { processEnded: boolean }>
    }

    const nobodyThere = (id: string) => async () => {
        throw new RpcTargetMissingError(`${id}:abort`, 'handler-not-registered')
    }
    const runnerUnreachable = async () => {
        throw new RpcTargetMissingError('machine-1:stop-session', 'handler-not-registered')
    }
    const settle = async (ms = 40) => { await new Promise((resolve) => setTimeout(resolve, ms)) }

    it('lässt eine Session, die nicht läuft, in Ruhe: already-idle', async () => {
        const h = harness()
        const idle = h.makeSession('idle')
        expect(await h.engine.forceStopSession(idle.id, { kill: true })).toEqual({ outcome: 'already-idle' })
        h.engine.handleSessionAlive({ sid: idle.id, time: Date.now(), thinking: false })
        expect(await h.engine.forceStopSession(idle.id, { kill: true })).toEqual({ outcome: 'already-idle' })
        expect(h.aborts).toEqual([])
        expect(h.stops).toEqual([])
        h.engine.stop()
    })

    it('aborted: ein weiterer Abbruch reicht, der Prozess bleibt; die Warteschlange wird dabei gehalten', async () => {
        const h = harness()
        const target = h.running('aborted')
        let answer!: () => void
        h.setAbortAnswer(async ({ sessionId }) => {
            await new Promise<void>((resolve) => { answer = resolve })
            h.engine.handleSessionAlive({ sid: sessionId, time: Date.now(), thinking: false })
        })
        const stopping = h.engine.forceStopSession(target.id, { kill: true })
        await settle(5)
        expect(h.aborts).toHaveLength(1)
        expect(h.aborts[0]).toMatchObject({ continueQueue: false, timeoutMs: 3_000 })
        answer()
        expect(await stopping).toEqual({ outcome: 'aborted' })
        expect(h.stops).toEqual([])
        expect(h.session(target.id)).toMatchObject({ active: true, thinking: false })
        h.engine.stop()
    })

    it('ein normaler Abbruch wartet 8 s auf die CLI', async () => {
        const h = harness()
        const target = h.running('timeouts')
        await h.engine.abortSession(target.id)
        expect(h.aborts.map((call) => call.timeoutMs)).toEqual([ABORT_RPC_TIMEOUT_MS])
        expect(ABORT_RPC_TIMEOUT_MS).toBe(8_000)
        h.engine.stop()
    })

    it('ein Abbruch mit gehaltener Warteschlange beendet die Gnadenfrist für eingereihte Prompts (SOF-57-Einstellung aus)', async () => {
        const h = harness()
        const dataDir = await mkdtemp(join(tmpdir(), 'hapi-force-stop-'))
        await writeFile(join(dataDir, 'settings.json'), JSON.stringify({ continueQueueAfterStop: false }))
        h.engine.setSettingsDataDirForTests(dataDir)
        const target = h.running('grace')
        await h.engine.sendMessage(target.id, { text: 'later', localId: 'grace-1', sentFrom: 'webapp' })
        h.engine.handleSessionAlive({ sid: target.id, time: Date.now(), thinking: false })
        expect(h.session(target.id)?.thinking).toBe(true)

        h.engine.handleSessionAlive({ sid: target.id, time: Date.now(), thinking: true })
        await h.engine.abortSession(target.id)
        h.engine.handleSessionAlive({ sid: target.id, time: Date.now(), thinking: false })
        expect(h.session(target.id)?.thinking).toBe(false)
        h.engine.stop()
    })

    it('killed: niemand nimmt den Abbruch an, der Runner beendet den Prozess. Session gestoppt, in der Liste, Warteschlange intakt', async () => {
        const h = harness()
        const target = h.running('killed')
        h.queue(target.id, 'parked-1')
        h.queue(target.id, 'parked-2')
        h.setAbortAnswer(nobodyThere(target.id))
        h.leaveRoom(target.id)
        expect(await h.engine.forceStopSession(target.id, { kill: true })).toEqual({ outcome: 'killed' })
        expect(h.stops).toHaveLength(1)
        expect(h.stops[0]).toMatchObject({ machineId: 'machine-1', target: target.id, namespace: NAMESPACE })
        expect(h.stops[0].timeoutMs).toBeGreaterThan(11_000)
        expect(h.stops[0].timeoutMs).toBeLessThanOrEqual(12_000)
        expect(h.session(target.id)).toMatchObject({ active: false, thinking: false })
        expect(h.store.sessions.getSession(target.id)?.active).toBe(false)
        expect(h.session(target.id)?.metadata?.lifecycleState).not.toBe('archived')
        expect(h.queued(target.id)).toEqual(['parked-1', 'parked-2'])
        expect(h.events.filter((event) => event.type === 'session-ended')).toHaveLength(1)
        // Der alte Socket ist weg: das nächste Session-Ende räumt wieder wie gewohnt auf
        h.engine.sweepImmediateQueuedOnSessionEnd(target.id, Date.now())
        expect(h.queued(target.id)).toEqual([])
        h.engine.stop()
    })

    it('killed: die CLI endet selbst; Warteschlange bleibt, ihr Archivieren wird zurückgenommen', async () => {
        const h = harness()
        const target = h.running('graceful')
        h.joinRoom(target.id)
        h.queue(target.id, 'parked-1')
        h.setAbortAnswer(nobodyThere(target.id))
        h.setStopAnswer(async () => {
            h.cliArchives(target.id)
            h.cliReportsEnd(target.id)
            h.leaveRoom(target.id)
            return 'stopped'
        })
        expect((await h.engine.forceStopSession(target.id, { kill: true })).outcome).toBe('killed')
        expect(h.queued(target.id)).toEqual(['parked-1'])
        expect(h.storedLifecycle(target.id).lifecycleState).toBeUndefined()
        expect(h.storedLifecycle(target.id).archivedBy).toBeUndefined()
        expect(h.session(target.id)).toMatchObject({ active: false, thinking: false })
        expect(h.events.filter((event) => event.type === 'session-ended')).toEqual([
            expect.objectContaining({ type: 'session-ended', sessionId: target.id, reason: 'terminated' })
        ])
        h.engine.stop()
    })

    it('nimmt nur zurück, was die CLI wegen des Stopps archiviert hat: ein älteres oder das des Hubs bleibt', async () => {
        const h = harness()
        const older = h.running('older')
        h.cliArchives(older.id)
        const endedAt = Date.now() + 1
        await h.undoCliArchive(older.id, endedAt)
        expect(h.storedLifecycle(older.id).lifecycleState).toBe('archived')

        const byHub = h.running('by-hub')
        const stored = h.store.sessions.getSession(byHub.id)!
        h.store.sessions.updateSessionMetadata(byHub.id, {
            ...stored.metadata as object, lifecycleState: 'archived', lifecycleStateSince: Date.now(), archivedBy: 'hub'
        }, stored.metadataVersion, NAMESPACE, { touchUpdatedAt: false })
        await h.undoCliArchive(byHub.id, endedAt)
        expect(h.storedLifecycle(byHub.id).archivedBy).toBe('hub')
        h.engine.stop()
    })

    it('killed: über den bekannten Prozess, wenn der Runner die Session nicht kennt', async () => {
        const h = harness()
        const target = h.running('by-pid')
        h.setAbortAnswer(nobodyThere(target.id))
        h.setStopAnswer(async ({ target: asked }) => asked.startsWith('PID-') ? 'stopped' : 'unknown')
        expect((await h.engine.forceStopSession(target.id, { kill: true })).outcome).toBe('killed')
        expect(h.stops.map(({ target, processStartMarker, namespace }) => [target, processStartMarker, namespace])).toEqual([
            [target.id, undefined, NAMESPACE],
            ['PID-4242', 'marker-1', NAMESPACE]
        ])
        h.engine.stop()
    })

    it('detached: kein Runner erreichbar. Session als gestoppt markiert, Stopp wird erneut gesendet, sobald sie wieder läuft', async () => {
        const h = harness()
        const target = h.running('detached')
        h.queue(target.id, 'parked-1')
        h.setAbortAnswer(nobodyThere(target.id))
        h.setStopAnswer(runnerUnreachable)
        expect(await h.engine.forceStopSession(target.id, { kill: true })).toEqual({ outcome: 'detached' })
        expect(h.session(target.id)).toMatchObject({ active: false, thinking: false })
        expect(h.events.filter((event) => event.type === 'session-ended')).toEqual([])
        expect(h.queued(target.id)).toEqual(['parked-1'])

        // Die Maschine ist zurück und der Turn läuft noch: der Stopp geht raus, bevor Eingereihtes ankommt
        h.aborts.length = 0
        h.joinRoom(target.id)
        h.engine.handleSessionAlive({ sid: target.id, time: Date.now(), thinking: true })
        expect(h.aborts.map((call) => [call.sessionId, call.timeoutMs, call.continueQueue])).toEqual([[target.id, 3_000, false]])
        expect(h.replayed(target.id)).toEqual([])
        await settle()

        h.engine.handleSessionAlive({ sid: target.id, time: Date.now(), thinking: false })
        h.engine.handleSessionAlive({ sid: target.id, time: Date.now(), thinking: true })
        expect(h.aborts).toHaveLength(1)
        h.engine.stop()
    })

    it('detached: ein abgelaufener Stopp wird verworfen', async () => {
        const h = harness()
        const stale = h.running('stale')
        h.setAbortAnswer(nobodyThere(stale.id))
        h.setStopAnswer(runnerUnreachable)
        await h.engine.forceStopSession(stale.id, { kill: false })
        h.aborts.length = 0
        const armed = h.memory()
        armed.pendingAbortArmedAt.set(stale.id, Date.now() - 10 * 60_000 - 1)
        h.engine.handleSessionAlive({ sid: stale.id, time: Date.now(), thinking: true })
        expect(h.aborts).toHaveLength(0)
        expect(armed.pendingAbortArmedAt.has(stale.id)).toBe(false)
        h.engine.stop()
    })

    it('detached, wenn der Prozess nicht beendet werden darf oder nicht dem Runner gehört', async () => {
        const cases: Array<[string, boolean, Record<string, unknown>]> = [
            ['kill not allowed', false, {}],
            ['started from a terminal', true, { startedBy: 'terminal', startedFromRunner: false }],
            ['no machine on record', true, { machineId: undefined }],
            ['a wrapper shared by several sessions', true, { capabilities: { concurrentClients: true } }]
        ]
        for (const [label, kill, metadata] of cases) {
            const h = harness()
            const target = h.running(label.replace(/\s+/g, '-'), metadata)
            h.setAbortAnswer(nobodyThere(target.id))
            h.setStopAnswer(async () => { throw new Error(`the runner was asked: ${label}`) })
            const result: ForceStopResult = await h.engine.forceStopSession(target.id, { kill })
            expect(result.outcome).toBe('detached')
            expect(h.stops).toEqual([])
            expect(h.session(target.id)).toMatchObject({ active: false, thinking: false })
            h.engine.stop()
        }
    })

    it('detached: der Runner sagt, der Prozess lebt noch', async () => {
        const h = harness()
        const target = h.running('still-alive')
        h.setAbortAnswer(nobodyThere(target.id))
        h.setStopAnswer(async () => 'still_alive')
        expect((await h.engine.forceStopSession(target.id, { kill: true })).outcome).toBe('detached')
        h.engine.stop()
    })

    it('fragt keinen Runner eines fremden Namespaces', async () => {
        const h = harness()
        h.engine.getOrCreateMachine('machine-elsewhere', { host: 'elsewhere', platform: 'linux' }, null, 'other-tenant')
        h.setStopAnswer(async () => 'stopped')
        for (const machineId of ['machine-elsewhere', 'machine-nobody']) {
            const target = h.running(machineId, { machineId })
            h.setAbortAnswer(nobodyThere(target.id))
            expect((await h.engine.forceStopSession(target.id, { kill: true })).outcome).toBe('detached')
        }
        expect(h.stops).toEqual([])
        h.engine.stop()
    })

    it('fragt den Runner nur einmal, egal wie oft der Stopp angefordert wird', async () => {
        const h = harness()
        const target = h.running('coalesced')
        h.setAbortAnswer(nobodyThere(target.id))
        let answer!: (status: StopStatus) => void
        h.setStopAnswer(() => new Promise<StopStatus>((resolve) => { answer = resolve }))
        const first = h.engine.forceStopSession(target.id, { kill: true })
        const second = h.engine.forceStopSession(target.id, { kill: true })
        await settle(5)
        expect(h.stops).toHaveLength(1)
        answer('stopped')
        expect((await first).outcome).toBe('killed')
        expect(await second).toEqual(await first)
        expect((await h.engine.forceStopSession(target.id, { kill: true })).outcome).toBe('already-idle')
        h.engine.stop()
    })

    it('ein gemerkter Stopp verschwindet mit der gelöschten Session und mit stop()', async () => {
        const h = harness()
        const target = h.running('deleted')
        h.setAbortAnswer(nobodyThere(target.id))
        h.setStopAnswer(runnerUnreachable)
        expect((await h.engine.forceStopSession(target.id, { kill: true })).outcome).toBe('detached')
        expect(h.memory().pendingAbortArmedAt.has(target.id)).toBe(true)
        await h.engine.deleteSession(target.id)
        expect(h.memory().pendingAbortArmedAt.has(target.id)).toBe(false)
        expect(h.memory().pendingAbortTimers.has(target.id)).toBe(false)

        const other = h.running('stopped-engine')
        h.setAbortAnswer(nobodyThere(other.id))
        await h.engine.forceStopSession(other.id, { kill: true })
        h.engine.stop()
        expect(h.memory().pendingAbortArmedAt.size).toBe(0)
        expect(h.memory().pendingAbortTimers.size).toBe(0)
    })
})
