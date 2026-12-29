import { StrictMode } from "react"
import { describe, expect, it, mock, spyOn, beforeEach, afterEach } from "bun:test"
import { renderHook, act, waitFor } from "@testing-library/react"
import type { JapaneseWord, ErrorDetectionResult } from "@/types/japanese"
import * as detection from "@/lib/japanese/shared"
import { useSessionProgress } from "../use-session-progress"

type Resolver = (word: JapaneseWord) => void
let resolvers: Resolver[] = []

import * as words from "@/lib/japanese/words"
import * as wordsets from "@/lib/japanese/wordsets"
import { DESKTOP_FULL_TIER_ROUND_THRESHOLD, useWordGame } from "../use-word-game"

let restoreSelectors: () => void
beforeEach(() => {
    const pending = () => new Promise<JapaneseWord>(resolve => { resolvers.push(resolve) })
    const vocabulary = spyOn(words, "getRandomWord").mockImplementation(pending)
    const characters = spyOn(words, "getRandomCharacter").mockImplementation(pending)
    restoreSelectors = () => { vocabulary.mockRestore(); characters.mockRestore() }
})
afterEach(() => restoreSelectors())

const filter = { selectedGroups: [], minLength: 1, maxLength: 6 }
const word = (romaji: string): JapaneseWord => ({ kana: "あ", romaji, type: "hiragana", groups: [] })
const incorrect: ErrorDetectionResult = {
    characters: [{ kana: "あ", expectedRomaji: ["a"], userInput: "wrong", isCorrect: false }],
    isFullyCorrect: false,
    correctCount: 0,
    incorrectCount: 1,
    extraInput: "",
}

function renderWordSession(target = 10) {
    resolvers = []
    return renderHook(() => {
        const session = useSessionProgress({ basePoints: 1, defaultTargetCount: target })
        const game = useWordGame({
            mode: "hiragana", filter, gameType: "words",
            disableNext: session.sessionComplete, suppressFocus: true, lang: "es",
            sessionId: session.sessionId, onSessionEvent: session.handleSessionEvent,
        })
        return { session, game }
    })
}

async function resolveWord(index = resolvers.length - 1, value = "a") {
    await act(async () => { resolvers[index]!(word(value)) })
}

