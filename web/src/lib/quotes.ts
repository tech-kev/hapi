/**
 * Datenschicht für „Markierten Text zitieren“ (SOF-66, nach tiann/hapi#1212).
 *
 * Zitate sind bewusst keine assistant-ui-Attachments: deren `type` ist eine
 * geschlossene Union und `PendingAttachment.file` muss ein echtes File sein.
 * Außerdem würde `hasAttachments` das geplante Senden sperren, obwohl ein
 * Zitat nur Text ist.
 */

export type Quote = {
    id: string
    /** Vom Nutzer markierter Text, unverändert. */
    text: string
    /** Anker-ID der Quellnachricht (Element-ID im Chat), für Sprung und Markierung. */
    messageId: string
    createdAt: number
}

/**
 * Jede Zeile bekommt ein eigenes `> `, statt den Block als Ganzes zu
 * umschließen. So bleiben Code-Fences im Zitat gültig und Einrückungen
 * erhalten. Leerzeilen werden zu einem nackten `>`, damit das Zitat nicht in
 * zwei Blöcke zerfällt.
 */
function blockquote(text: string): string {
    return text
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n')
}

/**
 * Baut aus Zitaten und Nachrichtentext den Text, der an den Agenten geht.
 *
 * Erst ab zwei Zitaten wird mit `[N]` nummeriert, damit der Agent sie zählen
 * und sich darauf beziehen kann. Serialisiert wird beim Senden, nicht beim
 * Zitieren: Ein zweites Zitat nummeriert damit auch das erste nachträglich.
 */
export function serializeQuotes(quotes: readonly Quote[], body: string): string {
    if (quotes.length === 0) return body
    const numbered = quotes.length > 1
    const blocks = quotes.map((quote, index) =>
        blockquote(numbered ? `**[${index + 1}]**\n${quote.text}` : quote.text)
    )
    return `${blocks.join('\n\n')}\n\n${body}`
}

const STORAGE_KEY_PREFIX = 'hapi.quotes.v1.'

/** Schutz gegen unkontrolliertes Wachstum, keine Produktgrenze. */
export const QUOTES_MAX = 50

function getStorageKey(sessionId: string): string {
    return `${STORAGE_KEY_PREFIX}${sessionId}`
}

function getLocalStorage(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage
    } catch {
        // Safari im privaten Modus wirft beim Zugriff.
        return null
    }
}

function isQuote(value: unknown): value is Quote {
    if (!value || typeof value !== 'object') return false
    const row = value as Partial<Quote>
    return typeof row.id === 'string'
        && typeof row.text === 'string'
        && typeof row.messageId === 'string'
        && typeof row.createdAt === 'number'
}

export function readQuotes(sessionId: string): Quote[] {
    const storage = getLocalStorage()
    if (!storage) return []
    const raw = storage.getItem(getStorageKey(sessionId))
    if (!raw) return []
    try {
        const parsed: unknown = JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        return parsed.filter(isQuote).slice(0, QUOTES_MAX)
    } catch {
        // Kaputter Speicher: Zitate sind nur ein Entwurf, also leer weitermachen.
        return []
    }
}

export function persistQuotes(sessionId: string, quotes: readonly Quote[]): void {
    const storage = getLocalStorage()
    if (!storage) return
    try {
        if (quotes.length === 0) {
            storage.removeItem(getStorageKey(sessionId))
            return
        }
        storage.setItem(getStorageKey(sessionId), JSON.stringify(quotes.slice(0, QUOTES_MAX)))
    } catch {
        // Kontingent voll: nur im Speicher behalten.
    }
}

export function createQuote(text: string, messageId: string): Quote {
    return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        text,
        messageId,
        createdAt: Date.now(),
    }
}
