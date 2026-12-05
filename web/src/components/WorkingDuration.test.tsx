import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { formatWorkingDuration, WorkingDuration } from './WorkingDuration'

describe('WorkingDuration', () => {
    it('formats seconds, minutes and hours compactly', () => {
        expect(formatWorkingDuration(42_400)).toBe('42s')
        expect(formatWorkingDuration(185_000)).toBe('3m 05s')
        expect(formatWorkingDuration(3_720_000)).toBe('1h 02m')
        expect(formatWorkingDuration(-5)).toBe('0s')
    })

    it('shows the time since the turn started', () => {
        render(<WorkingDuration startedAt={Date.now() - 65_000} />)
        expect(screen.getByTestId('working-duration')).toHaveTextContent('1m 05s')
    })
})
