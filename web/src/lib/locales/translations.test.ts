import { describe, expect, it } from 'vitest'
import { de, en, ja, ru, zhCN } from '@/lib/locales'

describe('question card locale strings', () => {
    it('localizes tool.waitingForReply in every shipped locale', () => {
        for (const [locale, dict] of [['de', de], ['zh-CN', zhCN], ['ru', ru], ['ja', ja]] as const) {
            expect(dict['tool.waitingForReply'], `${locale} should define the key`).toBeTruthy()
            expect(dict['tool.waitingForReply'], `${locale} should not ship the English copy`).not.toBe(en['tool.waitingForReply'])
        }
    })
})

describe('a request that did not get done', () => {
    const english: Record<string, string> = en
    // The fork maintains en and de; the other locales fall back to English.
    const dictionaries: Array<[string, Record<string, string>]> = [['de', de]]
    const keys = ['request.noAnswer', 'request.unreachable', 'queuedMessages.cancelFailed', 'tool.requestGone', 'session.configChange.unconfirmed']
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()

    it('says it in the page\'s words in every locale, with the seconds of the wait in the sentence', () => {
        const translate = (dict: Record<string, string>) => (key: string, params?: Record<string, string | number>) => (
            (dict[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => String(params?.[name] ?? `{${name}}`))
        )
        for (const [locale, dict] of [...dictionaries, ['en', english]] as Array<[string, Record<string, string>]>) {
            for (const key of keys) {
                expect(dict[key], `${locale} should define ${key}`).toBeTruthy()
                expect(placeholders(dict[key] ?? ''), `${locale} ${key}`).toEqual(placeholders(english[key] ?? ''))
            }
            expect(translate(dict)('request.noAnswer', { seconds: 30 }), locale).toMatch(/30/)
            expect(translate(dict)('request.noAnswer', { seconds: 30 }), locale).not.toContain('{seconds}')
        }
        for (const [locale, dict] of dictionaries) {
            for (const key of keys) {
                // "Failed to fetch" and the HTTP status line are for the console.
                expect(dict[key], `${locale} should not ship the English copy`).not.toBe(english[key])
            }
        }
    })
})

describe('Markdown image failure locale strings', () => {
    const keys = [
        'markdownImage.loading',
        'markdownImage.unavailable',
        'markdownImage.untitled',
        'markdownImage.retrying',
        'markdownImage.retryImage',
        'markdownImage.failure.notFound',
        'markdownImage.failure.tooLarge',
        'markdownImage.failure.tooLargeWithSize',
        'markdownImage.failure.tooLargeLimit',
        'markdownImage.failure.notRegularFile',
        'markdownImage.failure.fileChanged',
        'markdownImage.failure.accessDenied',
        'markdownImage.failure.pathNotAllowed',
        'markdownImage.failure.sessionUnavailable',
        'markdownImage.failure.unsupportedFormat',
        'markdownImage.failure.decodeFailed',
        'markdownImage.failure.remoteLoadFailed',
        'markdownImage.failure.readFailed',
    ] as const

    it('defines localized copy in every shipped locale', () => {
        for (const [locale, dict] of [['de', de], ['zh-CN', zhCN], ['ru', ru], ['ja', ja]] as const) {
            for (const key of keys) {
                expect(dict[key], `${locale} should define ${key}`).toBeTruthy()
                expect(dict[key], `${locale} should localize ${key}`).not.toBe(en[key])
            }
        }
    })

    it('keeps the visible retry label inside the accessible retry name', () => {
        // WCAG 2.5.3: the accessible name of a control has to contain its visible text, so a
        // localized "Retry {file}" label must still carry the localized button word.
        for (const [locale, dict] of [['en', en], ['de', de], ['zh-CN', zhCN], ['ru', ru], ['ja', ja]] as const) {
            const accessibleName = dict['markdownImage.retryImage'].replace('{fileName}', 'chart.png')
            expect(accessibleName, `${locale} should include ${dict['button.retry']}`).toContain(dict['button.retry'])
        }
    })
})
