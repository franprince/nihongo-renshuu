"use client"

import { createContext, useContext, useMemo, type ReactNode } from "react"
import { readStoredLanguage, useI18n, type Language, type TranslationParams } from "@/lib/i18n"
import { createTranslationCatalog, type TranslationLoader } from "@/lib/i18n/catalog"
import readerEs from "@/locales/reader/es.json"
import type readerEn from "@/locales/reader/en.json"

export type ReaderTranslationKey = keyof typeof readerEn

interface ReaderI18nContextValue {
  lang: Language
  t: (key: ReaderTranslationKey, params?: TranslationParams) => string
  isLoading: boolean
}

const ReaderI18nContext = createContext<ReaderI18nContextValue | null>(null)

export const loadReaderTranslations: TranslationLoader = async (lang: Language): Promise<Record<string, string>> => {
  switch (lang) {
    case "es":
      return readerEs
    case "ja":
      return (await import("@/locales/reader/ja.json")).default
    case "en":
    default:
      return (await import("@/locales/reader/en.json")).default
  }
}

const readerCatalog = createTranslationCatalog<ReaderTranslationKey>({
  defaultMessages: readerEs,
  loadTranslations: loadReaderTranslations,
  errorMessage: "Failed to load reader translations",
  getStoredLanguage: readStoredLanguage,
})

export function preloadStoredReaderLanguage(): Promise<void> | undefined {
  return readerCatalog.preloadStoredLanguage()
}

if (typeof window !== "undefined") void preloadStoredReaderLanguage()

export function seedReaderTranslationCacheForTests(lang: Language, messages: Record<string, string>) {
  readerCatalog.seedCacheForTests(lang, messages)
}

export function resetReaderTranslationCacheForTests() {
  readerCatalog.resetCacheForTests()
}

export function ReaderI18nProvider({
  children,
  translationLoader = loadReaderTranslations,
}: {
  children: ReactNode
  translationLoader?: TranslationLoader
}) {
  const { lang } = useI18n()
  const { t, isLoading } = readerCatalog.useCatalog(lang, translationLoader, true)
  const value = useMemo<ReaderI18nContextValue>(() => ({ lang, t, isLoading }), [lang, t, isLoading])
  return <ReaderI18nContext value={value}>{children}</ReaderI18nContext>
}

export function useReaderI18n(): ReaderI18nContextValue {
  const ctx = useContext(ReaderI18nContext)
  const { lang } = useI18n()
  const { t, isLoading } = readerCatalog.useCatalog(lang, loadReaderTranslations, ctx === null)
  const fallback = useMemo<ReaderI18nContextValue>(() => ({ lang, t, isLoading }), [lang, t, isLoading])
  return ctx ?? fallback
}
