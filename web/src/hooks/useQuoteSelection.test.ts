import { beforeEach, describe, expect, it } from 'vitest'
import { resolveQuotableSelection } from './useQuoteSelection'
import { findQuoteRange } from '@/components/AssistantChat/QuoteHighlights'

if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    // jsdom hat kein Layout und kennt Range.getBoundingClientRect nicht.
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
}

function setup(html: string) {
    document.body.innerHTML = `<div id="thread">${html}</div>`
    return document.getElementById('thread')!
}

function selectRange(range: Range): Selection {
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    return sel
}

function selectContents(el: Element): Selection {
    const range = document.createRange()
    range.selectNodeContents(el)
    return selectRange(range)
}

describe('resolveQuotableSelection', () => {
    beforeEach(() => { document.body.innerHTML = '' })

    it('liefert null ohne Auswahl', () => {
        const container = setup('<div class="happy-message" id="m1"><p>hi</p></div>')
        expect(resolveQuotableSelection(null, container)).toBeNull()
    })

    it('liefert null bei leerer Auswahl', () => {
        const container = setup('<div class="happy-message" id="m1"><p>hi</p></div>')
        const sel = window.getSelection()!
        sel.removeAllRanges()
        expect(resolveQuotableSelection(sel, container)).toBeNull()
    })

    it('liefert Text und Nachricht innerhalb einer Nachricht', () => {
        const container = setup('<div class="happy-message" id="m1"><p>  hallo welt  </p></div>')
        const result = resolveQuotableSelection(selectContents(container.querySelector('p')!), container)
        expect(result?.text).toBe('hallo welt')
        expect(result?.messageId).toBe('m1')
    })

    it('liefert null außerhalb einer Nachricht', () => {
        const container = setup('<p id="loose">keine Nachricht</p>')
        expect(resolveQuotableSelection(selectContents(container.querySelector('#loose')!), container)).toBeNull()
    })

    it('liefert null bei reinem Leerraum', () => {
        const container = setup('<div class="happy-message" id="m1"><p>   </p></div>')
        expect(resolveQuotableSelection(selectContents(container.querySelector('p')!), container)).toBeNull()
    })

    it('ordnet eine Auswahl über zwei Nachrichten der ersten zu', () => {
        const container = setup(
            '<div class="happy-message" id="m1"><p>erste</p></div>'
            + '<div class="happy-message" id="m2"><p>zweite</p></div>'
        )
        const range = document.createRange()
        range.setStart(container.querySelector('#m1 p')!.firstChild!, 0)
        range.setEnd(container.querySelector('#m2 p')!.firstChild!, 6)
        expect(resolveQuotableSelection(selectRange(range), container)?.messageId).toBe('m1')
    })

    it('liefert null, wenn die Auswahl außerhalb des Containers endet', () => {
        const container = setup('<div class="happy-message" id="m1"><p>innen</p></div>')
        const outside = document.createElement('p')
        outside.textContent = 'Composer'
        document.body.appendChild(outside)
        const range = document.createRange()
        range.setStart(container.querySelector('#m1 p')!.firstChild!, 0)
        range.setEnd(outside.firstChild!, 4)
        expect(resolveQuotableSelection(selectRange(range), container)).toBeNull()
    })
})

describe('findQuoteRange', () => {
    beforeEach(() => { document.body.innerHTML = '' })

    it('findet Text über mehrere Absätze, auch wenn die Auswahl Zeilenumbrüche enthält', () => {
        const container = setup('<div id="m1"><p>Erster <b>Absatz</b></p><p>Zweiter Absatz</p></div>')
        const range = findQuoteRange(container.querySelector('#m1')!, 'Absatz\n\nZweiter')
        expect(range?.toString()).toBe('AbsatzZweiter')
    })

    it('liefert null, wenn der Text fehlt', () => {
        const container = setup('<div id="m1"><p>etwas</p></div>')
        expect(findQuoteRange(container.querySelector('#m1')!, 'anderes')).toBeNull()
    })
})