describe("Words session integration", () => {
    it("admits a synchronous correct answer before an immediate Skip", async () => {
        const { result } = renderWordSession()
        await resolveWord()
        act(() => {
            result.current.game.checkAnswer("a")
            result.current.game.skipWord()
        })
        expect(result.current.session).toMatchObject({ answeredCount: 1, correctCount: 1, submittedCount: 1, score: 1 })
        expect(result.current.game.feedback).toBe("correct")
    })
    it("keeps the most recent question when loads resolve out of order", async () => {
        const { result } = renderWordSession()
        expect(resolvers).toHaveLength(1)
        act(() => { void result.current.game.loadNewWord() })
        expect(resolvers).toHaveLength(2)
        await resolveWord(1, "second")
        await resolveWord(0, "first")
        expect(result.current.game.currentWord?.romaji).toBe("second")
    })

    it("scores one point once for duplicate submissions and locks at the target", async () => {
        const { result } = renderWordSession(1)
        await resolveWord()
        await act(async () => {
            result.current.game.checkAnswer("a")
            result.current.game.checkAnswer("a")
        })
        expect(result.current.session.score).toBe(1)
        expect(result.current.session.answeredCount).toBe(1)
        expect(result.current.session.sessionComplete).toBe(true)
        expect(result.current.game.feedback).toBe("correct")
        await act(async () => {
            result.current.game.skipWord()
            result.current.game.checkAnswer("a")
            await result.current.game.loadNewWord()
        })
        expect(result.current.session.answeredCount).toBe(1)
        expect(resolvers).toHaveLength(1)
        act(() => { result.current.session.resetSession() })
        await resolveWord()
        expect(result.current.session.score).toBe(0)
        expect(result.current.game.feedback).toBeNull()
        expect(result.current.game.userInput).toBe("")
    })

    it("retains the final word on a language change and loads the new language after restart", async () => {
        resolvers = []
        const { result, rerender } = renderHook(
            ({ lang }: { lang: "en" | "es" }) => {
                const session = useSessionProgress({ basePoints: 1, defaultTargetCount: 1 })
                const game = useWordGame({
                    mode: "hiragana", filter, gameType: "words",
                    disableNext: session.sessionComplete, suppressFocus: true, lang,
                    sessionId: session.sessionId, onSessionEvent: session.handleSessionEvent,
                })
                return { session, game }
            },
            { initialProps: { lang: "es" } },
        )
        await resolveWord()
        const finalWord = result.current.game.currentWord
        await act(async () => { result.current.game.checkAnswer("a") })
        expect(result.current.session.sessionComplete).toBe(true)

        rerender({ lang: "en" })
        expect(resolvers).toHaveLength(1)
        expect(result.current.game.currentWord).toBe(finalWord)
        expect(result.current.game).toMatchObject({ feedback: "correct", isLoading: false })
        expect(result.current.session).toMatchObject({ answeredCount: 1, score: 1, sessionComplete: true })

        act(() => result.current.session.resetSession())
        expect(resolvers).toHaveLength(2)
        expect(words.getRandomWord).toHaveBeenLastCalledWith("hiragana", filter, "en")
        await resolveWord(1, "new-language")
        expect(result.current.game.currentWord?.romaji).toBe("new-language")
        expect(result.current.game).toMatchObject({ feedback: null, userInput: "", isLoading: false })
        expect(result.current.session).toMatchObject({ answeredCount: 0, score: 0, sessionComplete: false })
    })

    it("stamps loaded meanings with the dataset language so they stay tagged across locale switches and in the deck", async () => {
        resolvers = []
        const onQuestionMissed = mock()
        const { result, rerender } = renderHook(
            ({ lang }: { lang: "en" | "es" | "ja" }) => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: false, suppressFocus: true, lang,
                sessionId: 1, onSessionEvent: () => {}, onQuestionMissed,
            }),
            { initialProps: { lang: "es" } },
        )
        const compactProto = Object.defineProperties({}, {
            romaji: { enumerable: true, get() { return "inu" } },
            groups: { enumerable: true, get() { return ["h-vowels", "h-n"] } },
        })
        const compactWord = Object.assign(Object.create(compactProto), {
            kana: "いぬ", type: "hiragana", meaning: "perro",
        }) as JapaneseWord
        await act(async () => { resolvers[0]!(compactWord) })
        expect(result.current.currentWord?.meaningLang).toBe("es")
        expect(result.current.currentWord?.romaji).toBe("inu")
        expect(result.current.currentWord?.groups).toEqual(["h-vowels", "h-n"])

        rerender({ lang: "en" })
        expect(result.current.currentWord?.meaning).toBe("perro")
        expect(result.current.currentWord?.meaningLang).toBe("es")

        await act(async () => { result.current.skipWord() })
        expect(onQuestionMissed).toHaveBeenCalledTimes(1)
        expect(onQuestionMissed.mock.calls[0]![0].word).toMatchObject({
            meaning: "perro", meaningLang: "es", romaji: "inu", groups: ["h-vowels", "h-n"],
        })
    })

    it("keeps submission accuracy separate from skips using session counts", async () => {
        const { result } = renderWordSession()
        await resolveWord()
        await act(async () => { result.current.game.checkAnswer("a") })
        act(() => { void result.current.game.loadNewWord() })
        await resolveWord()
        act(() => {
            result.current.game.setUserInput("partial")
            result.current.game.skipWord()
            result.current.game.skipWord()
        })
        expect(result.current.session.answeredCount).toBe(2)
        expect(result.current.session.correctCount).toBe(1)
        expect(result.current.session.submittedCount).toBe(1)
        expect(result.current.session.skippedCount).toBe(1)
        expect(result.current.session.answerAccuracy).toBe(100)
        expect(result.current.session.accuracy).toBe(50)
        expect(result.current.session.streak).toBe(0)
        expect(result.current.game.userInput).toBe("")
        expect(result.current.game.feedback).toBeNull()
        expect(result.current.game.isLoading).toBe(true)
        expect(resolvers).toHaveLength(3)
        await resolveWord(2, "next-word")
        expect(result.current.game.isLoading).toBe(false)
        expect(result.current.game.feedback).toBeNull()
        expect(result.current.game.userInput).toBe("")
        expect(result.current.game.currentWord?.romaji).toBe("next-word")
    })

    it("completes the session and records the missed word when skipping the final prompt", async () => {
        resolvers = []
        const onQuestionMissed = mock()
        const { result } = renderHook(() => {
            const session = useSessionProgress({ basePoints: 1, defaultTargetCount: 1 })
            const game = useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: session.sessionComplete, suppressFocus: true, lang: "es",
                sessionId: session.sessionId, onSessionEvent: session.handleSessionEvent,
                onQuestionMissed,
            })
            return { session, game }
        })
        await resolveWord(0, "final")
        act(() => {
            result.current.game.setUserInput("fin")
            result.current.game.skipWord()
        })
        expect(result.current.session).toMatchObject({
            answeredCount: 1,
            skippedCount: 1,
            correctCount: 0,
            streak: 0,
            sessionComplete: true,
        })
        expect(result.current.game.userInput).toBe("")
        expect(onQuestionMissed).toHaveBeenCalledTimes(1)
        expect(onQuestionMissed.mock.calls[0]![0].word.romaji).toBe("final")
    })

    it("holds final-question missed feedback on final skip until advancing to summary", async () => {
        resolvers = []
        const onQuestionMissed = mock()
        const { result } = renderHook(() => {
            const session = useSessionProgress({ basePoints: 1, defaultTargetCount: 1 })
            const game = useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: session.summaryOpen, suppressFocus: true, lang: "es",
                sessionId: session.sessionId, onSessionEvent: session.handleSessionEvent,
                isFinalQuestion: session.isFinalQuestion,
                awaitingSummary: session.awaitingSummary,
                onViewSummary: session.openSummary,
                onQuestionMissed,
            })
            return { session, game }
        })
        await resolveWord(0, "final")
        act(() => {
            result.current.game.setUserInput("fin")
            result.current.game.skipWord()
        })
        expect(result.current.session).toMatchObject({
            answeredCount: 1,
            skippedCount: 1,
            sessionComplete: true,
            summaryOpen: false,
            awaitingSummary: true,
        })
        expect(result.current.game.feedback).toBe("incorrect")
        expect(result.current.game.displayRomaji).toBe("final")
        expect(result.current.game.userInput).toBe("")
        expect(result.current.game.isLoading).toBe(false)
        expect(resolvers).toHaveLength(1)
        expect(onQuestionMissed).toHaveBeenCalledTimes(1)

        await act(async () => { await result.current.game.loadNewWord() })
        expect(result.current.session.summaryOpen).toBe(true)
        expect(resolvers).toHaveLength(1)
    })

    for (const invalidate of ["skip", "next", "restart", "unmount"] as const) {
        it(`discards delayed validation after ${invalidate}`, async () => {
            let resolveDetection!: (value: ErrorDetectionResult) => void
            const validate = spyOn(detection, "detectErrors").mockImplementation(() => new Promise(resolve => { resolveDetection = resolve }))
            try {
                const { result, unmount } = renderWordSession()
                await resolveWord()
                act(() => {
                    result.current.game.checkAnswer("wrong")
                    result.current.game.checkAnswer("wrong")
                })
                expect(validate).toHaveBeenCalledTimes(1)
                act(() => {
                    if (invalidate === "skip") result.current.game.skipWord()
                    if (invalidate === "next") void result.current.game.loadNewWord()
                    if (invalidate === "restart") result.current.session.resetSession()
                    if (invalidate === "unmount") unmount()
                })
                await act(async () => { resolveDetection(incorrect) })
                if (invalidate === "unmount") return
                if (invalidate === "skip" || invalidate === "next" || invalidate === "restart") await resolveWord()
                expect(result.current.session.answeredCount).toBe(invalidate === "skip" ? 1 : 0)
                expect(result.current.game.incorrectChars.size).toBe(0)
                expect(result.current.game.errorDetails).toBeNull()
                expect(result.current.game.feedback).toBeNull()
            } finally {
                validate.mockRestore()
            }
        })
    }

    it("clears accumulated character diagnostics on restart without remounting", async () => {
        const validate = spyOn(detection, "detectErrors").mockResolvedValue(incorrect)
        try {
            const { result } = renderWordSession()
            await resolveWord()
            await act(async () => { result.current.game.checkAnswer("wrong") })
            expect(result.current.game.incorrectChars.get("あ")?.count).toBe(1)
            act(() => { result.current.session.resetSession("infinite", 5) })
            await resolveWord()
            expect(result.current.session.sessionId).toBe(1)
            expect(result.current.session.playMode).toBe("infinite")
            expect(result.current.session.targetCount).toBe(5)
            expect(result.current.game.incorrectChars.size).toBe(0)
            expect(result.current.game.errorDetails).toBeNull()
        } finally {
            validate.mockRestore()
        }
    })
})


