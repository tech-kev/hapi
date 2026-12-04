import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { PermissionField } from './PermissionField'

function renderField(props: Partial<Parameters<typeof PermissionField>[0]> = {}) {
    return render(
        <I18nProvider>
            <PermissionField
                value="default"
                isDisabled={false}
                onChange={vi.fn()}
                {...props}
            />
        </I18nProvider>
    )
}

describe('PermissionField', () => {
    it('offers the Claude permission modes', () => {
        renderField()
        expect(screen.getAllByRole('option').map(option => (option as HTMLOptionElement).value))
            .toEqual(['default', 'acceptEdits', 'auto', 'bypassPermissions', 'plan'])
    })

    it('renders Claude permission modes as a native select and forwards the selection', () => {
        const onChange = vi.fn()
        renderField({ onChange })
        expect(screen.getByRole('option', { name: 'Plan Mode' })).toBeTruthy()
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'plan' } })
        expect(onChange).toHaveBeenCalledWith('plan')
    })
})
