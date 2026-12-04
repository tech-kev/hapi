import { afterEach, describe, expect, it } from 'vitest'
import { getSystemPrompt } from '@/claude/utils/systemPrompt'
import { applyHubUserInstructions, resetUserInstructionsForTests } from './userInstructions'

describe('hub user instructions', () => {
    afterEach(() => resetUserInstructionsForTests())

    it('appends the hub instructions to the Claude system prompt', () => {
        const base = getSystemPrompt()
        applyHubUserInstructions('Antworte auf Deutsch.')

        const prompt = getSystemPrompt()
        expect(prompt.startsWith(base)).toBe(true)
        expect(prompt).toContain('Operator instructions')
        expect(prompt.endsWith('Antworte auf Deutsch.')).toBe(true)
    })

    it('leaves the prompt unchanged when the hub sends none', () => {
        const base = getSystemPrompt()
        applyHubUserInstructions('Antworte auf Deutsch.')
        applyHubUserInstructions(undefined)
        expect(getSystemPrompt()).toBe(base)
    })
})
