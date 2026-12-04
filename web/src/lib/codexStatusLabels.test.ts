import { describe, expect, it } from 'vitest'
import {
    formatReasoningLabel,
    formatCompactReasoningLabel,
    getReasoningEffortForFlavor,
    shouldShowReasoningStatusLabel
} from './codexStatusLabels'

describe('effort status metadata', () => {
    it('formats Pi reasoning labels with the shared formatter', () => {
        expect(formatReasoningLabel('MAX')).toBe('effort max')
        expect(formatCompactReasoningLabel(' MAX ')).toBe('max')
    })

    it('shows what default resolves to when the model default is known', () => {
        expect(formatReasoningLabel(null, true, 'medium')).toBe('effort default (medium)')
        expect(formatCompactReasoningLabel(null)).toBe('default')
        expect(formatReasoningLabel('high', true, 'medium')).toBe('effort high')
    })

})
