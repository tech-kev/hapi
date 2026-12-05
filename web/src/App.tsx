import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Outlet, useLocation, useMatchRoute, useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { initializeChatSurfaceColors } from '@/hooks/useChatSurfaceColors'
import { initializeTheme } from '@/hooks/useTheme'
import { initializeThemeColors } from '@/hooks/useThemeColors'
import { ApiClient } from '@/api/client'
import { useAuth } from '@/hooks/useAuth'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { authConnectionMessage } from '@/lib/authConnection'
import { useAuthSource } from '@/hooks/useAuthSource'
import { useServerUrl } from '@/hooks/useServerUrl'
import { useSSE } from '@/hooks/useSSE'
import { useDelayedFlag } from '@/hooks/useDelayedFlag'
import { useSessions } from '@/hooks/queries/useSessions'
import { useReconnectingState } from '@/hooks/useReconnectingState'
import { useSyncingState } from '@/hooks/useSyncingState'
import { pushNotificationsDisabled, usePushNotifications } from '@/hooks/usePushNotifications'
import { useViewportHeight } from '@/hooks/useViewportHeight'
import { useVisibilityReporter } from '@/hooks/useVisibilityReporter'
import { getAppSseResyncQueryKeys } from '@/lib/sseResync'
import { AppContextProvider } from '@/lib/app-context'
import { clearMessageWindow, recoverWindowAfterGapResume, rewindMessageWindow, syncTailMessages } from '@/lib/message-window-store'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useTranslation } from '@/lib/use-translation'
import { translateInputRequestTitle } from '@/lib/input-request-toast'
import { requireHubUrlForLogin } from '@/lib/runtime-config'
import { getAppGlobalSseSubscription, getAppSessionSseSubscription } from '@/lib/appSseSubscriptions'
import { canUseAppBadging, useAppBadge } from '@/hooks/useAppBadge'
import { useSettingsSync } from '@/hooks/useSettingsSync'
import { useAppBadgePreference } from '@/hooks/useAppBadgePreference'
import { reconcileQueuedStateAfterConnect } from '@/lib/queued-state-reconciliation'
import { LoginPrompt } from '@/components/LoginPrompt'
import { InstallPrompt } from '@/components/InstallPrompt'
import { OfflineBanner } from '@/components/OfflineBanner'
import { PwaUpdateBanner, PwaUpdateBannerWithStatusOffset } from '@/components/PwaUpdateBanner'
import { SyncingBanner } from '@/components/SyncingBanner'
import { ReconnectingBanner } from '@/components/ReconnectingBanner'
import { RunnerVersionSkewBanner } from '@/components/RunnerVersionSkewBanner'
import { LoadingState } from '@/components/LoadingState'
import { ToastContainer } from '@/components/ToastContainer'
import { PwaUpdateProvider, usePwaUpdateContext } from '@/lib/pwa-update-context'
import { fetchThroughAuthProxy } from '@/api/authProxy'
import {
    fetchPublicHubHealth,
    getSafeLocalStorage,
    recordHubWebBuildId,
    shouldCheckSwUpdateForHubHealth,
    type HubHealthProbe,
} from '@/lib/swStaticCache'
import { ToastProvider, useAddToast } from '@/lib/toast-context'
import { getNotificationClickHref, NOTIFICATION_CLICK_ACK_TYPE } from '@/lib/notificationClick'
import type { SyncEvent } from '@/types/api'

type ToastEvent = Extract<SyncEvent, { type: 'toast' }>

const REQUIRE_SERVER_URL = requireHubUrlForLogin()
/** Matches the native apps: transient connection states show after 2s. */
const CONNECTION_STATUS_DELAY_MS = 2_000

function withPwaBanner(content: ReactNode) {
    return (
        <>
            <PwaUpdateBanner />
            {content}
        </>
    )
}

export function App() {
    return (
        <ToastProvider>
            <PwaUpdateProvider>
                <AppInner />
            </PwaUpdateProvider>
        </ToastProvider>
    )
}

