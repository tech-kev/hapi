import { useCallback, useEffect, useState } from 'react'
import { ApiClient, ApiError } from '@/api/client'
import { AUTH_PROXY_REDIRECT_MESSAGE, openAuthProxySignIn } from '@/api/authProxy'
import { LanguageSwitcher } from '@/components/LanguageSwitcher'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { useTranslation } from '@/lib/use-translation'
import { passkeysSupported, signInWithPasskey } from '@/lib/passkey'
import type { ServerUrlResult } from '@/hooks/useServerUrl'

type LoginPromptProps = {
    mode?: 'login' | 'reconnect'
    onReconnect?: () => void
    onChooseHub?: () => void
    /** Receives the refresh token from a successful sign-in. */
    onLogin?: (refreshToken: string) => void
    baseUrl: string
    serverUrl: string | null
    setServerUrl: (input: string) => ServerUrlResult
    clearServerUrl: () => void
    requireServerUrl?: boolean
    error?: string | null
}

export function LoginPrompt(props: LoginPromptProps) {
    const { t } = useTranslation()
    const isReconnecting = props.mode === 'reconnect'
    const [username, setUsername] = useState('')
    const [password, setPassword] = useState('')
    const [setupRequired, setSetupRequired] = useState(false)
    /** The hub has passkeys and this browser can use them. */
    const [passkeyLogin, setPasskeyLogin] = useState(false)
    /** Password was right; the hub wants the second factor. */
    const [needsTotp, setNeedsTotp] = useState(false)
    const [totpCode, setTotpCode] = useState('')
    const [isLoading, setIsLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [isServerDialogOpen, setIsServerDialogOpen] = useState(false)
    const [serverInput, setServerInput] = useState(props.serverUrl ?? '')
    const [serverError, setServerError] = useState<string | null>(null)

    // Tell the operator up front when the hub has no admin account yet.
    useEffect(() => {
        if (isReconnecting) return
        let cancelled = false
        new ApiClient('', { baseUrl: props.baseUrl }).getAuthStatus()
            .then((status) => {
                if (cancelled) return
                setSetupRequired(status.setupRequired)
                setPasskeyLogin(Boolean(status.passkeys) && passkeysSupported())
            })
            .catch(() => { /* the login attempt reports reachability */ })
        return () => { cancelled = true }
    }, [isReconnecting, props.baseUrl])

    const handleSubmit = useCallback(async (e: React.FormEvent) => {
        e.preventDefault()

        const trimmedUsername = username.trim()
        if (!trimmedUsername || !password) {
            setError(t('login.error.enterCredentials'))
            return
        }

        if (props.requireServerUrl && !props.serverUrl) {
            setServerError(t('login.server.required'))
            setIsServerDialogOpen(true)
            return
        }

        const code = totpCode.trim()
        if (needsTotp && !code) {
            setError(t('login.totp.enterCode'))
            return
        }

        setIsLoading(true)
        setError(null)

        try {
            const client = new ApiClient('', { baseUrl: props.baseUrl })
            const auth = await client.login(trimmedUsername, password, needsTotp ? { totpCode: code } : undefined)
            if (!props.onLogin || !auth.refreshToken) {
                setError(t('login.error.loginUnavailable'))
                return
            }
            setPassword('')
            setTotpCode('')
            props.onLogin(auth.refreshToken)
        } catch (e) {
            if (e instanceof ApiError && e.code === 'setup_required') {
                setSetupRequired(true)
                setError(null)
            } else if (e instanceof ApiError && e.code === 'totp_required') {
                setNeedsTotp(true)
                setError(null)
            } else if (e instanceof ApiError && e.code === 'invalid_totp') {
                setTotpCode('')
                setError(t('login.totp.invalid'))
            } else {
                setError(e instanceof Error ? e.message : t('login.error.authFailed'))
            }
        } finally {
            setIsLoading(false)
        }
    }, [username, password, totpCode, needsTotp, props, t])

    const handlePasskey = useCallback(async () => {
        if (!props.onLogin) return
        setIsLoading(true)
        setError(null)
        try {
            const auth = await signInWithPasskey(new ApiClient('', { baseUrl: props.baseUrl }))
            if (!auth) return
            if (!auth.refreshToken) {
                setError(t('login.error.loginUnavailable'))
                return
            }
            props.onLogin(auth.refreshToken)
        } catch (e) {
            setError(e instanceof Error ? e.message : t('login.passkey.failed'))
        } finally {
            setIsLoading(false)
        }
    }, [props, t])

    const leaveTotpStep = useCallback(() => {
        setNeedsTotp(false)
        setTotpCode('')
        setPassword('')
        setError(null)
    }, [])

    useEffect(() => {
        if (!isServerDialogOpen) {
            return
        }
        setServerInput(props.serverUrl ?? '')
    }, [isServerDialogOpen, props.serverUrl])

    const handleSaveServer = useCallback((e: React.FormEvent) => {
        e.preventDefault()
        const result = props.setServerUrl(serverInput)
        if (!result.ok) {
            setServerError(result.error)
            return
        }
        setServerError(null)
        setServerInput(result.value)
        setIsServerDialogOpen(false)
    }, [props, serverInput])

    const handleClearServer = useCallback(() => {
        props.clearServerUrl()
        setServerInput('')
        setServerError(null)
        setIsServerDialogOpen(false)
    }, [props])

    const handleServerDialogOpenChange = useCallback((open: boolean) => {
        setIsServerDialogOpen(open)
        if (!open) {
            setServerError(null)
        }
    }, [])

    const displayError = error || props.error
    // Opening the hub lets the browser follow the redirect that the cached app shell hides.
    const redirected = displayError === AUTH_PROXY_REDIRECT_MESSAGE
    const hubOrigin = new URL(props.baseUrl || window.location.origin, window.location.href).origin
    const serverSummary = props.serverUrl ?? `${props.baseUrl} ${t('login.server.default')}`
    const title = isReconnecting ? 'Reconnecting to hub' : t('login.title')
    const subtitle = isReconnecting ? 'Your saved sign-in will be retried automatically.' : t('login.subtitle')
    const submitLabel = t('login.submit')

    return (
        <div className="relative h-full flex items-center justify-center p-4">
            {/* Language switcher */}
            <div className="absolute top-4 right-4">
                <LanguageSwitcher />
            </div>

            <div className="w-full max-w-sm space-y-6">
                {/* Header */}
                <div className="text-center space-y-2">
                    <div className="text-2xl font-semibold">{title}</div>
                    <div className="text-sm text-[var(--app-hint)]">
                        {subtitle}
                    </div>
                </div>

                {/* Form */}
                {isReconnecting ? (
                    <div className="space-y-4">
                        <p role="status" className="text-sm text-[var(--app-hint)] text-center">{props.error}</p>
                        <Button type="button" className="w-full" onClick={props.onReconnect}>Retry now</Button>
                        {props.onChooseHub ? <Button type="button" variant="secondary" className="w-full" onClick={props.onChooseHub}>Sign out and choose hub</Button> : null}
                    </div>
                ) : <form onSubmit={handleSubmit} className="space-y-4">
                    {setupRequired ? (
                        <div role="note" className="rounded-lg border border-[var(--app-border)] bg-[var(--app-subtle-bg)] px-3 py-2.5 text-sm">
                            {t('login.setupRequired')}
                        </div>
                    ) : null}
                    {needsTotp ? (
                    <div className="space-y-3">
                        <div className="text-sm text-[var(--app-hint)] text-center">{t('login.totp.prompt')}</div>
                        <input
                            type="text"
                            name="totp"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            autoFocus
                            value={totpCode}
                            onChange={(e) => setTotpCode(e.target.value)}
                            placeholder={t('login.totp.placeholder')}
                            aria-label={t('login.totp.label')}
                            spellCheck={false}
                            disabled={isLoading}
                            className="w-full px-3 py-2.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-fg)] text-center tracking-widest placeholder:text-[var(--app-hint)] placeholder:tracking-normal focus:outline-none focus:ring-2 focus:ring-[var(--app-button)] focus:border-transparent disabled:opacity-50"
                        />
                        <div className="text-xs text-[var(--app-hint)] text-center">{t('login.totp.recoveryHint')}</div>
                    </div>
                    ) : (
                    <div className="space-y-3">
                        <input
                            type="text"
                            name="username"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder={t('login.username')}
                            aria-label={t('login.username')}
                            autoComplete="username"
                            autoCapitalize="none"
                            spellCheck={false}
                            disabled={isLoading}
                            className="w-full px-3 py-2.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-fg)] placeholder:text-[var(--app-hint)] focus:outline-none focus:ring-2 focus:ring-[var(--app-button)] focus:border-transparent disabled:opacity-50"
                        />
                        <input
                            type="password"
                            name="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder={t('login.password')}
                            aria-label={t('login.password')}
                            autoComplete="current-password"
                            disabled={isLoading}
                            className="w-full px-3 py-2.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-fg)] placeholder:text-[var(--app-hint)] focus:outline-none focus:ring-2 focus:ring-[var(--app-button)] focus:border-transparent disabled:opacity-50"
                        />
                    </div>
                    )}

                    {displayError && (
                        <div className="text-sm text-red-500 text-center">
                            {redirected ? t('login.error.redirected') : displayError}
                        </div>
                    )}

                    {redirected && (
                        <Button
                            type="button"
                            variant="secondary"
                            className="w-full"
                            onClick={() => openAuthProxySignIn(hubOrigin)}
                        >
                            {t('login.redirect.open', { host: new URL(hubOrigin).host })}
                        </Button>
                    )}

                    <button
                        type="submit"
                        disabled={isLoading || !username.trim() || !password || (needsTotp && !totpCode.trim())}
                        aria-busy={isLoading}
                        className="w-full py-2.5 rounded-lg bg-[var(--app-button)] text-[var(--app-button-text)] font-medium disabled:opacity-50 hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-2"
                    >
                        {isLoading ? (
                            <>
                                <Spinner size="sm" label={null} className="text-[var(--app-button-text)]" />
                                {t('login.submitting')}
                            </>
                        ) : (
                            submitLabel
                        )}
                    </button>

                    {needsTotp ? (
                        <Button type="button" variant="secondary" className="w-full" onClick={leaveTotpStep} disabled={isLoading}>
                            {t('login.totp.back')}
                        </Button>
                    ) : null}

                    {passkeyLogin && !needsTotp ? (
                        <Button type="button" variant="secondary" className="w-full" onClick={() => void handlePasskey()} disabled={isLoading}>
                            {t('login.passkey.submit')}
                        </Button>
                    ) : null}

                </form>}

                {/* Help links */}
                {(
                    <div className="flex items-center justify-end text-xs text-[var(--app-hint)]">
                        {!isReconnecting && <Dialog open={isServerDialogOpen} onOpenChange={handleServerDialogOpenChange}>
                            <DialogTrigger asChild>
                                <button type="button" className="underline hover:text-[var(--app-fg)]">
                                    Hub {props.serverUrl ? `${t('login.server.custom')}` : `${t('login.server.default')}`}
                                </button>
                            </DialogTrigger>
                            <DialogContent className="max-w-md">
                                <DialogHeader>
                                    <DialogTitle>{t('login.server.title')}</DialogTitle>
                                    <DialogDescription>
                                        {t('login.server.description')}
                                    </DialogDescription>
                                </DialogHeader>
                                <form onSubmit={handleSaveServer} className="space-y-4">
                                    <div className="text-xs text-[var(--app-hint)]">
                                        {t('login.server.current')} {serverSummary}
                                    </div>
                                    <div className="space-y-2">
                                        <label className="text-xs font-medium">{t('login.server.origin')}</label>
                                        <input
                                            type="url"
                                            value={serverInput}
                                            onChange={(e) => {
                                                setServerInput(e.target.value)
                                                setServerError(null)
                                            }}
                                            placeholder={t('login.server.placeholder')}
                                            className="w-full px-3 py-2.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-fg)] placeholder:text-[var(--app-hint)] focus:outline-none focus:ring-2 focus:ring-[var(--app-button)] focus:border-transparent"
                                        />
                                        <div className="text-[11px] text-[var(--app-hint)]">
                                            {t('login.server.hint')}
                                        </div>
                                    </div>

                                    {serverError && (
                                        <div className="text-sm text-red-500">
                                            {serverError}
                                        </div>
                                    )}

                                    <div className="flex items-center justify-end gap-2">
                                        {props.serverUrl && (
                                            <Button type="button" variant="outline" onClick={handleClearServer}>
                                                {t('login.server.useSameOrigin')}
                                            </Button>
                                        )}
                                        <Button type="submit">
                                            {t('login.server.save')}
                                        </Button>
                                    </div>
                                </form>
                            </DialogContent>
                        </Dialog>}
                    </div>
                )}
            </div>

            {/* Footer */}
            <div className="absolute bottom-4 left-0 right-0 text-center text-xs text-[var(--app-hint)] space-y-1">
                <div>{t('login.footer')} <span className="text-red-500">♥</span> {t('login.footer.for')}</div>
                <div>{t('login.footer.copyright')} {new Date().getFullYear()} HAPI</div>
            </div>
        </div>
    )
}
