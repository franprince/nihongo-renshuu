"use client"

import { useEffect, useMemo, useState } from "react"
import { DEFAULT_LANG, type Language } from "@/lib/i18n/translations"

export type TranslationParams = Record<string, string | number>

export type TranslationLoader = (lang: Language) => Promise<Record<string, string>>

interface CreateTranslationCatalogOptions {
  defaultMessages: Record<string, string>
  loadTranslations: TranslationLoader
  errorMessage: string
  getStoredLanguage: () => Language | null
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  )
}

export function createTranslationCatalog<TKey extends string>({
  defaultMessages,
  loadTranslations,
  errorMessage,
  getStoredLanguage,
}: CreateTranslationCatalogOptions) {
  const cache = new Map<Language, Record<string, string>>([[DEFAULT_LANG, defaultMessages]])

  function preloadStoredLanguage(): Promise<void> | undefined {
    const lang = getStoredLanguage()
    if (!lang || cache.has(lang)) return
    return loadTranslations(lang).then((messages) => { cache.set(lang, messages) }, () => {})
  }

  function seedCacheForTests(lang: Language, messages: Record<string, string>) {
    cache.set(lang, messages)
  }

  function resetCacheForTests() {
    cache.clear()
    cache.set(DEFAULT_LANG, defaultMessages)
  }

  function useCatalog(
    lang: Language,
    loader: TranslationLoader = loadTranslations,
    enabled = true,
  ) {
    const isDefaultLoader = loader === loadTranslations
    const staticMessages: Record<string, string> | null = !enabled
      ? defaultMessages
      : isDefaultLoader
        ? (cache.get(lang) ?? null)
        : (lang === DEFAULT_LANG ? defaultMessages : null)

    const [activeCatalog, setActiveCatalog] = useState<{ lang: Language; messages: Record<string, string> }>(() => ({
      lang: staticMessages !== null ? lang : DEFAULT_LANG,
      messages: staticMessages ?? defaultMessages,
    }))

    if (enabled && staticMessages !== null && (activeCatalog.lang !== lang || activeCatalog.messages !== staticMessages)) {
      setActiveCatalog({ lang, messages: staticMessages })
    }

    const messages = staticMessages ?? activeCatalog.messages
    const isLoading = enabled && staticMessages === null && activeCatalog.lang !== lang

    useEffect(() => {
      if (!enabled || staticMessages !== null || activeCatalog.lang === lang) return
      let active = true
      loader(lang)
        .then((trans) => {
          if (isDefaultLoader) cache.set(lang, trans)
          if (active) setActiveCatalog({ lang, messages: trans })
        })
        .catch((err) => {
          if (!active) return
          console.error(errorMessage, err)
          setActiveCatalog({ lang, messages: defaultMessages })
        })
      return () => { active = false }
    }, [enabled, lang, staticMessages, activeCatalog.lang, loader, isDefaultLoader])

    const t = useMemo(() => {
      return (key: TKey, params?: TranslationParams) => {
        const template = messages[key] || defaultMessages[key] || key
        return interpolate(template, params)
      }
    }, [messages])

    return { t, isLoading }
  }

  return {
    preloadStoredLanguage,
    seedCacheForTests,
    resetCacheForTests,
    useCatalog,
  }
}
