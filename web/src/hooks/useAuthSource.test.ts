import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useAuthSource } from './useAuthSource'

const BASE = 'https://hub.example.com'
const TOKEN_KEY = `hapi_refresh_token::${BASE}`

describe('useAuthSource', () => {
    beforeEach(() => localStorage.clear())
    afterEach(() => localStorage.clear())

    it('stores, restores and clears a refresh token', () => {
        const { result } = renderHook(() => useAuthSource(BASE))
        expect(result.current.authSource).toBeNull()
        act(() => result.current.setRefreshToken('fresh-token'))
        expect(result.current.authSource).toEqual({ type: 'refreshToken', token: 'fresh-token' })
        expect(localStorage.getItem(TOKEN_KEY)).toBe('fresh-token')

        const restored = renderHook(() => useAuthSource(BASE))
        expect(restored.result.current.authSource).toEqual({ type: 'refreshToken', token: 'fresh-token' })

        act(() => result.current.clearAuth())
        expect(result.current.authSource).toBeNull()
        expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
    })

    it('ignores ?token= links and drops a stored legacy access token', () => {
        const originalUrl = window.location.href
        localStorage.setItem(`hapi_access_token::${BASE}`, 'cli-api-token')
        window.history.replaceState(null, '', '/?token=from-query#token=from-fragment')
        const { result, unmount } = renderHook(() => useAuthSource(BASE))
        try {
            expect(result.current.authSource).toBeNull()
            expect(localStorage.getItem(`hapi_access_token::${BASE}`)).toBeNull()
            expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
        } finally {
            unmount()
            window.history.replaceState(null, '', originalUrl)
        }
    })
})
