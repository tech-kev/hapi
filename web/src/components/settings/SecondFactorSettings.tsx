import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import QRCode from 'qrcode'
import { ApiError, apiErrorMessage } from '@/api/client'
import { Button } from '@/components/ui/button'
import { useAppContext } from '@/lib/app-context'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { passkeysSupported, registerPasskey } from '@/lib/passkey'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'

const inputClassName = 'w-full max-w-xs rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm text-[var(--app-fg)] disabled:opacity-50'

type Message = { kind: 'error' | 'ok'; text: string } | null

function formatTime(ms: number): string {
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function MessageLine({ message }: { message: Message }) {
    if (!message) return null
    return (
        <div role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-sm text-red-500' : 'text-sm text-[var(--app-hint)]'}>
            {message.text}
        </div>
    )
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
    const { t } = useTranslation()
    const [copied, setCopied] = useState(false)
    return (
        <div className="space-y-2">
            <div className="text-xs text-[var(--app-hint)]">{t('settings.account.totp.recoveryCodes.description')}</div>
            <ul aria-label={t('settings.account.totp.recoveryCodes.title')} className="grid max-w-xs grid-cols-2 gap-1 rounded-lg border border-[var(--app-border)] p-3 font-mono text-sm">
                {codes.map((code) => <li key={code}>{code}</li>)}
            </ul>
            <div className="flex gap-2">
                <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                        void safeCopyToClipboard(codes.join('\n')).then(() => setCopied(true)).catch(() => {})
                    }}
                >
                    {copied ? t('settings.account.totp.recoveryCodes.copied') : t('settings.account.totp.recoveryCodes.copy')}
                </Button>
                <Button type="button" onClick={onDone}>{t('settings.account.totp.recoveryCodes.done')}</Button>
            </div>
        </div>
    )
}

