/** Legacy Codex sessions may carry a Fast service tier; shown read-only as a badge. */
export function isFastServiceTier(serviceTier: string | null | undefined): boolean {
    return /^(fast|priority)$/i.test(serviceTier?.trim() ?? "")
}
