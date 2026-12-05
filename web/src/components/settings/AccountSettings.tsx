import { useState } from 'react'
import { ApiError } from '@/api/client'
import { Button } from '@/components/ui/button'
import { AuthSessionsSettings } from '@/components/settings/AuthSessionsSettings'
import { SecondFactorSettings } from '@/components/settings/SecondFactorSettings'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

const MIN_PASSWORD_LENGTH = 12

const inputClassName = 'w-full max-w-xs rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm text-[var(--app-fg)] disabled:opacity-50'

/** Change the admin password (old one required) and sign this browser out. */
export function AccountSettings() {
    const { t } = useTranslation()
    const { api, signOut, replaceRefreshToken } = useAppContext()
    const [currentPassword, setCurrentPassword] = useState('')
    const [newPassword, setNewPassword] = useState('')
    const [repeatPassword, setRepeatPassword] = useState('')
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)
    const [signingOut, setSigningOut] = useState(false)

    const handleChangePassword = async (event: React.FormEvent) => {
        event.preventDefault()
        setMessage(null)
        if (newPassword.length < MIN_PASSWORD_LENGTH) {
            setMessage({ kind: 'error', text: t('settings.account.password.tooShort', { n: MIN_PASSWORD_LENGTH }) })
            return
        }
        if (newPassword !== repeatPassword) {
            setMessage({ kind: 'error', text: t('settings.account.password.mismatch') })
            return
        }
        setBusy(true)
        try {
            const auth = await api.changePassword(currentPassword, newPassword)
            if (auth.refreshToken) {
                replaceRefreshToken?.(auth.refreshToken)
            }
            setCurrentPassword('')
            setNewPassword('')
            setRepeatPassword('')
            setMessage({ kind: 'ok', text: t('settings.account.password.changed') })
        } catch (error) {
            const text = error instanceof ApiError && error.code === 'invalid_current_password'
                ? t('settings.account.password.wrongCurrent')
                : error instanceof Error ? error.message : t('settings.account.password.failed')
            setMessage({ kind: 'error', text })
        } finally {
            setBusy(false)
        }
    }

    const handleSignOut = async () => {
        if (!signOut) return
        setSigningOut(true)
        try {
            await signOut()
        } finally {
            setSigningOut(false)
        }
    }

    return (
        <div className="space-y-5 px-3 py-3">
            <form onSubmit={handleChangePassword} className="space-y-3" aria-label={t('settings.account.password.title')}>
                <div className="text-sm font-medium text-[var(--app-fg)]">{t('settings.account.password.title')}</div>
                <div className="text-xs text-[var(--app-hint)]">{t('settings.account.password.description')}</div>
                <input
                    type="password"
                    autoComplete="current-password"
                    aria-label={t('settings.account.password.current')}
                    placeholder={t('settings.account.password.current')}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    disabled={busy}
                    className={inputClassName}
                />
                <input
                    type="password"
                    autoComplete="new-password"
                    aria-label={t('settings.account.password.new')}
                    placeholder={t('settings.account.password.new')}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={busy}
                    className={inputClassName}
                />
                <input
                    type="password"
                    autoComplete="new-password"
                    aria-label={t('settings.account.password.repeat')}
                    placeholder={t('settings.account.password.repeat')}
                    value={repeatPassword}
                    onChange={(e) => setRepeatPassword(e.target.value)}
                    disabled={busy}
                    className={inputClassName}
                />
                {message ? (
                    <div role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-sm text-red-500' : 'text-sm text-[var(--app-hint)]'}>
                        {message.text}
                    </div>
                ) : null}
                <Button type="submit" disabled={busy || !currentPassword || !newPassword || !repeatPassword}>
                    {t('settings.account.password.submit')}
                </Button>
            </form>
            <div className="border-t border-[var(--app-divider)] pt-4">
                <SecondFactorSettings />
            </div>
            <div className="border-t border-[var(--app-divider)] pt-4">
                <AuthSessionsSettings />
            </div>
            <div className="space-y-2 border-t border-[var(--app-divider)] pt-4">
                <div className="text-xs text-[var(--app-hint)]">{t('settings.account.signOut.description')}</div>
                <Button type="button" variant="secondary" onClick={() => void handleSignOut()} disabled={signingOut || !signOut}>
                    {t('settings.account.signOut')}
                </Button>
            </div>
        </div>
    )
}