/** TOTP setup: password → QR code → first code → recovery codes. */
function TotpSection({ enabled, recoveryCodesLeft, refresh }: { enabled: boolean; recoveryCodesLeft: number; refresh: () => Promise<void> }) {
    const { t } = useTranslation()
    const { api } = useAppContext()
    const [password, setPassword] = useState('')
    const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null)
    const [qr, setQr] = useState<string | null>(null)
    const [code, setCode] = useState('')
    const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<Message>(null)

    useEffect(() => {
        if (!setup) {
            setQr(null)
            return
        }
        let cancelled = false
        QRCode.toDataURL(setup.otpauthUri, { margin: 1, width: 200 })
            .then((url) => { if (!cancelled) setQr(url) })
            .catch(() => { if (!cancelled) setQr(null) })
        return () => { cancelled = true }
    }, [setup])

    const run = async (action: () => Promise<void>, failure: string) => {
        setMessage(null)
        setBusy(true)
        try {
            await action()
        } catch (error) {
            const text = error instanceof ApiError && error.code === 'invalid_current_password'
                ? t('settings.account.password.wrongCurrent')
                : error instanceof ApiError && error.code === 'invalid_totp'
                    ? t('settings.account.totp.invalidCode')
                    : apiErrorMessage(error, failure)
            setMessage({ kind: 'error', text })
        } finally {
            setBusy(false)
        }
    }

    if (recoveryCodes) {
        return (
            <RecoveryCodes
                codes={recoveryCodes}
                onDone={() => {
                    setRecoveryCodes(null)
                    void refresh()
                }}
            />
        )
    }

    if (setup) {
        return (
            <form
                className="space-y-3"
                onSubmit={(event) => {
                    event.preventDefault()
                    void run(async () => {
                        const result = await api.enableTotp(code.trim())
                        setSetup(null)
                        setCode('')
                        setRecoveryCodes(result.recoveryCodes)
                    }, t('settings.account.totp.failed'))
                }}
            >
                <div className="text-xs text-[var(--app-hint)]">{t('settings.account.totp.scan')}</div>
                {qr ? <img src={qr} alt={t('settings.account.totp.qrAlt')} width={200} height={200} className="rounded bg-white p-1" /> : null}
                <div className="text-xs text-[var(--app-hint)]">
                    {t('settings.account.totp.manual')} <code className="select-all break-all font-mono text-[var(--app-fg)]">{setup.secret}</code>
                </div>
                <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    aria-label={t('settings.account.totp.code')}
                    placeholder={t('settings.account.totp.code')}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    disabled={busy}
                    className={inputClassName}
                />
                <MessageLine message={message} />
                <div className="flex gap-2">
                    <Button type="submit" disabled={busy || !code.trim()}>{t('settings.account.totp.enable')}</Button>
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => { setSetup(null); setCode(''); setMessage(null) }}>
                        {t('settings.account.totp.cancel')}
                    </Button>
                </div>
            </form>
        )
    }

    return (
        <div className="space-y-3">
            <div className="text-xs text-[var(--app-hint)]">
                {enabled
                    ? t('settings.account.totp.on', { n: recoveryCodesLeft })
                    : t('settings.account.totp.off')}
            </div>
            <input
                type="password"
                autoComplete="current-password"
                aria-label={t('settings.account.totp.passwordLabel')}
                placeholder={t('settings.account.totp.password')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
                className={inputClassName}
            />
            <MessageLine message={message} />
            <div className="flex flex-wrap gap-2">
                {enabled ? (
                    <>
                        <Button
                            type="button"
                            variant="secondary"
                            disabled={busy || !password}
                            onClick={() => void run(async () => {
                                const result = await api.regenerateRecoveryCodes(password)
                                setPassword('')
                                setRecoveryCodes(result.recoveryCodes)
                            }, t('settings.account.totp.failed'))}
                        >
                            {t('settings.account.totp.newRecoveryCodes')}
                        </Button>
                        <Button
                            type="button"
                            variant="secondary"
                            disabled={busy || !password}
                            onClick={() => void run(async () => {
                                await api.disableTotp(password)
                                setPassword('')
                                setMessage({ kind: 'ok', text: t('settings.account.totp.disabled') })
                                await refresh()
                            }, t('settings.account.totp.failed'))}
                        >
                            {t('settings.account.totp.disable')}
                        </Button>
                    </>
                ) : (
                    <Button
                        type="button"
                        disabled={busy || !password}
                        onClick={() => void run(async () => {
                            const result = await api.startTotpSetup(password)
                            setPassword('')
                            setSetup(result)
                        }, t('settings.account.totp.failed'))}
                    >
                        {t('settings.account.totp.setup')}
                    </Button>
                )}
            </div>
        </div>
    )
}

