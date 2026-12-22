import { describe, expect, mock, test } from "bun:test"
import { buildReviewGuessOptions, loadWordQuestion, type WordQuestion, type WordQuestionRequest } from "../question"
import { generateCharacters } from "../characters"
import { BASIC_HIRAGANA_GROUP_IDS, resolvePracticeFilter } from "../filtering"
import { getCharacterGroups, getKanaRomajiMap } from "../../shared/kana-dictionary-loader"
import { beginnerSettings } from "@/lib/practice-preferences"
import { createSeededRandom } from "@/lib/core/random"
import { ConsentRequired } from "../../wordsets"
import type { CharacterGroup, JapaneseWord } from "@/types/japanese"

const SINGLE_KANA_FALLBACKS = new Set(["a", "i", "u", "e", "o", "ka", "ki", "ku", "ke", "ko", "sa", "shi", "su", "ta", "na", "ha", "ma", "ya", "ra", "wa"])
const sampleGroups: CharacterGroup[] = [
    { id: "h1", label: "Hiragana · a", labelJp: "あ", type: "hiragana", characters: ["あ", "い", "う", "え", "お"] },
    { id: "k1", label: "Katakana · a", labelJp: "ア", type: "katakana", characters: ["ア", "イ", "ウ", "エ", "オ"] },
]

const word = (romaji = "a"): JapaneseWord => ({ kana: "あ", romaji, type: "hiragana", groups: ["h1"] })
const request: WordQuestionRequest = { mode: "both", gameType: "words", filter: { selectedGroups: ["h1"], minLength: 3, maxLength: 6 }, lang: "es" }
const deps = () => ({ word: mock(async () => word()), character: mock(async () => word()), random: createSeededRandom(42) })

