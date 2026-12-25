import fs from "node:fs"
import path from "node:path"
import { resolveReaderDataDir } from "../src/features/reader/lib/data-manifest.server"
import { toHiragana } from "wanakana"
import type { KanjiEntry } from "../src/types/japanese"

export type ReaderKanjiTuple = [
  char: string,
  meanings: string[],
  onyomi: string[],
  kunyomi: string[],
  strokeCount: number,
  grade: number | null,
  jlpt: string,
]

export type ReaderWordSense = [pos: string[], glosses: string[], notes: string[]]

export type ReaderWordTuple = [
  kanji: string[],
  kana: string[],
  senses: ReaderWordSense[],
  flags: number,
  jlpt: string,
  searchOnly?: string[],
]

export interface KanjiOverride {
  reading: string
  meaning_en: string
  meaning_es?: string
}

export type KanjiOverridesMap = Readonly<Record<string, KanjiOverride>>

export interface IndexedDirectWord {
  glosses: string[]
  jlpt: string
  affixOnly: boolean
}

export interface IndexedCompoundWord {
  reading: string
  weight: number
}

export interface CommonWordIndex {
  direct: Map<string, IndexedDirectWord[]>
  startCompounds: Map<string, IndexedCompoundWord[]>
  endCompounds: Map<string, IndexedCompoundWord[]>
}

export type JlptTag = "jlpt-n5" | "jlpt-n4" | "jlpt-n3" | "jlpt-n2" | "jlpt-n1"

const COUNTER_PREFIX = /^counter\b/i
const ABBREV_SUFFIX = /\.$/
const NUMERIC_GLOSS = /^[\d,]+$/
const SINGLE_KANJI_OR_OKURIGANA_RE = /^\p{Script=Han}[\u3041-\u3096]*$/u
const HAN_CHAR_RE = /\p{Script=Han}/u
const AFFIX_ONLY_POS = new Set(["suffix", "prefix", "noun prefix", "noun suffix", "counter"])
const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "of",
  "in",
  "on",
  "at",
  "to",
  "be",
  "is",
  "a",
  "an",
  "or",
  "by",
])

const JLPT_DIRECT_SCORE: Readonly<Record<string, number>> = {
  N5: 500,
  N4: 400,
  N3: 300,
  N2: 200,
  N1: 100,
}

const JLPT_COMPOUND_WEIGHT: Readonly<Record<string, number>> = {
  N5: 5,
  N4: 4,
  N3: 3,
  N2: 2,
  N1: 1,
}

export function deriveMeaningEn(meanings: readonly string[]): string {
  const cleaned = meanings.map(meaning => meaning.trim()).filter(Boolean)
  if (!cleaned.length) {
    throw new Error("KANJIDIC2 entry is missing English meanings")
  }
  const nonAffix = cleaned.filter(
    meaning => !meaning.startsWith("-") && !meaning.endsWith("-") && !COUNTER_PREFIX.test(meaning),
  )
  const nonAbbrev = nonAffix.find(meaning => !ABBREV_SUFFIX.test(meaning))
  return nonAbbrev ?? nonAffix[0] ?? cleaned[0]!
}

function cleanReading(raw: string): string {
  return toHiragana(raw.replace(/[.-]/g, "").trim())
}

export function deriveReading(
  onyomi: readonly string[],
  kunyomi: readonly string[],
): string {
  const nonAffixKun = kunyomi.find(r => !r.startsWith("-") && !r.endsWith("-"))
  const candidates = [nonAffixKun, ...kunyomi, ...onyomi].filter(
    (value): value is string => Boolean(value),
  )
  for (const candidate of candidates) {
    const cleaned = cleanReading(candidate)
    if (cleaned) return cleaned
  }
  throw new Error("KANJIDIC2 entry is missing usable readings")
}

