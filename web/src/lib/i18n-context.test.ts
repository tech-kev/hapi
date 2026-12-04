import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    detectInitialLocale,
    normalizeLocaleTag
} from './i18n-context'

beforeEach(() => {
    localStorage.clear()
})

afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
})

describe('normalizeLocaleTag', () => {
    it('maps Russian tags', () => {
        expect(normalizeLocaleTag('ru')).toBe('ru')
        expect(normalizeLocaleTag('ru-RU')).toBe('ru')
        expect(normalizeLocaleTag('RU')).toBe('ru')
        expect(normalizeLocaleTag('ru_RU')).toBe('ru')
    })

    it('maps Chinese tags to the simplified locale we ship', () => {
        expect(normalizeLocaleTag('zh')).toBe('zh-CN')
        expect(normalizeLocaleTag('zh-Hans')).toBe('zh-CN')
        expect(normalizeLocaleTag('zh-CN')).toBe('zh-CN')
        expect(normalizeLocaleTag('zh_CN')).toBe('zh-CN')
    })

    it('maps German tags', () => {
        expect(normalizeLocaleTag('de')).toBe('de')
        expect(normalizeLocaleTag('de-DE')).toBe('de')
        expect(normalizeLocaleTag('de_AT')).toBe('de')
    })

    it('maps English tags', () => {
        expect(normalizeLocaleTag('en')).toBe('en')
        expect(normalizeLocaleTag('en-US')).toBe('en')
    })

    it('rejects unsupported or empty tags', () => {
        expect(normalizeLocaleTag('fr')).toBeNull()
        expect(normalizeLocaleTag('')).toBeNull()
        expect(normalizeLocaleTag(null)).toBeNull()
        expect(normalizeLocaleTag(undefined)).toBeNull()
    })
})

describe('detectInitialLocale', () => {
    it('prefers an explicit stored choice over the browser language', () => {
        localStorage.setItem('hapi-lang', 'en')
        vi.spyOn(navigator, 'language', 'get').mockReturnValue('ru-RU')

        expect(detectInitialLocale()).toBe('en')
    })

    it('falls back to the browser language', () => {
        vi.spyOn(navigator, 'language', 'get').mockReturnValue('ru-RU')

        expect(detectInitialLocale()).toBe('ru')
    })

    it('falls back to English for unsupported languages', () => {
        vi.spyOn(navigator, 'language', 'get').mockReturnValue('fr-FR')

        expect(detectInitialLocale()).toBe('en')
    })
})
