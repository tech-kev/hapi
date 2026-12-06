import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { ToastProvider, useToast } from './toast-context'

const wrap = ({ children }: { children: ReactNode }) => <ToastProvider>{children}</ToastProvider>
const base = { body: '', sessionId: '', url: '' }

// SOF-60: ein Hinweis, der sich im Lauf ändert (Stopp einer Session), ist ein Toast unter einem Namen.
describe('benannter Toast', () => {
    afterEach(() => {
        vi.useRealTimers()
    })

    it('ersetzt den Toast unter demselben Namen, seine Zeit beginnt neu', () => {
        vi.useFakeTimers()
        const { result } = renderHook(() => useToast(), { wrapper: wrap })
        act(() => { result.current.addToast({ ...base, key: 'stop:1', title: 'Stopping', durationMs: null }) })
        act(() => { result.current.addToast({ ...base, key: 'stop:1', title: 'Stopped', durationMs: 1_000 }) })
        expect(result.current.toasts).toHaveLength(1)
        expect(result.current.toasts[0]).toMatchObject({ title: 'Stopped' })

        act(() => { result.current.addToast({ ...base, title: 'Unrelated', durationMs: 50 }) })
        expect(result.current.toasts.map((toast) => toast.title)).toEqual(['Stopped', 'Unrelated'])
        act(() => { vi.advanceTimersByTime(999) })
        expect(result.current.toasts.map((toast) => toast.title)).toEqual(['Stopped'])
        act(() => { vi.advanceTimersByTime(1) })
        expect(result.current.toasts).toEqual([])
    })

    it('bleibt ohne Zeit stehen, bis er per Namen weggenommen wird', () => {
        vi.useFakeTimers()
        const { result } = renderHook(() => useToast(), { wrapper: wrap })
        act(() => { result.current.addToast({ ...base, key: 'stop:1', title: 'Stopping', durationMs: null }) })
        act(() => { vi.advanceTimersByTime(60_000) })
        expect(result.current.toasts).toHaveLength(1)
        act(() => { result.current.dismissToast('stop:1') })
        expect(result.current.toasts).toEqual([])
        act(() => { result.current.addToast({ ...base, key: 'stop:2', title: 'Other', durationMs: null }) })
        act(() => { result.current.dismissToast('stop:1') })
        expect(result.current.toasts.map((toast) => toast.title)).toEqual(['Other'])
    })

    it('ohne Angabe gilt die Standarddauer', () => {
        vi.useFakeTimers()
        const { result } = renderHook(() => useToast(), { wrapper: wrap })
        act(() => { result.current.addToast({ ...base, title: 'Plain' }) })
        act(() => { vi.advanceTimersByTime(5_999) })
        expect(result.current.toasts).toHaveLength(1)
        act(() => { vi.advanceTimersByTime(1) })
        expect(result.current.toasts).toEqual([])
    })
})