describe("Words lifecycle stability", () => {
    it("does not load on focus, equivalent filter or callback-only changes", async () => {
        resolvers = []
        const { result, rerender } = renderHook(({ suppressFocus, groups }) => useWordGame({
            mode: "hiragana", filter: { ...filter, selectedGroups: groups }, gameType: "words",
            disableNext: false, suppressFocus, lang: "en", sessionId: 0, onSessionEvent: mock(),
        }), { initialProps: { suppressFocus: true, groups: ["a", "b"] } })
        await resolveWord()
        act(() => result.current.setUserInput("partial"))
        const currentWord = result.current.currentWord
        rerender({ suppressFocus: false, groups: ["b", "a"] })
        expect(resolvers).toHaveLength(1)
        expect(result.current.currentWord).toBe(currentWord)
        expect(result.current.userInput).toBe("partial")
    })

    it("keeps currentWord, userInput, and errorDetails without reloading when switching between en and ja", async () => {
        resolvers = []
        const validate = spyOn(detection, "detectErrors").mockResolvedValue(incorrect)
        try {
            const { result, rerender } = renderHook(
                ({ lang }: { lang: "en" | "ja" | "es" }) => useWordGame({
                    mode: "hiragana", filter, gameType: "words",
                    disableNext: false, suppressFocus: true, lang, sessionId: 0, onSessionEvent: mock(),
                }),
                { initialProps: { lang: "en" as "en" | "ja" | "es" } },
            )
            await resolveWord(0, "a")
            const currentWord = result.current.currentWord
            act(() => result.current.setUserInput("wrong"))
            await act(async () => { await result.current.checkAnswer("wrong") })
            expect(result.current.errorDetails).toEqual(incorrect)

            rerender({ lang: "ja" })
            expect(resolvers).toHaveLength(1)
            expect(result.current.isLoading).toBe(false)
            expect(result.current.currentWord).toBe(currentWord)
            expect(result.current.userInput).toBe("wrong")
            expect(result.current.errorDetails).toEqual(incorrect)

            rerender({ lang: "en" })
            expect(resolvers).toHaveLength(1)
            expect(result.current.isLoading).toBe(false)
            expect(result.current.currentWord).toBe(currentWord)
            expect(result.current.userInput).toBe("wrong")
            expect(result.current.errorDetails).toEqual(incorrect)
        } finally {
            validate.mockRestore()
        }
    })

    it("keeps selectedOption without reloading on en/ja switch in Guess mode", async () => {
        const selected = spyOn(words, "getRandomCharacter").mockResolvedValue(word("a"))
        try {
            const { result, rerender } = renderHook(
                ({ lang }: { lang: "en" | "ja" }) => useWordGame({
                    mode: "hiragana", filter, gameType: "guess",
                    disableNext: false, suppressFocus: true, lang, sessionId: 0, onSessionEvent: mock(),
                }),
                { initialProps: { lang: "en" as "en" | "ja" } },
            )
            await waitFor(() => expect(result.current.options).toHaveLength(3))
            const wrongOption = result.current.options!.find(option => option !== "a")!
            await act(async () => { await result.current.checkAnswer(wrongOption) })
            const currentWord = result.current.currentWord

            rerender({ lang: "ja" })
            expect(result.current.isLoading).toBe(false)
            expect(result.current.currentWord).toBe(currentWord)
            expect(result.current.selectedOption).toBe(wrongOption)
            expect(result.current.feedback).toBe("incorrect")
        } finally {
            selected.mockRestore()
        }
    })

    it("defers dataset reload to the next question when switching between en and es", async () => {
        resolvers = []
        const { result, rerender } = renderHook(
            ({ lang }: { lang: "en" | "es" }) => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: false, suppressFocus: true, lang, sessionId: 0, onSessionEvent: mock(),
            }),
            { initialProps: { lang: "en" as "en" | "es" } },
        )
        await resolveWord(0, "english-word")
        const initialWord = result.current.currentWord
        act(() => result.current.setUserInput("eng"))

        // Switching to es keeps the active word and input without reloading
        rerender({ lang: "es" })
        expect(resolvers).toHaveLength(1)
        expect(result.current.isLoading).toBe(false)
        expect(result.current.currentWord).toBe(initialWord)
        expect(result.current.userInput).toBe("eng")

        // Advancing to the next question loads from the es dataset
        act(() => { void result.current.loadNewWord() })
        expect(resolvers).toHaveLength(2)
        expect(words.getRandomWord).toHaveBeenLastCalledWith("hiragana", filter, "es")
        await resolveWord(1, "spanish-word")
        expect(result.current.isLoading).toBe(false)
        expect(result.current.currentWord?.romaji).toBe("spanish-word")
        expect(result.current.userInput).toBe("")
    })
    it("commits only the current request after Strict Mode effect replay", async () => {
        resolvers = []
        const outcomes = mock()
        const { result, unmount } = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "words", disableNext: false,
            suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: outcomes,
        }), { wrapper: StrictMode })
        expect(resolvers).toHaveLength(2)
        await resolveWord(1, "current")
        await resolveWord(0, "obsolete")
        expect(result.current.currentWord?.romaji).toBe("current")
        expect(outcomes).not.toHaveBeenCalled()
        const before = result.current.currentWord
        act(() => { void result.current.loadNewWord() })
        unmount()
        await resolveWord(2, "unmounted")
        expect(result.current.currentWord).toBe(before)
    })

    it("reloads after disableNext toggles while a request is in flight", async () => {
        resolvers = []
        const { result, rerender } = renderHook(
            ({ disableNext }: { disableNext: boolean }) => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }),
            { initialProps: { disableNext: false } },
        )
        await resolveWord(0, "first")
        act(() => { void result.current.loadNewWord() })
        expect(resolvers).toHaveLength(2)
        expect(result.current.isLoading).toBe(true)

        rerender({ disableNext: true })
        await resolveWord(1, "discarded")
        expect(result.current.currentWord?.romaji).toBe("first")

        rerender({ disableNext: false })
        expect(resolvers).toHaveLength(3)
        await resolveWord(2, "reloaded")
        expect(result.current.isLoading).toBe(false)
        expect(result.current.currentWord?.romaji).toBe("reloaded")
    })

    it("keeps the loaded question when disableNext toggles with no request in flight", async () => {
        resolvers = []
        const { result, rerender } = renderHook(
            ({ disableNext }: { disableNext: boolean }) => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }),
            { initialProps: { disableNext: false } },
        )
        await resolveWord(0, "first")
        rerender({ disableNext: true })
        rerender({ disableNext: false })
        expect(resolvers).toHaveLength(1)
        expect(result.current.isLoading).toBe(false)
        expect(result.current.currentWord?.romaji).toBe("first")
    })
})


describe("Guess selection characterization", () => {
    it("requests one character and falls back after ten repeated distractors", async () => {
        const selected = spyOn(words, "getRandomCharacter").mockResolvedValue(word("a"))
        let step = 0
        const random = spyOn(Math, "random").mockImplementation(() => [0.1, 0.2, 0.3][step++ % 3]!)
        try {
            const { result } = renderHook(() => useWordGame({
                mode: "both", filter: { ...filter, minLength: 3, maxLength: 6 }, gameType: "guess",
                disableNext: false, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }))
            await waitFor(() => expect(result.current.options).toHaveLength(3))
            expect(selected).toHaveBeenCalledTimes(11)
            expect(selected).toHaveBeenLastCalledWith("both", { ...filter, minLength: 1, maxLength: 1 })
            expect(new Set(result.current.options).size).toBe(3)
            expect(result.current.options).toContain("a")
        } finally { selected.mockRestore(); random.mockRestore() }
    })

    it("tracks selectedOption on Guess submission and resets it on loadNewWord", async () => {
        const selected = spyOn(words, "getRandomCharacter").mockResolvedValue(word("a"))
        try {
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "guess",
                disableNext: false, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }))
            await waitFor(() => expect(result.current.options).toHaveLength(3))
            expect(result.current.selectedOption).toBeNull()

            const wrongOption = result.current.options!.find((opt) => opt !== "a")!
            await act(async () => { result.current.checkAnswer(wrongOption) })
            expect(result.current.selectedOption).toBe(wrongOption)
            expect(result.current.feedback).toBe("incorrect")

            await act(async () => { await result.current.loadNewWord() })
            expect(result.current.selectedOption).toBeNull()
            expect(result.current.feedback).toBeNull()
        } finally { selected.mockRestore() }
    })
})

