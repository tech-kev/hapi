import { createContext, useEffect, useState, useCallback, type ReactNode } from 'react'
import { en, zhCN, ru, ja, de } from './locales'

export type Locale = 'en' | 'de' | 'zh-CN' | 'ru' | 'ja'

export type Translations = Record<string, string>

export type I18nContextValue = {
  t: (key: string, params?: Record<string, string | number>) => string
  locale: Locale
  setLocale: (locale: Locale) => void
}

export const I18nContext = createContext<I18nContextValue | null>(null)

const locales: Record<Locale, Translations> = { en, de, 'zh-CN': zhCN, ru, ja }

/**
 * Map a BCP-47-ish language tag (`de`, `de-DE`, `ru`, `ru-RU`, `zh-Hans`, `en-US`) onto a
 * supported locale. Returns null for anything we do not ship.
 */
export function normalizeLocaleTag(tag: string | null | undefined): Locale | null {
  if (!tag) return null
  const lower = tag.trim().toLowerCase().replace(/_/g, '-')
  if (!lower) return null
  if (lower === 'de' || lower.startsWith('de-')) return 'de'
  if (lower === 'ru' || lower.startsWith('ru-')) return 'ru'
  if (lower === 'ja' || lower.startsWith('ja-')) return 'ja'
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh-CN'
  if (lower === 'en' || lower.startsWith('en-')) return 'en'
  return null
}

function readStoredLocale(): Locale | null {
  try {
    return normalizeLocaleTag(localStorage.getItem('hapi-lang'))
  } catch {
    return null
  }
}

/**
 * Pick the locale for a fresh session: an explicit user choice wins, then the
 * browser language, then English.
 */
export function detectInitialLocale(): Locale {
  const stored = readStoredLocale()
  if (stored) return stored

  if (typeof navigator !== 'undefined') {
    const browserLocale = normalizeLocaleTag(navigator.language)
    if (browserLocale) return browserLocale
  }

  return 'en'
}

function interpolate(str: string, params?: Record<string, string | number>): string {
  if (!params) return str
  return str.replace(/\{(\w+)\}/g, (match, key) => {
    const value = params[key]
    return value !== undefined ? String(value) : match
  })
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => detectInitialLocale())

  const setLocale = useCallback((newLocale: Locale) => {
    setLocaleState(newLocale)
    localStorage.setItem('hapi-lang', newLocale)
    document.documentElement.lang = newLocale
  }, [])

  const t = useCallback((key: string, params?: Record<string, string | number>): string => {
    const dict = locales[locale] ?? locales.en
    const value = dict[key]
    const fallback = locales.en[key] ?? key
    return interpolate(value ?? fallback, params)
  }, [locale])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  return (
    <I18nContext.Provider value={{ t, locale, setLocale }}>
      {children}
    </I18nContext.Provider>
  )
}
