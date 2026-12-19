import type { Language } from "@/lib/i18n/translations"
import type { KanjiEntry } from "@/types/japanese"

export interface ResolveKanjiMeaningOptions {
  /** Whether to fall back to `meaning_es` when `meaning_en` is missing in non-Spanish locales. Defaults to `true`. */
  fallbackToSpanish?: boolean
}

export interface ResolvedKanjiMeaning {
  text?: string
  lang?: Language
  usedEnglishFallback: boolean
}

export function resolveKanjiMeaning(
  entry: Pick<KanjiEntry, "meaning_en" | "meaning_es">,
  lang: Language,
  options?: ResolveKanjiMeaningOptions,
): ResolvedKanjiMeaning {
  const fallbackToSpanish = options?.fallbackToSpanish ?? true

  if (lang === "es") {
    if (entry.meaning_es) {
      return { text: entry.meaning_es, usedEnglishFallback: false }
    }
    if (entry.meaning_en) {
      return { text: entry.meaning_en, lang: "en", usedEnglishFallback: true }
    }
    return { usedEnglishFallback: false }
  }

  if (entry.meaning_en) {
    return {
      text: entry.meaning_en,
      lang: lang === "en" ? undefined : "en",
      usedEnglishFallback: false,
    }
  }

  if (fallbackToSpanish && entry.meaning_es) {
    return { text: entry.meaning_es, lang: "es", usedEnglishFallback: false }
  }

  return { usedEnglishFallback: false }
}