describe("Words load errors and retry", () => {
    it("surfaces loadError on rejected getRandomWord and recovers on retry", async () => {
        const consoleError = spyOn(console, "error").mockImplementation(() => {})
        let rejectFirst!: (reason?: unknown) => void
        let resolveRetry!: (value: JapaneseWord | null) => void
        const getWord = spyOn(words, "getRandomWord")
            .mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject }))
            .mockImplementationOnce(() => new Promise(resolve => { resolveRetry = resolve }))
        try {
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: false, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }))
            await act(async () => { rejectFirst(new Error("network down")) })
            expect(result.current).toMatchObject({
                loadError: true,
                noWordsAvailable: false,
                currentWord: null,
                displayRomaji: "",
                options: null,
                isLoading: false,
            })

            act(() => { void result.current.loadNewWord() })
            expect(result.current).toMatchObject({ loadError: false, isLoading: true })

            await act(async () => { resolveRetry(word("recovered")) })
            expect(result.current).toMatchObject({
                loadError: false,
                noWordsAvailable: false,
                isLoading: false,
                displayRomaji: "recovered",
            })
            expect(result.current.currentWord?.romaji).toBe("recovered")
        } finally {
            getWord.mockRestore()
            consoleError.mockRestore()
        }
    })

    it("surfaces loadError on rejected Guess distractor fetch and recovers on retry", async () => {
        const consoleError = spyOn(console, "error").mockImplementation(() => {})
        const getChar = spyOn(words, "getRandomCharacter")
            .mockResolvedValueOnce(word("a"))
            .mockRejectedValueOnce(new Error("distractor failed"))
            .mockResolvedValueOnce(word("i"))
            .mockResolvedValueOnce(word("u"))
            .mockResolvedValueOnce(word("e"))
        try {
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "guess",
                disableNext: false, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }))
            await waitFor(() => expect(result.current.isLoading).toBe(false))
            expect(result.current).toMatchObject({
                loadError: true,
                noWordsAvailable: false,
                currentWord: null,
                displayRomaji: "",
                options: null,
            })

            await act(async () => { await result.current.loadNewWord() })
            expect(result.current).toMatchObject({
                loadError: false,
                noWordsAvailable: false,
                isLoading: false,
            })
            expect(result.current.currentWord?.romaji).toBe("i")
            expect(result.current.options).toHaveLength(3)
            expect(result.current.options).toContain("i")
        } finally {
            getChar.mockRestore()
            consoleError.mockRestore()
        }
    })

    it("keeps genuine empty-filter null results as noWordsAvailable without loadError", async () => {
        const getWord = spyOn(words, "getRandomWord").mockResolvedValueOnce(null)
        try {
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: false, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }))
            await waitFor(() => expect(result.current.isLoading).toBe(false))
            expect(result.current).toMatchObject({
                noWordsAvailable: true,
                loadError: false,
                currentWord: null,
                options: null,
            })
        } finally {
            getWord.mockRestore()
        }
    })

    it("retries an empty pool once the background tier upgrade lands for its language", async () => {
        let emit: ((event: wordsets.WordsetEvent) => void) | undefined
        const subscribe = spyOn(wordsets, "subscribeWordsetUpdates").mockImplementation(listener => {
            emit = listener
            return () => { emit = undefined }
        })
        const requestFull = spyOn(wordsets, "requestFullWordset").mockResolvedValue(undefined)
        const getWord = spyOn(words, "getRandomWord")
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(word("upgraded"))
        try {
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: false, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }))
            await waitFor(() => expect(result.current.noWordsAvailable).toBe(true))
            expect(requestFull).toHaveBeenCalledWith("en")
            expect(emit).toBeDefined()

            await act(async () => { emit?.({ type: "tier-upgraded", lang: "es" }) })
            expect(getWord).toHaveBeenCalledTimes(1)
            expect(result.current.noWordsAvailable).toBe(true)

            await act(async () => { emit?.({ type: "tier-upgraded", lang: "en" }) })
            await waitFor(() => expect(result.current.currentWord?.romaji).toBe("upgraded"))
            expect(result.current.noWordsAvailable).toBe(false)
            expect(emit).toBeUndefined()
        } finally {
            getWord.mockRestore()
            requestFull.mockRestore()
            subscribe.mockRestore()
        }
    })

    it("triggers full wordset upgrade only after sustained vocabulary practice reaches the round threshold", async () => {
        const requestFull = spyOn(wordsets, "requestFullWordset").mockResolvedValue(undefined)
        try {
            const { result } = renderWordSession(DESKTOP_FULL_TIER_ROUND_THRESHOLD + 5)
            await resolveWord()
            expect(requestFull).not.toHaveBeenCalled()

            for (let round = 1; round < DESKTOP_FULL_TIER_ROUND_THRESHOLD; round += 1) {
                await act(async () => { result.current.game.checkAnswer("a") })
                expect(requestFull).not.toHaveBeenCalled()
                act(() => { void result.current.game.loadNewWord() })
                await resolveWord()
            }

            await act(async () => { result.current.game.checkAnswer("a") })
            expect(requestFull).toHaveBeenCalledTimes(1)
            expect(requestFull).toHaveBeenCalledWith("es")

            // Additional rounds in the same language do not re-trigger.
            act(() => { void result.current.game.loadNewWord() })
            await resolveWord()
            await act(async () => { result.current.game.checkAnswer("a") })
            expect(requestFull).toHaveBeenCalledTimes(1)
        } finally {
            requestFull.mockRestore()
        }
    })

    it("clears loadError when filters, mode, or language change", async () => {
        const consoleError = spyOn(console, "error").mockImplementation(() => {})
        let resolveNext!: (value: JapaneseWord | null) => void
        const getWord = spyOn(words, "getRandomWord")
            .mockRejectedValueOnce(new Error("initial failure"))
            .mockImplementationOnce(() => new Promise(resolve => { resolveNext = resolve }))
        try {
            const { result, rerender } = renderHook(
                ({ lang }: { lang: "en" | "es" }) => useWordGame({
                    mode: "hiragana", filter, gameType: "words",
                    disableNext: false, suppressFocus: true, lang, sessionId: 0, onSessionEvent: mock(),
                }),
                { initialProps: { lang: "en" as "en" | "es" } },
            )
            await waitFor(() => expect(result.current.loadError).toBe(true))

            rerender({ lang: "es" })
            expect(result.current).toMatchObject({ loadError: false, isLoading: true })

            await act(async () => { resolveNext(word("ok")) })
            expect(result.current).toMatchObject({ loadError: false, isLoading: false })
            expect(result.current.currentWord?.romaji).toBe("ok")
        } finally {
            getWord.mockRestore()
            consoleError.mockRestore()
        }
    })

    it("ignores stale rejected requests after a newer request succeeds", async () => {
        const consoleError = spyOn(console, "error").mockImplementation(() => {})
        const pending: Array<{ resolve: (value: JapaneseWord | null) => void; reject: (reason?: unknown) => void }> = []
        const getWord = spyOn(words, "getRandomWord").mockImplementation(
            () => new Promise((resolve, reject) => { pending.push({ resolve, reject }) }),
        )
        try {
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: false, suppressFocus: true, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }), { wrapper: StrictMode })
            expect(pending).toHaveLength(2)

            await act(async () => { pending[1]!.resolve(word("fresh")) })
            await act(async () => { pending[0]!.reject(new Error("stale failure")) })

            expect(result.current).toMatchObject({
                loadError: false,
                noWordsAvailable: false,
                isLoading: false,
            })
            expect(result.current.currentWord?.romaji).toBe("fresh")
        } finally {
            getWord.mockRestore()
            consoleError.mockRestore()
        }
    })

    it("does not auto-focus inputRef on initial load and increments roundId across rounds", async () => {
        resolvers = []
        const focusSpy = mock()
        const { result } = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "words",
            disableNext: false, suppressFocus: false, lang: "en", sessionId: 0, onSessionEvent: mock(),
        }))
        result.current.inputRef.current = { focus: focusSpy } as unknown as HTMLInputElement

        expect(result.current.roundId).toBeNull()
        await resolveWord(0, "first")
        await new Promise((resolve) => requestAnimationFrame(resolve))
        expect(focusSpy).not.toHaveBeenCalled()
        const firstRoundId = result.current.roundId
        expect(firstRoundId).toBeGreaterThan(0)

        act(() => { void result.current.loadNewWord() })
        await resolveWord(1, "second")
        await new Promise((resolve) => requestAnimationFrame(resolve))
        expect(focusSpy).not.toHaveBeenCalled()
        expect(result.current.roundId).toBeGreaterThan(firstRoundId!)
    })
})

