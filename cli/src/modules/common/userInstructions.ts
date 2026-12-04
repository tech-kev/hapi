/**
 * Operator instructions from the hub's settings (SOF-22): a global prompt plus
 * the prompts of the session's folders, edited in the web UI only. The hub
 * hands them over in the session bootstrap; they apply from the next agent
 * start (a running process keeps the prompt it started with).
 */
let hubInstructions: string | undefined

export function applyHubUserInstructions(instructions: string | undefined): void {
    hubInstructions = instructions?.trim() || undefined
}

/** Test-only: clear between cases. */
export function resetUserInstructionsForTests(): void {
    hubInstructions = undefined
}

export function withUserInstructions(prompt: string): string {
    if (!hubInstructions) return prompt
    return [
        prompt,
        'Operator instructions (set by the user in HAPI settings; follow them unless the user says otherwise in this conversation):',
        hubInstructions
    ].join('\n\n')
}
