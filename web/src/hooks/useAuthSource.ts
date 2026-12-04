import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AuthSource } from './useAuth'

const REFRESH_TOKEN_PREFIX = 'hapi_refresh_token::'
/** Pre-fork browsers stored the hub's CLI access token here; it is no longer accepted. */
const LEGACY_ACCESS_TOKEN_PREFIX = 'hapi_access_token::'

function getRefreshTokenKey(baseUrl: string): string {
    return `${REFRESH_TOKEN_PREFIX}${baseUrl}`
}

function readStorage(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

function writeStorage(key: string, value: string): void {
    try {
        localStorage.setItem(key, value)
    } catch {
        // Ignore storage errors
    }
}

function removeStorage(key: string): void {
    try {
        localStorage.removeItem(key)
    } catch {
        // Ignore storage errors
    }
}

export function useAuthSource(baseUrl: string): {
    authSource: AuthSource | null
    isLoading: boolean
    setRefreshToken: (token: string) => void
    clearAuth: () => void
} {
    const [authSource, setAuthSource] = useState<AuthSource | null>(null)
    const [isLoading, setIsLoading] = useState(true)
    const refreshTokenKey = useMemo(() => getRefreshTokenKey(baseUrl), [baseUrl])

    useEffect(() => {
        setAuthSource(null)
        setIsLoading(true)
        removeStorage(`${LEGACY_ACCESS_TOKEN_PREFIX}${baseUrl}`)
        const stored = readStorage(refreshTokenKey)
        if (stored) {
            setAuthSource({ type: 'refreshToken', token: stored })
        }
        setIsLoading(false)
    }, [baseUrl, refreshTokenKey])

    const setRefreshToken = useCallback((token: string) => {
        writeStorage(refreshTokenKey, token)
        setAuthSource({ type: 'refreshToken', token })
    }, [refreshTokenKey])

    const clearAuth = useCallback(() => {
        setIsLoading(false)
        removeStorage(refreshTokenKey)
        setAuthSource(null)
    }, [refreshTokenKey])

    return {
        authSource,
        isLoading,
        setRefreshToken,
        clearAuth
    }
}
