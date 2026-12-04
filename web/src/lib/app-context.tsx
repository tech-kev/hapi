import { createContext, useContext, type ReactNode } from 'react'
import type { ApiClient } from '@/api/client'

type AppContextValue = {
    api: ApiClient
    token: string
    baseUrl: string
    titleSuggestionAvailable?: boolean
    /** Revoke this browser's refresh token and return to the login screen. */
    signOut?: () => Promise<void>
    /** Store the refresh token issued after a password change. */
    replaceRefreshToken?: (refreshToken: string) => void
}

const AppContext = createContext<AppContextValue | null>(null)

export function AppContextProvider(props: {
    value: AppContextValue
    children: ReactNode
}) {
    return (
        <AppContext.Provider value={props.value}>
            {props.children}
        </AppContext.Provider>
    )
}

export function useHubClock() {
    return useContext(AppContext)?.api.hubClock
}

export function useAppContext(): AppContextValue {
    const context = useContext(AppContext)
    if (!context) {
        throw new Error('AppContext is not available')
    }
    return context
}
