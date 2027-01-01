import { describe, expect, it, spyOn } from "bun:test"
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime"
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime"
import { StrictMode } from "react"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import WordsPage from "../../../app/words/page"
import { GameCard } from "./game-card"
import { WordsPracticeClient } from "./words-practice-client"
import { getWordsSubtitleKey } from "./words-subtitle"
import { I18nProvider } from "@/lib/i18n"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import en from "@/locales/en.json"
import es from "@/locales/es.json"
import ja from "@/locales/ja.json"
import { ThemeProvider } from "@/lib/theme"
import { SiteHeader } from "@/components/layouts/site-header"
import { PracticeSettingsTrigger } from "@/components/game/practice-settings-trigger"
import { ReviewDeckBanner } from "@/components/game/review-deck-banner"
import { clearReviewDeck, readReviewDeck, saveReviewItem } from "@/lib/review-deck"
import { practiceKey } from "@/lib/practice-preferences"
import * as shared from "@/lib/japanese/shared"
import * as words from "@/lib/japanese/words"
import { ConsentRequired, normalizeLang, wordsetAcquisition } from "@/lib/japanese/wordsets"
import type { CharacterGroup } from "@/types/japanese"
import { fixtureManifest } from "@/test/wordset-fixture"

const groups: CharacterGroup[] = [{ id: "vowels", label: "Vowels", labelJp: "あ", type: "hiragana", characters: ["あ"] }]
const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} }
const ui = <StrictMode><AppRouterContext value={router}><SearchParamsContext value={new URLSearchParams()}><ThemeProvider><I18nProvider initialLang="en"><LiveAnnouncerProvider><WordsPage /></LiveAnnouncerProvider></I18nProvider></ThemeProvider></SearchParamsContext></AppRouterContext></StrictMode>
const clientOnlyUi = <StrictMode><AppRouterContext value={router}><SearchParamsContext value={new URLSearchParams()}><ThemeProvider><I18nProvider initialLang="en"><LiveAnnouncerProvider><WordsPracticeClient /></LiveAnnouncerProvider></I18nProvider></ThemeProvider></SearchParamsContext></AppRouterContext></StrictMode>

describe("Words filter initialization", () => {
    it("mounts GameCard immediately with server-provided character groups without calling getCharacterGroups", async () => {
        const load = spyOn(shared, "getCharacterGroups")
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        try {
            const { container, unmount } = render(ui)
            expect(load).not.toHaveBeenCalled()
            expect(getWord).toHaveBeenCalled()
            expect((await screen.findByTestId("question-display")).textContent).toBe("あいう")
            expect(container.querySelector('[aria-busy="true"]')).toBeNull()
            unmount()
        } finally {
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
        }
    })

    for (const applyBeforeLoad of [false, true]) {
        it(`loads current groups without overwriting an applied filter (${applyBeforeLoad})`, async () => {
            const pending: ((groups: CharacterGroup[]) => void)[] = []
            const load = spyOn(shared, "getCharacterGroups").mockImplementation(() => new Promise(resolve => pending.push(resolve)))
            const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
            const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
            const originalScroll = HTMLElement.prototype.scrollIntoView
            HTMLElement.prototype.scrollIntoView = () => {}
            try {
                const { unmount } = render(clientOnlyUi)
                expect(pending).toHaveLength(2)
                if (applyBeforeLoad) {
                    fireEvent.click(screen.getByTestId("settings-trigger"))
                    fireEvent.click(await screen.findByRole("button", { name: "20" }))
                    fireEvent.click(screen.getByRole("button", { name: "Save Settings" }))
                }
                await act(async () => pending[1]!(groups))
                await act(async () => pending[0]!([{ ...groups[0]!, id: "obsolete", label: "Obsolete" }]))
                fireEvent.click(screen.getByTestId("settings-trigger"))
                fireEvent.click(await screen.findByRole("radio", { name: /Custom/ }))
                expect(screen.queryByText("Obsolete")).toBeNull()
                const save = screen.getByRole("button", { name: "Save Settings" })
                if (applyBeforeLoad) expect(save).toBeDisabled()
                else expect(save).toBeEnabled()
                unmount()
            } finally {
                load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
                HTMLElement.prototype.scrollIntoView = originalScroll
            }
        })
    }
})

describe("Words load error recovery", () => {
    it("renders a retryable alert on rejected word load and recovers when Try again is clicked", async () => {
        const consoleError = spyOn(console, "error").mockImplementation(() => {})
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        let shouldFail = true
        const getWord = spyOn(words, "getRandomWord").mockImplementation(async () => {
            if (shouldFail) throw new Error("wordset load failed")
            return { kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] }
        })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            const rendered = render(ui)
            unmount = rendered.unmount
            const retryButton = await screen.findByRole("button", { name: "Try again" })
            expect(screen.getByText("Could not load this practice. Try again.", { selector: "p" })).toBeTruthy()
            expect(screen.queryByText("No words available")).toBeNull()
            expect(retryButton.closest('[role="alert"]')).toBeNull()
            expect(retryButton.closest('[role="status"]')).toBeNull()
            await waitFor(() => {
                expect(
                    Array.from(rendered.container.querySelectorAll('[data-live-announcer] [role="alert"]')).map((el) => el.textContent),
                ).toContain("Could not load this practice. Try again.")
            })

            shouldFail = false
            fireEvent.click(retryButton)

            await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull())
            expect((await screen.findByTestId("question-display")).textContent).toBe("あいう")
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore(); consoleError.mockRestore()
        }
    })

    it("renders a retryable alert instead of an infinite spinner when Guess distractors fail", async () => {
        const consoleError = spyOn(console, "error").mockImplementation(() => {})
        let charCalls = 0
        const getChar = spyOn(words, "getRandomCharacter").mockImplementation(async () => {
            charCalls += 1
            if (charCalls === 1) return { kana: "あ", romaji: "a", type: "hiragana", groups: [] }
            if (charCalls === 2) throw new Error("distractor failure")
            const fallback = [
                { kana: "い", romaji: "i", type: "hiragana" as const, groups: [] },
                { kana: "う", romaji: "u", type: "hiragana" as const, groups: [] },
                { kana: "え", romaji: "e", type: "hiragana" as const, groups: [] },
            ]
            return fallback[(charCalls - 3) % fallback.length]!
        })
        let unmount: (() => void) | undefined
        try {
            const rendered = render(
                <ThemeProvider>
                    <I18nProvider initialLang="en">
                        <LiveAnnouncerProvider>
                            <GameCard
                                mode="hiragana"
                                filter={{ selectedGroups: ["vowels"], minLength: 1, maxLength: 6 }}
                                gameType="guess"
                                sessionId={0}
                                onSessionEvent={() => {}}
                                suppressFocus
                            />
                        </LiveAnnouncerProvider>
                    </I18nProvider>
                </ThemeProvider>,
            )
            unmount = rendered.unmount
            const retryButton = await screen.findByRole("button", { name: "Try again" })
            expect(screen.getByText("Could not load this practice. Try again.", { selector: "p" })).toBeTruthy()
            expect(retryButton.closest('[role="alert"]')).toBeNull()
            expect(rendered.container.querySelector(".animate-spin")).toBeNull()
            await waitFor(() => {
                expect(
                    Array.from(rendered.container.querySelectorAll('[data-live-announcer] [role="alert"]')).map((el) => el.textContent),
                ).toContain("Could not load this practice. Try again.")
            })

            fireEvent.click(retryButton)

            await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull())
            expect(await screen.findByText("い")).toBeTruthy()
            expect(screen.getAllByTestId("guess-option")).toHaveLength(3)
        } finally {
            unmount?.()
            getChar.mockRestore(); consoleError.mockRestore()
        }
    })

    it("announces WordsPracticeClient group loading politely and group errors assertively without wrapping Retry in role=alert", async () => {
        let rejectGroups: ((err: Error) => void) | undefined
        let calls = 0
        const load = spyOn(shared, "getCharacterGroups").mockImplementation(() => {
            calls += 1
            if (calls <= 2) {
                return new Promise((_, reject) => {
                    rejectGroups = reject
                })
            }
            return Promise.resolve(groups)
        })
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            const rendered = render(clientOnlyUi)
            unmount = rendered.unmount
            const inlineLive = () =>
                Array.from(rendered.container.querySelectorAll('[role="status"], [role="alert"]')).filter(
                    (el) => !el.closest("[data-live-announcer]"),
                )
            expect(inlineLive()).toHaveLength(0)
            expect(
                Array.from(rendered.container.querySelectorAll('[data-live-announcer] [role="status"]')).map((el) => el.textContent),
            ).toContain("Loading...")
            const loadingCard = rendered.container.querySelector('[data-practice-status="loading"]') as HTMLElement
            expect(loadingCard).not.toBeNull()
            expect(loadingCard).toHaveClass("ink-card")
            expect(loadingCard).toHaveAttribute("aria-busy", "true")
            expect(screen.getByText("Loading...", { selector: "p" })).toHaveClass("motion-safe:animate-pulse")

            await act(async () => {
                rejectGroups?.(new Error("groups failed"))
            })

            const retryButton = await screen.findByRole("button", { name: "Try again" })
            const errorCard = rendered.container.querySelector('[data-practice-status="error"]') as HTMLElement
            expect(errorCard).not.toBeNull()
            expect(errorCard).toHaveClass("ink-card")
            expect(errorCard).not.toHaveAttribute("aria-busy")
            expect(retryButton).toHaveAttribute("data-slot", "button")
            expect(retryButton).toHaveClass("min-h-11")
            expect(retryButton.closest('[role="alert"]')).toBeNull()
            expect(inlineLive()).toHaveLength(0)
            expect(
                Array.from(rendered.container.querySelectorAll('[data-live-announcer] [role="alert"]')).map((el) => el.textContent),
            ).toContain("Could not load this practice. Try again.")

            fireEvent.click(retryButton)
            expect((await screen.findByTestId("question-display")).textContent).toBe("あいう")
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
        }
    })

    it("keeps the Settings-only empty state for genuine empty-filter null results", async () => {
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue(null)
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <ThemeProvider>
                    <I18nProvider initialLang="en">
                        <GameCard
                            mode="hiragana"
                            filter={{ selectedGroups: ["vowels"], minLength: 1, maxLength: 6 }}
                            gameType="words"
                            sessionId={0}
                            onSessionEvent={() => {}}
                            suppressFocus
                        />
                    </I18nProvider>
                </ThemeProvider>,
            ))
            expect(await screen.findByRole("button", { name: "Settings" })).toBeTruthy()
            expect(screen.queryByRole("alert")).toBeNull()
            expect(screen.queryByRole("button", { name: "Try again" })).toBeNull()
        } finally {
            unmount?.()
            getWord.mockRestore()
        }
    })
})