describe("Words keyboard shortcuts", () => {
    it("selects options with keys 1-3 only when focused inside [data-game-card], ignores idle body focus and outside controls, and advances with Enter in guess mode", async () => {
        const getChar = spyOn(words, "getRandomCharacter")
            .mockResolvedValueOnce(word("a"))
            .mockResolvedValueOnce(word("i"))
            .mockResolvedValueOnce(word("u"))
            .mockResolvedValueOnce(word("e"))
            .mockResolvedValueOnce(word("o"))
            .mockResolvedValueOnce(word("ka"))
        const card = document.createElement("div")
        card.setAttribute("data-game-card", "")
        card.tabIndex = -1
        const outsideBtn = document.createElement("button")
        outsideBtn.type = "button"
        document.body.appendChild(outsideBtn)
        document.body.appendChild(card)
        try {
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "guess",
                disableNext: false, suppressFocus: false, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }))
            await waitFor(() => expect(result.current.options).toHaveLength(3))

            // Digits while focused on an outside interactive control are ignored
            outsideBtn.focus()
            await act(async () => {
                outsideBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }))
            })
            expect(result.current.feedback).toBeNull()
            expect(result.current.selectedOption).toBeNull()

            // Digits on idle document.body focus are ignored
            ;(document.activeElement as HTMLElement | null)?.blur()
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }))
            })
            expect(result.current.feedback).toBeNull()
            expect(result.current.selectedOption).toBeNull()

            // Focus inside [data-game-card]; out-of-range digits and modifier keys are ignored
            card.focus()
            await act(async () => {
                card.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true }))
                card.dispatchEvent(new KeyboardEvent("keydown", { key: "4", bubbles: true }))
                card.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true, bubbles: true }))
                card.dispatchEvent(new KeyboardEvent("keydown", { key: "2", metaKey: true, bubbles: true }))
                card.dispatchEvent(new KeyboardEvent("keydown", { key: "3", altKey: true, bubbles: true }))
            })
            expect(result.current.feedback).toBeNull()
            expect(result.current.selectedOption).toBeNull()

            // Key "2" selects and submits options[1] when focused inside [data-game-card]
            const secondOption = result.current.options![1]!
            await act(async () => {
                card.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }))
            })
            expect(result.current.selectedOption).toBe(secondOption)
            expect(result.current.userInput).toBe(secondOption)
            expect(result.current.feedback).toBe(secondOption === "a" ? "correct" : "incorrect")

            // Digits after feedback do not change selection
            await act(async () => {
                card.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }))
            })
            expect(result.current.selectedOption).toBe(secondOption)

            // Enter after feedback loads the next word
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
            })
            await waitFor(() => expect(result.current.currentWord?.romaji).toBe("e"))
            expect(result.current.feedback).toBeNull()
            expect(result.current.selectedOption).toBeNull()
        } finally {
            outsideBtn.remove()
            card.remove()
            getChar.mockRestore()
        }
    })

    for (const gameType of ["words", "characters"] as const) {
        it(`handles Enter and Escape in ${gameType} typed mode even when input is unfocused`, async () => {
            resolvers = []
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType,
                disableNext: false, suppressFocus: false, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }))
            await resolveWord(0, "aiu")

            // Enter with empty/whitespace input does nothing
            act(() => result.current.setUserInput("   "))
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
            })
            expect(result.current.feedback).toBeNull()

            // Escape clears input before submission
            act(() => result.current.setUserInput("partial"))
            act(() => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
            })
            expect(result.current.userInput).toBe("")

            // Native input Escape is preserved (does not clear via global handler)
            act(() => result.current.setUserInput("keep"))
            const inputEl = document.createElement("input")
            document.body.appendChild(inputEl)
            try {
                act(() => {
                    inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
                })
                expect(result.current.userInput).toBe("keep")
            } finally {
                inputEl.remove()
            }

            // Enter submits non-empty input even without input focus
            act(() => result.current.setUserInput("aiu"))
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
            })
            expect(result.current.feedback).toBe("correct")

            // Escape after feedback does not clear userInput
            act(() => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
            })
            expect(result.current.userInput).toBe("aiu")

            // Enter after feedback loads the next word
            act(() => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
            })
            expect(resolvers).toHaveLength(2)
            await resolveWord(1, "kaki")
            expect(result.current.currentWord?.romaji).toBe("kaki")
            expect(result.current.feedback).toBeNull()
        })
    }

    it("disables keyboard shortcuts when suppressFocus, disableNext, dialog, or IME composition is active", async () => {
        resolvers = []
        const { result, rerender } = renderHook(
            ({ suppressFocus, disableNext }: { suppressFocus: boolean; disableNext: boolean }) => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext, suppressFocus, lang: "en", sessionId: 0, onSessionEvent: mock(),
            }),
            { initialProps: { suppressFocus: true, disableNext: false } },
        )
        await resolveWord(0, "a")
        act(() => result.current.setUserInput("a"))

        // suppressFocus=true (settings overlay or mobile modal open) blocks Enter and Escape
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        })
        expect(result.current.feedback).toBeNull()
        expect(result.current.userInput).toBe("a")

        // disableNext=true (session summary open) blocks Enter and Escape
        rerender({ suppressFocus: false, disableNext: true })
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        })
        expect(result.current.feedback).toBeNull()
        expect(result.current.userInput).toBe("a")

        // Active with dialog target or IME composing blocks shortcuts
        rerender({ suppressFocus: false, disableNext: false })
        const dialog = document.createElement("div")
        dialog.setAttribute("role", "dialog")
        const dialogChild = document.createElement("div")
        dialog.appendChild(dialogChild)
        document.body.appendChild(dialog)
        try {
            await act(async () => {
                dialogChild.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
                dialogChild.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }))
            })
            expect(result.current.feedback).toBeNull()
            expect(result.current.userInput).toBe("a")
        } finally {
            dialog.remove()
        }
    })
})

