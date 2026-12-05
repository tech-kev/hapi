import { describe, expect, it } from 'bun:test'
import { Store } from '../store'
import { SessionCostTracker } from './sessionCost'

function round(cost: number) {
    return {
        role: 'agent',
        content: {
            type: 'output',
            data: { type: 'system', subtype: 'turn_duration', resultSummary: { total_cost_usd: cost, num_turns: 1 } }
        }
    }
}

function event(message: string) {
    return { role: 'agent', content: { id: crypto.randomUUID(), type: 'event', data: { type: 'message', message } } }
}

describe('SessionCostTracker', () => {
    it('sums the per-round costs incrementally and ignores other messages', () => {
        const store = new Store(':memory:')
        const session = store.sessions.getOrCreateSession('cost', { path: '/tmp/p', host: 'h' }, null, 'default')
        const tracker = new SessionCostTracker(store)
        store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'hi' } })
        store.messages.addMessage(session.id, round(0.25))
        expect(tracker.getCost(session.id)).toEqual({ totalCostUsd: 0.25, rounds: 1 })

        store.messages.addMessage(session.id, round(0.5))
        store.messages.addMessage(session.id, round(0))
        expect(tracker.getCost(session.id)).toEqual({ totalCostUsd: 0.75, rounds: 2 })
    })

    it('counts only the rounds after the latest /clear, not after a compaction', () => {
        const store = new Store(':memory:')
        const session = store.sessions.getOrCreateSession('clear', { path: '/tmp/p', host: 'h' }, null, 'default')
        const tracker = new SessionCostTracker(store)
        store.messages.addMessage(session.id, round(100))
        store.messages.addMessage(session.id, round(29))
        expect(tracker.getCost(session.id)).toEqual({ totalCostUsd: 129, rounds: 2 })

        store.messages.addMessage(session.id, event('Context was reset'))
        expect(tracker.getCost(session.id)).toEqual({ totalCostUsd: 0, rounds: 0 })

        store.messages.addMessage(session.id, round(0.5))
        store.messages.addMessage(session.id, event('📦 Compacted'))
        store.messages.addMessage(session.id, event('Could not reset context'))
        store.messages.addMessage(session.id, round(0.25))
        expect(tracker.getCost(session.id)).toEqual({ totalCostUsd: 0.75, rounds: 2 })

        // A clear that waited for Claude to exit carries a notice after the marker.
        store.messages.addMessage(session.id, event('Context was reset. Waiting for Claude to exit so background tasks can finish.'))
        store.messages.addMessage(session.id, round(2))
        expect(tracker.getCost(session.id)).toEqual({ totalCostUsd: 2, rounds: 1 })

        // A fresh tracker (hub restart) scanning the whole history agrees.
        expect(new SessionCostTracker(store).getCost(session.id)).toEqual({ totalCostUsd: 2, rounds: 1 })
    })

    it('is zero for a session without reported costs', () => {
        const store = new Store(':memory:')
        const session = store.sessions.getOrCreateSession('none', { path: '/tmp/p', host: 'h' }, null, 'default')
        expect(new SessionCostTracker(store).getCost(session.id)).toEqual({ totalCostUsd: 0, rounds: 0 })
    })
})
