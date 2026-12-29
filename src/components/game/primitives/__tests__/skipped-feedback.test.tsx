import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import { I18nProvider, type Language, type TranslationKey } from "@/lib/i18n"
import en from "@/locales/en.json"
import es from "@/locales/es.json"
import ja from "@/locales/ja.json"
import { GameCardContainer, ResultDisplay } from "@/components/game/primitives"
import { DateGameCard } from "@/components/dates/date-game-card"
import { NumberGameCard } from "@/components/numbers/number-game-card"
import { KanjiGameCard } from "@/components/kanji/kanji-game-card"
import { useSessionProgress } from "@/hooks/use-session-progress"
import type { GameSessionProps } from "@/lib/core/game-session"
import * as kanjiData from "@/lib/japanese/kanji/data"
import type { KanjiEntry } from "@/lib/japanese/kanji"
import type { DateQuestion } from "@/lib/japanese/dates"

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const CATALOGS: Record<Language, Record<string, string>> = { en, es, ja }
const makeT = (lang: Language) => (key: TranslationKey) => CATALOGS[lang][key] ?? key

function getPoliteAnnouncement(container: HTMLElement): string {
  return Array.from(container.querySelectorAll('[data-live-announcer] [aria-live="polite"]'))
    .map((el) => el.textContent ?? "")
    .join(" ")
    .trim()
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function SingleQuestionSession({
  children,
}: {
  children: (sessionProps: GameSessionProps & { summaryOpen: boolean }) => React.ReactNode
}) {
  const session = useSessionProgress({ defaultTargetCount: 1 })
  return (
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>
        {children({
          sessionId: session.sessionId,
          onSessionEvent: session.handleSessionEvent,
          isFinalQuestion: session.isFinalQuestion,
          awaitingSummary: session.awaitingSummary,
          onViewSummary: session.openSummary,
          summaryOpen: session.summaryOpen,
        })}
        {session.summaryOpen && <div data-testid="summary-opened">Summary Open</div>}
      </LiveAnnouncerProvider>
    </I18nProvider>
  )
}

describe("ResultDisplay & GameCardContainer neutral skipped state", () => {
  it("renders neutral styling, skip icon, localized Skipped heading, hides Your answer, and announces politely without Incorrect", () => {
    for (const [lang, expectedLabel, unexpectedIncorrect] of [
      ["en", "Skipped", "Incorrect"],
      ["es", "Saltada", "Incorrecto"],
      ["ja", "スキップ", "不正解"],
    ] as const) {
      const { container, unmount } = render(
        <LiveAnnouncerProvider>
          <GameCardContainer feedback="skipped">
            <ResultDisplay
              isCorrect={false}
              status="skipped"
              expectedAnswer="いちがつ"
              expectedAnswerLang="ja"
              romaji="ichigatsu"
              userAnswer="partial-wrong"
              t={makeT(lang)}
            />
          </GameCardContainer>
        </LiveAnnouncerProvider>,
      )

      const card = container.querySelector("[data-game-card]")
      expect(card).toHaveAttribute("data-feedback", "skipped")
      expect(card?.className).not.toContain("border-destructive")
      expect(card?.className).not.toContain("border-success")

      const sheet = container.querySelector(".result-sheet") as HTMLElement
      expect(sheet).toHaveAttribute("data-status", "skipped")
      expect(sheet.className).toContain("bg-secondary/50")
      expect(sheet.className).toContain("border-border")
      expect(sheet.className).not.toContain("destructive")
      expect(sheet.className).not.toContain("success")

      expect(container.querySelector(".hanko")).toBeNull()
      expect(container.querySelector(".result-user")).toBeNull()
      expect(within(sheet).getByText(expectedLabel)).toBeInTheDocument()
      expect(within(sheet).queryByText(unexpectedIncorrect)).toBeNull()
      expect(within(sheet).getByText("いちがつ")).toBeInTheDocument()
      expect(within(sheet).queryByText("partial-wrong")).toBeNull()

      const announcement = getPoliteAnnouncement(container)
      expect(announcement).toContain(expectedLabel)
      expect(announcement).toContain("いちがつ")
      expect(announcement).not.toContain(unexpectedIncorrect)

      unmount()
    }
  })

  it("keeps backward-compatible correct and incorrect behavior when status prop is omitted", () => {
    const { container, rerender } = render(
      <LiveAnnouncerProvider>
        <ResultDisplay
          isCorrect={false}
          expectedAnswer="neko"
          userAnswer="inu"
          t={makeT("en")}
        />
      </LiveAnnouncerProvider>,
    )

    expect(container.querySelector(".result-sheet")).toHaveAttribute("data-status", "incorrect")
    expect(container.querySelector(".result-sheet")?.className).toContain("border-destructive")
    expect(screen.getByText("Incorrect")).toBeInTheDocument()
    expect(container.querySelector(".result-user")).toHaveTextContent("inu")

    rerender(
      <LiveAnnouncerProvider>
        <ResultDisplay
          isCorrect={true}
          expectedAnswer="neko"
          userAnswer="neko"
          t={makeT("en")}
        />
      </LiveAnnouncerProvider>,
    )

    expect(container.querySelector(".result-sheet")).toHaveAttribute("data-status", "correct")
    expect(container.querySelector(".hanko")).not.toBeNull()
    expect(screen.getByText("Correct!")).toBeInTheDocument()
  })
})

describe("Final-question skip across Dates, Numbers, and Kanji cards", () => {
  it("Dates: clears partial text, avoids aria-invalid, shows neutral skipped feedback, and focuses View Summary", async () => {
    const aprilMonth: DateQuestion = {
      display: "April",
      displayName: "April",
      displayNumber: "4",
      answer: "しがつ",
      romaji: "shigatsu",
      kanji: "四月",
    }

    const { container } = render(
      <SingleQuestionSession>
        {(sessionProps) => (
          <DateGameCard
            mode="months"
            reviewQuestions={[aprilMonth]}
            sessionId={sessionProps.sessionId}
            onSessionEvent={sessionProps.onSessionEvent}
            isFinalQuestion={sessionProps.isFinalQuestion}
            awaitingSummary={sessionProps.awaitingSummary}
            onViewSummary={sessionProps.onViewSummary}
            disableNext={sessionProps.summaryOpen}
          />
        )}
      </SingleQuestionSession>,
    )

    const input = container.querySelector("#date-answer") as HTMLInputElement
    fireEvent.change(input, { target: { value: "part" } })
    expect(input.value).toBe("part")

    const skipBtn = screen.getByRole("button", { name: "Skip" })
    skipBtn.focus()
    fireEvent.click(skipBtn)

    expect(container.querySelector("[data-game-card]")).toHaveAttribute("data-feedback", "skipped")
    expect(input).toHaveAttribute("aria-invalid", "false")
    expect(input.value).toBe("")
    const sheet = container.querySelector(".result-sheet") as HTMLElement
    expect(sheet).toHaveAttribute("data-status", "skipped")
    expect(container.querySelector(".result-user")).toBeNull()
    expect(within(sheet).getByText("Skipped")).toBeInTheDocument()
    expect(within(sheet).queryByText("Incorrect")).toBeNull()
    expect(within(sheet).getByText("しがつ")).toBeInTheDocument()
    expect(within(sheet).queryByText("part")).toBeNull()
    const announcement = getPoliteAnnouncement(container)
    expect(announcement).toContain("Skipped")
    expect(announcement).toContain("しがつ")
    expect(announcement).not.toContain("Incorrect")

    const summaryBtn = screen.getByRole("button", { name: "View Summary" })
    await nextAnimationFrame()
    expect(document.activeElement).toBe(summaryBtn)
    fireEvent.click(summaryBtn)
    expect(screen.getByTestId("summary-opened")).toBeInTheDocument()
  })

  it("Numbers: clears partial keypad input, shows neutral skipped feedback, and focuses View Summary", async () => {
    const { container } = render(
      <SingleQuestionSession>
        {(sessionProps) => (
          <NumberGameCard
            difficulty="easy"
            mode="kanjiToArabic"
            reviewQuestions={[7]}
            sessionId={sessionProps.sessionId}
            onSessionEvent={sessionProps.onSessionEvent}
            isFinalQuestion={sessionProps.isFinalQuestion}
            awaitingSummary={sessionProps.awaitingSummary}
            onViewSummary={sessionProps.onViewSummary}
            disableNext={sessionProps.summaryOpen}
          />
        )}
      </SingleQuestionSession>,
    )

    fireEvent.click(screen.getByRole("button", { name: "7" }))
    fireEvent.click(screen.getByRole("button", { name: "8" }))
    const answerBox = container.querySelector(".notebook-answer-line") as HTMLElement
    expect(within(answerBox).getByText("78")).toBeInTheDocument()

    const skipBtn = screen.getByRole("button", { name: "Skip" })
    skipBtn.focus()
    fireEvent.click(skipBtn)

    expect(container.querySelector("[data-game-card]")).toHaveAttribute("data-feedback", "skipped")
    const sheet = container.querySelector(".result-sheet") as HTMLElement
    expect(sheet).toHaveAttribute("data-status", "skipped")
    expect(container.querySelector(".result-user")).toBeNull()
    expect(within(sheet).queryByText("Your answer:")).toBeNull()
    expect(within(sheet).getByText("Skipped")).toBeInTheDocument()
    expect(within(sheet).queryByText("Incorrect")).toBeNull()
    expect(within(sheet).getByText("Correct answer:")).toBeInTheDocument()
    expect(within(sheet).getByText("7")).toBeInTheDocument()
    expect(within(answerBox).queryByText("78")).toBeNull()
    expect(within(sheet).queryByText("78")).toBeNull()
    const announcement = getPoliteAnnouncement(container)
    expect(announcement).toContain("Skipped")
    expect(announcement).toContain("7")
    expect(announcement).not.toContain("Incorrect")

    const summaryBtn = screen.getByRole("button", { name: "View Summary" })
    await nextAnimationFrame()
    expect(document.activeElement).toBe(summaryBtn)
    fireEvent.click(summaryBtn)
    expect(screen.getByTestId("summary-opened")).toBeInTheDocument()
  })

  it("Numbers: keeps the correct answer visible when skipped even if cleared keypad input matched it", () => {
    const { container } = render(
      <SingleQuestionSession>
        {(sessionProps) => (
          <NumberGameCard
            difficulty="medium"
            mode="kanjiToArabic"
            reviewQuestions={[78]}
            sessionId={sessionProps.sessionId}
            onSessionEvent={sessionProps.onSessionEvent}
            isFinalQuestion={sessionProps.isFinalQuestion}
            awaitingSummary={sessionProps.awaitingSummary}
            onViewSummary={sessionProps.onViewSummary}
            disableNext={sessionProps.summaryOpen}
          />
        )}
      </SingleQuestionSession>,
    )

    fireEvent.click(screen.getByRole("button", { name: "7" }))
    fireEvent.click(screen.getByRole("button", { name: "8" }))
    const answerBox = container.querySelector(".notebook-answer-line") as HTMLElement
    expect(within(answerBox).getByText("78")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Skip" }))

    expect(container.querySelector("[data-game-card]")).toHaveAttribute("data-feedback", "skipped")
    const sheet = container.querySelector(".result-sheet") as HTMLElement
    expect(sheet).toHaveAttribute("data-status", "skipped")
    expect(container.querySelector(".result-user")).toBeNull()
    expect(within(sheet).queryByText("Your answer:")).toBeNull()
    expect(within(answerBox).queryByText("78")).toBeNull()
    expect(within(sheet).getByText("Correct answer:")).toBeInTheDocument()
    expect(within(sheet).getByText("78")).toBeInTheDocument()
    const announcement = getPoliteAnnouncement(container)
    expect(announcement).toContain("Skipped")
    expect(announcement).toContain("78")
    expect(announcement).not.toContain("Incorrect")
  })

  it("Kanji: does not flash red Incorrect when skipping the first question during initial background loading", async () => {
    const entries: KanjiEntry[] = [
      { char: "一", reading: "いち", meaning_en: "one", jlpt: "jlpt-n5" },
      { char: "二", reading: "に", meaning_en: "two", jlpt: "jlpt-n5" },
      { char: "三", reading: "さん", meaning_en: "three", jlpt: "jlpt-n5" },
    ]
    let resolveLoad!: (value: KanjiEntry[]) => void
    const pendingLoad = new Promise<KanjiEntry[]>((resolve) => {
      resolveLoad = resolve
    })
    const loadSpy = spyOn(kanjiData, "loadKanjiByLevels").mockReturnValue(pendingLoad)

    try {
      const onSessionEvent = mock()
      const { container, unmount } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <KanjiGameCard
              difficulty="easy"
              sessionId={1}
              onSessionEvent={onSessionEvent}
              isFinalQuestion={false}
              awaitingSummary={false}
              initialEasyQuestion={{
                currentKanji: entries[0]!,
                options: entries,
                candidates: entries,
              }}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      fireEvent.click(screen.getByRole("button", { name: "Skip" }))

      const card = container.querySelector("[data-game-card]") as HTMLElement
      expect(card).toHaveAttribute("data-feedback", "skipped")
      expect(card.className).not.toContain("border-destructive")
      const sheet = container.querySelector(".result-sheet") as HTMLElement
      expect(sheet).toHaveAttribute("data-status", "skipped")
      expect(within(sheet).getByText("Skipped")).toBeInTheDocument()
      expect(within(sheet).queryByText("Incorrect")).toBeNull()

      const choices = container.querySelectorAll("#kanji-options button")
      expect(Array.from(choices).filter((b) => b.getAttribute("data-result") === "correct")).toHaveLength(1)
      expect(Array.from(choices).filter((b) => b.getAttribute("data-result") === "wrong")).toHaveLength(0)

      await act(async () => {
        resolveLoad(entries)
        await pendingLoad
      })
      await waitFor(() => expect(container.querySelector(".result-sheet")).toBeNull())
      unmount()
    } finally {
      loadSpy.mockRestore()
    }
  })

  it("Kanji final skip: highlights correct option green, keeps others neutral, announces skipped, and focuses View Summary", async () => {
    const entries: KanjiEntry[] = [
      { char: "一", reading: "いち", meaning_en: "one", jlpt: "jlpt-n5" },
      { char: "二", reading: "に", meaning_en: "two", jlpt: "jlpt-n5" },
      { char: "三", reading: "さん", meaning_en: "three", jlpt: "jlpt-n5" },
    ]
    const loadSpy = spyOn(kanjiData, "loadKanjiByLevels").mockResolvedValue(entries)

    try {
      const { container } = render(
        <SingleQuestionSession>
          {(sessionProps) => (
            <KanjiGameCard
              difficulty="easy"
              sessionId={sessionProps.sessionId}
              onSessionEvent={sessionProps.onSessionEvent}
              isFinalQuestion={sessionProps.isFinalQuestion}
              awaitingSummary={sessionProps.awaitingSummary}
              onViewSummary={sessionProps.onViewSummary}
              disableNext={sessionProps.summaryOpen}
            />
          )}
        </SingleQuestionSession>,
      )

      const skipBtn = await waitFor(() => screen.getByRole("button", { name: "Skip" }))
      skipBtn.focus()
      fireEvent.click(skipBtn)

      expect(container.querySelector("[data-game-card]")).toHaveAttribute("data-feedback", "skipped")
      const sheet = container.querySelector(".result-sheet") as HTMLElement
      expect(sheet).toHaveAttribute("data-status", "skipped")
      expect(container.querySelector(".result-user")).toBeNull()
      expect(within(sheet).getByText("Skipped")).toBeInTheDocument()
      expect(within(sheet).queryByText("Incorrect")).toBeNull()
      expect(getPoliteAnnouncement(container)).toContain("Skipped")
      expect(getPoliteAnnouncement(container)).not.toContain("Incorrect")

      const choices = container.querySelectorAll("#kanji-options button")
      expect(Array.from(choices).filter((b) => b.getAttribute("data-result") === "correct")).toHaveLength(1)
      expect(Array.from(choices).filter((b) => b.getAttribute("data-result") === "wrong")).toHaveLength(0)

      const summaryBtn = screen.getByRole("button", { name: "View Summary" })
      await nextAnimationFrame()
      expect(document.activeElement).toBe(summaryBtn)
      fireEvent.click(summaryBtn)
      expect(screen.getByTestId("summary-opened")).toBeInTheDocument()
    } finally {
      loadSpy.mockRestore()
    }
  })
})
