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

    it('is zero for a session without reported costs', () => {
        const store = new Store(':memory:')
        const session = store.sessions.getOrCreateSession('none', { path: '/tmp/p', host: 'h' }, null, 'default')
        expect(new SessionCostTracker(store).getCost(session.id)).toEqual({ totalCostUsd: 0, rounds: 0 })
    })
})
