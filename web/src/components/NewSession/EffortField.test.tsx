import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'

vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}))

import { EffortField } from './EffortField'

const baseProps = {
    effort: 'auto',
    onEffortChange: vi.fn(),
    isDisabled: false,
}

describe('EffortField', () => {
    it('renders Claude static effort levels and forwards the selection', () => {
        const onChange = vi.fn()
        const { container } = render(
            <EffortField {...baseProps} onEffortChange={onChange} />
        )
        const select = container.querySelector('select') as HTMLSelectElement
        const values = Array.from(select.options).map((option) => option.value)
        expect(values[0]).toBe('auto')
        expect(values).toContain('low')
        expect(values).toContain('high')
        fireEvent.change(select, { target: { value: 'low' } })
        expect(onChange).toHaveBeenCalledWith('low')
    })

    it('renders the Claude levels the selected model accepts when provided', () => {
        const { container } = render(
            <EffortField
                {...baseProps}
                claudeOptions={[{ value: 'auto', label: 'Auto' }, { value: 'low', label: 'Low' }]}
            />
        )
        const select = container.querySelector('select') as HTMLSelectElement

        expect(Array.from(select.options).map((option) => option.value)).toEqual(['auto', 'low'])
    })
})
