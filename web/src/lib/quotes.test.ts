import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { persistQuotes, readQuotes, serializeQuotes, QUOTES_MAX, type Quote } from './quotes'

const q = (id: string, text: string): Quote => ({
    id, text, messageId: 'm1', createdAt: 0,
})

describe('serializeQuotes', () => {
    it('lässt den Text ohne Zitate unverändert', () => {
        expect(serializeQuotes([], 'hallo')).toBe('hallo')
    })

    it('nummeriert ein einzelnes Zitat nicht', () => {
        expect(serializeQuotes([q('1', 'alpha')], 'warum?')).toBe('> alpha\n\nwarum?')
    })

    it('nummeriert ab zwei Zitaten mit [N]', () => {
        const out = serializeQuotes([q('1', 'alpha'), q('2', 'beta')], 'warum?')
        expect(out).toBe('> **[1]**\n> alpha\n\n> **[2]**\n> beta\n\nwarum?')
    })

    it('setzt > vor jede Zeile, damit Code-Fences gültig bleiben', () => {
        expect(serializeQuotes([q('1', '```ts\nconst a = 1\n```')], '')).toBe(
            '> ```ts\n> const a = 1\n> ```\n\n'
        )
    })

    it('erhält Einrückungen', () => {
        expect(serializeQuotes([q('1', 'if (x) {\n    doIt()\n}')], '')).toBe(
            '> if (x) {\n>     doIt()\n> }\n\n'
        )
    })

    it('macht aus Leerzeilen ein nacktes >', () => {
        expect(serializeQuotes([q('1', 'a\n\nb')], '')).toBe('> a\n>\n> b\n\n')
    })

    it('verträgt Text, der schon mit > beginnt', () => {
        expect(serializeQuotes([q('1', '> verschachtelt')], '')).toBe('> > verschachtelt\n\n')
    })
})

describe('Zitat-Speicher', () => {
    beforeEach(() => localStorage.clear())
    afterEach(() => localStorage.clear())

    it('liefert für unbekannte Sessions eine leere Liste', () => {
        expect(readQuotes('nope')).toEqual([])
    })

    it('übersteht Speichern und Lesen', () => {
        persistQuotes('s1', [q('1', 'alpha')])
        expect(readQuotes('s1').map((x) => x.text)).toEqual(['alpha'])
    })

    it('trennt Sessions', () => {
        persistQuotes('s1', [q('1', 'alpha')])
        persistQuotes('s2', [q('2', 'beta')])
        expect(readQuotes('s1').map((x) => x.text)).toEqual(['alpha'])
        expect(readQuotes('s2').map((x) => x.text)).toEqual(['beta'])
    })

    it('entfernt den Schlüssel bei leerer Liste', () => {
        persistQuotes('s1', [q('1', 'alpha')])
        persistQuotes('s1', [])
        expect(localStorage.getItem('hapi.quotes.v1.s1')).toBeNull()
    })

    it('wirft nicht bei kaputtem Speicher', () => {
        localStorage.setItem('hapi.quotes.v1.s1', '{kein json')
        expect(readQuotes('s1')).toEqual([])
    })

    it('verwirft unvollständige Einträge', () => {
        localStorage.setItem('hapi.quotes.v1.s1', JSON.stringify([
            { id: '1', text: 'ok', messageId: 'm1', createdAt: 0 },
            { id: '2' },
            null,
        ]))
        expect(readQuotes('s1').map((x) => x.id)).toEqual(['1'])
    })

    it('begrenzt die Liste auf QUOTES_MAX', () => {
        const many = Array.from({ length: QUOTES_MAX + 5 }, (_, i) => q(String(i), `t${i}`))
        persistQuotes('s1', many)
        expect(readQuotes('s1')).toHaveLength(QUOTES_MAX)
    })
})