describe("server-rendered first kana question", () => {
    const serverWord: JapaneseWord = { kana: "こりぴょ", romaji: "koripyo", type: "hiragana", groups: [] }
    const initialQuestion = { mode: "hiragana" as const, gameType: "characters" as const, filter, question: { word: serverWord, options: null } }
    const renderInitial = () => {
        resolvers = []
        return renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "characters", disableNext: false, suppressFocus: true, lang: "es",
            sessionId: 1, onSessionEvent: () => {}, initialQuestion,
        }))
    }

    it("keeps showing the server question until a fresh random one is ready", async () => {
        const { result } = renderInitial()
        expect(result.current.currentWord?.kana).toBe("こりぴょ")
        expect(result.current.isLoading).toBe(false)
        await waitFor(() => expect(resolvers.length).toBeGreaterThan(0))
        expect(result.current.currentWord?.kana).toBe("こりぴょ")
        act(() => resolvers.at(-1)!({ kana: "さく", romaji: "saku", type: "hiragana", groups: [] }))
        await waitFor(() => expect(result.current.currentWord?.kana).toBe("さく"))
    })

    it("keeps typed input when the desktop upgrade to words lands after the reroll started", async () => {
        resolvers = []
        const { result, rerender } = renderHook(({ gameType }: { gameType: "characters" | "words" }) => useWordGame({
            mode: "hiragana", filter, gameType, disableNext: false, suppressFocus: true, lang: "es",
            sessionId: 1, onSessionEvent: () => {}, initialQuestion,
        }), { initialProps: { gameType: "characters" } })
        expect(result.current.isVocabularyWord).toBe(false)
        await waitFor(() => expect(resolvers.length).toBeGreaterThan(0))
        act(() => result.current.setUserInput("wrong"))
        rerender({ gameType: "words" })
        await waitFor(() => expect(resolvers.length).toBeGreaterThan(1))
        act(() => resolvers.forEach(resolve => resolve({ kana: "さく", romaji: "saku", type: "hiragana", groups: [] })))
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(result.current.userInput).toBe("wrong")
        expect(result.current.currentWord?.kana).toBe("こりぴょ")
        expect(result.current.isVocabularyWord).toBe(false)

        act(() => { void result.current.loadNewWord() })
        await resolveWord(resolvers.length - 1, "neko")
        expect(result.current.currentWord?.romaji).toBe("neko")
        expect(result.current.isVocabularyWord).toBe(true)
    })

    it("leaves the server question in place once the learner has started answering", async () => {
        const { result } = renderInitial()
        await waitFor(() => expect(resolvers.length).toBeGreaterThan(0))
        act(() => result.current.setUserInput("ko"))
        act(() => resolvers.at(-1)!({ kana: "さく", romaji: "saku", type: "hiragana", groups: [] }))
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(result.current.currentWord?.kana).toBe("こりぴょ")
        expect(result.current.userInput).toBe("ko")
        expect(result.current.isVocabularyWord).toBe(false)
    })

    it("marks deck reviewQuestions as vocabulary words even in characters and guess modes", async () => {
        const singleKanaFallbacks = new Set(["a", "i", "u", "e", "o", "ka", "ki", "ku", "ke", "ko", "sa", "shi", "su", "ta", "na", "ha", "ma", "ya", "ra", "wa"])
        const wordCandidates: JapaneseWord[] = [
            { kana: "いぬ", romaji: "inu", type: "hiragana", groups: [] },
            { kana: "さかな", romaji: "sakana", type: "hiragana", groups: [] },
        ]
        const wordSpy = spyOn(words, "getRandomWord").mockImplementation(async () => wordCandidates.shift() ?? null)
        const charSpy = spyOn(words, "getRandomCharacter").mockResolvedValue({ kana: "とり", romaji: "tori", type: "hiragana", groups: [] })
        try {
            const reviewed: words.WordQuestion[] = [
                { word: { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [], meaning: "cat", kanji: "猫" }, options: null },
            ]
            for (const gameType of ["characters", "guess"] as const) {
                const { result } = renderHook(() => useWordGame({
                    mode: "hiragana", filter, gameType, disableNext: false, suppressFocus: true, lang: "en",
                    sessionId: 1, onSessionEvent: () => {}, reviewQuestions: reviewed, reviewSource: "deck",
                }))
                await waitFor(() => expect(result.current.currentWord?.kana).toBe("ねこ"))
                expect(result.current.isVocabularyWord).toBe(true)
                if (gameType === "guess") {
                    expect(result.current.options).toHaveLength(3)
                    expect(new Set(result.current.options).size).toBe(3)
                    expect(result.current.options).toContain("neko")
                    for (const option of result.current.options!) {
                        expect(singleKanaFallbacks.has(option)).toBe(false)
                    }
                }
            }
        } finally {
            wordSpy.mockRestore()
            charSpy.mockRestore()
        }
    })

    it("keeps isVocabularyWord false during mistake reviews in characters and guess modes, and true for dictionary words in words mode", async () => {
        const kanaPrompt: JapaneseWord = { kana: "こりぴょ", romaji: "koripyo", type: "hiragana", groups: [] }
        const vocabWord: JapaneseWord = { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [], meaning: "cat", kanji: "猫" }

        const charMistake = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "characters", disableNext: false, suppressFocus: true, lang: "en",
            sessionId: 1, onSessionEvent: () => {},
            reviewQuestions: [{ word: kanaPrompt, options: null }],
            reviewSource: "mistakes",
        }))
        await waitFor(() => expect(charMistake.result.current.currentWord?.kana).toBe("こりぴょ"))
        expect(charMistake.result.current.isVocabularyWord).toBe(false)
        charMistake.unmount()

        const guessMistake = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "guess", disableNext: false, suppressFocus: true, lang: "en",
            sessionId: 2, onSessionEvent: () => {},
            reviewQuestions: [{ word: kanaPrompt, options: ["koripyo", "saku", "neko"] }],
            reviewSource: "mistakes",
        }))
        await waitFor(() => expect(guessMistake.result.current.currentWord?.kana).toBe("こりぴょ"))
        expect(guessMistake.result.current.isVocabularyWord).toBe(false)
        guessMistake.unmount()

        const wordsMistake = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "words", disableNext: false, suppressFocus: true, lang: "en",
            sessionId: 3, onSessionEvent: () => {},
            reviewQuestions: [{ word: vocabWord, options: null }],
            reviewSource: "mistakes",
        }))
        await waitFor(() => expect(wordsMistake.result.current.currentWord?.kana).toBe("ねこ"))
        expect(wordsMistake.result.current.isVocabularyWord).toBe(true)
        wordsMistake.unmount()
    })

    it("builds length-matched multi-kana distractors for 2-word review decks and ignores single-kana review entries", async () => {
        const singleKanaFallbacks = new Set(["a", "i", "u", "e", "o", "ka", "ki", "ku", "ke", "ko", "sa", "shi", "su", "ta", "na", "ha", "ma", "ya", "ra", "wa"])
        const wordSpy = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "さかな", romaji: "sakana", type: "hiragana", groups: [] })
        const charSpy = spyOn(words, "getRandomCharacter").mockResolvedValue({ kana: "とり", romaji: "tori", type: "hiragana", groups: [] })
        try {
            const reviewed: words.WordQuestion[] = [
                { word: { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [], meaning: "cat", kanji: "猫" }, options: null },
                { word: { kana: "いぬ", romaji: "inu", type: "hiragana", groups: [], meaning: "dog", kanji: "犬" }, options: null },
                { word: { kana: "あ", romaji: "a", type: "hiragana", groups: [] }, options: null },
            ]
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "guess", disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 1, onSessionEvent: () => {}, reviewQuestions: reviewed,
            }))
            await waitFor(() => expect(result.current.currentWord?.kana).toBe("ねこ"))
            expect(result.current.options).toHaveLength(3)
            expect(new Set(result.current.options).size).toBe(3)
            expect(result.current.options).toContain("neko")
            expect(result.current.options).toContain("inu")
            expect(result.current.options).not.toContain("a")
            for (const option of result.current.options!) {
                expect(singleKanaFallbacks.has(option)).toBe(false)
            }
        } finally {
            wordSpy.mockRestore()
            charSpy.mockRestore()
        }
    })

    it("falls back silently to local multi-kana generation when mobile wordset consent is required during review", async () => {
        const singleKanaFallbacks = new Set(["a", "i", "u", "e", "o", "ka", "ki", "ku", "ke", "ko", "sa", "shi", "su", "ta", "na", "ha", "ma", "ya", "ra", "wa"])
        const consentError = new wordsets.ConsentRequired("Wordset fetch blocked")
        const wordSpy = spyOn(words, "getRandomWord").mockImplementation(() => Promise.reject(consentError))
        const generated: JapaneseWord[] = [
            { kana: "きく", romaji: "kiku", type: "hiragana", groups: [] },
            { kana: "やま", romaji: "yama", type: "hiragana", groups: [] },
        ]
        const charSpy = spyOn(words, "getRandomCharacter").mockImplementation(async () => generated.shift() ?? null)
        try {
            const reviewed: words.WordQuestion[] = [
                { word: { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [], meaning: "cat", kanji: "猫" }, options: null },
            ]
            const { result } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "guess", disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 1, onSessionEvent: () => {}, reviewQuestions: reviewed,
            }))
            await waitFor(() => expect(result.current.currentWord?.kana).toBe("ねこ"))
            expect(result.current.loadError).toBe(false)
            expect(result.current.options).toHaveLength(3)
            expect(new Set(result.current.options).size).toBe(3)
            expect(result.current.options).toContain("neko")
            for (const option of result.current.options!) {
                expect(singleKanaFallbacks.has(option)).toBe(false)
            }
        } finally {
            wordSpy.mockRestore()
            charSpy.mockRestore()
        }
    })

    it("keeps single-kana choices when reviewing a 1-kana item in guess mode", async () => {
        const singleKanaFallbacks = new Set(["a", "i", "u", "e", "o", "ka", "ki", "ku", "ke", "ko", "sa", "shi", "su", "ta", "na", "ha", "ma", "ya", "ra", "wa"])
        const reviewed: words.WordQuestion[] = [
            { word: { kana: "あ", romaji: "a", type: "hiragana", groups: [] }, options: null },
        ]
        const { result } = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "guess", disableNext: false, suppressFocus: true, lang: "en",
            sessionId: 1, onSessionEvent: () => {}, reviewQuestions: reviewed,
        }))
        await waitFor(() => expect(result.current.currentWord?.kana).toBe("あ"))
        expect(result.current.options).toHaveLength(3)
        expect(new Set(result.current.options).size).toBe(3)
        expect(result.current.options).toContain("a")
        for (const option of result.current.options!) {
            expect(singleKanaFallbacks.has(option)).toBe(true)
        }
    })

    it("skips JSON.stringify and Array.prototype.sort on keystrokes while recomputing keys on config changes", async () => {
        resolvers = []
        const stableFilter = { selectedGroups: ["b", "a"], minLength: 1, maxLength: 6 }
        const stableInitial = { mode: "hiragana" as const, gameType: "characters" as const, filter: stableFilter, question: { word: serverWord, options: null } }
        const { result, rerender } = renderHook(
            ({ mode, currentFilter }: { mode: "hiragana" | "katakana"; currentFilter: typeof stableFilter }) => useWordGame({
                mode, filter: currentFilter, gameType: "characters", disableNext: false, suppressFocus: true, lang: "es",
                sessionId: 1, onSessionEvent: () => {}, initialQuestion: stableInitial,
            }),
            { initialProps: { mode: "hiragana" as "hiragana" | "katakana", currentFilter: stableFilter } },
        )
        await waitFor(() => expect(resolvers.length).toBeGreaterThan(0))
        await resolveWord(0, "saku")

        const stringifySpy = spyOn(JSON, "stringify")
        const sortSpy = spyOn(Array.prototype, "sort")
        try {
            for (const value of ["s", "sa", "sak", "saku", "sak", "sa"]) {
                act(() => result.current.setUserInput(value))
            }
            expect(stringifySpy).toHaveBeenCalledTimes(0)
            expect(sortSpy).toHaveBeenCalledTimes(0)

            rerender({ mode: "katakana", currentFilter: { selectedGroups: ["c", "a"], minLength: 1, maxLength: 6 } })
            expect(stringifySpy.mock.calls.length).toBeGreaterThan(0)
            expect(sortSpy.mock.calls.length).toBeGreaterThan(0)
            expect(resolvers.length).toBeGreaterThan(1)
        } finally {
            stringifySpy.mockRestore()
            sortSpy.mockRestore()
        }
    })
})

