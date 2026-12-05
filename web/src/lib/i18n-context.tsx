import { createContext, useEffect, useState, useCallback, type ReactNode } from 'react'
import enDictionary from './locales/en'

export type Locale = 'en' | 'de' | 'zh-CN' | 'ru' | 'ja'

export type Translations = Record<string, string>

export type I18nContextValue = {
  t: (key: string, params?: Record<string, string | number>) => string
  locale: Locale
  setLocale: (locale: Locale) => void
}

export const I18nContext = createContext<I18nContextValue | null>(null)

// Only English ships in the entry bundle (SOF-76): it is the fallback for
// every missing key. The other dictionaries are separate chunks. main.tsx
// awaits the initial locale before the first render, so a non-English user
// sees no English flash; a runtime switch renders English until the chunk
// has loaded.
const lazyLocaleLoaders: { [K in Exclude<Locale, 'en'>]: () => Promise<{ default: Translations }> } = {
  de: () => import('./locales/de'),
  'zh-CN': () => import('./locales/zh-CN'),
  ru: () => import('./locales/ru'),
  ja: () => import('./locales/ja'),
}

// Widen the `as const` literal dictionary to Translations for keyed lookups.
const en: Translations = enDictionary
const loadedDictionaries: Partial<Record<Locale, Translations>> = { en }
const pendingLoads = new Map<Locale, Promise<void>>()

export function isLocaleDictionaryLoaded(locale: Locale): boolean {
  return Boolean(loadedDictionaries[locale])
}

/**
 * Load a locale's dictionary once. Rejects on failure and clears the
 * in-flight marker, so a later switch can retry; callers fall back to English.
 */
export function loadLocaleDictionary(locale: Locale): Promise<void> {
  if (locale === 'en' || loadedDictionaries[locale]) return Promise.resolve()
  let pending = pendingLoads.get(locale)
  if (!pending) {
    pending = lazyLocaleLoaders[locale]()
      .then((module) => {
        loadedDictionaries[locale] = module.default
      })
      .finally(() => {
        pendingLoads.delete(locale)
      })
    pendingLoads.set(locale, pending)
  }
  return pending
}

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
  // Bumped when the active locale's dictionary finishes loading so `t` (and
  // every consumer) re-renders with the real translations.
  const [dictVersion, setDictVersion] = useState(0)

  useEffect(() => {
    if (isLocaleDictionaryLoaded(locale)) return
    let cancelled = false
    loadLocaleDictionary(locale)
      .then(() => {
        if (!cancelled) setDictVersion((version) => version + 1)
      })
      .catch(() => {
        // Keep the English fallback; switching again retries the load.
      })
    return () => {
      cancelled = true
    }
  }, [locale])

  const setLocale = useCallback((newLocale: Locale) => {
    setLocaleState(newLocale)
    localStorage.setItem('hapi-lang', newLocale)
    document.documentElement.lang = newLocale
  }, [])

  const t = useCallback((key: string, params?: Record<string, string | number>): string => {
    const dict = loadedDictionaries[locale] ?? en
    const value = dict[key]
    const fallback = en[key] ?? key
    return interpolate(value ?? fallback, params)
    // dictVersion: rebuild `t` once a lazily loaded dictionary has arrived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale, dictVersion])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  return (
    <I18nContext.Provider value={{ t, locale, setLocale }}>
      {children}
    </I18nContext.Provider>
  )
}
