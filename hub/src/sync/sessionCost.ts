import { isContextResetEventContent } from '@hapi/protocol/messages'
import type { Store } from '../store'
import type { StoredMessage } from '../store/types'

type CostState = { epoch: number; lastSeq: number; totalCostUsd: number; rounds: number }

export type SessionCost = { totalCostUsd: number; rounds: number }

function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

/**
 * Per-round API cost Claude Code reported for one stored message. Claude Code
 * prices each round itself with its current model prices (`total_cost_usd`,
 * turned into a per-round delta by the CLI), so HAPI keeps no price table.
 */
export function roundCostUsd(message: StoredMessage): number | null {
    const envelope = asRecord(message.content)
    if (envelope?.role !== 'agent') return null
    const data = asRecord(asRecord(envelope.content)?.data)
    if (data?.type !== 'system' || data.subtype !== 'turn_duration') return null
    const cost = asRecord(data.resultSummary)?.total_cost_usd
    return typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : null
}

/**
 * Approximate API cost of a session (SOF-27): the sum of the per-round costs
 * Claude Code reported since the latest `/clear` (SOF-81; a compaction keeps
 * the sum). Scanned incrementally; a rewritten history (new message epoch) is
 * rescanned from the start.
 */
export class SessionCostTracker {
    private readonly states = new Map<string, CostState>()

    constructor(private readonly store: Store) {}

    getCost(sessionId: string): SessionCost {
        const epoch = this.store.messages.getMessageEpoch(sessionId)
        let state = this.states.get(sessionId)
        if (!state || state.epoch !== epoch) {
            state = { epoch, lastSeq: 0, totalCostUsd: 0, rounds: 0 }
        }
        for (const message of this.store.messages.getMessagesAfterSeq(sessionId, state.lastSeq)) {
            const cost = roundCostUsd(message)
            if (cost === null && isContextResetEventContent(message.content)) {
                state.totalCostUsd = 0
                state.rounds = 0
            } else if (cost !== null) {
                state.totalCostUsd += cost
                state.rounds += 1
            }
            state.lastSeq = Math.max(state.lastSeq, message.seq)
        }
        this.states.set(sessionId, state)
        return { totalCostUsd: state.totalCostUsd, rounds: state.rounds }
    }

    forget(sessionId: string): void {
        this.states.delete(sessionId)
    }
}