function PasskeySection({
    passkeys,
    availability,
    refresh
}: {
    passkeys: Array<{ id: string; name: string | null; rpId: string; createdAt: number; lastUsedAt: number | null }>
    availability: { available: true; rpId: string } | { available: false; reason: string }
    refresh: () => Promise<void>
}) {
    const { t } = useTranslation()
    const { api } = useAppContext()
    const [password, setPassword] = useState('')
    const [name, setName] = useState('')
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<Message>(null)
    const supported = passkeysSupported()

    const add = async () => {
        setMessage(null)
        setBusy(true)
        try {
            const created = await registerPasskey(api, password, name.trim())
            if (created) {
                setPassword('')
                setName('')
                setMessage({ kind: 'ok', text: t('settings.account.passkeys.added') })
                await refresh()
            }
        } catch (error) {
            const text = error instanceof ApiError && error.code === 'invalid_current_password'
                ? t('settings.account.password.wrongCurrent')
                : apiErrorMessage(error, t('settings.account.passkeys.failed'))
            setMessage({ kind: 'error', text })
        } finally {
            setBusy(false)
        }
    }

    const remove = async (id: string) => {
        setMessage(null)
        setBusy(true)
        try {
            await api.deletePasskey(id)
            await refresh()
        } catch (error) {
            setMessage({ kind: 'error', text: apiErrorMessage(error, t('settings.account.passkeys.failed')) })
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="space-y-3">
            <div className="text-xs text-[var(--app-hint)]">{t('settings.account.passkeys.description')}</div>
            {passkeys.length > 0 ? (
                <ul className="space-y-2">
                    {passkeys.map((passkey) => (
                        <li key={passkey.id} className="flex items-center justify-between gap-3 rounded-lg border border-[var(--app-border)] px-3 py-2">
                            <div className="min-w-0 text-sm">
                                <div className="truncate text-[var(--app-fg)]">{passkey.name ?? t('settings.account.passkeys.unnamed')}</div>
                                <div className="text-xs text-[var(--app-hint)]">
                                    {passkey.rpId}
                                    {' · '}
                                    {passkey.lastUsedAt
                                        ? t('settings.account.sessions.lastUsed', { time: formatTime(passkey.lastUsedAt) })
                                        : t('settings.account.passkeys.neverUsed')}
                                </div>
                            </div>
                            <Button type="button" variant="secondary" disabled={busy} onClick={() => void remove(passkey.id)}>
                                {t('settings.account.passkeys.remove')}
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
            {!availability.available ? (
                <div className="text-xs text-[var(--app-hint)]">{availability.reason}</div>
            ) : !supported ? (
                <div className="text-xs text-[var(--app-hint)]">{t('settings.account.passkeys.unsupported')}</div>
            ) : (
                <form
                    className="space-y-2"
                    onSubmit={(event) => {
                        event.preventDefault()
                        void add()
                    }}
                >
                    <input
                        type="text"
                        aria-label={t('settings.account.passkeys.name')}
                        placeholder={t('settings.account.passkeys.name')}
                        value={name}
                        maxLength={64}
                        onChange={(e) => setName(e.target.value)}
                        disabled={busy}
                        className={inputClassName}
                    />
                    <input
                        type="password"
                        autoComplete="current-password"
                        aria-label={t('settings.account.passkeys.passwordLabel')}
                        placeholder={t('settings.account.passkeys.password')}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={busy}
                        className={inputClassName}
                    />
                    <Button type="submit" disabled={busy || !password}>{t('settings.account.passkeys.add', { domain: availability.rpId })}</Button>
                </form>
            )}
            <MessageLine message={message} />
        </div>
    )
}

/** Two-factor sign-in (TOTP) and passkeys of the admin account. */
export function SecondFactorSettings() {
    const { t } = useTranslation()
    const { api } = useAppContext()
    const queryClient = useQueryClient()
    const query = useQuery({ queryKey: queryKeys.authFactors, queryFn: () => api.getAuthFactors() })
    const refresh = async () => {
        await queryClient.invalidateQueries({ queryKey: queryKeys.authFactors })
    }

    if (query.isError) {
        return <div role="alert" className="text-sm text-red-500">{apiErrorMessage(query.error, t('settings.account.totp.loadFailed'))}</div>
    }
    if (!query.data) {
        return <div className="text-xs text-[var(--app-hint)]">…</div>
    }
    return (
        <div className="space-y-5">
            <div className="space-y-2" aria-label={t('settings.account.totp.title')}>
                <div className="text-sm font-medium text-[var(--app-fg)]">{t('settings.account.totp.title')}</div>
                <TotpSection enabled={query.data.totp.enabled} recoveryCodesLeft={query.data.totp.recoveryCodesLeft} refresh={refresh} />
            </div>
            <div className="space-y-2 border-t border-[var(--app-divider)] pt-4" aria-label={t('settings.account.passkeys.title')}>
                <div className="text-sm font-medium text-[var(--app-fg)]">{t('settings.account.passkeys.title')}</div>
                <PasskeySection passkeys={query.data.passkeys} availability={query.data.passkeyAvailability} refresh={refresh} />
            </div>
        </div>
    )
}