function normalizeGloss(gloss: string): string {
  return gloss
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/^\s*to\s+/, "")
    .replace(/[^\p{L}\p{N}'-]+/gu, " ")
    .trim()
}

function stemWord(word: string): string {
  if (word.length > 4 && word.endsWith("ing")) return word.slice(0, -3)
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`
  if (word.length > 3 && word.endsWith("es") && /(s|x|z|ch|sh)es$/.test(word)) {
    return word.slice(0, -2)
  }
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1)
  return word
}

function tokenizeGloss(gloss: string): string[] {
  const normalized = normalizeGloss(gloss)
  if (!normalized) return []
  return normalized
    .split(/\s+/)
    .filter(token => token.length > 1 && !STOP_WORDS.has(token))
    .map(stemWord)
}

function isAffixOnlyWord(senses: readonly ReaderWordSense[]): boolean {
  const allPos = senses.flatMap(sense => sense[0])
  return allPos.length > 0 && allPos.every(pos => AFFIX_ONLY_POS.has(pos))
}

export function buildCommonWordIndex(wordsCommon: readonly ReaderWordTuple[]): CommonWordIndex {
  const direct = new Map<string, IndexedDirectWord[]>()
  const startCompounds = new Map<string, IndexedCompoundWord[]>()
  const endCompounds = new Map<string, IndexedCompoundWord[]>()

  for (const word of wordsCommon) {
    const [kanjiForms, kanaReadings, senses, _flags, jlpt] = word
    const glosses = senses.flatMap(sense => sense[1])
    const affixOnly = isAffixOnlyWord(senses)
    const normalizedJlpt = (jlpt ?? "").trim().toUpperCase()
    const weight = JLPT_COMPOUND_WEIGHT[normalizedJlpt] ?? 1

    for (const rawReading of kanaReadings) {
      const reading = toHiragana(rawReading.trim())
      if (!reading) continue

      for (const form of kanjiForms) {
        if (SINGLE_KANJI_OR_OKURIGANA_RE.test(form)) {
          const key = `${form}\t${reading}`
          const list = direct.get(key)
          const entry: IndexedDirectWord = { glosses, jlpt: normalizedJlpt, affixOnly }
          if (list) list.push(entry)
          else direct.set(key, [entry])
        }

        if (form.length >= 2) {
          const first = form[0]!
          const last = form[form.length - 1]!
          if (HAN_CHAR_RE.test(first)) {
            const list = startCompounds.get(first)
            const entry: IndexedCompoundWord = { reading, weight }
            if (list) list.push(entry)
            else startCompounds.set(first, [entry])
          }
          if (HAN_CHAR_RE.test(last)) {
            const list = endCompounds.get(last)
            const entry: IndexedCompoundWord = { reading, weight }
            if (list) list.push(entry)
            else endCompounds.set(last, [entry])
          }
        }
      }
    }
  }

  return { direct, startCompounds, endCompounds }
}

export function alignMeaningWithGlosses(
  meanings: readonly string[],
  jmdictGlosses: readonly string[],
): { meaning: string; score: number } | null {
  const cleaned = meanings.map(meaning => meaning.trim()).filter(Boolean)
  if (!cleaned.length || !jmdictGlosses.length) return null

  const eligible = cleaned.filter(
    meaning =>
      !meaning.startsWith("-") &&
      !meaning.endsWith("-") &&
      !COUNTER_PREFIX.test(meaning) &&
      !ABBREV_SUFFIX.test(meaning),
  )
  const pool = eligible.length ? eligible : cleaned

  let bestMeaning: string | null = null
  let bestScore = 0

  for (let gi = 0; gi < jmdictGlosses.length; gi++) {
    const jmdictGloss = jmdictGlosses[gi]!
    const jNorm = normalizeGloss(jmdictGloss)
    if (!jNorm) continue
    const jTokens = new Set(tokenizeGloss(jmdictGloss))
    const posBonus = Math.max(0, 20 - gi * 2)

    for (let mi = 0; mi < pool.length; mi++) {
      const candidateMeaning = pool[mi]!
      const mNorm = normalizeGloss(candidateMeaning)
      if (!mNorm) continue

      const mTokens = tokenizeGloss(candidateMeaning)
      const numericPenalty = NUMERIC_GLOSS.test(candidateMeaning) ? -25 : 0
      const meaningOrderBonus = Math.max(0, 10 - mi)

      let matchScore = 0
      if (mNorm === jNorm || stemWord(mNorm) === stemWord(jNorm)) {
        matchScore = 100 + posBonus + meaningOrderBonus + numericPenalty
      } else if (mTokens.length > 0) {
        const shared = mTokens.filter(token => jTokens.has(token)).length
        if (shared > 0) {
          matchScore = 40 + (shared / mTokens.length) * 30 + posBonus + meaningOrderBonus + numericPenalty
        }
      }

      if (matchScore > bestScore) {
        bestScore = matchScore
        bestMeaning = candidateMeaning
      }
    }
  }

  return bestMeaning ? { meaning: bestMeaning, score: bestScore } : null
}

export function deriveAlignedEntry(
  char: string,
  meanings: readonly string[],
  onyomi: readonly string[],
  kunyomi: readonly string[],
  wordIndex: CommonWordIndex,
): { reading: string; meaningEn: string } {
  interface ReadingCandidate {
    reading: string
    surface: string
    kind: "kun" | "on"
    order: number
  }

  const candidates: ReadingCandidate[] = []

  kunyomi.forEach((raw, idx) => {
    if (raw.startsWith("-") || raw.endsWith("-")) return
    const dotIdx = raw.indexOf(".")
    const surface = dotIdx >= 0 ? `${char}${raw.slice(dotIdx + 1).replace(/\./g, "")}` : char
    const reading = cleanReading(raw)
    if (!reading) return
    candidates.push({ reading, surface, kind: "kun", order: idx })
  })

  onyomi.forEach((raw, idx) => {
    if (raw.startsWith("-") || raw.endsWith("-")) return
    const reading = cleanReading(raw)
    if (!reading) return
    candidates.push({ reading, surface: char, kind: "on", order: 100 + idx })
  })

  let best: {
    candidate: ReadingCandidate
    score: number
    aligned: { meaning: string; score: number } | null
  } | null = null

  for (const candidate of candidates) {
    const directMatches = wordIndex.direct.get(`${candidate.surface}\t${candidate.reading}`)
    let score = 0
    let aligned: { meaning: string; score: number } | null = null

    if (directMatches && directMatches.length > 0) {
      let bestDirectScore = -1
      for (const match of directMatches) {
        const jlptScore = JLPT_DIRECT_SCORE[match.jlpt] ?? 50
        const meaningAlignment = alignMeaningWithGlosses(meanings, match.glosses)
        const affixPenalty = match.affixOnly ? -600 : 0
        const alignBonus = meaningAlignment ? 80 : 0
        const standaloneBonus = candidate.surface === char ? 20 : 0
        const kunBonus = candidate.kind === "kun" ? 10 : 0
        const candidateScore =
          1000 + jlptScore + alignBonus + affixPenalty + standaloneBonus + kunBonus

        if (candidateScore > bestDirectScore) {
          bestDirectScore = candidateScore
          aligned = meaningAlignment
        }
      }
      score = bestDirectScore
    } else {
      let compoundScore = 0
      for (const compound of wordIndex.startCompounds.get(char) ?? []) {
        if (
          compound.reading.startsWith(candidate.reading) &&
          compound.reading.length > candidate.reading.length
        ) {
          compoundScore += compound.weight
        }
      }
      for (const compound of wordIndex.endCompounds.get(char) ?? []) {
        if (
          compound.reading.endsWith(candidate.reading) &&
          compound.reading.length > candidate.reading.length
        ) {
          compoundScore += compound.weight
        }
      }
      if (compoundScore > 0) {
        score = Math.min(499, compoundScore * 5)
      }
    }

    if (
      !best ||
      score > best.score ||
      (score === best.score && candidate.order < best.candidate.order)
    ) {
      best = { candidate, score, aligned }
    }
  }

  const reading = best && best.score > 0 ? best.candidate.reading : deriveReading(onyomi, kunyomi)
  const meaningEn = best?.aligned?.meaning ?? deriveMeaningEn(meanings)
  return { reading, meaningEn }
}

export function resolveJlptLevel(
  char: string,
  kanjidicJlpt: string,
  n3Set: ReadonlySet<string>,
): JlptTag {
  const normalized = kanjidicJlpt.trim().toUpperCase()
  if (normalized === "N5") return "jlpt-n5"
  if (normalized === "N4") return "jlpt-n4"
  if (normalized === "N3") return "jlpt-n3"
  if (normalized === "N2") return n3Set.has(char) ? "jlpt-n3" : "jlpt-n2"
  return "jlpt-n1"
}

export function buildKanjiRecords(
  readerKanji: readonly ReaderKanjiTuple[],
  n3Chars: readonly string[],
  spanishGlosses: Readonly<Record<string, string>>,
  wordsCommon: readonly ReaderWordTuple[] = [],
  overrides: KanjiOverridesMap = {},
): KanjiEntry[] {
  const n3Set = new Set(n3Chars)
  const wordIndex = buildCommonWordIndex(wordsCommon)

  return readerKanji.map(([char, meanings, onyomi, kunyomi, _strokeCount, _grade, jlpt]) => {
    const aligned = deriveAlignedEntry(char, meanings, onyomi, kunyomi, wordIndex)
    const override = overrides[char]
    const meaningEn = override?.meaning_en.trim() || aligned.meaningEn
    const reading = override?.reading.trim() || aligned.reading
    const resolvedJlpt = resolveJlptLevel(char, jlpt ?? "", n3Set)
    const meaningEs = override?.meaning_es?.trim() || spanishGlosses[char]?.trim()

    const entry: KanjiEntry = {
      char,
      meaning_en: meaningEn,
      ...(meaningEs ? { meaning_es: meaningEs } : {}),
      reading,
      jlpt: resolvedJlpt,
    }
    return entry
  })
}

async function readOptionalJson<T>(filePath: string, fallback: T): Promise<T> {
  if (!fs.existsSync(filePath)) return fallback
  const raw = await fs.promises.readFile(filePath, "utf8")
  return JSON.parse(raw) as T
}

export async function buildKanjiSet(baseDir: string = process.cwd()): Promise<{
  outputPath: string
  versionUsed: string
  entries: KanjiEntry[]
}> {
  const readerDataDir = resolveReaderDataDir(baseDir)
  const readerKanjiPath = path.join(readerDataDir, "kanji.json")
  if (!fs.existsSync(readerKanjiPath)) {
    throw new Error(
      `Missing ${readerKanjiPath}. Run "bun run reader:data" before building kanji datasets.`,
    )
  }

  const readerWordsCommonPath = path.join(readerDataDir, "words-common.json")
  const dataDir = path.join(baseDir, "data")
  const n3Path = path.join(dataDir, "kanji-jlpt-n3.json")
  const spanishGlossesPath = path.join(dataDir, "kanji-glosses-es.json")
  const overridesPath = path.join(dataDir, "kanji-overrides.json")

  const [readerRaw, n3Raw, spanishRaw, wordsCommon, overrides] = await Promise.all([
    fs.promises.readFile(readerKanjiPath, "utf8"),
    fs.promises.readFile(n3Path, "utf8"),
    fs.promises.readFile(spanishGlossesPath, "utf8"),
    readOptionalJson<ReaderWordTuple[]>(readerWordsCommonPath, []),
    readOptionalJson<Record<string, KanjiOverride>>(overridesPath, {}),
  ])

  const readerKanji = JSON.parse(readerRaw) as ReaderKanjiTuple[]
  const n3Chars = JSON.parse(n3Raw) as string[]
  const spanishGlosses = JSON.parse(spanishRaw) as Record<string, string>

  const entries = buildKanjiRecords(readerKanji, n3Chars, spanishGlosses, wordsCommon, overrides)
  const versionUsed = process.env.KANJISET_VERSION?.trim() || "v1"
  const outputPath = path.join(dataDir, `kanjiset-${versionUsed}.json`)

  await fs.promises.mkdir(dataDir, { recursive: true })
  await fs.promises.writeFile(outputPath, `${JSON.stringify(entries, null, 2)}\n`, "utf8")

  const countsByLevel = entries.reduce<Record<string, number>>((acc, entry) => {
    const key = entry.jlpt ?? "none"
    acc[key] = (acc[key] ?? 0) + 1
    return acc
  }, {})
  const withSpanish = entries.filter(entry => Boolean(entry.meaning_es)).length
  const overrideCount = Object.keys(overrides).length

  console.log("=== Kanji Dataset Build (Offline KANJIDIC2 + JMdict Alignment) ===")
  console.log(`Output: ${outputPath} (version: ${versionUsed}, total: ${entries.length})`)
  console.log(
    `Levels → N5: ${countsByLevel["jlpt-n5"] ?? 0} | N4: ${countsByLevel["jlpt-n4"] ?? 0} | ` +
      `N3: ${countsByLevel["jlpt-n3"] ?? 0} | N2: ${countsByLevel["jlpt-n2"] ?? 0} | N1: ${countsByLevel["jlpt-n1"] ?? 0}`,
  )
  console.log(
    `JMdict common words: ${wordsCommon.length} | Curated overrides: ${overrideCount} | Spanish glosses: ${withSpanish}/${entries.length}`,
  )

  return { outputPath, versionUsed, entries }
}

if (import.meta.main) {
  buildKanjiSet().catch(err => {
    console.error("Failed to build kanjiset", err)
    process.exit(1)
  })
}
