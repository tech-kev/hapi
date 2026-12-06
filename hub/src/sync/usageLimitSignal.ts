/**
 * The CLI turns Claude's rejected `rate_limit_event` into an agent text
 * message `Claude AI usage limit reached|<resetsAt>|<type>` (see
 * `cli/src/claude/utils/sdkToLogConverter.ts`; the web renders it as a
 * limit notice). SOF-65 reads the reset from it, so session tasks hold their
 * runs until then instead of sending into an exhausted plan.
 */

import { unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'

const LIMIT_REACHED = /^Claude AI usage limit reached\|(\d+)(?:\|[^|]*)?$/

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function textsOf(content: unknown): string[] {
    if (typeof content === 'string') return [content]
    if (Array.isArray(content)) {
        return content.flatMap((block) => {
            const record = asRecord(block)
            return record?.type === 'text' && typeof record.text === 'string' ? [record.text] : []
        })
    }
    const record = asRecord(content)
    if (record?.type === 'text' && typeof record.text === 'string') return [record.text]
    return []
}

/** Reset time (epoch ms) of a "usage limit reached" agent message, or null. */
export function parseClaudeUsageLimitReset(content: unknown): number | null {
    const envelope = unwrapRoleWrappedRecordEnvelope(content)
    if (!envelope || envelope.role !== 'agent') return null
    const output = asRecord(envelope.content)
    if (output?.type !== 'output') return null
    const data = asRecord(output.data)
    if (data?.type !== 'assistant') return null
    const message = asRecord(data.message)
    for (const text of textsOf(message?.content)) {
        const match = LIMIT_REACHED.exec(text.trim())
        if (!match) continue
        const raw = Number.parseInt(match[1], 10)
        if (!Number.isFinite(raw) || raw <= 0) continue
        // Claude reports seconds; accept milliseconds too.
        return raw < 1e12 ? raw * 1000 : raw
    }
    return null
}
