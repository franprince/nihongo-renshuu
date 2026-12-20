/** Select a playable question and Guess choices without UI or session effects. */
import type { GameMode, WordsGameType } from "@/types/game"
import type { JapaneseWord, WordFilter } from "@/types/japanese"
import type { Language } from "@/lib/i18n/translations"
import { shuffleArray } from "@/lib/core/random"
import { getCharacterGroups } from "../shared/kana-dictionary-loader"
import { getRandomWord } from "./selection"
import { getRandomCharacter } from "./characters"

const SINGLE_KANA_FALLBACKS = ["a", "i", "u", "e", "o", "ka", "ki", "ku", "ke", "ko", "sa", "shi", "su", "ta", "na", "ha", "ma", "ya", "ra", "wa"] as const
const WORDSET_DISTRACTOR_ATTEMPTS = 8
const CHARACTER_DISTRACTOR_ATTEMPTS = 12

export interface WordQuestionRequest {
  mode: GameMode
  gameType: WordsGameType
  filter: WordFilter
  lang: Language
}
export interface WordQuestion {
  word: JapaneseWord | null
  options: string[] | null
  error?: unknown
}
interface SelectionDeps {
  word: typeof getRandomWord
  character: typeof getRandomCharacter
  random: () => number
}

export interface ReviewGuessOptionsRequest {
  word: JapaneseWord
  reviewQuestions?: readonly WordQuestion[]
  lang: Language
}

export interface ReviewGuessDeps extends SelectionDeps {
  getCharacterGroups: typeof getCharacterGroups
}

function matchesLengthBand(kanaLength: number, targetLength: number, minLength: number, maxLength: number): boolean {
  if (targetLength <= 1) return kanaLength === 1
  return kanaLength >= minLength && kanaLength <= maxLength
}

function synthesizeMultiKanaFallback(targetLength: number, seedIndex: number): string {
  let result = ""
  for (let i = 0; i < targetLength; i++) {
    result += SINGLE_KANA_FALLBACKS[(seedIndex * targetLength + i * 3) % SINGLE_KANA_FALLBACKS.length]!
  }
  return result
}

export async function buildReviewGuessOptions(
  { word, reviewQuestions, lang }: ReviewGuessOptionsRequest,
  deps: ReviewGuessDeps = {
    word: getRandomWord,
    character: getRandomCharacter,
    getCharacterGroups,
    random: Math.random,
  },
): Promise<string[]> {
  const targetLength = word.kana.trim().length
  const isSingleKana = targetLength <= 1
  const minLength = isSingleKana ? 1 : Math.max(2, targetLength - 1)
  const maxLength = isSingleKana ? 1 : targetLength + 1
  const scriptMode: GameMode = word.type === "katakana" ? "katakana" : "hiragana"

  const distractors: string[] = []
  const addDistractor = (candidateRomaji?: string | null): boolean => {
    if (!candidateRomaji) return false
    if (candidateRomaji === word.romaji || distractors.includes(candidateRomaji)) return false
    distractors.push(candidateRomaji)
    return distractors.length >= 2
  }

  // 1. Prefer length-matched distractors from other items in the review deck.
  if (reviewQuestions) {
    for (const q of reviewQuestions) {
      const candidate = q.word
      if (!candidate?.romaji || candidate.romaji === word.romaji) continue
      const candidateLength = candidate.kana.trim().length
      if (!matchesLengthBand(candidateLength, targetLength, minLength, maxLength)) continue
      if (addDistractor(candidate.romaji)) break
    }
  }

  // 2. For multi-kana targets, sample length-matched and script-matched words from the active wordset.
  if (!isSingleKana && distractors.length < 2) {
    let scriptGroupIds: string[] = []
    try {
      const groups = await deps.getCharacterGroups()
      scriptGroupIds = groups.filter((g) => g.type === scriptMode).map((g) => g.id)
    } catch {
      scriptGroupIds = []
    }

    const filter: WordFilter | undefined = scriptGroupIds.length > 0
      ? { selectedGroups: scriptGroupIds, minLength, maxLength }
      : undefined

    if (filter) {
      for (let attempt = 0; attempt < WORDSET_DISTRACTOR_ATTEMPTS && distractors.length < 2; attempt++) {
        try {
          const candidate = await deps.word(scriptMode, filter, lang)
          if (!candidate) break
          const candidateLength = candidate.kana.trim().length
          if (!matchesLengthBand(candidateLength, targetLength, minLength, maxLength)) continue
          addDistractor(candidate.romaji)
        } catch {
          // Silently absorb mobile consent (MOBILE_AUTH_REQUIRED) or offline wordset errors.
          break
        }
      }
    }

    // 3. Offline-safe fallback: synthesize length-matched and script-matched kana strings from local kana dictionary.
    if (distractors.length < 2) {
      const charFilter: WordFilter | undefined = filter
      for (let attempt = 0; attempt < CHARACTER_DISTRACTOR_ATTEMPTS && distractors.length < 2; attempt++) {
        try {
          const candidate = await deps.character(scriptMode, charFilter)
          if (!candidate) break
          const candidateLength = candidate.kana.trim().length
          if (!matchesLengthBand(candidateLength, targetLength, minLength, maxLength)) continue
          addDistractor(candidate.romaji)
        } catch {
          break
        }
      }
    }

    // Final deterministic multi-kana safety net so multi-kana targets never receive single-kana fallbacks.
    let seed = 0
    while (distractors.length < 2 && seed < SINGLE_KANA_FALLBACKS.length) {
      addDistractor(synthesizeMultiKanaFallback(targetLength, seed++))
    }
  }

  // 4. Single-kana fallbacks are used only when the reviewed target itself has a kana length of 1.
  if (isSingleKana) {
    for (const fallback of SINGLE_KANA_FALLBACKS) {
      if (distractors.length >= 2) break
      addDistractor(fallback)
    }
  }

  return shuffleArray([word.romaji, ...distractors], deps.random)
}

export async function loadWordQuestion(
  { mode, gameType, filter, lang }: WordQuestionRequest,
  deps: SelectionDeps = { word: getRandomWord, character: getRandomCharacter, random: Math.random },
): Promise<WordQuestion> {
  let word: JapaneseWord | null = null
  try {
    const single = { ...filter, minLength: 1, maxLength: 1 }
    word = gameType === "words"
      ? await deps.word(mode, filter, lang)
      : await deps.character(mode, gameType === "guess" ? single : filter)
    if (!word || gameType !== "guess") return { word, options: null }

    const distractors: string[] = []
    for (let attempt = 0; attempt < 10 && distractors.length < 2; attempt++) {
      const candidate = await deps.character(mode, single)
      if (candidate && candidate.romaji !== word.romaji && !distractors.includes(candidate.romaji)) {
        distractors.push(candidate.romaji)
      }
    }
    const fallbacks = ["a", "i", "u", "e", "o", "ka", "ki", "ku", "ke", "ko"]
    while (distractors.length < 2) {
      const fallback = fallbacks[Math.floor(deps.random() * fallbacks.length)]!
      if (fallback !== word.romaji && !distractors.includes(fallback)) distractors.push(fallback)
    }
    return { word, options: shuffleArray([word.romaji, ...distractors], deps.random) }
  } catch (error) {
    // A failed distractor request historically retains the selected primary word.
    return { word, options: null, error }
  }
}
