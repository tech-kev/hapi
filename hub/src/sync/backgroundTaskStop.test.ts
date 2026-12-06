import { describe, expect, it } from 'bun:test'
import type { SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'

// SOF-98: nach einem Stopp läuft kein Claude-Prozess mehr; seine
// Hintergrund-Tasks sind mit ihm weg. Die veraltete Liste verschwindet.
describe('SyncEngine.stopBackgroundTask (SOF-98)', () => {
    function harness(answer: { stopped: boolean; error?: string; notRunning?: boolean }) {
        const io = { of: () => ({ to: () => ({ emit: () => {} }), adapter: { rooms: new Map() }, sockets: new Map() }) }
        const events: SyncEvent[] = []
        const engine = new SyncEngine(new Store(':memory:'), io as never, new RpcRegistry(), {
            broadcast: (event: SyncEvent) => { events.push(event) }
        } as never)
        const gateway = (engine as unknown as { rpcGateway: Record<string, unknown> }).rpcGateway
        gateway.stopBackgroundTask = async () => answer
        const session = engine.getOrCreateSession('bg-tasks', { path: '/tmp/proj', host: 'localhost', flavor: 'claude' }, null, 'default')
        engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: false })
        engine.handleBackgroundTasks(session.id, [{ id: 'bg-1', type: 'local_agent', description: 'Agent' }])
        return { engine, session, events }
    }

    it('räumt die Liste ab, wenn Claude nicht mehr läuft, und zählt das als erledigt', async () => {
        const h = harness({ stopped: false, error: 'Claude is not running', notRunning: true })
        expect(h.engine.getSession(h.session.id)?.backgroundTasks).toHaveLength(1)
        expect(await h.engine.stopBackgroundTask(h.session.id, 'bg-1')).toEqual({ stopped: true, cleared: true })
        expect(h.engine.getSession(h.session.id)?.backgroundTasks).toEqual([])
        expect(h.events.some((event) => event.type === 'session-updated'
            && (event as { data?: { backgroundTasks?: unknown[] } }).data?.backgroundTasks?.length === 0)).toBe(true)
        h.engine.stop()
    })

    it('lässt die Liste stehen, wenn Claude läuft und den Stopp ablehnt', async () => {
        const h = harness({ stopped: false, error: 'No such task' })
        expect(await h.engine.stopBackgroundTask(h.session.id, 'bg-1')).toEqual({ stopped: false, error: 'No such task' })
        expect(h.engine.getSession(h.session.id)?.backgroundTasks).toHaveLength(1)
        h.engine.stop()
    })
})
