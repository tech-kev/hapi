import { describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import type { SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'
import { RpcTargetMissingError } from './rpcGateway'

/**
 * SOF-103: der Hub führt einen geplanten Stopp aus wie den Stopp-Knopf, mit
 * gehaltener Warteschlange, und schreibt eine Zeile in den Chat.
 */
describe('SyncEngine: geplanter Stopp', () => {
    const NAMESPACE = 'default'

    function quotas(fiveHourUsed: number): AgentQuotasResponse {
        return {
            fetchedAt: Date.now(),
            accounts: [{
                agent: 'claude',
                available: true,
                status: 'ok',
                updatedAt: Date.now(),
                buckets: [{ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: fiveHourUsed, remainingPercent: 100 - fiveHourUsed }]
            }]
        }
    }

    function harness() {
        const store = new Store(':memory:')
        const rooms = new Map<string, Set<string>>()
        const io = {
            of: () => ({
                to: () => ({ emit: () => {} }),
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
        engine.forceStopWaits.socketLeaveMs = 50
        engine.getOrCreateMachine('machine-1', { host: 'localhost', platform: 'linux' }, null, NAMESPACE)

        const aborts: Array<{ sessionId: string; continueQueue?: boolean }> = []
        const runnerStops: string[] = []
        let abortAnswer: (sessionId: string) => Promise<void> = async () => {}
        let quotaAnswer: () => Promise<AgentQuotasResponse> = async () => quotas(10)
        const gateway = (engine as unknown as { rpcGateway: Record<string, unknown> }).rpcGateway
        gateway.abortSession = async (sessionId: string, options?: { continueQueue?: boolean }) => {
            aborts.push({ sessionId, continueQueue: options?.continueQueue })
            return abortAnswer(sessionId)
        }
        gateway.stopRunnerSession = async (_machineId: string, target: string) => {
            runnerStops.push(target)
            return 'stopped'
        }
        gateway.getAgentQuotas = async () => quotaAnswer()

        let count = 0
        const makeSession = (tag: string) => {
            const session = engine.getOrCreateSession(`scheduled-stop-${tag}-${++count}`, {
                path: '/tmp/proj',
                host: 'localhost',
                flavor: 'claude',
                machineId: 'machine-1',
                startedBy: 'runner',
                startedFromRunner: true,
                hostPid: 4242,
                claudeSessionId: `claude-${tag}`
            }, null, NAMESPACE)
            engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: false })
            return session
        }
        const notes = (sessionId: string) => store.messages.getMessages(sessionId, 50)
            .map((message) => (message.content as { content?: { type?: string; data?: { type?: string; message?: string } } }).content)
            .filter((content) => content?.type === 'event' && content.data?.type === 'message')
            .map((content) => content!.data!.message)
        const stopEvents = (sessionId: string) => events
            .filter((event): event is Extract<SyncEvent, { type: 'scheduled-stop-changed' }> =>
                event.type === 'scheduled-stop-changed' && event.sessionId === sessionId)

        return {
            store, engine, events, aborts, runnerStops, makeSession, notes, stopEvents, rooms,
            setAbortAnswer: (answer: typeof abortAnswer) => { abortAnswer = answer },
            setQuotas: (answer: typeof quotaAnswer) => { quotaAnswer = answer }
        }
    }

    const settle = async (ms = 20) => { await new Promise((resolve) => setTimeout(resolve, ms)) }
    /** The 5-s tick, past the start grace and the stop's time. */
    const tickDue = (h: ReturnType<typeof harness>) => h.engine.tickScheduledStopsForTests(Date.now() + 60_000)

    it('zur Zeit: bricht eine ruhende Session ab (Warteschlange gehalten) und schreibt eine Zeile in den Chat', async () => {
        const h = harness()
        const session = h.makeSession('time')
        const stop = h.engine.setScheduledStop(session.id, { type: 'time', at: Date.now() + 20_000 })
        expect(h.engine.getScheduledStop(session.id)).toEqual(stop)
        expect(h.stopEvents(session.id).at(-1)?.scheduledStop).toEqual(stop)
        await h.engine.tickScheduledStopsForTests(Date.now() + 19_000)
        expect(h.aborts).toEqual([])
        await tickDue(h)
        expect(h.aborts).toEqual([{ sessionId: session.id, continueQueue: false }])
        expect(h.notes(session.id)).toEqual(['Automatisch gestoppt (geplante Zeit erreicht)'])
        expect(h.engine.getScheduledStop(session.id)).toBeNull()
        expect(h.stopEvents(session.id).at(-1)?.scheduledStop).toBeNull()
        expect(h.events.some((event) => event.type === 'message-received' && event.sessionId === session.id)).toBe(true)
        h.engine.stop()
    })

    it('hält die Warteschlange auch, wenn „nach Stopp weitermachen“ an ist', async () => {
        const h = harness()
        const dataDir = await mkdtemp(join(tmpdir(), 'hapi-scheduled-stop-'))
        try {
            await writeFile(join(dataDir, 'settings.json'), JSON.stringify({ continueQueueAfterStop: true }))
            h.engine.setSettingsDataDirForTests(dataDir)
            const session = h.makeSession('queue')
            h.engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: true })
            h.setAbortAnswer(async (sid) => {
                h.engine.handleSessionAlive({ sid, time: Date.now(), thinking: false })
            })
            h.engine.setScheduledStop(session.id, { type: 'time', at: Date.now() + 10 })
            await tickDue(h)
            expect(h.aborts.length).toBeGreaterThan(0)
            expect(h.aborts.every((call) => call.continueQueue === false)).toBe(true)
            expect(h.runnerStops).toEqual([])
            expect(h.notes(session.id)).toEqual(['Automatisch gestoppt (geplante Zeit erreicht)'])
        } finally {
            h.engine.stop()
            // The stop file is written in the background.
            await settle(50)
            await rm(dataDir, { recursive: true, force: true })
        }
    })

    it('Limit: stoppt einen laufenden Turn, den der Abbruch nicht erreicht, über den Runner', async () => {
        const h = harness()
        const session = h.makeSession('quota')
        h.engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: true })
        h.setAbortAnswer(async () => { throw new RpcTargetMissingError(`${session.id}:abort`, 'handler-not-registered') })
        h.setQuotas(async () => quotas(20))
        h.engine.setScheduledStop(session.id, { type: 'quota', window: '5h', mode: 'remaining', percent: 40 })
        await settle()
        expect(h.engine.getScheduledStop(session.id)?.lastReading?.usedPercent).toBe(20)
        expect(h.runnerStops).toEqual([])

        h.setQuotas(async () => quotas(62))
        await h.engine.pollScheduledStopQuotasForTests()
        expect(h.runnerStops).toEqual([session.id])
        expect(h.engine.getSession(session.id)).toMatchObject({ active: false, thinking: false })
        expect(h.notes(session.id)).toEqual(['Automatisch gestoppt (5h-Limit: nur noch 38 % übrig, Grenze 40 %)'])
        expect(h.engine.getScheduledStop(session.id)).toBeNull()
        h.engine.stop()
    })

    it('eine Session ohne CLI, die nicht läuft, bleibt still', async () => {
        const h = harness()
        const session = h.makeSession('offline')
        h.engine.handleSessionEnd({ sid: session.id, time: Date.now() })
        expect(h.engine.getSession(session.id)?.active).toBe(false)
        h.engine.setScheduledStop(session.id, { type: 'time', at: Date.now() + 10 })
        await tickDue(h)
        expect(h.aborts).toEqual([])
        expect(h.notes(session.id)).toEqual([])
        expect(h.engine.getScheduledStop(session.id)).toBeNull()
        h.engine.stop()
    })

    it('pausiert die wiederkehrenden Aufgaben der Session (SOF-65), damit kein neuer Turn startet', async () => {
        const h = harness()
        const session = h.makeSession('tasks')
        const other = h.makeSession('other')
        h.engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: true })
        h.setAbortAnswer(async (sid) => {
            h.engine.handleSessionAlive({ sid, time: Date.now(), thinking: false })
        })
        const later = Date.now() + 60 * 60_000
        expect(h.engine.createSessionTask(session.id, { kind: 'repeat', text: 'again', intervalMs: 60_000, startAt: later }).ok).toBe(true)
        expect(h.engine.createSessionTask(session.id, { kind: 'queue', items: [{ text: 'a' }, { text: 'b' }], intervalMs: 0, startAt: later }).ok).toBe(true)
        expect(h.engine.createSessionTask(other.id, { kind: 'repeat', text: 'elsewhere', intervalMs: 60_000, startAt: later }).ok).toBe(true)
        h.engine.setScheduledStop(session.id, { type: 'time', at: Date.now() + 10 })
        await tickDue(h)
        expect(h.engine.listSessionTasks(session.id).map((task) => task.paused)).toEqual([true, true])
        expect(h.engine.listSessionTasks(other.id).map((task) => task.paused)).toEqual([false])
        expect(h.notes(session.id)).toEqual(['Automatisch gestoppt (geplante Zeit erreicht); 2 wiederkehrende Aufgaben pausiert'])
        h.engine.stop()
    })

    it('verschwindet mit der gelöschten Session', async () => {
        const h = harness()
        const session = h.makeSession('delete')
        h.engine.setScheduledStop(session.id, { type: 'time', at: Date.now() + 60_000 })
        h.engine.handleSessionEnd({ sid: session.id, time: Date.now() })
        await h.engine.deleteSession(session.id)
        await settle(5)
        expect(h.engine.getScheduledStop(session.id)).toBeNull()
        h.engine.stop()
    })
})
