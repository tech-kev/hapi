import { describe, expect, it } from 'vitest'
import { getClaudeCatalogOptions, getClaudeLaunchModelOptions, getModelOptionsForFlavor, getNextModelForFlavor } from './modelOptions'

describe('getModelOptionsForFlavor', () => {
    it('offers no models for a removed-agent session', () => {
        expect(getModelOptionsForFlavor('codex', 'gpt-5.5', [{ value: 'gpt-5.5', label: 'GPT-5.5' }])).toEqual([])
        expect(getModelOptionsForFlavor('opencode', null)).toEqual([])
    })

    it('returns Claude model options for claude flavor', () => {
        const options = getModelOptionsForFlavor('claude')
        expect(options).toEqual([
            { value: null, label: 'Default' },
            { value: 'opus', label: 'Opus' },
            { value: 'fable', label: 'Fable' },
            { value: 'sonnet', label: 'Sonnet' },
            { value: 'haiku', label: 'Haiku' },
        ])
    })

    it('uses the Claude catalog as the whole list, as the CLI picker shows it', () => {
        const options = getModelOptionsForFlavor('claude', null, [
            { value: 'opus', label: 'Opus 5.5' },
            { value: 'claude-opus-4-7', label: 'Opus 4.7' },
            { value: 'sonnet', label: 'Sonnet 5' },
        ])
        expect(options).toEqual([
            { value: null, label: 'Default' },
            { value: 'opus', label: 'Opus 5.5' },
            { value: 'claude-opus-4-7', label: 'Opus 4.7' },
            { value: 'sonnet', label: 'Sonnet 5' },
        ])
    })

    it('offers a 1M variant the CLI lists as its own row', () => {
        const options = getModelOptionsForFlavor('claude', null, [
            { value: 'opus[1m]', label: 'Opus (1M context)' },
            { value: 'claude-fable-5[1m]', label: 'Fable' },
            { value: 'sonnet', label: 'Sonnet' },
        ])
        expect(options).toEqual([
            { value: null, label: 'Default' },
            { value: 'opus[1m]', label: 'Opus (1M context)' },
            { value: 'claude-fable-5[1m]', label: 'Fable' },
            { value: 'sonnet', label: 'Sonnet' },
        ])
    })

    it('keeps the group of each Claude catalog option', () => {
        const options = getModelOptionsForFlavor('claude', null, [
            { value: 'opus', label: 'Opus 5.5' },
            { value: 'claude-opus-4-7', label: 'Opus 4.7', group: 'Other models' },
        ])
        expect(options).toEqual([
            { value: null, label: 'Default' },
            { value: 'opus', label: 'Opus 5.5' },
            { value: 'claude-opus-4-7', label: 'Opus 4.7', group: 'Other models' },
        ])
    })

    it('keeps a saved 1M alias the catalog does not list as the current model', () => {
        const options = getModelOptionsForFlavor('claude', 'opus[1m]', [
            { value: 'opus', label: 'Opus 5.5' },
        ])
        expect(options).toEqual([
            { value: null, label: 'Default' },
            { value: 'opus[1m]', label: 'opus[1m]' },
            { value: 'opus', label: 'Opus 5.5' },
        ])
    })

    it('keeps a pinned Claude model the catalog no longer lists selected', () => {
        const options = getModelOptionsForFlavor('claude', 'claude-opus-4-1', [
            { value: 'opus', label: 'Opus 5.5' },
        ])
        expect(options.slice(0, 3)).toEqual([
            { value: null, label: 'Default' },
            { value: 'claude-opus-4-1', label: 'claude-opus-4-1' },
            { value: 'opus', label: 'Opus 5.5' },
        ])
    })
})

describe('getClaudeLaunchModelOptions', () => {
    const catalog = [
        { value: 'default', displayName: 'Default (recommended)' },
        { value: 'opus', displayName: 'Opus 5.5' },
        { value: 'claude-opus-4-7', displayName: 'Opus 4.7' },
    ]

    it('offers the catalog choices with Default as auto and earlier versions under Other models', () => {
        expect(getClaudeLaunchModelOptions(catalog, 'auto', 'no longer listed', 'Other models')).toEqual([
            { value: 'auto', label: 'Default' },
            { value: 'opus', label: 'Opus 5.5' },
            { value: 'claude-opus-4-7', label: 'Opus 4.7', group: 'Other models' },
        ])
    })

    it('names the model behind Default when the catalog resolves it (SOF-53)', () => {
        const resolved = [
            { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-opus-5-5' },
            { value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
            { value: 'sonnet', displayName: 'Sonnet 5', resolvedModel: 'claude-sonnet-5' },
        ]
        expect(getClaudeLaunchModelOptions(resolved, 'auto', 'no longer listed', 'Other models')[0])
            .toEqual({ value: 'auto', label: 'Default (Opus 5.5)' })
        expect(getModelOptionsForFlavor('claude', null, getClaudeCatalogOptions(resolved, 'Other models'))[0])
            .toEqual({ value: null, label: 'Default (Opus 5.5)' })
        expect(getNextModelForFlavor('claude', null, getClaudeCatalogOptions(resolved, 'Other models'))).toBe('opus')
    })

    it('marks a saved model the catalog no longer lists instead of dropping it', () => {
        const options = getClaudeLaunchModelOptions(catalog, 'claude-opus-4-1', 'no longer listed', 'Other models')
        expect(options[1]).toEqual({ value: 'claude-opus-4-1', label: 'claude-opus-4-1 (no longer listed)' })
    })

    it('marks a saved 1M alias the catalog no longer lists, like any other model', () => {
        const options = getClaudeLaunchModelOptions(catalog, 'opus[1m]', 'no longer listed', 'Other models')
        expect(options[1]).toEqual({ value: 'opus[1m]', label: 'opus[1m] (no longer listed)' })
    })

    it('keeps a saved model selectable before the catalog arrives, without claiming it is gone', () => {
        const options = getClaudeLaunchModelOptions([], 'claude-opus-4-1', 'no longer listed', 'Other models')
        expect(options.slice(0, 3)).toEqual([
            { value: 'auto', label: 'Default' },
            { value: 'claude-opus-4-1', label: 'claude-opus-4-1' },
            { value: 'opus', label: 'Opus' },
        ])
    })
})

describe('getNextModelForFlavor', () => {
    it('keeps the current model of a removed-agent session (no Claude preset injection)', () => {
        expect(getNextModelForFlavor('codex', 'gpt-5.5')).toBe('gpt-5.5')
        expect(getNextModelForFlavor('cursor', 'auto')).toBeNull()
    })

    it('cycles Claude models', () => {
        const next = getNextModelForFlavor('claude', null)
        expect(next).not.toBeNull()
    })

    it('cycles through the Claude catalog only', () => {
        const catalogOptions = [
            { value: 'opus', label: 'Opus 5.5' },
            { value: 'sonnet', label: 'Sonnet 5.5' }
        ]
        expect(getNextModelForFlavor('claude', 'opus', catalogOptions)).toBe('sonnet')
        expect(getNextModelForFlavor('claude', 'sonnet', catalogOptions)).toBeNull()
    })

})
