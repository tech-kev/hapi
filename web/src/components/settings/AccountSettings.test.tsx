import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApiError, type ApiClient } from '@/api/client'
import { AppContextProvider } from '@/lib/app-context'
import { I18nProvider } from '@/lib/i18n-context'
import { AccountSettings } from './AccountSettings'

function renderAccount(api: Partial<ApiClient>, extra: { signOut?: () => Promise<void>; replaceRefreshToken?: (token: string) => void } = {}) {
    return render(
        <I18nProvider>
            <AppContextProvider value={{ api: api as ApiClient, token: 'jwt', baseUrl: 'https://hub.test', ...extra }}>
                <AccountSettings />
            </AppContextProvider>
        </I18nProvider>
    )
}

function fill(current: string, next: string, repeat: string) {
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: current } })
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } })
    fireEvent.change(screen.getByLabelText('Repeat new password'), { target: { value: repeat } })
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))
}

describe('AccountSettings', () => {
    it('changes the password and keeps this browser signed in with the new refresh token', async () => {
        const changePassword = vi.fn(async () => ({ token: 'jwt-2', refreshToken: 'refresh-2', user: { id: 1 } }))
        const replaceRefreshToken = vi.fn()
        renderAccount({ changePassword }, { replaceRefreshToken })

        fill('old-password-123', 'brand-new-password', 'brand-new-password')

        await waitFor(() => expect(changePassword).toHaveBeenCalledWith('old-password-123', 'brand-new-password'))
        expect(replaceRefreshToken).toHaveBeenCalledWith('refresh-2')
        expect(await screen.findByText('Password changed. Other sessions have been signed out.')).toBeInTheDocument()
    })

    it('checks length and confirmation before calling the hub', () => {
        const changePassword = vi.fn()
        renderAccount({ changePassword })

        fill('old-password-123', 'short', 'short')
        expect(screen.getByRole('alert')).toHaveTextContent('at least 12 characters')

        fill('old-password-123', 'brand-new-password', 'brand-new-passwort')
        expect(screen.getByRole('alert')).toHaveTextContent('do not match')
        expect(changePassword).not.toHaveBeenCalled()
    })

    it('reports a wrong current password', async () => {
        const changePassword = vi.fn(async () => {
            throw new ApiError('Current password is incorrect', 403, 'invalid_current_password')
        })
        renderAccount({ changePassword })

        fill('wrong-password-1', 'brand-new-password', 'brand-new-password')

        expect(await screen.findByRole('alert')).toHaveTextContent('The current password is incorrect.')
    })

    it('signs out through the app context', async () => {
        const signOut = vi.fn(async () => {})
        renderAccount({}, { signOut })

        fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))

        await waitFor(() => expect(signOut).toHaveBeenCalledOnce())
    })
})
