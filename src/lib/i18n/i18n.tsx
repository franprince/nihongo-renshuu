"use client"

import { createContext, useCallback, useContext, useMemo, useEffect, useRef, type ReactNode } from "react"
import { DEFAULT_LANG, type Language, type TranslationKey } from "@/lib/i18n/translations"
import { createTranslationCatalog, type TranslationLoader, type TranslationParams } from "@/lib/i18n/catalog"
import {
  formatPageTitle,
  setDocumentTitle,
  useRoutePageTitleKey,
  type PageTitleKey,
} from "@/lib/i18n/page-title"
import es from "@/locales/es.json"
import { useStoredPreference } from "@/hooks/use-stored-preference"

const LANG_STORAGE_KEY = "kana-words-lang"

export type { TranslationParams }

interface I18nContextValue {
  lang: Language
  setLang: (lang: Language) => void
  t: (key: TranslationKey, params?: TranslationParams) => string
  isLoading: boolean
  setPageTitleOverride: (key: PageTitleKey | null) => void
}

const I18nContext = createContext<I18nContextValue | null>(null)

const isLanguage = (value: string | null): value is Language => value === "en" || value === "es" || value === "ja"

const loadTranslations: TranslationLoader = async (lang: Language): Promise<Record<string, string>> => {
  switch (lang) {
    case "es":
      return es
    case "ja":
      return (await import("@/locales/ja.json")).default
    case "en":
    default:
      return (await import("@/locales/en.json")).default
  }
}

export function readStoredLanguage(): Language | null {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY)
    return isLanguage(saved) ? saved : null
  } catch {
    return null
  }
}

const coreCatalog = createTranslationCatalog<TranslationKey>({
  defaultMessages: es,
  loadTranslations,
  errorMessage: "Failed to load translations",
  getStoredLanguage: readStoredLanguage,
})

export function preloadStoredLanguage(): Promise<void> | undefined {
  return coreCatalog.preloadStoredLanguage()
}

if (typeof window !== "undefined") void preloadStoredLanguage()

export function seedTranslationCacheForTests(lang: Language, messages: Record<string, string>) {
  coreCatalog.seedCacheForTests(lang, messages)
}

export function resetTranslationCacheForTests() {
  coreCatalog.resetCacheForTests()
}

export function I18nProvider({ children, initialLang = DEFAULT_LANG, translationLoader = loadTranslations }: {
  children: ReactNode
  initialLang?: Language
  translationLoader?: TranslationLoader
}) {
  const [lang, setLang] = useStoredPreference(LANG_STORAGE_KEY, initialLang, isLanguage)
  const { t, isLoading } = coreCatalog.useCatalog(lang, translationLoader)
  const routeTitleKey = useRoutePageTitleKey()
  const titleOverrideRef = useRef<PageTitleKey | null>(null)
  const expectedTitleRef = useRef<string | null>(null)
  const syncTitleRef = useRef<() => void>(() => {})

  useEffect(() => { document.documentElement.lang = lang }, [lang])

  const syncDocumentTitle = useCallback(() => {
    if (isLoading) return
    const key = titleOverrideRef.current ?? routeTitleKey
    if (!key) {
      expectedTitleRef.current = null
      return
    }
    const nextTitle = formatPageTitle(key, t(key))
    expectedTitleRef.current = nextTitle
    setDocumentTitle(nextTitle)
  }, [isLoading, routeTitleKey, t])

  useEffect(() => {
    syncTitleRef.current = syncDocumentTitle
    syncDocumentTitle()
  }, [syncDocumentTitle])

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined" || !document.head) return
    const observer = new MutationObserver(() => {
      const expected = expectedTitleRef.current
      if (expected !== null && document.title !== expected) {
        setDocumentTitle(expected)
      }
    })
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [])

  const setPageTitleOverride = useCallback((key: PageTitleKey | null) => {
    titleOverrideRef.current = key
    syncTitleRef.current()
  }, [])

  const value = useMemo<I18nContextValue>(
    () => ({ lang, setLang, t, isLoading, setPageTitleOverride }),
    [lang, setLang, t, isLoading, setPageTitleOverride],
  )

  return <I18nContext value={value}>{children}</I18nContext>
}

export function useOptionalI18n() {
  return useContext(I18nContext)
}

export function useI18n() {
  const ctx = useContext(I18nContext)
  if (!ctx) throw new Error("useI18n must be used within I18nProvider")
  return ctx
}
