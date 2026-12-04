import { afterEach, describe, expect, it, vi } from 'vitest'

// Attribution and the session summary are user opt-ins, not part of the default prompt.

/**
 * Every session pays for this text. If a change needs more room, put the
 * guidance in the tool description it belongs to instead of raising the limit.
 */
const MAX_PROMPT_CHARS = 650

async function loadPrompts(): Promise<Record<string, string>> {
    vi.stubEnv('HAPI_SESSION_SUMMARY_CONTRACT', 'off')
    vi.resetModules()
    const claude = await import('@/claude/utils/systemPrompt')
    return {
        claude: claude.getSystemPrompt()
    }
}

describe('default HAPI prompt budget', () => {
    afterEach(() => {
        vi.unstubAllEnvs()
        vi.resetModules()
    })

    it('stays within the limit', async () => {
        for (const [flavor, prompt] of Object.entries(await loadPrompts())) {
            expect(prompt.length, `${flavor} prompt is ${prompt.length} chars`).toBeLessThanOrEqual(MAX_PROMPT_CHARS)
            // A budget alone would also pass on an empty prompt.
            expect(prompt).toContain('change_title')
            expect(prompt).toContain('hapi job run')
        }
    })
})
