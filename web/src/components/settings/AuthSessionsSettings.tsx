import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiErrorMessage } from '@/api/client'
import { Button } from '@/components/ui/button'
import { useAppContext } from '@/lib/app-context'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'

function formatTime(ms: number): string {
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/** Signed-in browsers and apps; each can be signed out from here. */
export function AuthSessionsSettings() {
    const { t } = useTranslation()
    const { api, signOut } = useAppContext()
    const queryClient = useQueryClient()
    const [busyId, setBusyId] = useState<string | null>(null)
    const [confirmAll, setConfirmAll] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const query = useQuery({
        queryKey: queryKeys.authSessions,
        queryFn: () => api.getAuthSessions()
    })

    const revoke = async (id: string, current: boolean) => {
        setError(null)
        setBusyId(id)
        try {
            await api.revokeAuthSession(id)
            if (current) {
                await signOut?.()
                return
            }
            await queryClient.invalidateQueries({ queryKey: queryKeys.authSessions })
        } catch (e) {
            setError(apiErrorMessage(e, t('settings.account.sessions.revokeFailed')))
        } finally {
            setBusyId(null)
        }
    }

    const revokeAll = async () => {
        setError(null)
        setBusyId('*')
        try {
            await api.revokeAllAuthSessions()
            // This browser is signed out too; clear its local sign-in.
            await signOut?.()
        } catch (e) {
            setError(apiErrorMessage(e, t('settings.account.sessions.revokeFailed')))
            setBusyId(null)
        }
    }

    const sessions = query.data?.sessions ?? []
    return (
        <div className="space-y-3" aria-label={t('settings.account.sessions.title')}>
            <div className="text-sm font-medium text-[var(--app-fg)]">{t('settings.account.sessions.title')}</div>
            <div className="text-xs text-[var(--app-hint)]">{t('settings.account.sessions.description')}</div>
            {query.isLoading ? <div className="text-xs text-[var(--app-hint)]">…</div> : null}
            {query.isError ? <div role="alert" className="text-sm text-red-500">{apiErrorMessage(query.error, t('settings.account.sessions.loadFailed'))}</div> : null}
            <ul className="space-y-2">
                {sessions.map((session) => (
                    <li key={session.id} className="flex items-center justify-between gap-3 rounded-lg border border-[var(--app-border)] px-3 py-2">
                        <div className="min-w-0 text-sm">
                            <div className="truncate text-[var(--app-fg)]">
                                {session.client ?? t('settings.account.sessions.unknownClient')}
                                {session.current ? <span className="ml-2 text-xs text-[var(--app-hint)]">({t('settings.account.sessions.current')})</span> : null}
                            </div>
                            <div className="text-xs text-[var(--app-hint)]">
                                {t('settings.account.sessions.lastUsed', { time: formatTime(session.lastUsedAt) })}
                                {' · '}
                                {t('settings.account.sessions.signedIn', { time: formatTime(session.createdAt) })}
                            </div>
                        </div>
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={() => void revoke(session.id, session.current)}
                            disabled={busyId !== null}
                        >
                            {t('settings.account.sessions.revoke')}
                        </Button>
                    </li>
                ))}
            </ul>
            {sessions.length > 0 ? (
                confirmAll ? (
                    <div className="space-y-2">
                        <div className="text-xs text-[var(--app-hint)]">{t('settings.account.sessions.revokeAllConfirm')}</div>
                        <div className="flex gap-2">
                            <Button type="button" onClick={() => void revokeAll()} disabled={busyId !== null}>
                                {t('settings.account.sessions.revokeAllYes')}
                            </Button>
                            <Button type="button" variant="secondary" onClick={() => setConfirmAll(false)} disabled={busyId !== null}>
                                {t('settings.account.totp.cancel')}
                            </Button>
                        </div>
                    </div>
                ) : (
                    <Button type="button" variant="secondary" onClick={() => setConfirmAll(true)} disabled={busyId !== null}>
                        {t('settings.account.sessions.revokeAll')}
                    </Button>
                )
            ) : null}
            {error ? <div role="alert" className="text-sm text-red-500">{error}</div> : null}
        </div>
    )
}
