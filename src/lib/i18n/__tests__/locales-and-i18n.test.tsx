import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { act, render, screen, waitFor } from "@testing-library/react"
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime"
import en from "@/locales/en.json"
import es from "@/locales/es.json"
import ja from "@/locales/ja.json"
import readerEn from "@/locales/reader/en.json"
import readerEs from "@/locales/reader/es.json"
import readerJa from "@/locales/reader/ja.json"
import { SEO_LOCALES } from "@/locales/seo"
import {
  ReaderI18nProvider,
  preloadStoredReaderLanguage,
  resetReaderTranslationCacheForTests,
  seedReaderTranslationCacheForTests,
  useReaderI18n,
} from "@/features/reader/i18n"
import {
  I18nProvider,
  preloadStoredLanguage,
  resetTranslationCacheForTests,
  seedTranslationCacheForTests,
  useI18n,
} from "../i18n"
import { formatPageTitle, resolveRoutePageTitleKey } from "../page-title"
import type { Language } from "../translations"

beforeEach(() => {
  resetTranslationCacheForTests()
  resetReaderTranslationCacheForTests()
})

afterEach(() => {
  localStorage.clear()
  document.title = ""
})

afterAll(() => {
  seedTranslationCacheForTests("en", en)
  seedReaderTranslationCacheForTests("en", readerEn)
})

const placeholdersOf = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()

function assertCatalogParity(
  catalogName: string,
  catalogs: { en: Record<string, string>; es: Record<string, string>; ja: Record<string, string> },
) {
  describe(`${catalogName} locale catalog parity`, () => {
    const enKeys = Object.keys(catalogs.en).sort()
    const esKeys = Object.keys(catalogs.es).sort()
    const jaKeys = Object.keys(catalogs.ja).sort()

    it(`keeps identical keys across en, es, and ja (${enKeys.length} keys)`, () => {
      expect(enKeys.length).toBeGreaterThan(0)
      expect(esKeys).toEqual(enKeys)
      expect(jaKeys).toEqual(enKeys)
    })

    it("has non-empty values and matching interpolation placeholders across all locales", () => {
      for (const key of enKeys) {
        expect(catalogs.en[key]?.trim().length).toBeGreaterThan(0)
        expect(catalogs.es[key]?.trim().length).toBeGreaterThan(0)
        expect(catalogs.ja[key]?.trim().length).toBeGreaterThan(0)
        expect(placeholdersOf(catalogs.es[key]!)).toEqual(placeholdersOf(catalogs.en[key]!))
        expect(placeholdersOf(catalogs.ja[key]!)).toEqual(placeholdersOf(catalogs.en[key]!))
      }
    })
  })
}

assertCatalogParity("core", { en, es, ja })
assertCatalogParity("reader", { en: readerEn, es: readerEs, ja: readerJa })
assertCatalogParity("seo", SEO_LOCALES)

