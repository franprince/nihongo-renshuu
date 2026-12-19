import { describe, expect, it } from "bun:test"
import { resolveKanjiMeaning } from "@/lib/japanese/kanji"
import type { KanjiEntry } from "@/types/japanese"

describe("resolveKanjiMeaning", () => {
  const bothMeanings: KanjiEntry = {
    char: "水",
    reading: "みず",
    meaning_en: "water",
    meaning_es: "agua",
  }
  const enOnly: KanjiEntry = {
    char: "嵐",
    reading: "あらし",
    meaning_en: "storm",
  }
  const esOnly: KanjiEntry = {
    char: "木",
    reading: "き",
    meaning_es: "árbol",
  }
  const neither: KanjiEntry = {
    char: "空",
    reading: "そら",
  }
  const emptyStrings: KanjiEntry = {
    char: "無",
    reading: "む",
    meaning_en: "",
    meaning_es: "",
  }

  describe("es locale", () => {
    it("uses meaning_es with no lang override and no English fallback when both exist", () => {
      expect(resolveKanjiMeaning(bothMeanings, "es")).toEqual({
        text: "agua",
        usedEnglishFallback: false,
      })
      expect(resolveKanjiMeaning(bothMeanings, "es", { fallbackToSpanish: false })).toEqual({
        text: "agua",
        usedEnglishFallback: false,
      })
    })

    it("falls back to meaning_en with lang='en' and usedEnglishFallback=true when meaning_es is absent", () => {
      expect(resolveKanjiMeaning(enOnly, "es")).toEqual({
        text: "storm",
        lang: "en",
        usedEnglishFallback: true,
      })
      expect(resolveKanjiMeaning(enOnly, "es", { fallbackToSpanish: false })).toEqual({
        text: "storm",
        lang: "en",
        usedEnglishFallback: true,
      })
    })

    it("uses meaning_es when only meaning_es is present", () => {
      expect(resolveKanjiMeaning(esOnly, "es")).toEqual({
        text: "árbol",
        usedEnglishFallback: false,
      })
      expect(resolveKanjiMeaning(esOnly, "es", { fallbackToSpanish: false })).toEqual({
        text: "árbol",
        usedEnglishFallback: false,
      })
    })

    it("returns empty result with usedEnglishFallback=false when meanings are absent or empty", () => {
      expect(resolveKanjiMeaning(neither, "es")).toEqual({ usedEnglishFallback: false })
      expect(resolveKanjiMeaning(emptyStrings, "es")).toEqual({ usedEnglishFallback: false })
      expect(resolveKanjiMeaning(emptyStrings, "es", { fallbackToSpanish: false })).toEqual({
        usedEnglishFallback: false,
      })
    })
  })

  describe("en locale", () => {
    it("uses meaning_en with no lang override when present", () => {
      expect(resolveKanjiMeaning(bothMeanings, "en")).toEqual({
        text: "water",
        lang: undefined,
        usedEnglishFallback: false,
      })
      expect(resolveKanjiMeaning(enOnly, "en")).toEqual({
        text: "storm",
        lang: undefined,
        usedEnglishFallback: false,
      })
      expect(resolveKanjiMeaning(bothMeanings, "en", { fallbackToSpanish: false })).toEqual({
        text: "water",
        lang: undefined,
        usedEnglishFallback: false,
      })
    })

    it("falls back to meaning_es with lang='es' by default when meaning_en is absent", () => {
      expect(resolveKanjiMeaning(esOnly, "en")).toEqual({
        text: "árbol",
        lang: "es",
        usedEnglishFallback: false,
      })
      expect(resolveKanjiMeaning(esOnly, "en", { fallbackToSpanish: true })).toEqual({
        text: "árbol",
        lang: "es",
        usedEnglishFallback: false,
      })
    })

    it("omits Spanish fallback when fallbackToSpanish is false", () => {
      expect(resolveKanjiMeaning(esOnly, "en", { fallbackToSpanish: false })).toEqual({
        usedEnglishFallback: false,
      })
    })

    it("returns empty result when meanings are absent or empty", () => {
      expect(resolveKanjiMeaning(neither, "en")).toEqual({ usedEnglishFallback: false })
      expect(resolveKanjiMeaning(emptyStrings, "en")).toEqual({ usedEnglishFallback: false })
      expect(resolveKanjiMeaning(neither, "en", { fallbackToSpanish: false })).toEqual({
        usedEnglishFallback: false,
      })
    })
  })

  describe("ja locale", () => {
    it("uses meaning_en tagged with lang='en' and usedEnglishFallback=false when present", () => {
      expect(resolveKanjiMeaning(bothMeanings, "ja")).toEqual({
        text: "water",
        lang: "en",
        usedEnglishFallback: false,
      })
      expect(resolveKanjiMeaning(enOnly, "ja")).toEqual({
        text: "storm",
        lang: "en",
        usedEnglishFallback: false,
      })
      expect(resolveKanjiMeaning(bothMeanings, "ja", { fallbackToSpanish: false })).toEqual({
        text: "water",
        lang: "en",
        usedEnglishFallback: false,
      })
    })

    it("falls back to meaning_es with lang='es' by default when meaning_en is absent", () => {
      expect(resolveKanjiMeaning(esOnly, "ja")).toEqual({
        text: "árbol",
        lang: "es",
        usedEnglishFallback: false,
      })
      expect(resolveKanjiMeaning(esOnly, "ja", { fallbackToSpanish: true })).toEqual({
        text: "árbol",
        lang: "es",
        usedEnglishFallback: false,
      })
    })

    it("omits Spanish fallback when fallbackToSpanish is false", () => {
      expect(resolveKanjiMeaning(esOnly, "ja", { fallbackToSpanish: false })).toEqual({
        usedEnglishFallback: false,
      })
    })

    it("returns empty result when meanings are absent or empty", () => {
      expect(resolveKanjiMeaning(neither, "ja")).toEqual({ usedEnglishFallback: false })
      expect(resolveKanjiMeaning(emptyStrings, "ja")).toEqual({ usedEnglishFallback: false })
      expect(resolveKanjiMeaning(neither, "ja", { fallbackToSpanish: false })).toEqual({
        usedEnglishFallback: false,
      })
    })
  })
})