describe("question selection", () => {
    test("vocabulary and character modes keep their requested filters and language", async () => {
        const selections = deps()
        const original = structuredClone(request)
        expect(await loadWordQuestion(request, selections)).toEqual({ word: word(), options: null })
        expect(selections.word).toHaveBeenCalledWith("both", request.filter, "es")
        expect(selections.character).not.toHaveBeenCalled()
        expect(await loadWordQuestion({ ...request, gameType: "characters" }, selections)).toEqual({ word: word(), options: null })
        expect(selections.character).toHaveBeenCalledWith("both", request.filter)
        expect(request).toEqual(original)
    })
    test("Guess rejects answer/duplicate distractors and stops after two distinct candidates", async () => {
        const values = [word("a"), word("a"), word("i"), word("i"), word("u")]
        const selections = { ...deps(), character: mock(async () => values.shift() ?? null) }
        const result = await loadWordQuestion({ ...request, gameType: "guess" }, selections)
        expect(selections.character).toHaveBeenCalledTimes(5)
        expect(selections.character).toHaveBeenLastCalledWith("both", { ...request.filter, minLength: 1, maxLength: 1 })
        expect(result.word).toEqual(word())
        expect([...result.options!].sort()).toEqual(["a", "i", "u"])
        expect(selections.word).not.toHaveBeenCalled()
    })
    test("Guess fills fallbacks after ten unusable attempts without mutating its filter", async () => {
        const selections = deps()
        const result = await loadWordQuestion({ ...request, gameType: "guess" }, selections)
        expect(selections.character).toHaveBeenCalledTimes(11)
        expect(result.options).toHaveLength(3)
        expect(new Set(result.options).size).toBe(3)
        expect(result.options!.filter(value => value === "a")).toHaveLength(1)
        expect(request.filter).toEqual({ selectedGroups: ["h1"], minLength: 3, maxLength: 6 })
    })
    test("empty pools do not generate distractors or playable placeholders", async () => {
        const selections = { ...deps(), character: mock(async () => null) }
        expect(await loadWordQuestion({ ...request, gameType: "guess" }, selections)).toEqual({ word: null, options: null })
        expect(selections.character).toHaveBeenCalledTimes(1)
    })
    test("500-question beginner preset sample produces 0 dakuten or yōon prompts and distractors", async () => {
        const allGroups = await getCharacterGroups()
        const kanaRomajiMap = await getKanaRomajiMap()
        const basicGroupSet = new Set<string>(BASIC_HIRAGANA_GROUP_IDS)
        const basicKana = new Set<string>()
        const basicRomaji = new Set<string>()
        for (const group of allGroups) {
            if (!basicGroupSet.has(group.id)) continue
            for (const char of group.characters) {
                basicKana.add(char)
                const romaji = kanaRomajiMap[char]
                if (romaji) basicRomaji.add(romaji)
            }
        }
        expect(basicKana.size).toBe(46)

        const filter = resolvePracticeFilter(beginnerSettings.mode, beginnerSettings.filter!, allGroups)
        const rng = createSeededRandom(2026)
        const sampledDeps = {
            word: mock(async () => null),
            character: async (mode: WordQuestionRequest["mode"], charFilter?: WordQuestionRequest["filter"]) =>
                generateCharacters(mode, charFilter, allGroups, kanaRomajiMap, rng),
            random: rng,
        }

        let nonBasicPrompts = 0
        let nonBasicDistractors = 0
        for (let i = 0; i < 500; i += 1) {
            const question = await loadWordQuestion(
                { mode: beginnerSettings.mode, gameType: beginnerSettings.gameType!, filter, lang: "en" },
                sampledDeps,
            )
            expect(question.word).not.toBeNull()
            expect(question.options).toHaveLength(3)
            const prompt = question.word!
            if (!basicKana.has(prompt.kana) || !prompt.groups.every((id) => basicGroupSet.has(id))) {
                nonBasicPrompts += 1
            }
            for (const option of question.options!) {
                if (!basicRomaji.has(option)) {
                    nonBasicDistractors += 1
                }
            }
        }

        expect(nonBasicPrompts).toBe(0)
        expect(nonBasicDistractors).toBe(0)
    })
    test("preserves typed primary failure and the existing partial distractor failure", async () => {
        const error = new ConsentRequired("consent required")
        const selections = deps()
        selections.word.mockRejectedValue(error)
        expect(await loadWordQuestion(request, selections)).toEqual({ word: null, options: null, error })
        selections.character.mockImplementationOnce(async () => word()).mockRejectedValue(error)
        expect(await loadWordQuestion({ ...request, gameType: "guess" }, selections)).toEqual({ word: word(), options: null, error })
    })
})

