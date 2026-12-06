import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { persistQuotes, readQuotes, QUOTES_MAX, type Quote } from './quotes'
import { useComposerQuotes } from './use-composer-quotes'

const A = 'session-a'
const B = 'session-b'
const row = (id: string, text: string): Quote => ({ id, text, messageId: 'm1', createdAt: 1 })

function renderQuotes(id: string) {
    return renderHook(({ id: sessionId }: { id: string }) => useComposerQuotes(sessionId), {
        initialProps: { id },
    })
}

describe('useComposerQuotes', () => {
    beforeEach(() => localStorage.clear())
    afterEach(() => localStorage.clear())

    it('lädt gespeicherte Zitate beim Mount', () => {
        persistQuotes(A, [row('1', 'alpha')])
        const { result } = renderQuotes(A)
        expect(result.current.quotes.map((q) => q.text)).toEqual(['alpha'])
    })

    it('add() hängt an und speichert', () => {
        const { result } = renderQuotes(A)
        act(() => { result.current.add('alpha', 'msg-1') })
        expect(result.current.quotes.map((q) => q.text)).toEqual(['alpha'])
        expect(readQuotes(A).map((q) => q.text)).toEqual(['alpha'])
    })

    it('remove() entfernt nur das Ziel', () => {
        const { result } = renderQuotes(A)
        act(() => { result.current.add('alpha', 'm1') })
        act(() => { result.current.add('beta', 'm2') })
        const firstId = result.current.quotes[0]!.id
        act(() => { result.current.remove(firstId) })
        expect(result.current.quotes.map((q) => q.text)).toEqual(['beta'])
    })

    it('clear() leert Liste und Speicher', () => {
        const { result } = renderQuotes(A)
        act(() => { result.current.add('alpha', 'm1') })
        act(() => { result.current.clear() })
        expect(result.current.quotes).toEqual([])
        expect(readQuotes(A)).toEqual([])
    })

    it('schreibt beim Session-Wechsel keine alten Zitate unter den neuen Schlüssel', () => {
        persistQuotes(A, [row('1', 'a-original')])
        persistQuotes(B, [row('2', 'b-original')])
        const { rerender, result } = renderQuotes(A)
        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
        rerender({ id: B })
        const corrupting = setItemSpy.mock.calls.filter(([key, value]) =>
            typeof key === 'string' && key.endsWith(B) && typeof value === 'string' && value.includes('a-original'))
        setItemSpy.mockRestore()
        expect(corrupting).toEqual([])
        expect(result.current.quotes.map((q) => q.text)).toEqual(['b-original'])
    })

    it('add() trifft nach dem Wechsel die neue Session', () => {
        persistQuotes(A, [row('1', 'a-original')])
        const { result, rerender } = renderQuotes(A)
        rerender({ id: B })
        act(() => { result.current.add('b-only', 'm9') })
        expect(readQuotes(B).map((q) => q.text)).toEqual(['b-only'])
        expect(readQuotes(A).map((q) => q.text)).toEqual(['a-original'])
    })

    it('nimmt über QUOTES_MAX hinaus nichts mehr an', () => {
        const { result } = renderQuotes(A)
        act(() => {
            for (let i = 0; i < QUOTES_MAX + 3; i += 1) result.current.add(`t${i}`, 'm1')
        })
        expect(result.current.quotes).toHaveLength(QUOTES_MAX)
    })
})
