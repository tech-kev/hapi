import type { ClaudeModelSummary } from './apiTypes'

// Fallback aliases in Claude Code's /model order, used until its live catalog
// arrives. Each resolves to the newest model of its family.
export const CLAUDE_MODEL_LABELS = {
    opus: 'Opus',
    fable: 'Fable',
    sonnet: 'Sonnet',
    haiku: 'Haiku'
} as const

export type ClaudeModelPreset = keyof typeof CLAUDE_MODEL_LABELS
export const CLAUDE_MODEL_PRESETS = Object.keys(CLAUDE_MODEL_LABELS) as ClaudeModelPreset[]

export function isClaudeModelPreset(model: string | null | undefined): model is ClaudeModelPreset {
    return typeof model === 'string' && Object.hasOwn(CLAUDE_MODEL_LABELS, model)
}

export function getClaudeModelLabel(model: string): string | null {
    const trimmedModel = model.trim()
    if (!trimmedModel) {
        return null
    }

    return CLAUDE_MODEL_LABELS[trimmedModel as ClaudeModelPreset] ?? null
}

/**
 * A Claude model the user can pick.
 *
 * `value` is stored on the session and passed to `claude --model` unchanged.
 * An alias (`opus`) is resolved by the CLI each time the session's claude
 * process starts, so the session moves to a newer model on its next start;
 * a full id (`claude-opus-4-7`) stays on that model.
 */
export type ClaudeModelChoice = {
    value: string
    label: string
    /** `main` is each family's newest model; `other` is every earlier version. */
    section: 'main' | 'other'
}

/** `opus`, `opus[1m]`, `claude-opus-4-7` → `opus`. */
function getClaudeModelFamily(value: string): string {
    return value.replace(/^claude-/, '').split(/[-[]/)[0] ?? value
}

/**
 * Picker choices for a catalog reported by the `claude` CLI: its own `/model`
 * rows, with its display names, split the way Claude Code's model sheet
 * splits them. The CLI lists each family's newest model before its earlier
 * versions, so the first row of a family is `main` and later ones are
 * `other`; within each section the CLI order is kept. The `default` row is
 * omitted; callers represent it as "no model".
 */
export function getClaudeModelChoices(catalog: readonly ClaudeModelSummary[]): ClaudeModelChoice[] {
    const families = new Set<string>()
    const choices: ClaudeModelChoice[] = catalog
        .filter((model) => model.value !== 'default')
        .map((model) => {
            const family = getClaudeModelFamily(model.value)
            const section = families.has(family) ? 'other' : 'main'
            families.add(family)
            return { value: model.value, label: model.displayName ?? model.value, section }
        })
    return [
        ...choices.filter((choice) => choice.section === 'main'),
        ...choices.filter((choice) => choice.section === 'other'),
    ]
}

/**
 * The model "Default" currently resolves to, as the catalog names it
 * (`Opus 5.5`): the listed row with the same resolved id. Undefined when the
 * catalog does not say (older CLI) or lists no such row.
 */
export function getClaudeDefaultModelName(catalog: readonly ClaudeModelSummary[] | null | undefined): string | undefined {
    const resolved = catalog?.find((row) => row.value === 'default')?.resolvedModel
    if (!resolved) {
        return undefined
    }
    const match = catalog?.find((row) => row.value !== 'default' && row.resolvedModel === resolved && row.displayName)
    return match?.displayName
}

/** `Default` with the model it stands for, when known: `Default (Opus 5.5)`. */
export function formatClaudeDefaultModelLabel(defaultLabel: string, modelName?: string | null): string {
    return modelName ? `${defaultLabel} (${modelName})` : defaultLabel
}

/**
 * Effort levels the CLI offers for `model` (`null` = the session default).
 * Undefined when the catalog is missing or does not list the model.
 */
export function getClaudeEffortLevelsForModel(
    model: string | null,
    catalog: readonly ClaudeModelSummary[] | null | undefined
): readonly string[] | undefined {
    if (!catalog) {
        return undefined
    }
    if (model === null) {
        return catalog.find((row) => row.value === 'default')?.effortLevels
    }
    return catalog.find((row) => row.value === model)?.effortLevels
}

/** The effort the CLI applies to `model` when none is chosen (`null` = the session default). */
export function getClaudeDefaultEffortForModel(
    model: string | null,
    catalog: readonly ClaudeModelSummary[] | null | undefined
): string | undefined {
    if (!catalog) {
        return undefined
    }
    return catalog.find((row) => row.value === (model ?? 'default'))?.defaultEffort
}

/**
 * The effort to keep when switching to `model`: an effort the model does not
 * offer is cleared rather than left for the CLI to reject or ignore. Unknown
 * support keeps the current effort.
 */
export function resolveClaudeEffortForModel(
    effort: string | null,
    model: string | null,
    catalog: readonly ClaudeModelSummary[] | null | undefined
): string | null {
    const levels = getClaudeEffortLevelsForModel(model, catalog)
    if (effort === null || levels === undefined || levels.includes(effort)) {
        return effort
    }
    return null
}