describe("review guess distractor generation", () => {
    const reviewDeps = () => ({
        word: mock(async (): Promise<JapaneseWord | null> => null),
        character: mock(async (): Promise<JapaneseWord | null> => null),
        getCharacterGroups: mock(async () => sampleGroups),
        random: createSeededRandom(7),
    })

    test("samples length-matched and script-matched wordset distractors for a 1-word multi-kana deck", async () => {
        const neko: JapaneseWord = { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [] }
        const candidates: JapaneseWord[] = [
            { kana: "いぬ", romaji: "inu", type: "hiragana", groups: [] },
            { kana: "さかな", romaji: "sakana", type: "hiragana", groups: [] },
        ]
        const d = { ...reviewDeps(), word: mock(async () => candidates.shift() ?? null) }
        const options = await buildReviewGuessOptions({ word: neko, reviewQuestions: [{ word: neko, options: null }], lang: "en" }, d)
        expect(options).toHaveLength(3)
        expect(new Set(options).size).toBe(3)
        expect(options).toContain("neko")
        expect(options).toContain("inu")
        expect(options).toContain("sakana")
        expect(d.word).toHaveBeenCalledWith("hiragana", { selectedGroups: ["h1"], minLength: 2, maxLength: 3 }, "en")
        expect(d.character).not.toHaveBeenCalled()
    })

    test("filters out mismatched-length review items and uses script-matched katakana sampling", async () => {
        const coffee: JapaneseWord = { kana: "コーヒー", romaji: "koohii", type: "katakana", groups: [] }
        const reviewQuestions: WordQuestion[] = [
            { word: coffee, options: null },
            { word: { kana: "あ", romaji: "a", type: "hiragana", groups: [] }, options: null },
            { word: { kana: "パン", romaji: "pan", type: "katakana", groups: [] }, options: null },
            { word: { kana: "ケーキ", romaji: "keeki", type: "katakana", groups: [] }, options: null },
        ]
        const d = {
            ...reviewDeps(),
            word: mock(async () => ({ kana: "バナナ", romaji: "banana", type: "katakana" as const, groups: [] })),
        }
        const options = await buildReviewGuessOptions({ word: coffee, reviewQuestions, lang: "en" }, d)
        expect(options).toHaveLength(3)
        expect(new Set(options).size).toBe(3)
        expect(options).toContain("koohii")
        expect(options).toContain("keeki")
        expect(options).toContain("banana")
        expect(options).not.toContain("a")
        expect(options).not.toContain("pan")
        expect(d.word).toHaveBeenCalledWith("katakana", { selectedGroups: ["k1"], minLength: 3, maxLength: 5 }, "en")
    })

    test("catches mobile ConsentRequired silently and falls back to local multi-kana generation", async () => {
        const neko: JapaneseWord = { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [] }
        const generated: JapaneseWord[] = [
            { kana: "きく", romaji: "kiku", type: "hiragana", groups: [] },
            { kana: "やま", romaji: "yama", type: "hiragana", groups: [] },
        ]
        const d = {
            ...reviewDeps(),
            word: mock(async () => { throw new ConsentRequired("Wordset fetch blocked") }),
            character: mock(async () => generated.shift() ?? null),
        }
        const options = await buildReviewGuessOptions({ word: neko, reviewQuestions: [{ word: neko, options: null }], lang: "en" }, d)
        expect(options).toHaveLength(3)
        expect(new Set(options).size).toBe(3)
        expect(options).toContain("neko")
        expect(options).toContain("kiku")
        expect(options).toContain("yama")
        for (const opt of options) {
            expect(SINGLE_KANA_FALLBACKS.has(opt)).toBe(false)
        }
        expect(d.character).toHaveBeenCalledWith("hiragana", { selectedGroups: ["h1"], minLength: 2, maxLength: 3 })
    })

    test("never emits single-kana fallbacks for multi-kana words even if both wordset and character generator fail", async () => {
        const neko: JapaneseWord = { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [] }
        const d = {
            ...reviewDeps(),
            word: mock(async () => { throw new ConsentRequired("blocked") }),
            character: mock(async () => { throw new Error("offline") }),
        }
        const options = await buildReviewGuessOptions({ word: neko, reviewQuestions: [{ word: neko, options: null }], lang: "en" }, d)
        expect(options).toHaveLength(3)
        expect(new Set(options).size).toBe(3)
        expect(options).toContain("neko")
        for (const opt of options) {
            expect(SINGLE_KANA_FALLBACKS.has(opt)).toBe(false)
        }
    })

    test("uses single-kana fallbacks only when the reviewed target has length 1", async () => {
        const single: JapaneseWord = { kana: "あ", romaji: "a", type: "hiragana", groups: [] }
        const d = reviewDeps()
        const options = await buildReviewGuessOptions({ word: single, reviewQuestions: [{ word: single, options: null }], lang: "en" }, d)
        expect(options).toHaveLength(3)
        expect(new Set(options).size).toBe(3)
        expect(options).toContain("a")
        for (const opt of options) {
            expect(SINGLE_KANA_FALLBACKS.has(opt)).toBe(true)
        }
        expect(d.word).not.toHaveBeenCalled()
    })
})