describe("Words pacing updates", () => {
    it("preserves progress on pacing-only edits and resets on subject changes", async () => {
        localStorage.clear()
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あ", romaji: "a", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(ui))
            expect((await screen.findByTestId("question-display")).textContent).toBe("あ")

            // Submit a correct answer so session is active
            const input = screen.getByRole("textbox")
            fireEvent.change(input, { target: { value: "a" } })
            fireEvent.keyDown(input, { key: "Enter" })
            await waitFor(() => {
                const bar = screen.getByRole("progressbar")
                expect(bar.getAttribute("value")).toBe("1")
                expect(bar.getAttribute("max")).toBe("10")
            })

            // Open settings and change only targetCount to 20 -> no restart notice, progress preserved
            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("button", { name: "20" }))
            expect(screen.queryByText(en["practice.restartNotice"])).toBeNull()
            fireEvent.click(screen.getByRole("button", { name: "Save Settings" }))

            await waitFor(() => {
                const bar = screen.getByRole("progressbar")
                expect(bar.getAttribute("value")).toBe("1")
                expect(bar.getAttribute("max")).toBe("20")
            })

            // Open settings and change subject mode to Katakana -> restart notice shown, session resets on save
            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("radio", { name: /katakana/i }))
            expect(screen.getByText(en["practice.restartNotice"])).toBeTruthy()
            fireEvent.click(screen.getByRole("button", { name: "Save Settings" }))

            await waitFor(() => {
                const bar = screen.getByRole("progressbar")
                expect(bar.getAttribute("value")).toBe("0")
                expect(bar.getAttribute("max")).toBe("20")
            })
        } finally {
            unmount?.()
            localStorage.clear()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
        }
    })
})

