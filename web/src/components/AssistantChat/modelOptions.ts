import { getClaudeModelChoices, getClaudeModelLabel, isRemovedFlavor } from '@hapi/protocol'
import type { ClaudeModelSummary } from '@hapi/protocol/apiTypes'
import { getClaudeComposerModelOptions, getNextClaudeComposerModel } from './claudeModelOptions'
import type { ClaudeComposerModelOption } from './claudeModelOptions'

export type ModelOption = ClaudeComposerModelOption

function normalizeCurrentModel(model?: string | null): string | null {
    const trimmedModel = model?.trim()
    if (!trimmedModel || trimmedModel === 'auto' || trimmedModel === 'default') {
        return null
    }

    return trimmedModel
}

function withCurrentModelOption(
    options: ModelOption[],
    currentModel?: string | null,
    resolveLabel?: (modelId: string) => string | null
): ModelOption[] {
    const normalizedCurrentModel = normalizeCurrentModel(currentModel)
    if (!normalizedCurrentModel || options.some((option) => option.value === normalizedCurrentModel)) {
        return options
    }

    const nextOptions = [...options]
    const autoIndex = nextOptions.findIndex((option) => option.value === null || option.value === 'auto')
    nextOptions.splice(autoIndex >= 0 ? autoIndex + 1 : 0, 0, {
        value: normalizedCurrentModel,
        label: resolveLabel?.(normalizedCurrentModel) ?? normalizedCurrentModel
    })
    return nextOptions
}

function getClaudeModelOptions(currentModel?: string | null, customOptions?: ModelOption[]): ModelOption[] {
    if (!customOptions || customOptions.length === 0) {
        return getClaudeComposerModelOptions(currentModel)
    }

    // The machine's catalog is the CLI's own /model list, so it replaces the
    // built-in presets rather than extending them. A CLI that offers a 1M
    // variant as a separate choice lists it as its own row (`opus[1m]`), so
    // the built-in `[1m]` presets would only add choices the CLI does not
    // offer. A saved model it does not list stays as the current model.
    const listed: ModelOption[] = []
    for (const option of customOptions) {
        const value = normalizeCurrentModel(option.value)
        if (value && !listed.some((existing) => existing.value === value)) {
            listed.push(option.group ? { value, label: option.label, group: option.group } : { value, label: option.label })
        }
    }

    return withCurrentModelOption(
        [{ value: null, label: 'Default' }, ...listed],
        currentModel,
        getClaudeModelLabel
    )
}

/**
 * Create-session model options for Claude (`auto` = Default). A saved model the
 * loaded catalog no longer offers stays selectable, labelled as such, so the
 * form never silently switches it to another model.
 */
export function getClaudeLaunchModelOptions(
    catalog: readonly ClaudeModelSummary[],
    selectedModel: string,
    notListedSuffix: string,
    otherModelsLabel: string
): Array<{ value: string; label: string; group?: string }> {
    const catalogOptions = getClaudeCatalogOptions(catalog, otherModelsLabel)
    const selected = normalizeCurrentModel(selectedModel)
    const isGone = catalog.length > 0
        && selected !== null
        && !catalogOptions.some((option) => option.value === selected)

    return getClaudeModelOptions(selectedModel, catalogOptions).map((option) => ({
        ...option,
        value: option.value ?? 'auto',
        label: isGone && option.value === selected ? `${option.label} (${notListedSuffix})` : option.label
    }))
}

/** Catalog options with earlier versions under `otherModelsLabel`, as Claude Code's model sheet lists them. */
export function getClaudeCatalogOptions(catalog: readonly ClaudeModelSummary[], otherModelsLabel: string): ModelOption[] {
    return getClaudeModelChoices(catalog).map(({ value, label, section }) => (
        section === 'other' ? { value, label, group: otherModelsLabel } : { value, label }
    ))
}

/** Model options for the composer. Sessions of removed agents are read-only and offer none. */
export function getModelOptionsForFlavor(
    flavor: string | undefined | null,
    currentModel?: string | null,
    customOptions?: ModelOption[]
): ModelOption[] {
    if (isRemovedFlavor(flavor)) {
        return []
    }
    return getClaudeModelOptions(currentModel, customOptions)
}

export function getNextModelForFlavor(
    flavor: string | undefined | null,
    currentModel?: string | null,
    customOptions?: ModelOption[]
): string | null {
    if (isRemovedFlavor(flavor)) {
        return normalizeCurrentModel(currentModel)
    }
    if (!customOptions || customOptions.length === 0) {
        return getNextClaudeComposerModel(currentModel)
    }
    const options = getClaudeModelOptions(currentModel, customOptions)
    const currentIndex = options.findIndex((option) => option.value === (normalizeCurrentModel(currentModel) ?? null))
    if (currentIndex === -1) {
        return options[0]?.value ?? null
    }
    return options[(currentIndex + 1) % options.length]?.value ?? null
}
