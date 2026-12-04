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

})