describe("Review grading in characters mode", () => {
    it("accepts conventional greeting and particle readings in characters review sessions", async () => {
        const cases: Array<{ word: JapaneseWord; answer: string }> = [
            { word: { kana: "こんにちは", romaji: "konnichiha", type: "hiragana", groups: [] }, answer: "konnichiwa" },
            { word: { kana: "こんばんは", romaji: "konbanha", type: "hiragana", groups: [] }, answer: "konbanwa" },
            { word: { kana: "へ", romaji: "he", type: "hiragana", groups: [] }, answer: "e" },
            { word: { kana: "は", romaji: "ha", type: "hiragana", groups: [] }, answer: "wa" },
        ]

        for (const { word: reviewWord, answer } of cases) {
            const onQuestionCorrect = mock()
            const onQuestionMissed = mock()
            const { result, unmount } = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "characters",
                disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 1, onSessionEvent: () => {},
                reviewQuestions: [{ word: reviewWord, options: null }],
                reviewSource: "deck",
                onQuestionCorrect, onQuestionMissed,
            }))
            await waitFor(() => expect(result.current.currentWord?.kana).toBe(reviewWord.kana))
            expect(result.current.isVocabularyWord).toBe(true)

            act(() => { result.current.checkAnswer(answer) })

            expect(result.current.feedback).toBe("correct")
            expect(result.current.errorDetails).toBeNull()
            expect(onQuestionCorrect).toHaveBeenCalledTimes(1)
            expect(onQuestionCorrect).toHaveBeenCalledWith({ word: reviewWord, options: null })
            expect(onQuestionMissed).not.toHaveBeenCalled()
            unmount()
        }
    })

    it("keeps non-review characters mode strict for standalone kana", async () => {
        resolvers = []
        const onQuestionCorrect = mock()
        const onQuestionMissed = mock()
        const { result } = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "characters",
            disableNext: false, suppressFocus: true, lang: "en",
            sessionId: 1, onSessionEvent: () => {},
            onQuestionCorrect, onQuestionMissed,
        }))
        const haChar: JapaneseWord = { kana: "は", romaji: "ha", type: "hiragana", groups: [] }
        await act(async () => { resolvers[0]!(haChar) })
        expect(result.current.isVocabularyWord).toBe(false)

        await act(async () => { await result.current.checkAnswer("wa") })

        expect(result.current.feedback).toBe("incorrect")
        expect(onQuestionCorrect).not.toHaveBeenCalled()
        expect(onQuestionMissed).toHaveBeenCalledTimes(1)
        expect(onQuestionMissed).toHaveBeenCalledWith({ word: haChar, options: null })
    })

    it("keeps random kana strict when reviewing answered or skipped mistakes", async () => {
        for (const missBy of ["answer", "skip"] as const) {
            resolvers = []
            const missed: words.WordQuestion[] = []
            const practice = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "characters",
                disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 1, onSessionEvent: () => {},
                onQuestionMissed: question => { missed.push(question) },
            }))
            await act(async () => { resolvers[0]!({ kana: "は", romaji: "ha", type: "hiragana", groups: [] }) })
            await act(async () => {
                if (missBy === "answer") await practice.result.current.checkAnswer("wa")
                else practice.result.current.skipWord()
            })
            expect(missed).toHaveLength(1)
            practice.unmount()

            for (const [answer, expected] of [["wa", "incorrect"], ["ha", "correct"]] as const) {
                const review = renderHook(() => useWordGame({
                    mode: "hiragana", filter, gameType: "characters",
                    disableNext: false, suppressFocus: true, lang: "en",
                    sessionId: 2, onSessionEvent: () => {}, reviewQuestions: missed, reviewSource: "mistakes",
                }))
                await waitFor(() => expect(review.result.current.currentWord?.kana).toBe("は"))
                expect(review.result.current.isVocabularyWord).toBe(false)
                await act(async () => { await review.result.current.checkAnswer(answer) })
                expect(review.result.current.feedback).toBe(expected)
                review.unmount()
            }

            // Even if switched to words mode, a prompt missed in characters mode is not a vocabulary word
            const wordsReview = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "words",
                disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 3, onSessionEvent: () => {}, reviewQuestions: missed, reviewSource: "mistakes",
            }))
            await waitFor(() => expect(wordsReview.result.current.currentWord?.kana).toBe("は"))
            expect(wordsReview.result.current.isVocabularyWord).toBe(false)
            wordsReview.unmount()
        }
    })

    it("preserves vocabulary provenance and grading when retrying missed deck cards in characters and guess modes", async () => {
        for (const missBy of ["answer", "skip"] as const) {
            const greetingWord: JapaneseWord = { kana: "こんにちは", romaji: "konnichiha", type: "hiragana", groups: [], meaning: "hello" }
            const missed: words.WordQuestion[] = []
            const deckSession = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "characters",
                disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 1, onSessionEvent: () => {},
                reviewQuestions: [{ word: greetingWord, options: null }],
                reviewSource: "deck",
                onQuestionMissed: question => { missed.push(question) },
            }))
            await waitFor(() => expect(deckSession.result.current.currentWord?.kana).toBe("こんにちは"))
            expect(deckSession.result.current.isVocabularyWord).toBe(true)

            await act(async () => {
                if (missBy === "answer") await deckSession.result.current.checkAnswer("wrong")
                else deckSession.result.current.skipWord()
            })
            expect(missed).toHaveLength(1)
            deckSession.unmount()

            const onQuestionCorrect = mock()
            const mistakeRetry = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "characters",
                disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 2, onSessionEvent: () => {},
                reviewQuestions: missed,
                reviewSource: "mistakes",
                onQuestionCorrect,
            }))
            await waitFor(() => expect(mistakeRetry.result.current.currentWord?.kana).toBe("こんにちは"))
            expect(mistakeRetry.result.current.isVocabularyWord).toBe(true)

            act(() => { mistakeRetry.result.current.checkAnswer("konnichiwa") })
            expect(mistakeRetry.result.current.feedback).toBe("correct")
            expect(onQuestionCorrect).toHaveBeenCalledTimes(1)
            mistakeRetry.unmount()
        }

        const vocabWord: JapaneseWord = { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [], meaning: "cat", kanji: "猫" }
        const missedGuess: words.WordQuestion[] = []
        const guessDeck = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "guess",
            disableNext: false, suppressFocus: true, lang: "en",
            sessionId: 3, onSessionEvent: () => {},
            reviewQuestions: [{ word: vocabWord, options: ["neko", "inu", "tori"] }],
            reviewSource: "deck",
            onQuestionMissed: question => { missedGuess.push(question) },
        }))
        await waitFor(() => expect(guessDeck.result.current.currentWord?.kana).toBe("ねこ"))
        expect(guessDeck.result.current.isVocabularyWord).toBe(true)
        act(() => { guessDeck.result.current.checkAnswer("inu") })
        expect(missedGuess).toHaveLength(1)
        guessDeck.unmount()

        const guessRetry = renderHook(() => useWordGame({
            mode: "hiragana", filter, gameType: "guess",
            disableNext: false, suppressFocus: true, lang: "en",
            sessionId: 4, onSessionEvent: () => {},
            reviewQuestions: missedGuess,
            reviewSource: "mistakes",
        }))
        await waitFor(() => expect(guessRetry.result.current.currentWord?.kana).toBe("ねこ"))
        expect(guessRetry.result.current.isVocabularyWord).toBe(true)
        guessRetry.unmount()
    })

    it("keeps guess review mode synchronous and strict for saved particle cards", async () => {
        const detectSpy = spyOn(detection, "detectErrors")
        const particleWord: JapaneseWord = { kana: "は", romaji: "wa", type: "hiragana", groups: [] }
        const particleOptions = ["wa", "ha", "e"]
        try {
            const onMissedCorrect = mock()
            const onMissed = mock()
            const wrongSession = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "guess",
                disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 1, onSessionEvent: () => {},
                reviewQuestions: [{ word: particleWord, options: particleOptions }],
                reviewSource: "deck",
                onQuestionCorrect: onMissedCorrect, onQuestionMissed: onMissed,
            }))
            await waitFor(() => expect(wrongSession.result.current.currentWord?.kana).toBe("は"))
            expect(wrongSession.result.current.isVocabularyWord).toBe(true)

            act(() => { wrongSession.result.current.checkAnswer("ha") })

            expect(wrongSession.result.current.feedback).toBe("incorrect")
            expect(wrongSession.result.current.selectedOption).toBe("ha")
            expect(onMissed).toHaveBeenCalledTimes(1)
            expect(onMissedCorrect).not.toHaveBeenCalled()
            expect(detectSpy).not.toHaveBeenCalled()
            wrongSession.unmount()

            const onCorrect = mock()
            const onCorrectMissed = mock()
            const rightSession = renderHook(() => useWordGame({
                mode: "hiragana", filter, gameType: "guess",
                disableNext: false, suppressFocus: true, lang: "en",
                sessionId: 2, onSessionEvent: () => {},
                reviewQuestions: [{ word: particleWord, options: particleOptions }],
                reviewSource: "deck",
                onQuestionCorrect: onCorrect, onQuestionMissed: onCorrectMissed,
            }))
            await waitFor(() => expect(rightSession.result.current.currentWord?.kana).toBe("は"))

            act(() => { rightSession.result.current.checkAnswer("wa") })

            expect(rightSession.result.current.feedback).toBe("correct")
            expect(rightSession.result.current.selectedOption).toBe("wa")
            expect(onCorrect).toHaveBeenCalledTimes(1)
            expect(onCorrectMissed).not.toHaveBeenCalled()
            expect(detectSpy).not.toHaveBeenCalled()
            rightSession.unmount()
        } finally {
            detectSpy.mockRestore()
        }
    })
})
