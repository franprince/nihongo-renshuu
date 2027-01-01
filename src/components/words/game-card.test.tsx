import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useSessionProgress } from "@/hooks/use-session-progress"
import { I18nProvider } from "@/lib/i18n"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import * as words from "@/lib/japanese/words"
import type { JapaneseWord, WordQuestion } from "@/lib/japanese/words"
import { createWordReviewQuestion } from "@/lib/review-deck-analyzer"
import { clearReviewDeck, saveReviewItem } from "@/lib/review-deck"
import { mockLocalStorageSetItem } from "@/test-utils/mock-storage"
import type { InitialWordQuestion } from "@/hooks/use-word-game"
import { GameCard } from "./game-card"

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const reviewQuestion: WordQuestion = {
  word: {
    kana: "あいう",
    romaji: "aiu",
    type: "hiragana",
    groups: ["vowels"],
    meaning: "vowels",
    kanji: "愛",
  },
  options: null,
}

const defaultFilter = { selectedGroups: ["vowels"], minLength: 1, maxLength: 10 }

afterEach(() => {
  clearReviewDeck("words")
  localStorage.clear()
})

describe("Words GameCard", () => {
  it("renders feedback via ResultDisplay with details and omits the standalone Accuracy footer", async () => {
    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <GameCard
            mode="hiragana"
            gameType="words"
            filter={defaultFilter}
            sessionId={1}
            onSessionEvent={mock()}
            reviewQuestions={[reviewQuestion]}
          />
        </LiveAnnouncerProvider>
      </I18nProvider>
    )

    await waitFor(() => expect(screen.getByTestId("question-display")).toBeTruthy())
    const input = screen.getByRole("textbox")
    fireEvent.change(input, { target: { value: "aeu" } })

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check" }))
    })

    const resultSheet = await waitFor(() => {
      const el = container.querySelector(".result-sheet")
      expect(el).not.toBeNull()
      return el!
    })
    expect(resultSheet.textContent).toContain("Incorrect")
    expect(resultSheet.textContent).toContain("aiu")
    expect(resultSheet.textContent).toContain("vowels")
    expect(resultSheet.textContent).toContain("愛")
    expect(screen.queryByText(/Accuracy:/i)).toBeNull()

    const analyzerLink = screen.getByRole("link", { name: /Inspect in Analyzer/i })
    expect(analyzerLink.getAttribute("href")).toBe("/analyzer?q=%E6%84%9B&from=words&kanji=%E6%84%9B")
    expect(analyzerLink).toHaveClass("min-h-11", "sm:h-8", "sm:min-h-8")
    expect(analyzerLink).not.toHaveClass("h-8")
    const jishoLink = screen.getByRole("link", { name: /Jisho/i })
    expect(jishoLink.getAttribute("href")).toBe("https://jisho.org/search/%E6%84%9B")
    expect(jishoLink.getAttribute("target")).toBe("_blank")
    expect(jishoLink).toHaveClass("min-h-11", "sm:h-8", "sm:min-h-8")
    expect(jishoLink).not.toHaveClass("h-8")
  })

  it("invokes onQuestionCorrect when a reviewed word is answered correctly", async () => {
    const onQuestionCorrect = mock()
    render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <GameCard
            mode="hiragana"
            gameType="words"
            filter={defaultFilter}
            sessionId={2}
            onSessionEvent={mock()}
            reviewQuestions={[reviewQuestion]}
            onQuestionCorrect={onQuestionCorrect}
          />
        </LiveAnnouncerProvider>
      </I18nProvider>
    )

    await waitFor(() => expect(screen.getByTestId("question-display")).toBeTruthy())
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "aiu" } })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check" }))
    })

    expect(onQuestionCorrect).toHaveBeenCalledTimes(1)
  })

  it("renders Save to review, Inspect in Analyzer, and Open in Jisho in words mode", async () => {
    const vocabWord: JapaneseWord = {
      kana: "ねこ",
      romaji: "neko",
      type: "hiragana",
      groups: ["vowels"],
      meaning: "cat",
      kanji: "猫",
    }
    const getWord = spyOn(words, "getRandomWord").mockResolvedValue(vocabWord)
    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType="words"
              filter={defaultFilter}
              sessionId={10}
              onSessionEvent={mock()}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>
      )

      await waitFor(() => expect(screen.getByTestId("question-display").textContent).toBe("ねこ"))
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "neko" } })
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Check" }))
      })

      const resultSheet = await waitFor(() => {
        const el = container.querySelector(".result-sheet")
        expect(el).not.toBeNull()
        return el!
      })
      expect(screen.getByRole("button", { name: /Save to review/i })).toBeTruthy()
      expect(screen.getByRole("link", { name: /Inspect in Analyzer/i })).toBeTruthy()
      expect(screen.getByRole("link", { name: /Jisho/i })).toBeTruthy()
      expect(resultSheet.querySelector("button[aria-pressed]")).toBeTruthy()
    } finally {
      getWord.mockRestore()
    }
  })

  it("hides vocabulary actions while keeping SpeakButton and feedback in characters mode", async () => {
    const getChar = spyOn(words, "getRandomCharacter").mockResolvedValue({
      kana: "あいう",
      romaji: "aiu",
      type: "hiragana",
      groups: ["vowels"],
    })
    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType="characters"
              filter={defaultFilter}
              sessionId={11}
              onSessionEvent={mock()}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>
      )

      await waitFor(() => expect(screen.getByTestId("question-display").textContent).toBe("あいう"))
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "aiu" } })
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Check" }))
      })

      const resultSheet = await waitFor(() => {
        const el = container.querySelector(".result-sheet")
        expect(el).not.toBeNull()
        return el!
      })
      expect(resultSheet.textContent).toContain("Correct")
      expect(resultSheet.textContent).toContain("aiu")
      expect(screen.queryByRole("button", { name: /Save to review|Remove from review/i })).toBeNull()
      expect(screen.queryByRole("link", { name: /Inspect in Analyzer/i })).toBeNull()
      expect(screen.queryByRole("link", { name: /Jisho/i })).toBeNull()
      expect(resultSheet.querySelector("button")).not.toBeNull()
    } finally {
      getChar.mockRestore()
    }
  })

  it("hides vocabulary actions while keeping SpeakButton and feedback in guess mode", async () => {
    const getChar = spyOn(words, "getRandomCharacter")
      .mockResolvedValueOnce({ kana: "あ", romaji: "a", type: "hiragana", groups: ["vowels"] })
      .mockResolvedValueOnce({ kana: "い", romaji: "i", type: "hiragana", groups: ["vowels"] })
      .mockResolvedValueOnce({ kana: "う", romaji: "u", type: "hiragana", groups: ["vowels"] })
    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType="guess"
              filter={defaultFilter}
              sessionId={12}
              onSessionEvent={mock()}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>
      )

      await waitFor(() => expect(screen.getAllByTestId("guess-option")).toHaveLength(3))
      const guessOptions = screen.getAllByTestId("guess-option")
      guessOptions.forEach((optionBtn, idx) => {
        expect(optionBtn).toHaveAttribute("aria-keyshortcuts", String(idx + 1))
        const kbd = optionBtn.querySelector("kbd")
        expect(kbd).not.toBeNull()
        expect(kbd).toHaveAttribute("aria-hidden", "true")
        expect(kbd).toHaveTextContent(String(idx + 1))
        expect(kbd).toHaveClass("hidden", "sm:inline-flex")
      })
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "a" }))
      })

      const resultSheet = await waitFor(() => {
        const el = container.querySelector(".result-sheet")
        expect(el).not.toBeNull()
        return el!
      })
      expect(resultSheet.textContent).toContain("Correct")
      expect(screen.queryByRole("button", { name: /Save to review|Remove from review/i })).toBeNull()
      expect(screen.queryByRole("link", { name: /Inspect in Analyzer/i })).toBeNull()
      expect(screen.queryByRole("link", { name: /Jisho/i })).toBeNull()
      expect(resultSheet.querySelector("button")).not.toBeNull()
    } finally {
      getChar.mockRestore()
    }
  })

  it("hides vocabulary actions when answering the server-seeded initialQuestion during desktop upgrade to words", async () => {
    const serverWord: JapaneseWord = {
      kana: "こりぴょ",
      romaji: "koripyo",
      type: "hiragana",
      groups: ["vowels"],
    }
    const initialQuestion: InitialWordQuestion = {
      mode: "hiragana",
      gameType: "characters",
      filter: defaultFilter,
      question: { word: serverWord, options: null },
    }
    let resolveChar!: (word: JapaneseWord) => void
    let resolveWord!: (word: JapaneseWord) => void
    const getChar = spyOn(words, "getRandomCharacter").mockImplementation(
      () => new Promise<JapaneseWord>(resolve => { resolveChar = resolve }),
    )
    const getWord = spyOn(words, "getRandomWord").mockImplementation(
      () => new Promise<JapaneseWord>(resolve => { resolveWord = resolve }),
    )
    try {
      const { container, rerender } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType="characters"
              filter={defaultFilter}
              sessionId={13}
              onSessionEvent={mock()}
              initialQuestion={initialQuestion}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>
      )

      expect(screen.getByTestId("question-display").textContent).toBe("こりぴょ")
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "koripyo" } })

      // Simulate desktop hydration upgrading gameType from characters to words while learner is typing
      rerender(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType="words"
              filter={defaultFilter}
              sessionId={13}
              onSessionEvent={mock()}
              initialQuestion={initialQuestion}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>
      )

      await waitFor(() => expect(resolveWord).toBeDefined())
      await act(async () => {
        resolveChar?.({ kana: "さく", romaji: "saku", type: "hiragana", groups: ["vowels"] })
        resolveWord({ kana: "ねこ", romaji: "neko", type: "hiragana", groups: ["vowels"], meaning: "cat", kanji: "猫" })
      })

      expect(screen.getByTestId("question-display").textContent).toBe("こりぴょ")
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Check" }))
      })

      const resultSheet = await waitFor(() => {
        const el = container.querySelector(".result-sheet")
        expect(el).not.toBeNull()
        return el!
      })
      expect(resultSheet.textContent).toContain("Correct")
      expect(resultSheet.textContent).toContain("koripyo")
      expect(screen.queryByRole("button", { name: /Save to review|Remove from review/i })).toBeNull()
      expect(screen.queryByRole("link", { name: /Inspect in Analyzer/i })).toBeNull()
      expect(screen.queryByRole("link", { name: /Jisho/i })).toBeNull()
      expect(resultSheet.querySelector("button")).not.toBeNull()
    } finally {
      getChar.mockRestore()
      getWord.mockRestore()
    }
  })

  for (const gameType of ["characters", "guess"] as const) {
    it(`renders Remove from review and Inspect in Analyzer for Review Deck prompts in ${gameType} mode`, async () => {
      saveReviewItem("words", reviewQuestion, "saved")
      const distractors: JapaneseWord[] = [
        { kana: "かきく", romaji: "kakiku", type: "hiragana", groups: ["k"] },
        { kana: "さしす", romaji: "sashisu", type: "hiragana", groups: ["s"] },
      ]
      let distractorIndex = 0
      const getWord = spyOn(words, "getRandomWord").mockImplementation(
        async () => distractors[distractorIndex++ % distractors.length]!,
      )

      try {
        const { container } = render(
          <I18nProvider initialLang="en">
            <LiveAnnouncerProvider>
              <GameCard
                mode="hiragana"
                gameType={gameType}
                filter={defaultFilter}
                sessionId={gameType === "characters" ? 14 : 15}
                onSessionEvent={mock()}
                reviewQuestions={[reviewQuestion]}
                reviewSource="deck"
              />
            </LiveAnnouncerProvider>
          </I18nProvider>
        )

        await waitFor(() => expect(screen.getByTestId("question-display").textContent).toBe("あいう"))
        if (gameType === "guess") {
          await waitFor(() => expect(screen.getAllByTestId("guess-option")).toHaveLength(3))
          await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "aiu" }))
          })
        } else {
          fireEvent.change(screen.getByRole("textbox"), { target: { value: "aiu" } })
          await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Check" }))
          })
        }

        await waitFor(() => {
          expect(container.querySelector(".result-sheet")).not.toBeNull()
        })
        expect(screen.getByRole("button", { name: /Remove from review/i })).toBeTruthy()
        expect(screen.getByRole("link", { name: /Inspect in Analyzer/i })).toBeTruthy()
        expect(screen.getByRole("link", { name: /Jisho/i })).toBeTruthy()
      } finally {
        getWord.mockRestore()
      }
    })

    it(`omits Save to review and Inspect in Analyzer for mistake review prompts in ${gameType} mode`, async () => {
      const mistakePrompt = {
        word: { kana: "あいう", romaji: "aiu", type: "hiragana" as const, groups: [] },
        options: gameType === "guess" ? ["aiu", "ka", "sa"] : null,
      }

      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType={gameType}
              filter={defaultFilter}
              sessionId={gameType === "characters" ? 16 : 17}
              onSessionEvent={mock()}
              reviewQuestions={[mistakePrompt]}
              reviewSource="mistakes"
            />
          </LiveAnnouncerProvider>
        </I18nProvider>
      )

      await waitFor(() => expect(screen.getByTestId("question-display").textContent).toBe("あいう"))
      if (gameType === "guess") {
        await waitFor(() => expect(screen.getAllByTestId("guess-option")).toHaveLength(3))
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "aiu" }))
        })
      } else {
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "aiu" } })
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Check" }))
        })
      }

      await waitFor(() => {
        expect(container.querySelector(".result-sheet")).not.toBeNull()
      })
      expect(screen.queryByRole("button", { name: /Save to review/i })).toBeNull()
      expect(screen.queryByRole("link", { name: /Inspect in Analyzer/i })).toBeNull()
      expect(screen.queryByRole("link", { name: /Jisho/i })).toBeNull()
    })
  }

  it("tags English word meaning with lang='en' under ja locale and for saved analyzer words under es/ja", async () => {
    const defaultFilter = { selectedGroups: ["a"], minLength: 1, maxLength: 6 }
    const analyzerWord = createWordReviewQuestion({ kana: "ねこ", kanji: "猫", meaning: "cat" })!

    // 1) Saved analyzer word under Spanish UI locale -> lang="en"
    const { unmount } = render(
      <I18nProvider initialLang="es">
        <GameCard
          mode="hiragana"
          filter={defaultFilter}
          gameType="words"
          sessionId={1}
          onSessionEvent={mock()}
          reviewQuestions={[analyzerWord]}
        />
      </I18nProvider>,
    )
    const inputEs = await screen.findByRole("textbox")
    fireEvent.change(inputEs, { target: { value: "neko" } })
    fireEvent.click(screen.getByRole("button", { name: /Comprobar/i }))
    expect(await screen.findByText("cat")).toHaveAttribute("lang", "en")
    unmount()

    // 2) Wordset fallback word (no meaningLang) under Japanese UI locale -> lang="en"
    const wordsetFallback = {
      word: { kana: "いぬ", romaji: "inu", type: "hiragana" as const, meaning: "dog", groups: ["a"], kanji: "犬" },
      options: null,
    }
    const jaRender = render(
      <I18nProvider initialLang="ja">
        <GameCard
          mode="hiragana"
          filter={defaultFilter}
          gameType="words"
          sessionId={2}
          onSessionEvent={mock()}
          reviewQuestions={[wordsetFallback]}
        />
      </I18nProvider>,
    )
    const inputJa = await screen.findByRole("textbox")
    fireEvent.change(inputJa, { target: { value: "inu" } })
    fireEvent.click(await screen.findByRole("button", { name: /チェック/ }))
    await waitFor(() => {
      expect(screen.getByText("dog")).toHaveAttribute("lang", "en")
    })
    jaRender.unmount()

    // 3) Saved analyzer word under English UI locale -> omits lang (matches UI locale)
    render(
      <I18nProvider initialLang="en">
        <GameCard
          mode="hiragana"
          filter={defaultFilter}
          gameType="words"
          sessionId={3}
          onSessionEvent={mock()}
          reviewQuestions={[analyzerWord]}
        />
      </I18nProvider>,
    )
    const inputEn = await screen.findByRole("textbox")
    fireEvent.change(inputEn, { target: { value: "neko" } })
    fireEvent.click(screen.getByRole("button", { name: /Check/i }))
    expect(await screen.findByText("cat")).not.toHaveAttribute("lang")
  })

  it("keeps bookmark unselected and announces assertively without Saved to review when storage write fails", async () => {
    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <GameCard
            mode="hiragana"
            gameType="words"
            filter={defaultFilter}
            sessionId={20}
            onSessionEvent={mock()}
            reviewQuestions={[reviewQuestion]}
          />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => expect(screen.getByTestId("question-display")).toBeTruthy())
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "aiu" } })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check" }))
    })

    const saveBtn = await screen.findByRole("button", { name: "Save to review" })
    expect(saveBtn).not.toHaveAttribute("aria-pressed")

    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })
    try {
      fireEvent.click(saveBtn)
      expect(saveBtn).not.toHaveAttribute("aria-pressed")
      expect(screen.getByRole("button", { name: "Save to review" })).toBe(saveBtn)
      expect(screen.queryByText("Saved to review")).toBeNull()
      const assertiveText = Array.from(container.querySelectorAll('[data-live-announcer] [role="alert"]'))
        .map((el) => el.textContent)
        .join(" ")
      expect(assertiveText).toContain("Could not save your review deck because browser storage is full.")
    } finally {
      setMock.restore()
    }
  })

  it("renders revealed word kanji with font-hand and lang='ja'", async () => {
    render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <GameCard
            mode="hiragana"
            gameType="words"
            filter={defaultFilter}
            sessionId={21}
            onSessionEvent={mock()}
            reviewQuestions={[reviewQuestion]}
          />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => expect(screen.getByTestId("question-display")).toBeTruthy())
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "aiu" } })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check" }))
    })

    const kanjiEl = await screen.findByText("愛")
    expect(kanjiEl).toHaveAttribute("lang", "ja")
    expect(kanjiEl).toHaveClass("font-hand")
  })

  it("advances immediately on Skip without feedback, clears partial input, records the missed word, and returns focus to the input", async () => {
    const firstWord: JapaneseWord = {
      kana: "ねこ",
      romaji: "neko",
      type: "hiragana",
      groups: ["vowels"],
      meaning: "cat",
      kanji: "猫",
    }
    const secondWord: JapaneseWord = {
      kana: "いぬ",
      romaji: "inu",
      type: "hiragana",
      groups: ["vowels"],
      meaning: "dog",
      kanji: "犬",
    }
    const getWord = spyOn(words, "getRandomWord")
      .mockResolvedValueOnce(firstWord)
      .mockResolvedValueOnce(secondWord)
    const onSessionEvent = mock()
    const onQuestionMissed = mock()
    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType="words"
              filter={defaultFilter}
              sessionId={22}
              onSessionEvent={onSessionEvent}
              onQuestionMissed={onQuestionMissed}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      await waitFor(() => expect(screen.getByTestId("question-display").textContent).toBe("ねこ"))
      const input = screen.getByRole("textbox") as HTMLInputElement
      fireEvent.change(input, { target: { value: "ne" } })
      expect(input.value).toBe("ne")

      const skipBtn = screen.getByRole("button", { name: "Skip" })
      skipBtn.focus()
      fireEvent.click(skipBtn)

      await waitFor(() => expect(screen.getByTestId("question-display").textContent).toBe("いぬ"))
      expect(container.querySelector(".result-sheet")).toBeNull()
      expect(screen.queryByRole("button", { name: "Next Word" })).toBeNull()
      const nextInput = screen.getByRole("textbox") as HTMLInputElement
      expect(nextInput.value).toBe("")
      expect(nextInput.readOnly).toBe(false)
      expect(onSessionEvent).toHaveBeenCalledTimes(1)
      expect(onSessionEvent.mock.calls[0]![0]).toMatchObject({ type: "question-skipped", sessionId: 22 })
      expect(onQuestionMissed).toHaveBeenCalledTimes(1)
      expect(onQuestionMissed.mock.calls[0]![0].word).toMatchObject({ kana: "ねこ", romaji: "neko" })

      await new Promise((resolve) => requestAnimationFrame(resolve))
      expect(document.activeElement).toBe(nextInput)
    } finally {
      getWord.mockRestore()
    }
  })

  it("renders PracticeStatusCard for loading, error, and empty-filter states with aria-busy and motion-safe pulse", async () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {})
    let rejectFirst: ((err: Error) => void) | undefined
    let call = 0
    const getWord = spyOn(words, "getRandomWord").mockImplementation(() => {
      call += 1
      if (call === 1) {
        return new Promise((_, reject) => {
          rejectFirst = reject
        })
      }
      return Promise.resolve(null)
    })
    const onRequestOpenSettings = mock()
    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType="words"
              filter={defaultFilter}
              sessionId={23}
              onSessionEvent={mock()}
              onRequestOpenSettings={onRequestOpenSettings}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const loadingCard = container.querySelector('[data-practice-status="loading"]') as HTMLElement
      expect(loadingCard).not.toBeNull()
      expect(loadingCard).toHaveClass("ink-card")
      expect(loadingCard).toHaveAttribute("aria-busy", "true")
      const loadingLabel = screen.getByText("Loading...", { selector: "p" })
      expect(loadingLabel).toHaveClass("motion-safe:animate-pulse")
      expect(loadingLabel.className.split(/\s+/)).not.toContain("animate-pulse")

      await act(async () => {
        rejectFirst?.(new Error("word fetch failed"))
      })

      const retryButton = await screen.findByRole("button", { name: "Try again" })
      const errorCard = container.querySelector('[data-practice-status="error"]') as HTMLElement
      expect(errorCard).not.toBeNull()
      expect(errorCard).toHaveClass("ink-card")
      expect(errorCard).not.toHaveAttribute("aria-busy")
      expect(retryButton).toHaveAttribute("data-slot", "button")
      expect(retryButton).toHaveClass("min-h-11")

      await act(async () => {
        fireEvent.click(retryButton)
      })

      const settingsButton = await screen.findByRole("button", { name: "Settings" })
      const emptyCard = container.querySelector('[data-practice-status="empty"]') as HTMLElement
      expect(emptyCard).not.toBeNull()
      expect(emptyCard).toHaveClass("ink-card")
      expect(settingsButton).toHaveAttribute("data-slot", "button")
      expect(settingsButton).toHaveClass("min-h-11")
      fireEvent.click(settingsButton)
      expect(onRequestOpenSettings).toHaveBeenCalledTimes(1)
    } finally {
      getWord.mockRestore()
      consoleError.mockRestore()
    }
  })

  it("renders missing guess options inside GameCardContainer using inline PracticeStatusCard without nested .ink-card", async () => {
    const initialGuessWithoutOptions: InitialWordQuestion = {
      mode: "hiragana",
      gameType: "guess",
      filter: defaultFilter,
      question: {
        word: { kana: "あ", romaji: "a", type: "hiragana", groups: ["vowels"] },
        options: null,
      },
    }
    let charCalls = 0
    const getChar = spyOn(words, "getRandomCharacter").mockImplementation(async () => {
      charCalls += 1
      const chars = [
        { kana: "い", romaji: "i", type: "hiragana" as const, groups: ["vowels"] },
        { kana: "う", romaji: "u", type: "hiragana" as const, groups: ["vowels"] },
        { kana: "え", romaji: "e", type: "hiragana" as const, groups: ["vowels"] },
      ]
      return chars[(charCalls - 1) % chars.length]!
    })
    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              gameType="guess"
              filter={defaultFilter}
              sessionId={24}
              onSessionEvent={mock()}
              deferLoad
              initialQuestion={initialGuessWithoutOptions}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      expect(container.querySelectorAll(".ink-card")).toHaveLength(1)
      const inlineError = container.querySelector('[data-practice-status="error"][data-surface="inline"]') as HTMLElement
      expect(inlineError).not.toBeNull()
      expect(inlineError).not.toHaveClass("ink-card")
      expect(inlineError).toHaveClass("col-span-full", "border")

      const retryButton = screen.getByRole("button", { name: "Try again" })
      expect(retryButton).toHaveAttribute("data-slot", "button")
      expect(retryButton).toHaveClass("min-h-11")

      await act(async () => {
        fireEvent.click(retryButton)
      })
      await waitFor(() => expect(screen.getAllByTestId("guess-option")).toHaveLength(3))
    } finally {
      getChar.mockRestore()
    }
  })

  it("shows neutral skipped feedback on final typing skip without aria-invalid or error borders and focuses View Summary", async () => {
    const initialQuestion: InitialWordQuestion = {
      mode: "hiragana",
      gameType: "characters",
      filter: defaultFilter,
      question: {
        word: { kana: "あ", romaji: "a", type: "hiragana", groups: ["vowels"] },
        options: null,
      },
    }

    function Harness() {
      const session = useSessionProgress({ defaultTargetCount: 1 })
      return (
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              filter={defaultFilter}
              gameType="characters"
              sessionId={session.sessionId}
              onSessionEvent={session.handleSessionEvent}
              isFinalQuestion={session.isFinalQuestion}
              awaitingSummary={session.awaitingSummary}
              onViewSummary={session.openSummary}
              disableNext={session.summaryOpen}
              deferLoad={true}
              initialQuestion={initialQuestion}
            />
            {session.summaryOpen && <div data-testid="summary-opened">Summary Open</div>}
          </LiveAnnouncerProvider>
        </I18nProvider>
      )
    }

    const { container } = render(<Harness />)
    const input = screen.getByRole("textbox") as HTMLInputElement
    fireEvent.change(input, { target: { value: "partial" } })
    expect(input.value).toBe("partial")

    const skipBtn = screen.getByRole("button", { name: "Skip" })
    skipBtn.focus()
    fireEvent.click(skipBtn)

    const card = container.querySelector("[data-game-card]") as HTMLElement
    expect(card).toHaveAttribute("data-feedback", "skipped")
    expect(card.classList.contains("border-destructive")).toBe(false)
    expect(input).toHaveAttribute("aria-invalid", "false")
    expect(input.classList.contains("border-destructive")).toBe(false)
    expect(input.value).toBe("")
    expect(container.querySelector(".lucide-x")).toBeNull()

    const sheet = container.querySelector(".result-sheet") as HTMLElement
    expect(sheet).toHaveAttribute("data-status", "skipped")
    expect(container.querySelector(".result-user")).toBeNull()
    expect(within(sheet).getByText("Skipped")).toBeInTheDocument()
    expect(within(sheet).queryByText("Incorrect")).toBeNull()
    expect(within(sheet).queryByText("partial")).toBeNull()

    const announcement = Array.from(container.querySelectorAll('[data-live-announcer] [aria-live="polite"]'))
      .map((el) => el.textContent ?? "")
      .join(" ")
    expect(announcement).toContain("Skipped")
    expect(announcement).not.toContain("Incorrect")

    const summaryBtn = screen.getByRole("button", { name: "View Summary" })
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(document.activeElement).toBe(summaryBtn)
    fireEvent.click(summaryBtn)
    expect(screen.getByTestId("summary-opened")).toBeInTheDocument()
  })

  it("shows neutral skipped feedback on final guess skip while highlighting only the correct option", async () => {
    const initialQuestion: InitialWordQuestion = {
      mode: "hiragana",
      gameType: "guess",
      filter: defaultFilter,
      question: {
        word: { kana: "い", romaji: "i", type: "hiragana", groups: ["vowels"] },
        options: ["a", "i", "u"],
      },
    }

    function Harness() {
      const session = useSessionProgress({ defaultTargetCount: 1 })
      return (
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <GameCard
              mode="hiragana"
              filter={defaultFilter}
              gameType="guess"
              sessionId={session.sessionId}
              onSessionEvent={session.handleSessionEvent}
              isFinalQuestion={session.isFinalQuestion}
              awaitingSummary={session.awaitingSummary}
              onViewSummary={session.openSummary}
              disableNext={session.summaryOpen}
              deferLoad={true}
              initialQuestion={initialQuestion}
            />
            {session.summaryOpen && <div data-testid="summary-opened">Summary Open</div>}
          </LiveAnnouncerProvider>
        </I18nProvider>
      )
    }

    const { container } = render(<Harness />)
    const skipBtn = screen.getByRole("button", { name: "Skip" })
    skipBtn.focus()
    fireEvent.click(skipBtn)

    expect(container.querySelector("[data-game-card]")).toHaveAttribute("data-feedback", "skipped")
    const optionButtons = screen.getAllByTestId("guess-option")
    expect(optionButtons.filter((b) => b.getAttribute("data-result") === "correct")).toHaveLength(1)
    expect(optionButtons.filter((b) => b.getAttribute("data-result") === "wrong")).toHaveLength(0)
    expect(optionButtons.filter((b) => b.getAttribute("data-result") === "other")).toHaveLength(2)
    expect(container.querySelector(".result-sheet")).toHaveAttribute("data-status", "skipped")
    expect(container.querySelector(".result-user")).toBeNull()

    const summaryBtn = screen.getByRole("button", { name: "View Summary" })
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(document.activeElement).toBe(summaryBtn)
    fireEvent.click(summaryBtn)
    expect(screen.getByTestId("summary-opened")).toBeInTheDocument()
  })
})