function AppInner() {
    const { t } = useTranslation()
    const { serverUrl, baseUrl, setServerUrl, clearServerUrl } = useServerUrl()
    const { authSource, isLoading: isAuthSourceLoading, setRefreshToken, clearAuth } = useAuthSource(baseUrl)
    const { token, api, isLoading: isAuthLoading, error: authError, connectionError, retryConnection, cancelRecovery, handleSseClosed } = useAuth(authSource, baseUrl)
    const isOnline = useOnlineStatus()
    const connectionMessage = connectionError ? authConnectionMessage(connectionError, isOnline) : null
    const [titleSuggestionAvailable, setTitleSuggestionAvailable] = useState(false)
    const goBack = useAppGoBack()
    const pathname = useLocation({ select: (location) => location.pathname })
    const matchRoute = useMatchRoute()
    const router = useRouter()
    const addToast = useAddToast()
    const { checkForUpdates } = usePwaUpdateContext()
    const healthRequestSeqRef = useRef(0)

    // /health drives the title-suggestion capability and, via version and
    // webBuildId, an immediate service-worker re-check after a hub update
    // (SOF-62). Runs on start (also before login) and after SSE reconnects.
    const refreshHubHealth = useCallback((options?: { resetOnError?: boolean }) => {
        const requestSeq = ++healthRequestSeqRef.current
        if (!api || options?.resetOnError) {
            setTitleSuggestionAvailable(false)
        }

        const healthPromise: Promise<HubHealthProbe | null> = api
            ? api.getHealth()
            : fetchPublicHubHealth({ baseUrl, windowOrigin: window.location.origin, fetchImpl: fetchThroughAuthProxy })

        void healthPromise
            .then((health) => {
                if (!health || healthRequestSeqRef.current !== requestSeq) {
                    return
                }
                if (api) {
                    setTitleSuggestionAvailable(health.capabilities?.titleSuggestion === true)
                }
                const storage = getSafeLocalStorage()
                if (shouldCheckSwUpdateForHubHealth({
                    baseUrl,
                    windowOrigin: window.location.origin,
                    appVersion: __APP_VERSION__,
                    health,
                    storage,
                })) {
                    void checkForUpdates().then((checked) => {
                        if (checked) {
                            recordHubWebBuildId(storage, health.webBuildId)
                        }
                    })
                }
            })
            .catch(() => {
                if (options?.resetOnError && healthRequestSeqRef.current === requestSeq) {
                    setTitleSuggestionAvailable(false)
                }
            })
    }, [api, baseUrl, checkForUpdates])

    useEffect(() => {
        refreshHubHealth({ resetOnError: true })
        return () => {
            healthRequestSeqRef.current += 1
        }
    }, [refreshHubHealth])

    useEffect(() => {
        initializeTheme()
        initializeThemeColors()
        initializeChatSurfaceColors()
    }, [])

    useEffect(() => {
        if (!('serviceWorker' in navigator)) {
            return
        }

        const handleServiceWorkerMessage = (event: MessageEvent<unknown>) => {
            const href = getNotificationClickHref(event.data, window.location.origin)
            if (!href) return
            const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`
            if (currentHref !== href) {
                router.history.push(href)
            }
            event.ports[0]?.postMessage({ type: NOTIFICATION_CLICK_ACK_TYPE })
        }

        navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage)
        return () => {
            navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage)
        }
    }, [router])

    // Track visual viewport height for mobile keyboard avoidance (see useViewportHeight.ts)
    useViewportHeight()

    useEffect(() => {
        const preventDefault = (event: Event) => {
            event.preventDefault()
        }

        const onWheel = (event: WheelEvent) => {
            if (event.ctrlKey) {
                event.preventDefault()
            }
        }

        const onKeyDown = (event: KeyboardEvent) => {
            const modifier = event.ctrlKey || event.metaKey
            if (!modifier) return
            if (event.key === '+' || event.key === '-' || event.key === '=' || event.key === '0') {
                event.preventDefault()
            }
        }

        document.addEventListener('gesturestart', preventDefault as EventListener, { passive: false })
        document.addEventListener('gesturechange', preventDefault as EventListener, { passive: false })
        document.addEventListener('gestureend', preventDefault as EventListener, { passive: false })

        window.addEventListener('wheel', onWheel, { passive: false })
        window.addEventListener('keydown', onKeyDown)

        return () => {
            document.removeEventListener('gesturestart', preventDefault as EventListener)
            document.removeEventListener('gesturechange', preventDefault as EventListener)
            document.removeEventListener('gestureend', preventDefault as EventListener)

            window.removeEventListener('wheel', onWheel)
            window.removeEventListener('keydown', onKeyDown)
        }
    }, [])

    const queryClient = useQueryClient()
    // The files routes can render beside a still-mounted chat (wide viewports),
    // so keep the session's message stream selected there too.
    const sessionMatch = matchRoute({ to: '/sessions/$sessionId' })
        || matchRoute({ to: '/sessions/$sessionId/files' })
        || matchRoute({ to: '/sessions/$sessionId/file' })
    const selectedSessionId = sessionMatch && sessionMatch.sessionId !== 'new' ? sessionMatch.sessionId : null
    const { isSyncing, startSync, endSync } = useSyncingState()
    const {
        isReconnecting: sseDisconnected,
        reason: sseDisconnectReason,
        reportConnect: reportSseConnect,
        reportDisconnect: reportSseDisconnect
    } = useReconnectingState()
    const syncTokenRef = useRef(0)
    const isFirstConnectRef = useRef(true)
    const baseUrlRef = useRef(baseUrl)
    const pushPromptedRef = useRef(false)
    const { appBadgeEnabled: appBadgePreferenceEnabled } = useAppBadgePreference()
    const appBadgeEnabled = Boolean(api && token && appBadgePreferenceEnabled && canUseAppBadging())
    const {
        sessions: appBadgeSessions,
        isLoading: appBadgeSessionsLoading,
        error: appBadgeSessionsError,
    } = useSessions(api, { enabled: appBadgeEnabled })
    useAppBadge({
        enabled: appBadgeEnabled,
        scope: baseUrl,
        sessions: appBadgeSessions,
        isLoading: appBadgeSessionsLoading,
        hasError: Boolean(appBadgeSessionsError),
    })
    const { isSupported: isPushSupported, permission: pushPermission, subscribe } = usePushNotifications(api)
    useSettingsSync(api)

    useEffect(() => {
        if (baseUrlRef.current === baseUrl) {
            return
        }
        baseUrlRef.current = baseUrl
        isFirstConnectRef.current = true
        syncTokenRef.current = 0
        queryClient.clear()
    }, [baseUrl, queryClient])

    const clearSignInUrl = useCallback(() => {
        const cleanParams = (value: string, prefix: '?' | '#') => {
            const params = new URLSearchParams(value.slice(1))
            let changed = false
            for (const key of [...params.keys()]) {
                if (['token', 'server', 'hub'].includes(key)) {
                    params.delete(key); changed = true
                }
            }
            const cleaned = params.toString()
            return changed ? cleaned ? prefix + cleaned : '' : value
        }
        const { pathname, search, hash, state } = router.history.location
        const browserUrl = new URL(window.location.href)
        const nextHref = pathname + cleanParams(search, '?') + cleanParams(hash, '#')
        const browserHref = browserUrl.pathname + cleanParams(browserUrl.search, '?') + cleanParams(browserUrl.hash, '#')
        if (nextHref !== pathname + search + hash) router.history.replace(nextHref, state)
        if (browserHref !== browserUrl.pathname + browserUrl.search + browserUrl.hash) window.history.replaceState(window.history.state, '', browserHref)
    }, [router])
    // Clean up direct access links after success or an explicit abandoned recovery.
    useEffect(() => { if (token && api) clearSignInUrl() }, [token, api, clearSignInUrl])
    const signOut = useCallback(async () => {
        const refreshToken = authSource?.token
        if (refreshToken) {
            try {
                await new ApiClient('', { baseUrl }).logout(refreshToken)
            } catch {
                // Sign out locally even when the hub cannot be reached.
            }
        }
        clearAuth()
    }, [authSource, baseUrl, clearAuth])
    const abandonRecovery = useCallback(() => {
        cancelRecovery()
        clearAuth()
        clearSignInUrl()
    }, [cancelRecovery, clearSignInUrl, clearAuth])

    useEffect(() => {
        if (!api || !token) {
            pushPromptedRef.current = false
            return
        }
        if (!isPushSupported) {
            return
        }
        if (pushPromptedRef.current) {
            return
        }
        pushPromptedRef.current = true

        const run = async () => {
            if (pushPermission === 'granted' && !pushNotificationsDisabled()) {
                await subscribe()
            }
        }

        void run()
    }, [api, isPushSupported, pushPermission, subscribe, token])

    const handleSseConnect = useCallback((info: { resumed: boolean }) => {
        // Clear disconnected state on successful connection
        reportSseConnect()

        const isFirstConnect = isFirstConnectRef.current
        const invalidationKeys = getAppSseResyncQueryKeys(info, isFirstConnect)
        if (!isFirstConnect) {
            // A reconnect may follow a hub restart with a new build.
            refreshHubHealth()
        }

        // The hub replayed every event missed during the gap, so the caches
        // are already consistent - the full refetch below would only re-download
        // what the replay just delivered. First connects and long gaps arrive
        // with resumed=false and take the resync path.
        if (invalidationKeys.length === 0) {
            return
        }

        // Increment token to track this specific connection
        const token = ++syncTokenRef.current

        // Only force show banner on first connect (page load)
        // Subsequent connects (session switches) use non-forced mode
        // which only shows banner when returning from background
        if (isFirstConnect) {
            isFirstConnectRef.current = false
            startSync({ force: true })
        } else {
            startSync()
        }
        const invalidations = [
            ...invalidationKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey }))
        ]
        const refreshMessages = (selectedSessionId && api)
            ? recoverWindowAfterGapResume(api, selectedSessionId)
            : Promise.resolve()
        Promise.all([...invalidations, refreshMessages])
            .catch((error) => {
                console.error('Failed to invalidate queries on SSE connect:', error)
            })
            .finally(() => {
                // Only end sync if this is still the latest connection
                if (syncTokenRef.current === token) {
                    endSync()
                }
            })
    }, [api, queryClient, refreshHubHealth, selectedSessionId, startSync, endSync, reportSseConnect])

    const handleSseDisconnect = useCallback((reason: string) => {
        // Only show reconnecting banner if we've already connected once
        if (!isFirstConnectRef.current) {
            reportSseDisconnect(reason)
        }
        if (reason === 'closed') {
            handleSseClosed()
        }
    }, [handleSseClosed, reportSseDisconnect])

    const handleSseEvent = useCallback((event: SyncEvent) => {
        if (event.type !== 'messages-invalidated') {
            return
        }
        if (!api || event.sessionId !== selectedSessionId) {
            return
        }
        if (event.reason === 'rewind' && event.truncateFromLocalId) {
            rewindMessageWindow(event.sessionId, event.truncateFromLocalId)
        } else {
            clearMessageWindow(event.sessionId)
        }
        void syncTailMessages(api, event.sessionId)
    }, [api, selectedSessionId])

    const handleSessionSseConnect = useCallback((info: { resumed: boolean }) => {
        if (!api || !selectedSessionId) {
            return
        }
        // A resumed connection replayed messages-consumed/message events for
        // this session, so the queued-state snapshot cannot have drifted.
        if (info.resumed) {
            return
        }
        // First connects and gaps cannot prove continuity: reconcile the window
        // from an authoritative latest page (applied by id, keeping loaded
        // history) so in-place row updates (merged tool-call ticks) the replay
        // cannot deliver are recovered too.
        recoverWindowAfterGapResume(api, selectedSessionId).catch((error) => {
            console.error('Failed to recover the message window after an SSE gap:', error)
        })
        void reconcileQueuedStateAfterConnect(api, selectedSessionId).catch((error) => {
            console.error('Failed to reconcile queued state after SSE connect:', error)
        })
    }, [api, selectedSessionId])

    const translateIncomingToast = useCallback((title: string, body: string): { title: string; body: string } => {
        const normalizedTitle = title.trim()
        const normalizedBody = body.trim()
        const inputTitle = translateInputRequestTitle(normalizedTitle, t)
        if (inputTitle) {
            return { title: inputTitle, body: normalizedBody }
        }

        if (normalizedTitle === 'Ready for input') {
            const waitingMatch = normalizedBody.match(/^(.+)\s+is waiting in\s+(.+)$/i)
            if (waitingMatch) {
                const agent = waitingMatch[1]?.trim() ?? ''
                const sessionName = waitingMatch[2]?.trim() ?? ''
                return {
                    title: t('toast.ready.title'),
                    body: t('toast.ready.body', { agent, session: sessionName })
                }
            }
            return {
                title: t('toast.ready.title'),
                body: normalizedBody
            }
        }

        if (normalizedTitle === 'Permission Request') {
            return {
                title: t('toast.permission.title'),
                body: normalizedBody
            }
        }

        if (normalizedTitle === 'Task completed') {
            return {
                title: t('toast.task.completed'),
                body: normalizedBody
            }
        }

        if (normalizedTitle === 'Task failed') {
            return {
                title: t('toast.task.failed'),
                body: normalizedBody
            }
        }

        return { title, body }
    }, [t])

    const handleToast = useCallback((event: ToastEvent) => {
        const localized = translateIncomingToast(event.data.title, event.data.body)
        addToast({
            title: localized.title,
            body: localized.body,
            sessionId: event.data.sessionId,
            url: event.data.url
        })
    }, [addToast, translateIncomingToast])

    const globalEventSubscription = useMemo(() => getAppGlobalSseSubscription(), [])
    const sessionEventSubscription = useMemo(
        () => getAppSessionSseSubscription(selectedSessionId),
        [selectedSessionId]
    )
    const sseEnabled = Boolean(api && token)

    const { subscriptionId: globalSubscriptionId } = useSSE({
        enabled: sseEnabled,
        token: token ?? '',
        baseUrl,
        subscription: globalEventSubscription,
        scope: 'global',
        hubClock: api?.hubClock,
        onConnect: handleSseConnect,
        onDisconnect: handleSseDisconnect,
        onEvent: () => {},
        onToast: handleToast
    })

    const { subscriptionId: sessionSubscriptionId } = useSSE({
        enabled: sseEnabled && Boolean(sessionEventSubscription),
        token: token ?? '',
        baseUrl,
        subscription: sessionEventSubscription ?? undefined,
        scope: 'full',
        onConnect: handleSessionSseConnect,
        onEvent: handleSseEvent
    })

    const streamConnected = globalSubscriptionId !== null
    const showReconnectingBanner = !streamConnected && !isSyncing && (Boolean(connectionError) || sseDisconnected || !isOnline)
    const showAuthRefreshBanner = streamConnected && !isSyncing && isOnline && Boolean(connectionError)
    // Transient states wait before showing; quick reconnects never flash.
    const revealReconnecting = useDelayedFlag(showReconnectingBanner, CONNECTION_STATUS_DELAY_MS)
    const revealAuthRefresh = useDelayedFlag(showAuthRefreshBanner, CONNECTION_STATUS_DELAY_MS)
    const [connectionBannerHeight, setConnectionBannerHeight] = useState(0)
    const revealSyncing = useDelayedFlag(isSyncing, CONNECTION_STATUS_DELAY_MS)

    useVisibilityReporter({
        api,
        subscriptionId: globalSubscriptionId,
        enabled: sseEnabled
    })

    useVisibilityReporter({
        api,
        subscriptionId: sessionSubscriptionId,
        enabled: sseEnabled && Boolean(sessionEventSubscription)
    })

    // Loading auth source
    if (isAuthSourceLoading) {
        return withPwaBanner(
            <div className="h-full flex items-center justify-center p-4">
                <LoadingState label={t('loading')} className="text-sm" />
            </div>,
        )
    }

    // No auth source (browser environment, not logged in)
    if (!authSource) {
        return withPwaBanner(
            <LoginPrompt
                onLogin={setRefreshToken}
                baseUrl={baseUrl}
                serverUrl={serverUrl}
                setServerUrl={setServerUrl}
                clearServerUrl={clearServerUrl}
                requireServerUrl={REQUIRE_SERVER_URL}
            />,
        )
    }

    if (connectionError && !token) {
        return withPwaBanner(
            <LoginPrompt
                mode="reconnect"
                onReconnect={retryConnection}
                onChooseHub={abandonRecovery}
                error={connectionMessage}
                baseUrl={baseUrl}
                serverUrl={serverUrl}
                setServerUrl={setServerUrl}
                clearServerUrl={clearServerUrl}
                requireServerUrl={REQUIRE_SERVER_URL}
            />,
        )
    }

    // Authenticating (also covers the gap before useAuth effect starts)
    if (isAuthLoading || (authSource && !token && !authError)) {
        return withPwaBanner(
            <div className="h-full flex items-center justify-center p-4">
                <LoadingState label={t('authorizing')} className="text-sm" />
            </div>,
        )
    }

    // Auth error
    if (authError || !token || !api) {
        return withPwaBanner(
            <LoginPrompt
                onLogin={setRefreshToken}
                baseUrl={baseUrl}
                serverUrl={serverUrl}
                setServerUrl={setServerUrl}
                clearServerUrl={clearServerUrl}
                requireServerUrl={REQUIRE_SERVER_URL}
                error={authError ?? t('login.error.authFailed')}
            />,
        )
    }

    return (
        <AppContextProvider value={{ api, token, baseUrl, titleSuggestionAvailable, signOut, replaceRefreshToken: setRefreshToken }}>
            <>
                <SyncingBanner isSyncing={revealSyncing} />
                <ReconnectingBanner
                    isReconnecting={revealReconnecting && !streamConnected}
                    reason={!isOnline ? authConnectionMessage({}, false) : connectionMessage ?? sseDisconnectReason}
                    onHeightChange={setConnectionBannerHeight}
                />
                <ReconnectingBanner
                    isReconnecting={revealAuthRefresh && streamConnected}
                    message="Sign-in refresh failed. Chat updates may be delayed; retrying automatically."
                    onHeightChange={setConnectionBannerHeight}
                    reason={connectionError?.diagnostic ?? (connectionError?.status ? `HTTP ${connectionError.status}` : null)}
                />
                <OfflineBanner
                    isHubConnected={globalSubscriptionId !== null}
                    isReconnecting={showReconnectingBanner}
                />
                <div className="h-full min-h-0 flex flex-col" style={{
                    paddingTop: connectionBannerHeight,
                    '--route-safe-area-top': connectionBannerHeight ? '0px' : undefined
                } as CSSProperties}>
                    <PwaUpdateBannerWithStatusOffset
                        isSyncing={revealSyncing}
                        isReconnecting={revealReconnecting || revealAuthRefresh}
                        inStatusStack={connectionBannerHeight > 0}
                    />
                    <RunnerVersionSkewBanner inStatusStack={connectionBannerHeight > 0} />
                    <div className="flex min-h-0 flex-1 flex-col">
                        <Outlet />
                    </div>
                </div>
                <ToastContainer />
                <InstallPrompt />
            </>
        </AppContextProvider>
    )
}
