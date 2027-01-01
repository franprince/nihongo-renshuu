import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
    buildKanjiRecords,
    type KanjiOverride,
    type ReaderKanjiTuple,
    type ReaderWordTuple,
} from "../../../../../scripts/build-kanjiset"
import { isValidKanjiEntry } from "@/lib/review-deck"
import { resolveReaderDataDir } from "@/features/reader/lib/data-manifest.server"
import type { KanjiEntry } from "@/types/japanese"

const ROOT = path.resolve(import.meta.dir, "../../../../..")
const LEVELS = ["n5", "n4", "n3", "n2", "n1"] as const
const HIRAGANA_READING_RE = /^[\u3041-\u3096ー]+$/

function readJson<T>(relativePath: string): T {
    return JSON.parse(readFileSync(path.join(ROOT, relativePath), "utf8")) as T
}

const readerDataDir = resolveReaderDataDir(ROOT)
const readerKanji = JSON.parse(readFileSync(path.join(readerDataDir, "kanji.json"), "utf8")) as ReaderKanjiTuple[]
const readerWordsCommon = JSON.parse(readFileSync(path.join(readerDataDir, "words-common.json"), "utf8")) as ReaderWordTuple[]
const kanjiOverrides = readJson<Record<string, KanjiOverride>>("data/kanji-overrides.json")
const joyoSet = new Set(readerKanji.map(entry => entry[0]))
const authoritativeN5Set = new Set(
    readerKanji.filter(entry => entry[6] === "N5").map(entry => entry[0]),
)

const levelDatasets = Object.fromEntries(
    LEVELS.map(level => [level, readJson<KanjiEntry[]>(`public/kanji-${level}.json`)]),
) as Record<(typeof LEVELS)[number], KanjiEntry[]>