describe("namespace split regression checks", () => {
  it("excludes seo.* and reader.* keys from all core client locale dictionaries", () => {
    for (const dict of [en, es, ja]) {
      const keys = Object.keys(dict)
      expect(keys.filter((k) => k.startsWith("seo."))).toEqual([])
      expect(keys.filter((k) => k.startsWith("reader."))).toEqual([])
    }
    expect(Object.keys(readerEn).every((k) => k.startsWith("reader."))).toBe(true)
    expect(Object.keys(SEO_LOCALES.en).every((k) => k.startsWith("seo."))).toBe(true)
  })

  it("keeps en.json, ja.json, reader catalogs, and seo catalog out of root client static imports", () => {
    const repoRoot = process.cwd()
    const i18nSource = readFileSync(path.join(repoRoot, "src/lib/i18n/i18n.tsx"), "utf8")
    const translationsSource = readFileSync(path.join(repoRoot, "src/lib/i18n/translations.ts"), "utf8")
    const errorCardSource = readFileSync(path.join(repoRoot, "src/components/error-state-card.tsx"), "utf8")

    expect(i18nSource).not.toMatch(/import\s+(?!type\b)[\s\S]*?from\s+["']@\/locales\/en\.json["']/)
    expect(i18nSource).not.toMatch(/import\s+(?!type\b)[\s\S]*?from\s+["']@\/locales\/ja\.json["']/)
    expect(i18nSource).not.toContain("@/locales/reader/")
    expect(i18nSource).not.toContain("@/locales/seo")

    expect(translationsSource).toMatch(/import\s+type\s+en\s+from\s+["']@\/locales\/en\.json["']/)
    expect(errorCardSource).not.toContain("@/locales/en.json")
  })

  it("keeps Japanese catalog free of untranslated footer credits and uses consistent 無制限 wording", () => {
    expect(ja["footer.inspiredBy"]).not.toBe(en["footer.inspiredBy"])
    expect(ja["footer.inspiredBy"]).toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u)
    expect(ja["playModeInfinite"]).toBe("無制限")
    expect(ja["sessionSwitchToInfinite"]).toContain("無制限")
    expect(ja["sessionSwitchToInfinite"]).not.toContain("インフィニット")
  })

  it("uses neutral tuteo instead of Rioplatense voseo in Spanish download errors", () => {
    const downloadKeys = [
      "words.downloadError.network",
      "words.downloadError.http",
      "words.downloadError.aborted",
      "words.downloadError.parse",
      "words.downloadError.validation",
      "words.downloadError.storage",
    ] as const

    for (const key of downloadKeys) {
      expect(es[key]).not.toMatch(/\b(Revisá|revisá|Intentá|intentá)\b/)
    }
    expect(es["words.downloadError.network"]).toContain("Revisa")
    expect(es["words.downloadError.network"]).toContain("intenta")
    expect(es["words.downloadError.storage"]).toContain("Revisa")
    expect(es["words.downloadError.storage"]).toContain("intenta")
  })
})

function CoreInterpolationProbe() {
  const { t, isLoading } = useI18n()
  return (
    <div>
      <output data-testid="core-loading">{String(isLoading)}</output>
      <output data-testid="core-left">{t("roundsLeft", { count: 5 })}</output>
      <output data-testid="core-progress">{t("practice.questionProgress", { current: 3, total: 10 })}</output>
      <output data-testid="core-unmatched">{t("roundsLeft", {})}</output>
    </div>
  )
}

function ReaderInterpolationProbe() {
  const { setLang } = useI18n()
  const { t, isLoading } = useReaderI18n()
  return (
    <div>
      <output data-testid="loading">{String(isLoading)}</output>
      <output data-testid="strokes">{t("reader.kanji.strokes", { count: 12 })}</output>
      <output data-testid="char">{t("reader.kanji.strokeOrderOf", { char: "読" })}</output>
      <output data-testid="provider">{t("reader.translation.translatedBy", { provider: "DeepL" })}</output>
      <output data-testid="open-in">{t("reader.translation.openIn", { provider: "DeepL" })}</output>
      <output data-testid="unmatched">{t("reader.kanji.strokes", {})}</output>
      <button onClick={() => setLang("en")}>Switch EN</button>
      <button onClick={() => setLang("ja")}>Switch JA</button>
      <button onClick={() => setLang("es")}>Switch ES</button>
    </div>
  )
}

describe("t interpolation", () => {
  it("interpolates core named parameters in Spanish synchronously and lazy-loads English and Japanese", async () => {
    const { rerender } = render(
      <I18nProvider initialLang="es">
        <CoreInterpolationProbe />
      </I18nProvider>
    )
    expect(screen.getByTestId("core-loading")).toHaveTextContent("false")
    expect(screen.getByTestId("core-left")).toHaveTextContent("Quedan 5 rondas")
    expect(screen.getByTestId("core-unmatched")).toHaveTextContent("Quedan {count} rondas")

    rerender(
      <I18nProvider initialLang="en">
        <CoreInterpolationProbe />
      </I18nProvider>
    )
    // Changing initialLang prop does not override stored state; mount fresh for English
    const enView = render(
      <I18nProvider initialLang="en">
        <CoreInterpolationProbe />
      </I18nProvider>
    )
    await waitFor(() => expect(enView.getAllByTestId("core-loading")[1]).toHaveTextContent("false"))
    expect(enView.getAllByTestId("core-left")[1]).toHaveTextContent("5 rounds left")
    expect(enView.getAllByTestId("core-progress")[1]).toHaveTextContent("3 of 10 completed")
  })

  it("interpolates reader named parameters in Spanish and updates across English and Japanese switches", async () => {
    render(
      <I18nProvider initialLang="es">
        <ReaderI18nProvider>
          <ReaderInterpolationProbe />
        </ReaderI18nProvider>
      </I18nProvider>
    )
    expect(screen.getByTestId("loading")).toHaveTextContent("false")
    expect(screen.getByTestId("strokes")).toHaveTextContent("12 trazos")
    expect(screen.getByTestId("char")).toHaveTextContent("Orden de trazos de 読")
    expect(screen.getByTestId("provider")).toHaveTextContent("Traducido por DeepL")
    expect(screen.getByTestId("open-in")).toHaveTextContent("Abrir en DeepL")
    expect(screen.getByTestId("unmatched")).toHaveTextContent("{count} trazos")

    act(() => screen.getByText("Switch EN").click())
    await waitFor(() => expect(screen.getByTestId("strokes")).toHaveTextContent("12 strokes"))
    expect(screen.getByTestId("char")).toHaveTextContent("Stroke order of 読")
    expect(screen.getByTestId("provider")).toHaveTextContent("Translated by DeepL")
    expect(screen.getByTestId("open-in")).toHaveTextContent("Open in DeepL")

    act(() => screen.getByText("Switch JA").click())
    await waitFor(() => expect(screen.getByTestId("strokes")).toHaveTextContent("12画"))
    expect(screen.getByTestId("char")).toHaveTextContent("「読」の書き順")
    expect(screen.getByTestId("provider")).toHaveTextContent("DeepLによる翻訳")
    expect(screen.getByTestId("open-in")).toHaveTextContent("DeepLで開く")
  })
})

describe("stored language preload", () => {
  it("fetches the saved language catalogs ahead of the first client render", async () => {
    localStorage.setItem("kana-words-lang", "ja")
    await preloadStoredLanguage()
    await preloadStoredReaderLanguage()

    render(
      <I18nProvider>
        <ReaderI18nProvider>
          <CoreInterpolationProbe />
          <ReaderInterpolationProbe />
        </ReaderI18nProvider>
      </I18nProvider>
    )
    expect(screen.getByTestId("core-loading")).toHaveTextContent("false")
    expect(screen.getByTestId("core-left")).toHaveTextContent(ja.roundsLeft.replace("{count}", "5"))
    expect(screen.getByTestId("loading")).toHaveTextContent("false")
    expect(screen.getByTestId("strokes")).toHaveTextContent("12画")
  })

  it("does nothing without a saved language", () => {
    expect(preloadStoredLanguage()).toBeUndefined()
    expect(preloadStoredReaderLanguage()).toBeUndefined()
  })
})

describe("reader catalog retention", () => {
  it("retains the previous reader catalog while switching between English and Japanese and ignores stale responses", async () => {
    const corePending = new Map<Language, (messages: Record<string, string>) => void>()
    const readerPending = new Map<Language, (messages: Record<string, string>) => void>()
    const coreLoader = (lang: Language) => new Promise<Record<string, string>>((resolve) => corePending.set(lang, resolve))
    const readerLoader = (lang: Language) => new Promise<Record<string, string>>((resolve) => readerPending.set(lang, resolve))

    render(
      <I18nProvider initialLang="es" translationLoader={coreLoader}>
        <ReaderI18nProvider translationLoader={readerLoader}>
          <ReaderInterpolationProbe />
        </ReaderI18nProvider>
      </I18nProvider>
    )

    act(() => screen.getByText("Switch EN").click())
    await act(async () => {
      corePending.get("en")!(en)
      readerPending.get("en")!(readerEn)
    })
    expect(screen.getByTestId("loading")).toHaveTextContent("false")
    expect(screen.getByTestId("strokes")).toHaveTextContent("12 strokes")

    act(() => screen.getByText("Switch JA").click())
    expect(screen.getByTestId("loading")).toHaveTextContent("true")
    expect(screen.getByTestId("strokes")).toHaveTextContent("12 strokes")
    expect(screen.getByTestId("strokes")).not.toHaveTextContent("12 trazos")

    await act(async () => {
      corePending.get("ja")!(ja)
      readerPending.get("ja")!(readerJa)
    })
    expect(screen.getByTestId("loading")).toHaveTextContent("false")
    expect(screen.getByTestId("strokes")).toHaveTextContent("12画")

    // Switch back to EN, then rapidly to ES: stale EN reader load must be ignored.
    act(() => screen.getByText("Switch EN").click())
    expect(screen.getByTestId("loading")).toHaveTextContent("true")
    expect(screen.getByTestId("strokes")).toHaveTextContent("12画")

    act(() => screen.getByText("Switch ES").click())
    expect(screen.getByTestId("loading")).toHaveTextContent("false")
    expect(screen.getByTestId("strokes")).toHaveTextContent("12 trazos")

    await act(async () => {
      corePending.get("en")!(en)
      readerPending.get("en")!(readerEn)
    })
    expect(screen.getByTestId("strokes")).toHaveTextContent("12 trazos")
  })
})

function LanguageSwitchProbe() {
  const { setLang, isLoading } = useI18n()
  return (
    <div>
      <output data-testid="title-loading">{String(isLoading)}</output>
      <button onClick={() => setLang("es")}>Lang ES</button>
      <button onClick={() => setLang("en")}>Lang EN</button>
      <button onClick={() => setLang("ja")}>Lang JA</button>
    </div>
  )
}

describe("localized document.title sync in I18nProvider", () => {
  it("maps known routes (with or without trailing slashes) and returns null for unknown paths", () => {
    expect(resolveRoutePageTitleKey("/")).toBe("pageTitle.home")
    expect(resolveRoutePageTitleKey("/words")).toBe("pageTitle.words")
    expect(resolveRoutePageTitleKey("/words/")).toBe("pageTitle.words")
    expect(resolveRoutePageTitleKey("/kanji")).toBe("pageTitle.kanji")
    expect(resolveRoutePageTitleKey("/numbers")).toBe("pageTitle.numbers")
    expect(resolveRoutePageTitleKey("/dates")).toBe("pageTitle.dates")
    expect(resolveRoutePageTitleKey("/analyzer")).toBe("pageTitle.analyzer")
    expect(resolveRoutePageTitleKey("/unknown-route")).toBeNull()
    expect(resolveRoutePageTitleKey(null)).toBeNull()
  })

  it("syncs document.title across all normal routes and language switches", async () => {
    const routes = [
      { path: "/", key: "pageTitle.home" as const },
      { path: "/words", key: "pageTitle.words" as const },
      { path: "/kanji", key: "pageTitle.kanji" as const },
      { path: "/numbers", key: "pageTitle.numbers" as const },
      { path: "/dates", key: "pageTitle.dates" as const },
      { path: "/analyzer", key: "pageTitle.analyzer" as const },
    ]

    const { rerender } = render(
      <PathnameContext value="/">
        <I18nProvider initialLang="es">
          <LanguageSwitchProbe />
        </I18nProvider>
      </PathnameContext>,
    )

    for (const { path: routePath, key } of routes) {
      rerender(
        <PathnameContext value={routePath}>
          <I18nProvider initialLang="es">
            <LanguageSwitchProbe />
          </I18nProvider>
        </PathnameContext>,
      )
      expect(document.title).toBe(formatPageTitle(key, es[key]))
    }

    act(() => screen.getByText("Lang EN").click())
    await waitFor(() => expect(document.title).toBe(formatPageTitle("pageTitle.analyzer", en["pageTitle.analyzer"])))

    act(() => screen.getByText("Lang JA").click())
    await waitFor(() => expect(document.title).toBe(formatPageTitle("pageTitle.analyzer", ja["pageTitle.analyzer"])))

    rerender(
      <PathnameContext value="/words">
        <I18nProvider initialLang="es">
          <LanguageSwitchProbe />
        </I18nProvider>
      </PathnameContext>,
    )
    expect(document.title).toBe(formatPageTitle("pageTitle.words", ja["pageTitle.words"]))
  })

  it("waits for async locale catalogs to load before updating document.title", async () => {
    const pending = new Map<Language, (messages: Record<string, string>) => void>()
    const loader = (lang: Language) => new Promise<Record<string, string>>((resolve) => pending.set(lang, resolve))

    document.title = "Words Practice — Kana Romaji Drills | Nihongo Renshū"

    render(
      <PathnameContext value="/words">
        <I18nProvider initialLang="en" translationLoader={loader}>
          <LanguageSwitchProbe />
        </I18nProvider>
      </PathnameContext>,
    )

    // While English is still loading, Spanish fallback text must not overwrite the SSR title.
    expect(screen.getByTestId("title-loading")).toHaveTextContent("true")
    expect(document.title).toBe("Words Practice — Kana Romaji Drills | Nihongo Renshū")

    await act(async () => {
      pending.get("en")!(en)
    })
    expect(screen.getByTestId("title-loading")).toHaveTextContent("false")
    expect(document.title).toBe("Romaji Practice | Nihongo Renshū")

    // Switching to Japanese keeps the current English title until ja.json resolves.
    act(() => screen.getByText("Lang JA").click())
    expect(screen.getByTestId("title-loading")).toHaveTextContent("true")
    expect(document.title).toBe("Romaji Practice | Nihongo Renshū")

    await act(async () => {
      pending.get("ja")!(ja)
    })
    expect(screen.getByTestId("title-loading")).toHaveTextContent("false")
    expect(document.title).toBe("ローマ字練習 | Nihongo Renshū")
  })

  it("re-applies the localized title if streaming metadata overwrites document.head <title>", async () => {
    render(
      <PathnameContext value="/words">
        <I18nProvider initialLang="es">
          <LanguageSwitchProbe />
        </I18nProvider>
      </PathnameContext>,
    )
    expect(document.title).toBe("Práctica de Rōmaji | Nihongo Renshū")

    // Simulate Next.js streaming metadata inserting a static English <title> before the existing <title> in <head>.
    const titleEl = document.createElement("title")
    titleEl.textContent = "Words Practice — Kana Romaji Drills | Nihongo Renshū"
    document.head.prepend(titleEl)

    try {
      expect(document.title).toBe("Words Practice — Kana Romaji Drills | Nihongo Renshū")
      await waitFor(() => expect(document.title).toBe("Práctica de Rōmaji | Nihongo Renshū"))
    } finally {
      titleEl.remove()
    }
  })
})
