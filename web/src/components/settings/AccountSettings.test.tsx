import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError, type ApiClient } from '@/api/client'
import { AppContextProvider } from '@/lib/app-context'
import { I18nProvider } from '@/lib/i18n-context'
import { AccountSettings } from './AccountSettings'

function renderAccount(api: Partial<ApiClient>, extra: { signOut?: () => Promise<void>; replaceRefreshToken?: (token: string) => void } = {}) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const withDefaults: Partial<ApiClient> = {
        getAuthSessions: vi.fn(async () => ({ sessions: [] })),
        getAuthFactors: vi.fn(async () => ({
            totp: { enabled: false, recoveryCodesLeft: 0 },
            passkeys: [],
            passkeyAvailability: { available: false as const, reason: 'Passkeys need the hub to be opened under a domain name over HTTPS (or localhost).' }
        })),
        ...api
    }
    return render(
        <QueryClientProvider client={queryClient}>
            <I18nProvider>
                <AppContextProvider value={{ api: withDefaults as ApiClient, token: 'jwt', baseUrl: 'https://hub.test', ...extra }}>
                    <AccountSettings />
                </AppContextProvider>
            </I18nProvider>
        </QueryClientProvider>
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

    it('lists signed-in devices and signs one out, or this browser via the app context', async () => {
        const now = Date.now()
        let sessions = [
            { id: 'a', client: 'Web · Firefox · Linux', createdAt: now, lastUsedAt: now, expiresAt: now + 1000, current: true },
            { id: 'b', client: 'android', createdAt: now, lastUsedAt: now, expiresAt: now + 1000, current: false }
        ]
        const getAuthSessions = vi.fn(async () => ({ sessions }))
        const revokeAuthSession = vi.fn(async (id: string) => { sessions = sessions.filter((s) => s.id !== id) })
        const signOut = vi.fn(async () => {})
        renderAccount({ getAuthSessions, revokeAuthSession }, { signOut })

        expect(await screen.findByText('android')).toBeInTheDocument()
        const buttons = screen.getAllByRole('button', { name: 'Sign out' })
        // Two device rows plus the "sign out of this browser" button.
        expect(buttons).toHaveLength(3)
        fireEvent.click(buttons[1])
        await waitFor(() => expect(revokeAuthSession).toHaveBeenCalledWith('b'))
        await waitFor(() => expect(screen.queryByText('android')).not.toBeInTheDocument())
        expect(signOut).not.toHaveBeenCalled()

        fireEvent.click(screen.getAllByRole('button', { name: 'Sign out' })[0])
        await waitFor(() => expect(revokeAuthSession).toHaveBeenCalledWith('a'))
        await waitFor(() => expect(signOut).toHaveBeenCalled())
    })

    it('signs out everywhere after a confirmation, this browser included', async () => {
        const now = Date.now()
        const getAuthSessions = vi.fn(async () => ({ sessions: [
            { id: 'a', client: 'Web · Firefox · Linux', createdAt: now, lastUsedAt: now, expiresAt: now + 1000, current: true },
            { id: 'b', client: 'android', createdAt: now, lastUsedAt: now, expiresAt: now + 1000, current: false }
        ] }))
        const revokeAllAuthSessions = vi.fn(async () => {})
        const signOut = vi.fn(async () => {})
        renderAccount({ getAuthSessions, revokeAllAuthSessions }, { signOut })

        fireEvent.click(await screen.findByRole('button', { name: 'Sign out everywhere' }))
        expect(revokeAllAuthSessions).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'Yes, sign out everywhere' }))
        await waitFor(() => expect(revokeAllAuthSessions).toHaveBeenCalled())
        await waitFor(() => expect(signOut).toHaveBeenCalled())
    })

    it('turns TOTP on: password, code from the app, then shows the recovery codes once', async () => {
        let enabled = false
        const getAuthFactors = vi.fn(async () => ({
            totp: { enabled, recoveryCodesLeft: enabled ? 10 : 0 },
            passkeys: [],
            passkeyAvailability: { available: false as const, reason: 'no domain' }
        }))
        const startTotpSetup = vi.fn(async () => ({ secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/HAPI:admin?secret=JBSWY3DPEHPK3PXP' }))
        const enableTotp = vi.fn(async () => {
            enabled = true
            return { recoveryCodes: ['aaaa-bbbb', 'cccc-dddd'] }
        })
        renderAccount({ getAuthFactors, startTotpSetup, enableTotp })

        fireEvent.change(await screen.findByLabelText('Current password to change two-factor sign-in'), { target: { value: 'correct-horse-battery' } })
        fireEvent.click(screen.getByRole('button', { name: 'Set up' }))
        await waitFor(() => expect(startTotpSetup).toHaveBeenCalledWith('correct-horse-battery'))
        expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument()

        fireEvent.change(screen.getByLabelText('6-digit code'), { target: { value: '123456' } })
        fireEvent.click(screen.getByRole('button', { name: 'Turn on' }))
        await waitFor(() => expect(enableTotp).toHaveBeenCalledWith('123456'))
        expect(await screen.findByText('aaaa-bbbb')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Done' }))
        expect(await screen.findByText('On. 10 recovery codes left.')).toBeInTheDocument()
        expect(screen.queryByText('aaaa-bbbb')).not.toBeInTheDocument()
    })
})
