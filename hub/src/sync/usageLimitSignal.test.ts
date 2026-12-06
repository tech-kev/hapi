import { describe, expect, it } from 'bun:test'
import { parseClaudeUsageLimitReset } from './usageLimitSignal'

function agentText(text: string) {
    return {
        role: 'agent',
        content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } } }
    }
}

describe('parseClaudeUsageLimitReset (SOF-65)', () => {
    it('reads the reset of a "usage limit reached" message in ms', () => {
        expect(parseClaudeUsageLimitReset(agentText('Claude AI usage limit reached|1800000000|five_hour'))).toBe(1_800_000_000_000)
        expect(parseClaudeUsageLimitReset(agentText('Claude AI usage limit reached|1800000000'))).toBe(1_800_000_000_000)
    })

    it('ignores warnings, user messages and other text', () => {
        expect(parseClaudeUsageLimitReset(agentText('Claude AI usage limit warning|1800000000|90|five_hour'))).toBeNull()
        expect(parseClaudeUsageLimitReset(agentText('hello'))).toBeNull()
        expect(parseClaudeUsageLimitReset({ role: 'user', content: { type: 'text', text: 'Claude AI usage limit reached|1800000000' } })).toBeNull()
        expect(parseClaudeUsageLimitReset(null)).toBeNull()
    })
})