describe("kanji level datasets integrity", () => {
    it("publishes the complete offline build with Spanish meanings for retained characters", () => {
        const glosses = readJson<Record<string, string>>("data/kanji-glosses-es.json")
        const n3 = readJson<string[]>("data/kanji-jlpt-n3.json")
        const records = buildKanjiRecords(readerKanji, n3, glosses, readerWordsCommon, kanjiOverrides)
        expect(records).toEqual(readJson<KanjiEntry[]>("data/kanjiset-v1.json"))
        expect(records).toHaveLength(2136)
        expect(new Set(n3).size).toBe(367)
        expect(n3).toHaveLength(367)
        const n2Source = new Set(readerKanji.filter(row => row[6] === "N2").map(row => row[0]))
        expect(n3.every(char => n2Source.has(char))).toBe(true)
        expect(records.filter(record => record.meaning_es?.trim()).length).toBeGreaterThanOrEqual(1019)
        expect(glosses).toMatchObject({ 愛: "amor", 胃: "estómago", 頭: "cabeza" })
        for (const level of LEVELS) {
            expect(levelDatasets[level]).toEqual(records.filter(record => record.jlpt === `jlpt-${level}`))
        }
    })

    it("validates that every curated override key is in the Joyo set and uses a pure hiragana reading", () => {
        const entries = Object.entries(kanjiOverrides)
        expect(entries.length).toBeGreaterThan(0)

        for (const [char, override] of entries) {
            expect(joyoSet.has(char)).toBe(true)
            expect(typeof override.reading).toBe("string")
            expect(HIRAGANA_READING_RE.test(override.reading)).toBe(true)
            expect(typeof override.meaning_en).toBe("string")
            expect(override.meaning_en.trim().length).toBeGreaterThan(0)
            if (override.meaning_es !== undefined) {
                expect(override.meaning_es.trim().length).toBeGreaterThan(0)
            }
        }
    })

    it("matches exact authoritative KANJIDIC2 N5 membership in public/kanji-n5.json", () => {
        const n5Entries = levelDatasets.n5
        const n5Chars = new Set(n5Entries.map(entry => entry.char))

        expect(authoritativeN5Set.size).toBe(103)
        expect(n5Entries.length).toBe(103)
        expect(n5Chars).toEqual(authoritativeN5Set)

        for (const archaic of ["弌", "伍", "捌", "會", "强", "學"]) {
            expect(n5Chars.has(archaic)).toBe(false)
        }

        const previouslyDroppedNullN5 = [
            "安", "飲", "見", "言", "古", "出", "少", "食",
            "多", "大", "天", "電", "入", "父", "母", "毎",
        ]
        for (const char of previouslyDroppedNullN5) {
            expect(n5Chars.has(char)).toBe(true)
        }
    })

    it("contains zero non-Joyo characters and no duplicates across all five JLPT level files", () => {
        const seen = new Set<string>()

        for (const level of LEVELS) {
            const entries = levelDatasets[level]
            expect(Array.isArray(entries)).toBe(true)
            expect(entries.length).toBeGreaterThan(0)

            for (const entry of entries) {
                expect(joyoSet.has(entry.char)).toBe(true)
                expect(seen.has(entry.char)).toBe(false)
                seen.add(entry.char)
                expect(entry.jlpt).toBe(`jlpt-${level}`)
            }
        }

        expect(seen.size).toBe(joyoSet.size)
    })

    it("ensures every entry across all five level files has valid schema, pure hiragana reading, and non-empty English meaning", () => {
        for (const level of LEVELS) {
            for (const entry of levelDatasets[level]) {
                expect(isValidKanjiEntry(entry)).toBe(true)
                expect(typeof entry.meaning_en).toBe("string")
                expect(entry.meaning_en!.trim().length).toBeGreaterThan(0)
                expect(typeof entry.reading).toBe("string")
                expect(entry.reading!.trim().length).toBeGreaterThan(0)
                expect(HIRAGANA_READING_RE.test(entry.reading!)).toBe(true)
            }
        }
    })

    it("provides valid curated Spanish glosses for all 103 N5 entries and accurate core definitions", () => {
        const n5ByChar = new Map(levelDatasets.n5.map(entry => [entry.char, entry]))

        for (const entry of levelDatasets.n5) {
            expect(typeof entry.meaning_es).toBe("string")
            expect(entry.meaning_es!.trim().length).toBeGreaterThan(0)
        }

        for (const char of ["飲", "古", "少", "読", "立"]) {
            expect(n5ByChar.get(char)?.meaning_es?.trim().length).toBeGreaterThan(0)
        }

        expect(n5ByChar.get("人")).toMatchObject({
            char: "人",
            meaning_en: "person",
            meaning_es: "persona",
            jlpt: "jlpt-n5",
        })
        expect(n5ByChar.get("日")).toMatchObject({
            char: "日",
            meaning_en: "day",
            jlpt: "jlpt-n5",
        })

        const n4ByChar = new Map(levelDatasets.n4.map(entry => [entry.char, entry]))
        expect(n4ByChar.get("頭")).toMatchObject({
            char: "頭",
            meaning_en: "head",
            meaning_es: "cabeza",
            jlpt: "jlpt-n4",
        })
    })

    it("keeps all 28 audited N5 kanji aligned with modern beginner readings and glosses", () => {
        const n5ByChar = new Map(levelDatasets.n5.map(entry => [entry.char, entry]))
        const expectedAuditedN5: Record<string, { reading: string; meaning_en: string; meaning_es: string }> = {
            天: { reading: "てん", meaning_en: "sky", meaning_es: "cielo" },
            万: { reading: "まん", meaning_en: "ten thousand", meaning_es: "diez mil" },
            百: { reading: "ひゃく", meaning_en: "hundred", meaning_es: "cien" },
            千: { reading: "せん", meaning_en: "thousand", meaning_es: "mil" },
            午: { reading: "ご", meaning_en: "noon", meaning_es: "mediodía" },
            気: { reading: "き", meaning_en: "spirit", meaning_es: "espíritu, energía" },
            魚: { reading: "さかな", meaning_en: "fish", meaning_es: "pez, pescado" },
            食: { reading: "たべる", meaning_en: "eat", meaning_es: "comer, comida" },
            毎: { reading: "まい", meaning_en: "every", meaning_es: "cada" },
            入: { reading: "はいる", meaning_en: "enter", meaning_es: "entrar" },
            半: { reading: "はん", meaning_en: "half", meaning_es: "mitad" },
            二: { reading: "に", meaning_en: "two", meaning_es: "dos" },
            三: { reading: "さん", meaning_en: "three", meaning_es: "tres" },
            四: { reading: "よん", meaning_en: "four", meaning_es: "cuatro" },
            五: { reading: "ご", meaning_en: "five", meaning_es: "cinco" },
            六: { reading: "ろく", meaning_en: "six", meaning_es: "seis" },
            八: { reading: "はち", meaning_en: "eight", meaning_es: "ocho" },
            九: { reading: "きゅう", meaning_en: "nine", meaning_es: "nueve" },
            空: { reading: "そら", meaning_en: "sky", meaning_es: "cielo" },
            校: { reading: "こう", meaning_en: "school", meaning_es: "escuela" },
            安: { reading: "やすい", meaning_en: "cheap", meaning_es: "barato, tranquilo" },
            本: { reading: "ほん", meaning_en: "book", meaning_es: "libro" },
            社: { reading: "しゃ", meaning_en: "company", meaning_es: "empresa, sociedad" },
            分: { reading: "ふん", meaning_en: "minute", meaning_es: "minuto" },
            円: { reading: "えん", meaning_en: "yen", meaning_es: "yen, círculo" },
            後: { reading: "うしろ", meaning_en: "behind", meaning_es: "detrás" },
            語: { reading: "ご", meaning_en: "language", meaning_es: "idioma, palabra" },
            話: { reading: "はなし", meaning_en: "talk", meaning_es: "hablar, historia" },
        }

        expect(Object.keys(expectedAuditedN5)).toHaveLength(28)
        for (const [char, expected] of Object.entries(expectedAuditedN5)) {
            expect(n5ByChar.get(char)).toMatchObject({
                char,
                ...expected,
                jlpt: "jlpt-n5",
            })
        }
    })

    it("resolves the 9 spot-checked N4 kanji to non-archaic readings aligned to their glosses", () => {
        const n4ByChar = new Map(levelDatasets.n4.map(entry => [entry.char, entry]))
        const expectedSampledN4: Record<string, { reading: string; meaning_en: string; meaning_es: string }> = {
            英: { reading: "えい", meaning_en: "English", meaning_es: "Inglaterra, inglés" },
            銀: { reading: "ぎん", meaning_en: "silver", meaning_es: "plata" },
            医: { reading: "い", meaning_en: "medicine", meaning_es: "médico, medicina" },
            館: { reading: "かん", meaning_en: "building", meaning_es: "edificio" },
            業: { reading: "ぎょう", meaning_en: "business", meaning_es: "negocio, profesión" },
            理: { reading: "り", meaning_en: "reason", meaning_es: "razón, lógica" },
            便: { reading: "たより", meaning_en: "letter", meaning_es: "conveniencia, correo" },
            度: { reading: "たび", meaning_en: "time", meaning_es: "grado, vez" },
            院: { reading: "いん", meaning_en: "institution", meaning_es: "institución, templo" },
        }

        expect(Object.keys(expectedSampledN4)).toHaveLength(9)
        for (const [char, expected] of Object.entries(expectedSampledN4)) {
            expect(n4ByChar.get(char)).toMatchObject({
                char,
                ...expected,
                jlpt: "jlpt-n4",
            })
        }
    })
})