describe("Words mode-aware subtitle", () => {
    it("resolves mode-aware subtitle keys for guess, typed, custom, and review modes", () => {
        expect(getWordsSubtitleKey("hiragana", "guess")).toBe("tipGuess")
        expect(getWordsSubtitleKey("katakana", "guess")).toBe("tipGuess")
        expect(getWordsSubtitleKey("both", "guess")).toBe("tipGuess")
        expect(getWordsSubtitleKey("custom", "guess")).toBe("tipGuess")
        expect(getWordsSubtitleKey("hiragana", "words")).toBe("tipTyping")
        expect(getWordsSubtitleKey("katakana", "words")).toBe("tipTyping")
        expect(getWordsSubtitleKey("both", "characters")).toBe("tipTyping")
        expect(getWordsSubtitleKey("custom", "words")).toBe("tip")
        expect(getWordsSubtitleKey("custom", "characters")).toBe("tip")
        expect(getWordsSubtitleKey("hiragana", "guess", "mistakes")).toBe("tipGuess")
        expect(getWordsSubtitleKey("hiragana", "words", "mistakes")).toBe("tipTyping")
        expect(getWordsSubtitleKey("hiragana", "characters", "mistakes")).toBe("tipTyping")
        expect(getWordsSubtitleKey("custom", "words", "mistakes")).toBe("tip")
        expect(getWordsSubtitleKey("hiragana", "guess", "deck")).toBe("tipReviewGuess")
        expect(getWordsSubtitleKey("custom", "guess", "deck")).toBe("tipReviewGuess")
        expect(getWordsSubtitleKey("hiragana", "words", "deck")).toBe("tipReviewTyping")
        expect(getWordsSubtitleKey("hiragana", "characters", "deck")).toBe("tipReviewTyping")
        expect(getWordsSubtitleKey("custom", "words", "deck")).toBe("tipReviewTyping")
    })

    it("keeps Random Characters header, hides ReviewDeckBanner, and omits vocabulary actions during mistake review", async () => {
        localStorage.clear()
        localStorage.setItem(practiceKey("words"), JSON.stringify({
            version: 1,
            mode: "hiragana",
            gameType: "characters",
            playMode: "session",
            targetCount: 1,
            filter: null,
        }))
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getChar = spyOn(words, "getRandomCharacter").mockResolvedValue({ kana: "こりぴょ", romaji: "koripyo", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("こりぴょ")
            const input = screen.getByRole("textbox")
            fireEvent.change(input, { target: { value: "wrong" } })
            fireEvent.keyDown(input, { key: "Enter" })

            await waitFor(() => expect(screen.getByRole("button", { name: en.viewSummary })).toBeTruthy())
            fireEvent.click(screen.getByRole("button", { name: en.viewSummary }))

            fireEvent.click(await screen.findByRole("button", { name: en["practice.review"] }))

            expect((await screen.findByTestId("question-display")).textContent).toBe("こりぴょ")
            expect(screen.queryByTestId("review-deck-banner")).toBeNull()
            expect(screen.queryByText(en["reviewDeck.reviewingBanner"])).toBeNull()
            expect(screen.getByText(`${en.hiraganaLabel} · ${en.modeCharacters}`)).toBeTruthy()
            expect(screen.queryByText(`${en["reviewDeck.homeTitle"]} · ${en.modeWords}`)).toBeNull()
            expect(screen.getByText(en.tipTyping)).toBeTruthy()
            expect(screen.queryByText(en.tipReviewTyping)).toBeNull()
            expect(screen.getByTestId("session-progress").textContent).toContain(en["practice.reviewing"])

            // Answer the card during mistake review: vocabulary actions must remain hidden
            const reviewInput = screen.getByRole("textbox")
            fireEvent.change(reviewInput, { target: { value: "koripyo" } })
            fireEvent.keyDown(reviewInput, { key: "Enter" })

            await waitFor(() => expect(screen.getByRole("button", { name: en.viewSummary })).toBeTruthy())
            expect(screen.queryByRole("button", { name: en["reviewDeck.saveToReview"] })).toBeNull()
            expect(screen.queryByRole("link", { name: en["studyBridge.inspectInAnalyzer"] })).toBeNull()
            expect(readReviewDeck("words")).toEqual([])
        } finally {
            unmount?.()
            load.mockRestore(); getChar.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("keeps Words mode header and hides ReviewDeckBanner during Words mistake review with an empty deck while keeping vocabulary actions", async () => {
        localStorage.clear()
        localStorage.setItem(practiceKey("words"), JSON.stringify({
            version: 1,
            mode: "hiragana",
            gameType: "words",
            playMode: "session",
            targetCount: 1,
            filter: null,
        }))
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({
            kana: "ねこ",
            romaji: "neko",
            type: "hiragana",
            groups: [],
            meaning: "cat",
            kanji: "猫",
        })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("ねこ")
            const input = screen.getByRole("textbox")
            fireEvent.change(input, { target: { value: "wrong" } })
            fireEvent.keyDown(input, { key: "Enter" })

            await waitFor(() => expect(screen.getByRole("button", { name: en.viewSummary })).toBeTruthy())
            // Clear persisted deck so the deck is empty when entering mistake review
            await act(async () => {
                clearReviewDeck("words")
            })

            fireEvent.click(screen.getByRole("button", { name: en.viewSummary }))
            fireEvent.click(await screen.findByRole("button", { name: en["practice.review"] }))

            expect((await screen.findByTestId("question-display")).textContent).toBe("ねこ")
            expect(screen.queryByTestId("review-deck-banner")).toBeNull()
            expect(screen.getByText(`${en.hiraganaLabel} · ${en.modeWords}`)).toBeTruthy()
            expect(screen.queryByText(`${en["reviewDeck.homeTitle"]} · ${en.modeWords}`)).toBeNull()
            expect(screen.getByText(en.tipTyping)).toBeTruthy()
            expect(screen.queryByText(en.tipReviewTyping)).toBeNull()
            expect(screen.getByTestId("session-progress").textContent).toContain(en["practice.reviewing"])

            // Dictionary words in Words mode keep vocabulary save and analyzer actions
            const reviewInput = screen.getByRole("textbox")
            fireEvent.change(reviewInput, { target: { value: "neko" } })
            fireEvent.keyDown(reviewInput, { key: "Enter" })

            await waitFor(() => expect(screen.getByRole("button", { name: en.viewSummary })).toBeTruthy())
            expect(screen.getByRole("button", { name: en["reviewDeck.saveToReview"] })).toBeTruthy()
            expect(screen.getByRole("link", { name: en["studyBridge.inspectInAnalyzer"] })).toBeTruthy()
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("preserves vocabulary actions and conventional readings when retrying missed Review Deck cards in Random Characters mode", async () => {
        localStorage.clear()
        localStorage.setItem(practiceKey("words"), JSON.stringify({
            version: 1,
            mode: "hiragana",
            gameType: "characters",
            playMode: "session",
            targetCount: 1,
            filter: null,
        }))
        saveReviewItem("words", {
            word: { kana: "こんにちは", romaji: "konnichiha", type: "hiragana", groups: [], meaning: "hello", kanji: "今日は" },
            options: null,
        }, "saved")
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getChar = spyOn(words, "getRandomCharacter").mockResolvedValue({ kana: "とり", romaji: "tori", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams("review=1")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("こんにちは")

            // Miss the deck card so the summary offers "Practice missed items"
            const input = screen.getByRole("textbox")
            fireEvent.change(input, { target: { value: "wrong" } })
            fireEvent.keyDown(input, { key: "Enter" })
            fireEvent.click(await screen.findByRole("button", { name: en.viewSummary }))
            fireEvent.click(await screen.findByRole("button", { name: en["practice.review"] }))

            // Retry with conventional reading: accepted as correct and keeps vocabulary actions
            expect((await screen.findByTestId("question-display")).textContent).toBe("こんにちは")
            const retryInput = screen.getByRole("textbox")
            fireEvent.change(retryInput, { target: { value: "konnichiwa" } })
            fireEvent.keyDown(retryInput, { key: "Enter" })

            await waitFor(() => expect(screen.getByRole("button", { name: en.viewSummary })).toBeTruthy())
            expect(screen.getByText(en.correct)).toBeTruthy()
            expect(screen.getByRole("button", { name: en["reviewDeck.removeFromReview"] })).toBeTruthy()
            expect(screen.getByRole("link", { name: en["studyBridge.inspectInAnalyzer"] })).toBeTruthy()
            expect(screen.getByRole("link", { name: new RegExp(en["studyBridge.openInJisho"]) })).toBeTruthy()
        } finally {
            unmount?.()
            load.mockRestore(); getChar.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    for (const [lang, locale] of [["en", en], ["es", es], ["ja", ja]] as const) {
        it(`shows Review Deck header configuration and subtitle during review and restores regular practice on exit (${lang})`, async () => {
            localStorage.clear()
            const persistedSettings = JSON.stringify({
                version: 1,
                mode: "hiragana",
                gameType: "guess",
                playMode: "session",
                targetCount: 10,
                filter: null,
            })
            localStorage.setItem(practiceKey("words"), persistedSettings)
            saveReviewItem("words", {
                word: { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [], meaning: "cat", kanji: "猫" },
                options: null,
            }, "saved")
            const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
            const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "いぬ", romaji: "inu", type: "hiragana", groups: [] })
            const getChar = spyOn(words, "getRandomCharacter").mockResolvedValue({ kana: "とり", romaji: "tori", type: "hiragana", groups: [] })
            const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
            let unmount: (() => void) | undefined
            try {
                ;({ unmount } = render(
                    <AppRouterContext.Provider value={router}>
                        <SearchParamsContext.Provider value={new URLSearchParams("review=1")}>
                            <ThemeProvider>
                                <I18nProvider initialLang={lang}>
                                    <LiveAnnouncerProvider>
                                        <WordsPracticeClient initialCharacterGroups={groups} />
                                    </LiveAnnouncerProvider>
                                </I18nProvider>
                            </ThemeProvider>
                        </SearchParamsContext.Provider>
                    </AppRouterContext.Provider>,
                ))

                expect(await screen.findByText(`${locale["reviewDeck.homeTitle"]} · ${locale.modeGuess}`)).toBeTruthy()
                expect(screen.getByText(locale.tipReviewGuess)).toBeTruthy()
                expect(screen.queryByText(`${locale.hiraganaLabel} · ${locale.modeGuess}`)).toBeNull()
                expect(localStorage.getItem(practiceKey("words"))).toBe(persistedSettings)

                fireEvent.click(screen.getByRole("button", { name: locale["reviewDeck.exitReview"] }))

                expect(await screen.findByText(`${locale.hiraganaLabel} · ${locale.modeGuess}`)).toBeTruthy()
                expect(screen.getByText(locale.tipGuess)).toBeTruthy()
                expect(screen.queryByText(locale.tipReviewGuess)).toBeNull()
                expect(localStorage.getItem(practiceKey("words"))).toBe(persistedSettings)
            } finally {
                unmount?.()
                load.mockRestore(); getWord.mockRestore(); getChar.mockRestore(); fetcher.mockRestore()
                localStorage.clear()
            }
        })
    }

    it("renders the multiple-choice subtitle for /words?preset=beginner without mentioning typing or filters", async () => {
        localStorage.clear()
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getChar = spyOn(words, "getRandomCharacter").mockResolvedValue({ kana: "あ", romaji: "a", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams("preset=beginner")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <WordsPage />
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))
            const subtitle = await screen.findByText(en.tipGuess)
            expect(subtitle).toBeTruthy()
            expect(subtitle.textContent).not.toMatch(/type|filter/i)
        } finally {
            unmount?.()
            load.mockRestore(); getChar.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    for (const [lang, locale] of [["en", en], ["es", es], ["ja", ja]] as const) {
        it(`renders localized basic hiragana header label and h1-h10 settings selection for /words?preset=beginner (${lang})`, async () => {
            localStorage.clear()
            const allGroups = await shared.getCharacterGroups()
            const getChar = spyOn(words, "getRandomCharacter").mockResolvedValue({ kana: "あ", romaji: "a", type: "hiragana", groups: ["h1"] })
            const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
            let unmount: (() => void) | undefined
            try {
                ;({ unmount } = render(
                    <AppRouterContext.Provider value={router}>
                        <SearchParamsContext.Provider value={new URLSearchParams("preset=beginner")}>
                            <ThemeProvider>
                                <I18nProvider initialLang={lang}>
                                    <LiveAnnouncerProvider>
                                        <WordsPracticeClient initialCharacterGroups={allGroups} />
                                    </LiveAnnouncerProvider>
                                </I18nProvider>
                            </ThemeProvider>
                        </SearchParamsContext.Provider>
                    </AppRouterContext.Provider>,
                ))

                expect(await screen.findByText(`${locale.basicHiraganaLabel} · ${locale.modeGuess}`)).toBeTruthy()
                expect(screen.queryByText(`${locale.custom} · ${locale.modeGuess}`)).toBeNull()
                expect(localStorage.getItem(practiceKey("words"))).toBeNull()

                fireEvent.click(screen.getByTestId("settings-trigger"))
                const dialog = await screen.findByRole("dialog")
                // h1 ("あ") through h10 ("わ") selected; h11_a ("が") and h26_a ("ぴゃ") unselected
                expect(within(dialog).getByRole("button", { name: "あ a" })).toHaveAttribute("aria-pressed", "true")
                expect(within(dialog).getByRole("button", { name: "あ a" })).toHaveAccessibleDescription(`${locale.hiraganaLabel} · a (あ / い / う / え / お)`)
                expect(within(dialog).getByRole("button", { name: "わ wa" })).toHaveAttribute("aria-pressed", "true")
                expect(within(dialog).getByRole("button", { name: "が ga" })).toHaveAttribute("aria-pressed", "false")
                expect(within(dialog).getByRole("button", { name: "ぴゃ pya" })).toHaveAttribute("aria-pressed", "false")
            } finally {
                unmount?.()
                getChar.mockRestore(); fetcher.mockRestore()
                localStorage.clear()
            }
        })
    }

    for (const [lang, locale] of [["en", en], ["es", es], ["ja", ja]] as const) {
        it(`updates the subtitle across hiragana, katakana, both, and custom modes in ${lang}`, async () => {
            localStorage.clear()
            const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
            const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
            const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
            const originalScroll = HTMLElement.prototype.scrollIntoView
            HTMLElement.prototype.scrollIntoView = () => {}
            let unmount: (() => void) | undefined
            try {
                ;({ unmount } = render(
                    <AppRouterContext.Provider value={router}>
                        <SearchParamsContext.Provider value={new URLSearchParams()}>
                            <ThemeProvider>
                                <I18nProvider initialLang={lang}>
                                    <WordsPage />
                                </I18nProvider>
                            </ThemeProvider>
                        </SearchParamsContext.Provider>
                    </AppRouterContext.Provider>,
                ))
                // Default mode is hiragana + words -> tipTyping
                expect(await screen.findByText(locale.tipTyping)).toBeTruthy()

                // Switch to katakana -> still tipTyping
                fireEvent.click(screen.getByTestId("settings-trigger"))
                fireEvent.click(await screen.findByRole("radio", { name: new RegExp(locale.katakanaLabel) }))
                fireEvent.click(screen.getByRole("button", { name: locale["settings.saveSettings"] }))
                expect(await screen.findByText(locale.tipTyping)).toBeTruthy()

                // Switch to both -> still tipTyping
                fireEvent.click(screen.getByTestId("settings-trigger"))
                fireEvent.click(await screen.findByRole("radio", { name: new RegExp(locale.bothLabel) }))
                fireEvent.click(screen.getByRole("button", { name: locale["settings.saveSettings"] }))
                expect(await screen.findByText(locale.tipTyping)).toBeTruthy()

                // Switch to custom -> tip (typing + filter)
                fireEvent.click(screen.getByTestId("settings-trigger"))
                fireEvent.click(await screen.findByRole("radio", { name: new RegExp(locale.custom) }))
                fireEvent.click(screen.getByRole("button", { name: locale["settings.saveSettings"] }))
                expect(await screen.findByText(locale.tip)).toBeTruthy()
            } finally {
                unmount?.()
                load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
                HTMLElement.prototype.scrollIntoView = originalScroll
                localStorage.clear()
            }
        })
    }
})

describe("Words chrome memoization", () => {
    it("avoids steady-state chrome re-renders on answers and skips", async () => {
        localStorage.clear()
        localStorage.setItem(practiceKey("words"), JSON.stringify({
            version: 1,
            mode: "hiragana",
            gameType: "characters",
            playMode: "session",
            targetCount: 10,
            filter: null,
        }))
        const sampleWord = { kana: "あ", romaji: "a", type: "hiragana" as const, groups: [] }
        saveReviewItem("words", { word: sampleWord, options: null }, "missed")
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getChar = spyOn(words, "getRandomCharacter").mockResolvedValue(sampleWord)
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        const siteHeaderSpy = spyOn(SiteHeader as unknown as { type: (...args: any[]) => any }, "type")
        const bannerSpy = spyOn(ReviewDeckBanner as unknown as { type: (...args: any[]) => any }, "type")
        const triggerSpy = spyOn(PracticeSettingsTrigger as unknown as { type: (...args: any[]) => any }, "type")
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <WordsPracticeClient initialCharacterGroups={groups} />
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))
            expect((await screen.findByTestId("question-display")).textContent).toBe("あ")

            // Turn 1 transitions inProgress from false -> true
            const input = screen.getByRole("textbox")
            fireEvent.change(input, { target: { value: "a" } })
            fireEvent.keyDown(input, { key: "Enter" })
            await waitFor(() => expect(screen.getByRole("progressbar").getAttribute("value")).toBe("1"))
            fireEvent.click(screen.getByRole("button", { name: en.nextWord }))
            await waitFor(() => expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe(""))

            siteHeaderSpy.mockClear()
            bannerSpy.mockClear()
            triggerSpy.mockClear()

            // Turn 2: steady-state correct answer
            fireEvent.change(screen.getByRole("textbox"), { target: { value: "a" } })
            fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" })
            await waitFor(() => expect(screen.getByRole("progressbar").getAttribute("value")).toBe("2"))
            fireEvent.click(screen.getByRole("button", { name: en.nextWord }))
            await waitFor(() => expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe(""))

            // Turn 3: steady-state skip
            fireEvent.click(screen.getByRole("button", { name: en.skip }))
            await waitFor(() => expect(screen.getByRole("progressbar").getAttribute("value")).toBe("3"))

            expect(siteHeaderSpy).toHaveBeenCalledTimes(0)
            expect(bannerSpy).toHaveBeenCalledTimes(0)
            expect(triggerSpy).toHaveBeenCalledTimes(0)
        } finally {
            unmount?.()
            siteHeaderSpy.mockRestore()
            bannerSpy.mockRestore()
            triggerSpy.mockRestore()
            load.mockRestore(); getChar.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })
})

describe("Words review deck source filtering", () => {
    it("filters /words?review=1&source=saved and strips review and source params", async () => {
        localStorage.clear()
        const savedWord = { kana: "わたし", romaji: "watashi", type: "hiragana" as const, groups: [] }
        const missedWord = { kana: "ぎゅう", romaji: "gyuu", type: "hiragana" as const, groups: [] }
        saveReviewItem("words", { word: savedWord, options: null }, "saved", 1)
        saveReviewItem("words", { word: missedWord, options: null }, "missed", 2)

        const replaceCalls: string[] = []
        const trackingRouter = { ...router, replace: (url: string) => { replaceCalls.push(url) } }
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あ", romaji: "a", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={trackingRouter}>
                    <SearchParamsContext.Provider value={new URLSearchParams("review=1&source=saved")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("わたし")
            expect(screen.getByText("1 rounds left")).toBeTruthy()
            expect(replaceCalls).toContain("/words")
            const banner = screen.getByTestId("review-deck-banner")
            expect(within(banner).getByText("Reviewing saved items")).toBeTruthy()
            expect(within(banner).getByRole("button", { name: "Manage" })).toBeTruthy()
            expect(within(banner).getByRole("button", { name: "Back to practice" })).toBeTruthy()
            expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing saved")
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("skips auto-starting review and strips params when source filter matches zero words", async () => {
        localStorage.clear()
        const savedWord = { kana: "わたし", romaji: "watashi", type: "hiragana" as const, groups: [] }
        saveReviewItem("words", { word: savedWord, options: null }, "saved", 1)

        const replaceCalls: string[] = []
        const trackingRouter = { ...router, replace: (url: string) => { replaceCalls.push(url) } }
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={trackingRouter}>
                    <SearchParamsContext.Provider value={new URLSearchParams("review=1&source=missed")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("あいう")
            expect(screen.queryByText("Reviewing saved & missed items")).toBeNull()
            expect(replaceCalls).toContain("/words")
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("starts a filtered words review inline from ReviewDeckManagerDialog", async () => {
        localStorage.clear()
        const savedWord = { kana: "わたし", romaji: "watashi", type: "hiragana" as const, groups: [] }
        const missedWord = { kana: "ぎゅう", romaji: "gyuu", type: "hiragana" as const, groups: [] }
        saveReviewItem("words", { word: savedWord, options: null }, "saved", 1)
        saveReviewItem("words", { word: missedWord, options: null }, "missed", 2)

        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("あいう")
            fireEvent.click(screen.getByRole("button", { name: "Manage" }))
            const dialog = await screen.findByRole("dialog")

            fireEvent.click(within(dialog).getByRole("button", { name: "Missed (1)" }))
            fireEvent.click(within(dialog).getByRole("button", { name: "Review missed (1)" }))

            await waitFor(() => {
                expect(screen.getByTestId("question-display").textContent).toBe("ぎゅう")
            })
            expect(screen.getByText("1 rounds left")).toBeTruthy()
            const banner = screen.getByTestId("review-deck-banner")
            expect(within(banner).getByText("Reviewing missed items")).toBeTruthy()
            expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing missed")

            fireEvent.click(within(banner).getByRole("button", { name: "Manage" }))
            const activeDialog = await screen.findByRole("dialog")
            expect(within(activeDialog).getByRole("button", { name: "Missed (1)" }).getAttribute("aria-pressed")).toBe("true")
            fireEvent.click(within(activeDialog).getByRole("button", { name: "Close review deck" }))
            expect(screen.getByTestId("question-display").textContent).toBe("ぎゅう")
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("guards in-progress dialog review launch and reconciles mid-review removal, clear, and mastery on /words", async () => {
        localStorage.clear()
        const savedWord = { kana: "わたし", romaji: "watashi", type: "hiragana" as const, groups: [] }
        const missedWord = { kana: "ぎゅう", romaji: "gyuu", type: "hiragana" as const, groups: [] }
        saveReviewItem("words", { word: savedWord, options: null }, "saved", 1)
        saveReviewItem("words", { word: missedWord, options: null }, "missed", 2)

        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("あいう")

            // Answer once so the regular session is in progress
            const input = screen.getByRole("textbox")
            fireEvent.change(input, { target: { value: "aiu" } })
            fireEvent.keyDown(input, { key: "Enter" })
            await waitFor(() => expect(screen.getByRole("progressbar").getAttribute("value")).toBe("1"))

            // Open Manage dialog and verify inline confirmation is required
            fireEvent.click(screen.getByRole("button", { name: "Manage" }))
            const dialog = await screen.findByRole("dialog")
            fireEvent.click(within(dialog).getByRole("button", { name: "Review now (2)" }))
            expect(within(dialog).getByText("This ends your current session.")).toBeTruthy()
            expect(screen.getByTestId("question-display").textContent).toBe("あいう")

            // Confirm to start review (newest item ぎゅう renders first)
            fireEvent.click(within(dialog).getByRole("button", { name: "End session & review" }))
            await waitFor(() => {
                expect(screen.getByTestId("question-display").textContent).toBe("ぎゅう")
            })
            expect(screen.getByText("2 rounds left")).toBeTruthy()

            // Master missed word ぎゅう -> removed from storage without resetting the active review
            const reviewInput = screen.getByRole("textbox")
            fireEvent.change(reviewInput, { target: { value: "gyuu" } })
            fireEvent.keyDown(reviewInput, { key: "Enter" })
            await waitFor(() => expect(screen.getByText("1 rounds left")).toBeTruthy())
            fireEvent.click(screen.getByRole("button", { name: en.nextWord }))
            await waitFor(() => {
                expect(screen.getByTestId("question-display").textContent).toBe("わたし")
            })

            // Re-add a second item and remove the active item via Manage dialog -> review reconciles
            act(() => {
                saveReviewItem("words", { word: missedWord, options: null }, "missed", 3)
            })
            fireEvent.click(screen.getByRole("button", { name: "Manage" }))
            const activeDialog = await screen.findByRole("dialog")
            fireEvent.click(within(activeDialog).getByRole("button", { name: "Remove わたし from review deck" }))

            await waitFor(() => {
                expect(screen.queryByTestId("review-deck-banner")).toBeTruthy()
                expect(screen.getByTestId("question-display").textContent).toBe("ぎゅう")
            })

            // Clear the deck mid-review -> exits review cleanly and hides ReviewDeckBanner
            fireEvent.click(within(activeDialog).getByRole("button", { name: "Clear deck" }))
            fireEvent.click(within(activeDialog).getByRole("button", { name: "Yes, clear deck" }))

            await waitFor(() => {
                expect(screen.queryByTestId("review-deck-banner")).toBeNull()
                expect(screen.getByTestId("question-display").textContent).toBe("あいう")
            })
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("confirms inline before exiting an in-progress words review, restores focus on cancel, and exits on confirm or after completion", async () => {
        localStorage.clear()
        const persistedSettings = JSON.stringify({
            version: 1,
            mode: "hiragana",
            gameType: "words",
            playMode: "session",
            targetCount: 10,
            filter: null,
        })
        localStorage.setItem(practiceKey("words"), persistedSettings)
        saveReviewItem("words", {
            word: { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [], meaning: "cat" },
            options: null,
        }, "saved", 1)
        saveReviewItem("words", {
            word: { kana: "いぬ", romaji: "inu", type: "hiragana", groups: [], meaning: "dog" },
            options: null,
        }, "saved", 2)

        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams("review=1")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("いぬ")
            expect(screen.getByText("2 rounds left")).toBeTruthy()

            // Answer first review item so review is in progress
            const input = screen.getByRole("textbox")
            fireEvent.change(input, { target: { value: "inu" } })
            fireEvent.keyDown(input, { key: "Enter" })
            await waitFor(() => expect(screen.getByText("1 rounds left")).toBeTruthy())

            const banner = screen.getByTestId("review-deck-banner")
            const exitBtn = within(banner).getByRole("button", { name: en["reviewDeck.exitReview"] })
            exitBtn.focus()
            fireEvent.click(exitBtn)

            // Inline warning shown, Manage hidden, confirm button references warning, live region announced
            expect(within(banner).queryByRole("button", { name: en["reviewDeck.manage"] })).toBeNull()
            const warning = within(banner).getByText(en["reviewDeck.confirmExit"])
            expect(warning.id).toBeTruthy()
            const confirmBtn = within(banner).getByRole("button", { name: en["reviewDeck.confirmExitAction"] })
            expect(confirmBtn.getAttribute("aria-describedby")).toBe(warning.id)
            const politeTexts = Array.from(document.querySelectorAll('[data-live-announcer] [role="status"]')).map(
                slot => slot.textContent ?? "",
            )
            expect(politeTexts).toContain(en["reviewDeck.confirmExit"])

            // Cancel preserves active review and returns focus to Back to practice
            const cancelBtn = within(banner).getByRole("button", { name: en["common.cancel"] })
            cancelBtn.focus()
            fireEvent.click(cancelBtn)

            expect(within(banner).queryByText(en["reviewDeck.confirmExit"])).toBeNull()
            expect(within(banner).getByRole("button", { name: en["reviewDeck.manage"] })).toBeTruthy()
            expect(screen.getByText(`${en["reviewDeck.homeTitle"]} · ${en.modeWords}`)).toBeTruthy()
            await waitFor(() => {
                expect(document.activeElement === within(banner).getByRole("button", { name: en["reviewDeck.exitReview"] })).toBe(true)
            })

            // Confirming exits review and returns to saved words practice settings
            fireEvent.click(within(banner).getByRole("button", { name: en["reviewDeck.exitReview"] }))
            fireEvent.click(within(banner).getByRole("button", { name: en["reviewDeck.confirmExitAction"] }))

            expect(await screen.findByText(`${en.hiraganaLabel} · ${en.modeWords}`)).toBeTruthy()
            expect(localStorage.getItem(practiceKey("words"))).toBe(persistedSettings)
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })
    it("defers notebook-cjk-extended.css in default kana mode and loads it non-blocking in word mode", async () => {
        localStorage.clear()
        document.documentElement.setAttribute("data-theme", "notebook")
        document.head.querySelector("#notebook-cjk-extended-fonts")?.remove()
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("あいう")
            expect(document.head.querySelector("#notebook-cjk-extended-fonts")).toBeNull()
            unmount()

            // With saved preference gameType: "words", extended CJK CSS is injected non-blocking.
            localStorage.setItem(
                "practice-settings-words-v1",
                JSON.stringify({ version: 1, mode: "hiragana", gameType: "words", playMode: "session", targetCount: 10, filter: null }),
            )
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            await waitFor(() => {
                const extLink = document.head.querySelector("#notebook-cjk-extended-fonts") as HTMLLinkElement | null
                expect(extLink).not.toBeNull()
                expect(extLink?.media).toBe("print")
            })
        } finally {
            unmount?.()
            document.head.querySelector("#notebook-cjk-extended-fonts")?.remove()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("cleans up review completion UI on /words in saved infinite and session modes", async () => {
        localStorage.clear()
        const savedWord = { kana: "わたし", romaji: "watashi", type: "hiragana" as const, groups: [] }
        const missedWord = { kana: "ぎゅう", romaji: "gyuu", type: "hiragana" as const, groups: [] }
        localStorage.setItem(
            "practice-settings-words-v1",
            JSON.stringify({ version: 1, mode: "hiragana", gameType: "words", playMode: "infinite", targetCount: 10, filter: null }),
        )
        saveReviewItem("words", { word: savedWord, options: null }, "saved", 1)

        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams("review=1")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("わたし")
            expect(screen.getByText("Review Deck · Words")).toBeTruthy()
            expect(screen.getByText(en.tipReviewTyping)).toBeTruthy()
            const input = screen.getByRole("textbox")
            fireEvent.change(input, { target: { value: "watashi" } })
            fireEvent.keyDown(input, { key: "Enter" })
            fireEvent.click(await screen.findByRole("button", { name: "View Summary" }))

            const heading = await screen.findByRole("heading", { level: 2, name: en.sessionCompleteTitle })
            expect(document.activeElement).toBe(heading)

            // Header reverts to normal practice text matching idle banner and progress bar
            expect(screen.getByText("Hiragana · Words")).toBeTruthy()
            expect(screen.getByText(en.tipTyping)).toBeTruthy()
            expect(screen.queryByText("Review Deck · Words")).toBeNull()
            expect(screen.queryByText(en.tipReviewTyping)).toBeNull()

            // Active reviewing indicators are hidden in banner and progress bar
            const banner = screen.getByTestId("review-deck-banner")
            expect(within(banner).queryByText("Reviewing saved & missed items")).toBeNull()
            expect(within(banner).queryByRole("button", { name: "Back to practice" })).toBeNull()
            expect(screen.getByTestId("session-progress").textContent).not.toContain("Reviewing")

            // Summary shows single Back to practice button and hides Switch to Infinite in infinite mode
            expect(screen.getAllByRole("button", { name: "Back to practice" })).toHaveLength(1)
            expect(screen.queryByRole("button", { name: en.sessionRestart })).toBeNull()
            expect(screen.queryByRole("button", { name: en.sessionSwitchToInfinite })).toBeNull()

            // Clicking Back to practice returns to infinite practice
            fireEvent.click(screen.getByRole("button", { name: "Back to practice" }))
            await waitFor(() => {
                expect(screen.getByTestId("session-progress").textContent).toContain("Infinite")
            })
            unmount()

            // Session mode: mastering the last missed word empties the deck while keeping summary visible
            localStorage.clear()
            localStorage.setItem(
                "practice-settings-words-v1",
                JSON.stringify({ version: 1, mode: "hiragana", gameType: "words", playMode: "session", targetCount: 10, filter: null }),
            )
            saveReviewItem("words", { word: missedWord, options: null }, "missed", 1)

            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams("review=1")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("ぎゅう")
            expect(screen.getByText("Review Deck · Words")).toBeTruthy()
            expect(screen.getByText(en.tipReviewTyping)).toBeTruthy()
            const missedInput = screen.getByRole("textbox")
            fireEvent.change(missedInput, { target: { value: "gyuu" } })
            fireEvent.keyDown(missedInput, { key: "Enter" })
            fireEvent.click(await screen.findByRole("button", { name: "View Summary" }))

            expect(await screen.findByRole("heading", { level: 2, name: en.sessionCompleteTitle })).toBeTruthy()
            expect(screen.getByText("Hiragana · Words")).toBeTruthy()
            expect(screen.getByText(en.tipTyping)).toBeTruthy()
            expect(screen.queryByText("Review Deck · Words")).toBeNull()
            expect(screen.queryByText(en.tipReviewTyping)).toBeNull()
            expect(screen.queryByTestId("review-deck-banner")).toBeNull()
            expect(screen.getByTestId("session-progress").textContent).not.toContain("Reviewing")
            expect(screen.getByRole("button", { name: "Back to practice" })).toBeTruthy()
            expect(screen.queryByRole("button", { name: en.sessionSwitchToInfinite })).toBeNull()
            expect(JSON.parse(localStorage.getItem("practice-settings-words-v1")!).playMode).toBe("session")
        } finally {
            unmount?.()
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })
})

describe("Mobile Save-Data demand gating and mode preservation", () => {
    const idleWordsetStates = {
        en: { lang: "en", status: "idle" },
        es: { lang: "es", status: "idle" },
    } as const

    function mockMobileViewport() {
        const originalMatchMedia = window.matchMedia
        window.matchMedia = (query: string) => ({
            matches: query.includes("max-width: 768px"),
            media: query,
            addEventListener() {},
            removeEventListener() {},
        }) as unknown as MediaQueryList
        const stateSpy = spyOn(wordsetAcquisition, "state").mockImplementation(
            lang => idleWordsetStates[normalizeLang(lang)],
        )
        return () => {
            stateSpy.mockRestore()
            window.matchMedia = originalMatchMedia
        }
    }

    it("renders /words?review=1 directly on mobile Save-Data without opening MobileWordsetModal and resumes prompt on exit", async () => {
        localStorage.clear()
        const restoreMobile = mockMobileViewport()
        saveReviewItem("words", {
            word: { kana: "ねこ", romaji: "neko", type: "hiragana", groups: [], meaning: "cat", kanji: "猫" },
            options: null,
        }, "saved")

        const acquire = spyOn(wordsetAcquisition, "acquire").mockImplementation(async () => {
            throw new ConsentRequired("en")
        })
        const getMetadata = spyOn(wordsetAcquisition, "getMetadata").mockResolvedValue({
            language: "en",
            version: 1,
            bytes: 90 * 1024,
            checksum: "abc",
            url: "/wordsets/en-mobile.bin",
            format: "compact-bin-v1",
        })
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getChar = spyOn(words, "getRandomCharacter").mockResolvedValue({ kana: "あ", romaji: "a", type: "hiragana", groups: [] })
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "いぬ", romaji: "inu", type: "hiragana", groups: [] })
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams("review=1")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect((await screen.findByTestId("question-display")).textContent).toBe("ねこ")
            expect(acquire).not.toHaveBeenCalled()
            expect(screen.queryByTestId("mobile-wordset-modal")).toBeNull()

            // Exiting review when default/saved mode is words resumes acquisition and opens consent modal
            fireEvent.click(screen.getByRole("button", { name: en["reviewDeck.exitReview"] }))
            await waitFor(() => expect(acquire).toHaveBeenCalledTimes(1))
            expect(await screen.findByTestId("mobile-wordset-modal")).toBeTruthy()
        } finally {
            unmount?.()
            restoreMobile()
            acquire.mockRestore(); getMetadata.mockRestore(); load.mockRestore(); getChar.mockRestore(); getWord.mockRestore()
            localStorage.clear()
        }
    })

    it("starts /words?preset=beginner in guess mode on mobile Save-Data without triggering acquisition.acquire", async () => {
        localStorage.clear()
        const restoreMobile = mockMobileViewport()
        const acquire = spyOn(wordsetAcquisition, "acquire").mockImplementation(async () => {
            throw new ConsentRequired("en")
        })
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        let charIndex = 0
        const chars = [
            { kana: "あ", romaji: "a", type: "hiragana" as const, groups: [] },
            { kana: "い", romaji: "i", type: "hiragana" as const, groups: [] },
            { kana: "う", romaji: "u", type: "hiragana" as const, groups: [] },
        ]
        const getChar = spyOn(words, "getRandomCharacter").mockImplementation(async () => chars[charIndex++ % chars.length]!)
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams("preset=beginner")}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect(await screen.findByText(en.tipGuess)).toBeTruthy()
            expect(acquire).not.toHaveBeenCalled()
            expect(screen.queryByTestId("mobile-wordset-modal")).toBeNull()
            expect(localStorage.getItem(practiceKey("words"))).toBeNull()
        } finally {
            unmount?.()
            restoreMobile()
            acquire.mockRestore(); load.mockRestore(); getChar.mockRestore()
            localStorage.clear()
        }
    })

    it("keeps guess mode and avoids saving words or characters when canceling MobileWordsetModal, and persists words only after confirm succeeds", async () => {
        localStorage.clear()
        const restoreMobile = mockMobileViewport()
        const savedGuess = JSON.stringify({
            version: 1,
            mode: "hiragana",
            gameType: "guess",
            playMode: "session",
            targetCount: 10,
            filter: null,
        })
        localStorage.setItem(practiceKey("words"), savedGuess)

        const acquire = spyOn(wordsetAcquisition, "acquire").mockImplementation(async (_lang, options) => {
            if (!options?.consent) throw new ConsentRequired("en")
            return { version: 1, hiraganaWords: [], katakanaWords: [] }
        })
        const getMetadata = spyOn(wordsetAcquisition, "getMetadata").mockResolvedValue({
            language: "en",
            version: 1,
            bytes: 90 * 1024,
            checksum: "abc",
            url: "/wordsets/en-mobile.bin",
            format: "compact-bin-v1",
        })
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        let charIndex = 0
        const chars = [
            { kana: "あ", romaji: "a", type: "hiragana" as const, groups: [] },
            { kana: "い", romaji: "i", type: "hiragana" as const, groups: [] },
            { kana: "う", romaji: "u", type: "hiragana" as const, groups: [] },
        ]
        const getChar = spyOn(words, "getRandomCharacter").mockImplementation(async () => chars[charIndex++ % chars.length]!)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "ねこ", romaji: "neko", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(""))
        const originalScroll = HTMLElement.prototype.scrollIntoView
        HTMLElement.prototype.scrollIntoView = () => {}
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect(await screen.findByText(`${en.hiraganaLabel} · ${en.modeGuess}`)).toBeTruthy()
            expect(acquire).not.toHaveBeenCalled()

            // Switch from guess -> words in settings overlay
            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("radio", { name: new RegExp(en.modeWords) }))
            fireEvent.click(screen.getByRole("button", { name: en["settings.saveSettings"] }))

            // Consent modal opens and localStorage STILL has guess (not words)
            const modal = await screen.findByTestId("mobile-wordset-modal")
            expect(localStorage.getItem(practiceKey("words"))).toBe(savedGuess)

            // Cancel modal -> stays in guess mode and does not write characters or words
            fireEvent.click(within(modal).getByRole("button", { name: en["common.cancel"] }))
            await waitFor(() => expect(screen.queryByTestId("mobile-wordset-modal")).toBeNull())
            expect(screen.getByText(`${en.hiraganaLabel} · ${en.modeGuess}`)).toBeTruthy()
            expect(localStorage.getItem(practiceKey("words"))).toBe(savedGuess)

            // Switch to words again and confirm download -> persists gameType: "words" after success
            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("radio", { name: new RegExp(en.modeWords) }))
            fireEvent.click(screen.getByRole("button", { name: en["settings.saveSettings"] }))

            const confirmModal = await screen.findByTestId("mobile-wordset-modal")
            expect(localStorage.getItem(practiceKey("words"))).toBe(savedGuess)
            await act(async () => {
                fireEvent.click(within(confirmModal).getByRole("button", { name: en["common.download"] }))
            })

            await waitFor(() => expect(screen.queryByTestId("mobile-wordset-modal")).toBeNull())
            expect(screen.getByText(`${en.hiraganaLabel} · ${en.modeWords}`)).toBeTruthy()
            expect(JSON.parse(localStorage.getItem(practiceKey("words")) ?? "null")?.gameType).toBe("words")
        } finally {
            unmount?.()
            restoreMobile()
            HTMLElement.prototype.scrollIntoView = originalScroll
            document.head.querySelector("#notebook-cjk-extended-fonts")?.remove()
            acquire.mockRestore(); getMetadata.mockRestore(); load.mockRestore(); getChar.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("keeps words persistence deferred when pacing changes during a failing mobile auto-acquisition", async () => {
        localStorage.clear()
        const restoreMobile = mockMobileViewport()
        const savedGuess = JSON.stringify({
            version: 1,
            mode: "hiragana",
            gameType: "guess",
            playMode: "session",
            targetCount: 10,
            filter: null,
        })
        localStorage.setItem(practiceKey("words"), savedGuess)

        const pendingAcquires: Array<{
            signal?: AbortSignal
            resolve: (value: { version: number; hiraganaWords: never[]; katakanaWords: never[] }) => void
            reject: (reason?: unknown) => void
        }> = []
        const acquire = spyOn(wordsetAcquisition, "acquire").mockImplementation((_lang, options) => new Promise((resolve, reject) => {
            pendingAcquires.push({ signal: options?.signal, resolve, reject })
        }))
        const consoleWarn = spyOn(console, "warn").mockImplementation(() => {})
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        let charIndex = 0
        const chars = [
            { kana: "あ", romaji: "a", type: "hiragana" as const, groups: [] },
            { kana: "い", romaji: "i", type: "hiragana" as const, groups: [] },
            { kana: "う", romaji: "u", type: "hiragana" as const, groups: [] },
        ]
        const getChar = spyOn(words, "getRandomCharacter").mockImplementation(async () => chars[charIndex++ % chars.length]!)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "ねこ", romaji: "neko", type: "hiragana", groups: [] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(""))
        const originalScroll = HTMLElement.prototype.scrollIntoView
        HTMLElement.prototype.scrollIntoView = () => {}
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient initialCharacterGroups={groups} />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            expect(await screen.findByText(`${en.hiraganaLabel} · ${en.modeGuess}`)).toBeTruthy()
            expect(acquire).not.toHaveBeenCalled()

            // Switch from guess -> words on standard mobile connection (auto-acquisition, no consent modal)
            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("radio", { name: new RegExp(en.modeWords) }))
            fireEvent.click(screen.getByRole("button", { name: en["settings.saveSettings"] }))

            // Visible mode is already "words" while acquisition is still in-flight
            await waitFor(() => expect(pendingAcquires).toHaveLength(1))
            expect(screen.getByText(`${en.hiraganaLabel} · ${en.modeWords}`)).toBeTruthy()
            expect(screen.queryByTestId("mobile-wordset-modal")).toBeNull()
            expect(localStorage.getItem(practiceKey("words"))).toBe(savedGuess)

            // Change pacing (targetCount 10 -> 20) while download is still in-flight
            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("button", { name: "20" }))
            fireEvent.click(screen.getByRole("button", { name: en["settings.saveSettings"] }))

            // Pacing edit must save immediately without persisting gameType: "words" or aborting the in-flight download
            expect(pendingAcquires).toHaveLength(1)
            expect(pendingAcquires[0]!.signal?.aborted).toBe(false)
            expect(JSON.parse(localStorage.getItem(practiceKey("words")) ?? "null")).toMatchObject({
                gameType: "guess",
                targetCount: 20,
            })

            // In-flight download fails -> gameType must remain "guess" in localStorage
            await act(async () => {
                pendingAcquires[0]!.reject(new Error("network down"))
                await new Promise(resolve => setTimeout(resolve, 0))
            })
            expect(JSON.parse(localStorage.getItem(practiceKey("words")) ?? "null")).toMatchObject({
                gameType: "guess",
                targetCount: 20,
            })

            // Switch back to guess, then switch to words again, change pacing to 10 mid-flight, and let it succeed
            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("radio", { name: new RegExp(en.modeGuess) }))
            fireEvent.click(screen.getByRole("button", { name: en["settings.saveSettings"] }))

            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("radio", { name: new RegExp(en.modeWords) }))
            fireEvent.click(screen.getByRole("button", { name: en["settings.saveSettings"] }))

            await waitFor(() => expect(pendingAcquires).toHaveLength(2))
            fireEvent.click(screen.getByTestId("settings-trigger"))
            fireEvent.click(await screen.findByRole("button", { name: "10" }))
            fireEvent.click(screen.getByRole("button", { name: en["settings.saveSettings"] }))

            expect(pendingAcquires).toHaveLength(2)
            expect(pendingAcquires[1]!.signal?.aborted).toBe(false)
            expect(JSON.parse(localStorage.getItem(practiceKey("words")) ?? "null")).toMatchObject({
                gameType: "guess",
                targetCount: 10,
            })

            await act(async () => {
                pendingAcquires[1]!.resolve({ version: 1, hiraganaWords: [], katakanaWords: [] })
                await new Promise(resolve => setTimeout(resolve, 0))
            })

            await waitFor(() => {
                expect(JSON.parse(localStorage.getItem(practiceKey("words")) ?? "null")).toMatchObject({
                    gameType: "words",
                    targetCount: 10,
                })
            })
        } finally {
            unmount?.()
            restoreMobile()
            HTMLElement.prototype.scrollIntoView = originalScroll
            document.head.querySelector("#notebook-cjk-extended-fonts")?.remove()
            consoleWarn.mockRestore(); acquire.mockRestore(); load.mockRestore(); getChar.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })

    it("does not steal focus into #word-answer when initial search params resolve on mount", async () => {
        localStorage.clear()
        const load = spyOn(shared, "getCharacterGroups").mockResolvedValue(groups)
        const getWord = spyOn(words, "getRandomWord").mockResolvedValue({ kana: "あいう", romaji: "aiu", type: "hiragana", groups: ["h1"] })
        const fetcher = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(fixtureManifest({ version: 1 }))))
        const rafCallbacks: FrameRequestCallback[] = []
        const originalRaf = globalThis.requestAnimationFrame
        const originalCancelRaf = globalThis.cancelAnimationFrame
        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb)
            return rafCallbacks.length
        }) as typeof requestAnimationFrame
        globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame
        let unmount: (() => void) | undefined
        try {
            ;({ unmount } = render(
                <AppRouterContext.Provider value={router}>
                    <SearchParamsContext.Provider value={new URLSearchParams()}>
                        <ThemeProvider>
                            <I18nProvider initialLang="en">
                                <LiveAnnouncerProvider>
                                    <WordsPracticeClient
                                        initialCharacterGroups={groups}
                                        initialQuestion={{
                                            mode: "hiragana",
                                            gameType: "words",
                                            filter: { selectedGroups: ["h1"], minLength: 3, maxLength: 6 },
                                            question: {
                                                word: { kana: "あいう", romaji: "aiu", type: "hiragana", groups: ["h1"] },
                                                options: null,
                                            },
                                        }}
                                    />
                                </LiveAnnouncerProvider>
                            </I18nProvider>
                        </ThemeProvider>
                    </SearchParamsContext.Provider>
                </AppRouterContext.Provider>,
            ))

            const input = await screen.findByRole("textbox")
            await act(async () => {
                await new Promise(resolve => setTimeout(resolve, 0))
                while (rafCallbacks.length > 0) {
                    rafCallbacks.shift()?.(performance.now())
                }
            })

            expect(document.activeElement).not.toBe(input)
        } finally {
            unmount?.()
            globalThis.requestAnimationFrame = originalRaf
            globalThis.cancelAnimationFrame = originalCancelRaf
            load.mockRestore(); getWord.mockRestore(); fetcher.mockRestore()
            localStorage.clear()
        }
    })
})
