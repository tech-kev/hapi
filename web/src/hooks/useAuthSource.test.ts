import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useAuthSource } from './useAuthSource'

const BASE = 'https://hub.example.com'
const TOKEN_KEY = `hapi_access_token::${BASE}`

describe('useAuthSource', () => {
    beforeEach(() => localStorage.clear())
    afterEach(() => localStorage.clear())

    it('stores, restores and clears an access token', () => {
        const { result } = renderHook(() => useAuthSource(BASE))
        expect(result.current.authSource).toBeNull()
        act(() => result.current.setAccessToken('fresh-token'))
        expect(result.current.authSource).toEqual({ type: 'accessToken', token: 'fresh-token' })
        expect(localStorage.getItem(TOKEN_KEY)).toBe('fresh-token')

        act(() => result.current.clearAuth())
        expect(result.current.authSource).toBeNull()
        expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
    })

    it('reads token from URL fragment and prefers fragment over query parameter', () => {
        const originalUrl = window.location.href
        window.history.replaceState(null, '', '/?token=from-query#hub=https%3A%2F%2Fhub.example.com&token=from-fragment')
        const { result, unmount } = renderHook(() => useAuthSource(BASE))
        try {
            expect(result.current.authSource).toEqual({ type: 'accessToken', token: 'from-fragment' })
            expect(localStorage.getItem(TOKEN_KEY)).toBe('from-fragment')
        } finally {
            unmount()
            window.history.replaceState(null, '', originalUrl)
        }
    })

    it('falls back to query token when fragment carries an unrelated anchor', () => {
        const originalUrl = window.location.href
        window.history.replaceState(null, '', '/?token=from-query#section')
        const { result, unmount } = renderHook(() => useAuthSource(BASE))
        try {
            expect(result.current.authSource).toEqual({ type: 'accessToken', token: 'from-query' })
        } finally {
            unmount()
            window.history.replaceState(null, '', originalUrl)
        }
    })

    it('ignores the old URL token after sign-out when switching hubs', () => {
        const originalUrl = window.location.href
        window.history.replaceState(null, '', '?token=fixture-original')
        const { result, rerender, unmount } = renderHook(({ hub }) => useAuthSource(hub), { initialProps: { hub: BASE } })
        try {
            expect(result.current.authSource).toEqual({ type: 'accessToken', token: 'fixture-original' })
            act(() => result.current.clearAuth())
            const other = 'https://other.example.com'
            rerender({ hub: other })
            expect(result.current.authSource).toBeNull()
            expect(localStorage.getItem(`hapi_access_token::${other}`)).toBeNull()
        } finally {
            unmount()
            window.history.replaceState(null, '', originalUrl)
        }
    })
})
