import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import { renderToString } from "react-dom/server"
import { hydrateRoot, type Root } from "react-dom/client"
import { I18nProvider } from "@/lib/i18n"
import { ThemeProvider } from "@/lib/theme"
import { practiceKey } from "@/lib/practice-preferences"
import { saveReviewItem } from "@/lib/review-deck"
import type { KanjiEntry } from "@/types/japanese"
import { SiteHeader } from "@/components/layouts/site-header"
import en from "@/locales/en.json"
import NumbersPage from "../../../../app/numbers/page"
import { PracticePageShell } from "../practice-page-shell"
import { PracticeSettings } from "../practice-settings"
import { PracticeSettingsTrigger } from "../practice-settings-trigger"
import { ReviewDeckBanner } from "../review-deck-banner"

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function renderShell() {
  return render(
    <ThemeProvider>
      <I18nProvider initialLang="en">
        <PracticePageShell<"dates", string>
          kind="dates"
          kicker="日付の練習"
          titleKey="datesTitle"
          subtitleKey="datesSubtitle"
          formatConfiguration={(settings, t) => t(settings.mode === "week_days" ? "weekDays" : settings.mode === "months" ? "monthsOnly" : "fullDates")}
          renderSubjectSettings={(draft, update) => (
            <button type="button" onClick={() => update({ mode: "months" })}>
              Select months ({draft.mode})
            </button>
          )}
          renderGameCard={(sessionProps, settings) => (
            <div data-testid="card">
              <span data-testid="session-id">{sessionProps.sessionId}</span>
              <span data-testid="card-mode">{settings.mode}</span>
              <span data-testid="disable-next">{String(sessionProps.disableNext)}</span>
              <span data-testid="awaiting-summary">{String(Boolean(sessionProps.awaitingSummary))}</span>
              <button
                type="button"
                onClick={() => sessionProps.onSessionEvent({
                  type: "answer-submitted",
                  sessionId: sessionProps.sessionId,
                  questionId: 1,
                  correct: true,
                })}
              >
                Answer once
              </button>
              {sessionProps.awaitingSummary && (
                <button type="button" onClick={sessionProps.onViewSummary}>
                  {en.viewSummary}
                </button>
              )}
            </div>
          )}
        />
      </I18nProvider>
    </ThemeProvider>,
  )
}

describe("PracticePageShell", () => {
  it("renders layout metadata, updates settings before resetting session, and switches to infinite from summary", async () => {
    localStorage.setItem(practiceKey("dates"), JSON.stringify({
      version: 1,
      playMode: "session",
      targetCount: 1,
      mode: "week_days",
    }))

    renderShell()

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(en.datesTitle)
    expect(screen.getByTestId("card-mode").textContent).toBe("week_days")
    const initialSessionId = Number(screen.getByTestId("session-id").textContent)

    // Complete the 1-question session: card stays mounted for final-question feedback until View Summary is clicked
    act(() => screen.getByText("Answer once").click())
    expect(screen.getByTestId("card")).toBeTruthy()
    expect(screen.getByTestId("awaiting-summary").textContent).toBe("true")
    expect(screen.getByTestId("disable-next").textContent).toBe("false")
    expect(screen.queryByRole("heading", { level: 2, name: en.sessionCompleteTitle })).toBeNull()
    act(() => screen.getByRole("button", { name: en.viewSummary }).click())
    expect(screen.queryByTestId("card")).toBeNull()
    expect(screen.getByRole("heading", { level: 2, name: en.sessionCompleteTitle })).toBeTruthy()
    expect(screen.getByText(en.sessionSwitchToInfinite)).toBeTruthy()

    // Restart session remounts the game card with a new sessionId
    act(() => screen.getByRole("button", { name: en.sessionRestart }).click())
    expect(screen.queryByRole("heading", { level: 2, name: en.sessionCompleteTitle })).toBeNull()
    expect(screen.getByTestId("card")).toBeTruthy()
    expect(Number(screen.getByTestId("session-id").textContent)).toBe(initialSessionId + 1)
    expect(screen.getByTestId("disable-next").textContent).toBe("false")

    // Complete again, click View Summary, and switch to infinite: saves playMode: "infinite", remounts card, and resets session
    act(() => screen.getByText("Answer once").click())
    expect(screen.getByTestId("card")).toBeTruthy()
    act(() => screen.getByRole("button", { name: en.viewSummary }).click())
    expect(screen.queryByTestId("card")).toBeNull()
    act(() => screen.getByText(en.sessionSwitchToInfinite).click())
    const savedAfterSwitch = JSON.parse(localStorage.getItem(practiceKey("dates"))!)
    expect(savedAfterSwitch.playMode).toBe("infinite")
    expect(screen.getByTestId("card")).toBeTruthy()
    expect(Number(screen.getByTestId("session-id").textContent)).toBe(initialSessionId + 2)
    expect(screen.getByTestId("disable-next").textContent).toBe("false")

    // Open settings dialog, change subject mode, and apply
    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    expect(await screen.findByRole("heading", { name: en["practice.subject"] })).toBeTruthy()
    act(() => screen.getByText("Select months (week_days)").click())
    act(() => screen.getByRole("button", { name: en["settings.saveSettings"] }).click())

    const savedAfterApply = JSON.parse(localStorage.getItem(practiceKey("dates"))!)
    expect(savedAfterApply.mode).toBe("months")
    expect(screen.getByTestId("card-mode").textContent).toBe("months")
    expect(Number(screen.getByTestId("session-id").textContent)).toBe(initialSessionId + 3)
  })

  it("preserves progress on pacing-only edits and shows restartNotice only for active subject changes", () => {
    localStorage.setItem(practiceKey("dates"), JSON.stringify({
      version: 1,
      playMode: "session",
      targetCount: 10,
      mode: "week_days",
    }))
    let nextQuestionId = 0

    render(
      <ThemeProvider>
        <I18nProvider initialLang="en">
          <PracticePageShell<"dates", string>
            kind="dates"
            kicker="日付の練習"
            titleKey="datesTitle"
            subtitleKey="datesSubtitle"
            formatConfiguration={(settings, t) => t(settings.mode === "week_days" ? "weekDays" : "monthsOnly")}
            renderSubjectSettings={(draft, update) => (
              <button type="button" onClick={() => update({ mode: "months" })}>
                Select months ({draft.mode})
              </button>
            )}
            renderGameCard={(sessionProps, settings) => (
              <div data-testid="card">
                <span data-testid="session-id">{sessionProps.sessionId}</span>
                <span data-testid="card-mode">{settings.mode}</span>
                <span data-testid="disable-next">{String(sessionProps.disableNext)}</span>
                <span data-testid="review-questions">{sessionProps.reviewQuestions?.join(",") ?? ""}</span>
                <button
                  type="button"
                  onClick={() => {
                    sessionProps.onSessionEvent({
                      type: "answer-submitted",
                      sessionId: sessionProps.sessionId,
                      questionId: ++nextQuestionId,
                      correct: true,
                    })
                    const missedId = ++nextQuestionId
                    sessionProps.onSessionEvent({
                      type: "answer-submitted",
                      sessionId: sessionProps.sessionId,
                      questionId: missedId,
                      correct: false,
                    })
                    sessionProps.onQuestionMissed?.(`missed-${missedId}`)
                  }}
                >
                  Answer two
                </button>
              </div>
            )}
          />
        </I18nProvider>
      </ThemeProvider>,
    )

    const initialSessionId = Number(screen.getByTestId("session-id").textContent)
    const progressBar = () => screen.getByRole("progressbar")
    const stats = () => screen.getByTestId("stats-display").textContent

    // At 0 answered questions, even a subject edit hides restartNotice
    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    act(() => screen.getByText("Select months (week_days)").click())
    expect(screen.queryByText(en["practice.restartNotice"])).toBeNull()
    act(() => screen.getByRole("button", { name: en["common.cancel"] }).click())

    // Answer 2 questions (1 correct, 1 missed)
    act(() => screen.getByText("Answer two").click())
    expect(progressBar().getAttribute("value")).toBe("2")
    expect(stats()).toContain(en.roundsLeft.replace("{count}", "8"))

    // Open settings mid-session: pacing-only edit hides restartNotice and preserves sessionId & progress
    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    act(() => screen.getByRole("button", { name: "20" }).click())
    expect(screen.queryByText(en["practice.restartNotice"])).toBeNull()
    act(() => screen.getByRole("button", { name: en["settings.saveSettings"] }).click())

    expect(Number(screen.getByTestId("session-id").textContent)).toBe(initialSessionId)
    expect(screen.getByTestId("disable-next").textContent).toBe("false")
    expect(JSON.parse(localStorage.getItem(practiceKey("dates"))!).targetCount).toBe(20)
    expect(progressBar().getAttribute("value")).toBe("2")
    expect(progressBar().getAttribute("max")).toBe("20")
    expect(stats()).toContain(en.roundsLeft.replace("{count}", "18"))
    expect(stats()).toContain(`${en.score}10`)

    act(() => screen.getByText("Answer two").click())
    act(() => screen.getByText("Answer two").click())
    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    act(() => screen.getByRole("button", { name: "5" }).click())
    expect(screen.getByText(en["practice.earlyCompleteNotice"])).toBeTruthy()
    expect(screen.queryByText(en["practice.restartNotice"])).toBeNull()
    act(() => screen.getByRole("button", { name: en["settings.saveSettings"] }).click())

    expect(screen.queryByTestId("card")).toBeNull()
    expect(screen.getByRole("heading", { level: 2, name: en.sessionCompleteTitle })).toBeTruthy()
    expect(screen.getByText(new RegExp(`6 ${en.sessionCompletedLabel}`))).toBeTruthy()
    expect(screen.getByTestId("session-progress").textContent).toContain(en["practice.completedProgress"].replace("{count}", "6"))
    expect(stats()).toContain(`${en.score}30`)
    expect(screen.getByText(en["practice.missedCount"].replace("{count}", "3"))).toBeTruthy()

    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    act(() => screen.getByRole("button", { name: "50" }).click())
    act(() => screen.getByRole("button", { name: en["settings.saveSettings"] }).click())
    expect(screen.queryByRole("heading", { level: 2, name: en.sessionCompleteTitle })).toBeNull()
    expect(screen.getByTestId("card")).toBeTruthy()
    expect(Number(screen.getByTestId("session-id").textContent)).toBe(initialSessionId)
    expect(screen.getByTestId("disable-next").textContent).toBe("false")
    expect(progressBar().getAttribute("value")).toBe("6")

    // Simulate the remounted card's internal counter restarting at 1
    nextQuestionId = 0
    act(() => screen.getByText("Answer two").click())
    expect(progressBar().getAttribute("value")).toBe("8")
    expect(stats()).toContain(`${en.score}40`)

    // Mid-session subject edit displays restartNotice and resets session on save
    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    act(() => screen.getByText("Select months (week_days)").click())
    expect(screen.getByText(en["practice.restartNotice"])).toBeTruthy()
    act(() => screen.getByRole("button", { name: en["settings.saveSettings"] }).click())

    expect(Number(screen.getByTestId("session-id").textContent)).toBe(initialSessionId + 1)
    expect(screen.getByTestId("card-mode").textContent).toBe("months")
  })

  it("ends an active mistake review when pacing changes and warns before doing so", () => {
    localStorage.setItem(practiceKey("dates"), JSON.stringify({
      version: 1,
      playMode: "session",
      targetCount: 5,
      mode: "week_days",
    }))
    let nextQuestionId = 0

    render(
      <ThemeProvider>
        <I18nProvider initialLang="en">
          <PracticePageShell<"dates", string>
            kind="dates"
            kicker="日付の練習"
            titleKey="datesTitle"
            subtitleKey="datesSubtitle"
            formatConfiguration={(settings, t) => t(settings.mode === "week_days" ? "weekDays" : "monthsOnly")}
            renderSubjectSettings={() => null}
            renderGameCard={sessionProps => (
              <div>
                <span data-testid="session-id">{sessionProps.sessionId}</span>
                <span data-testid="review-questions">{sessionProps.reviewQuestions?.join(",") ?? ""}</span>
                <button
                  type="button"
                  onClick={() => {
                    const questionId = ++nextQuestionId
                    sessionProps.onSessionEvent({ type: "answer-submitted", sessionId: sessionProps.sessionId, questionId, correct: false })
                    sessionProps.onQuestionMissed?.(`missed-${questionId}`)
                  }}
                >
                  Miss one
                </button>
                {sessionProps.awaitingSummary && (
                  <button type="button" onClick={sessionProps.onViewSummary}>
                    {en.viewSummary}
                  </button>
                )}
              </div>
            )}
          />
        </I18nProvider>
      </ThemeProvider>,
    )

    for (let index = 0; index < 5; index++) act(() => screen.getByText("Miss one").click())
    act(() => screen.getByRole("button", { name: en.viewSummary }).click())
    act(() => screen.getByRole("button", { name: en["practice.review"] }).click())
    expect(screen.getByTestId("review-questions").textContent).toBe("missed-1,missed-2,missed-3,missed-4,missed-5")
    const reviewSessionId = Number(screen.getByTestId("session-id").textContent)

    act(() => screen.getByText("Miss one").click())
    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    act(() => screen.getByRole("button", { name: "20" }).click())
    expect(screen.getByText(en["practice.restartNotice"])).toBeTruthy()
    act(() => screen.getByRole("button", { name: en["settings.saveSettings"] }).click())

    expect(Number(screen.getByTestId("session-id").textContent)).toBe(reviewSessionId + 1)
    expect(screen.getByTestId("review-questions").textContent).toBe("")
    expect(screen.queryByText(en["practice.reviewing"])).toBeNull()
    expect(screen.getByRole("progressbar").getAttribute("value")).toBe("0")
    expect(screen.getByRole("progressbar").getAttribute("max")).toBe("20")
  })

  it("avoids steady-state chrome re-renders on answers and skips while updating on session transitions", () => {
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({
      version: 1,
      playMode: "session",
      targetCount: 5,
      difficulty: "easy",
    }))
    const sampleKanji: KanjiEntry = {
      char: "日",
      meaning_en: "day",
      meaning_es: "día",
      reading: "ひ",
      jlpt: "N5",
    }
    saveReviewItem("kanji", sampleKanji, "missed")

    const siteHeaderSpy = spyOn(SiteHeader as unknown as { type: (...args: any[]) => any }, "type")
    const bannerSpy = spyOn(ReviewDeckBanner as unknown as { type: (...args: any[]) => any }, "type")
    const settingsSpy = spyOn(PracticeSettings as unknown as { type: (...args: any[]) => any }, "type")
    const triggerSpy = spyOn(PracticeSettingsTrigger as unknown as { type: (...args: any[]) => any }, "type")
    let nextQuestionId = 0

    try {
      render(
        <ThemeProvider>
          <I18nProvider initialLang="en">
            <PracticePageShell<"kanji", KanjiEntry>
              kind="kanji"
              kicker="漢字の練習"
              titleKey="kanjiTitle"
              subtitleKey="kanjiSubtitle"
              reviewDeck="kanji"
              formatConfiguration={(settings) => settings.difficulty}
              renderSubjectSettings={() => null}
              renderGameCard={(sessionProps) => (
                <div>
                  <button
                    type="button"
                    onClick={() => sessionProps.onSessionEvent({
                      type: "answer-submitted",
                      sessionId: sessionProps.sessionId,
                      questionId: ++nextQuestionId,
                      correct: true,
                    })}
                  >
                    Answer
                  </button>
                  <button
                    type="button"
                    onClick={() => sessionProps.onSessionEvent({
                      type: "question-skipped",
                      sessionId: sessionProps.sessionId,
                      questionId: ++nextQuestionId,
                    })}
                  >
                    Skip
                  </button>
                </div>
              )}
            />
          </I18nProvider>
        </ThemeProvider>,
      )

      const resetCounts = () => {
        siteHeaderSpy.mockClear()
        bannerSpy.mockClear()
        settingsSpy.mockClear()
        triggerSpy.mockClear()
      }

      // First answer transitions inProgress / hasActiveSession from false -> true
      resetCounts()
      act(() => screen.getByText("Answer").click())
      expect(siteHeaderSpy).toHaveBeenCalledTimes(0)
      expect(bannerSpy).toHaveBeenCalledTimes(1)
      expect(settingsSpy).toHaveBeenCalledTimes(1)
      expect(triggerSpy).toHaveBeenCalledTimes(0)

      // Steady-state turns (answers and skips) should trigger zero chrome re-renders
      resetCounts()
      act(() => screen.getByText("Answer").click())
      act(() => screen.getByText("Skip").click())
      act(() => screen.getByText("Answer").click())
      expect(siteHeaderSpy).toHaveBeenCalledTimes(0)
      expect(bannerSpy).toHaveBeenCalledTimes(0)
      expect(settingsSpy).toHaveBeenCalledTimes(0)
      expect(triggerSpy).toHaveBeenCalledTimes(0)

      // Final answer completes session, flipping inProgress / hasActiveSession back to false
      resetCounts()
      act(() => screen.getByText("Answer").click())
      expect(siteHeaderSpy).toHaveBeenCalledTimes(0)
      expect(bannerSpy).toHaveBeenCalledTimes(1)
      expect(settingsSpy).toHaveBeenCalledTimes(1)
      expect(triggerSpy).toHaveBeenCalledTimes(0)
    } finally {
      siteHeaderSpy.mockRestore()
      bannerSpy.mockRestore()
      settingsSpy.mockRestore()
      triggerSpy.mockRestore()
    }
  })

  it("renders a dynamic subtitleKey on the numbers page and updates it when toggling between arabicToKanji and kanjiToArabic", async () => {
    render(
      <ThemeProvider>
        <I18nProvider initialLang="en">
          <NumbersPage />
        </I18nProvider>
      </ThemeProvider>,
    )

    expect(screen.getByText(en.numbersSubtitle)).toBeTruthy()
    expect(screen.queryByText(en.numbersSubtitleKanjiToArabic)).toBeNull()

    // Switch to kanjiToArabic
    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    expect(await screen.findByRole("heading", { name: en["practice.subject"] })).toBeTruthy()
    const kanjiToArabicBtn = await screen.findByRole("button", { name: en.numbersModeKanjiToArabic })
    act(() => kanjiToArabicBtn.click())
    act(() => screen.getByRole("button", { name: en["settings.saveSettings"] }).click())

    expect(JSON.parse(localStorage.getItem(practiceKey("numbers"))!).mode).toBe("kanjiToArabic")
    expect(screen.getByText(en.numbersSubtitleKanjiToArabic)).toBeTruthy()
    expect(screen.queryByText(en.numbersSubtitle)).toBeNull()

    // Switch back to arabicToKanji
    act(() => screen.getByRole("button", { name: en["practice.settings"] }).click())
    expect(await screen.findByRole("heading", { name: en["practice.subject"] })).toBeTruthy()
    const arabicToKanjiBtn = await screen.findByRole("button", { name: en.numbersModeArabicToKanji })
    act(() => arabicToKanjiBtn.click())
    act(() => screen.getByRole("button", { name: en["settings.saveSettings"] }).click())

    expect(JSON.parse(localStorage.getItem(practiceKey("numbers"))!).mode).toBe("arabicToKanji")
    expect(screen.getByText(en.numbersSubtitle)).toBeTruthy()
    expect(screen.queryByText(en.numbersSubtitleKanjiToArabic)).toBeNull()
  })

  it("preserves reviewSubtitleKey precedence during deck review when subtitleKey is dynamic", () => {
    const sampleKanji: KanjiEntry = {
      char: "日",
      meaning_en: "day",
      meaning_es: "día",
      reading: "ひ",
      jlpt: "N5",
    }
    saveReviewItem("kanji", sampleKanji, "missed")

    render(
      <ThemeProvider>
        <I18nProvider initialLang="en">
          <PracticePageShell<"kanji", KanjiEntry>
            kind="kanji"
            kicker="漢字の練習"
            titleKey="kanjiTitle"
            subtitleKey={settings => settings.difficulty === "hard" ? "datesSubtitle" : "kanjiSubtitle"}
            reviewSubtitleKey="kanjiReviewSubtitle"
            reviewDeck="kanji"
            formatConfiguration={settings => settings.difficulty}
            renderSubjectSettings={() => null}
            renderGameCard={() => <div data-testid="kanji-card" />}
          />
        </I18nProvider>
      </ThemeProvider>,
    )

    expect(screen.getByText(en.kanjiSubtitle)).toBeTruthy()
    expect(screen.queryByText(en.kanjiReviewSubtitle)).toBeNull()

    act(() => screen.getByRole("button", { name: en["reviewDeck.startReview"] }).click())
    expect(screen.getByText(en.kanjiReviewSubtitle)).toBeTruthy()
    expect(screen.queryByText(en.kanjiSubtitle)).toBeNull()

    act(() => screen.getByRole("button", { name: en["reviewDeck.exitReview"] }).click())
    expect(screen.getByText(en.kanjiSubtitle)).toBeTruthy()
    expect(screen.queryByText(en.kanjiReviewSubtitle)).toBeNull()
  })

  it("omits Switch to Infinite and preserves saved session playMode on mistake review completion", () => {
    localStorage.setItem(practiceKey("dates"), JSON.stringify({
      version: 1,
      playMode: "session",
      targetCount: 1,
      mode: "week_days",
    }))
    let nextQuestionId = 0

    render(
      <ThemeProvider>
        <I18nProvider initialLang="en">
          <PracticePageShell<"dates", string>
            kind="dates"
            kicker="日付の練習"
            titleKey="datesTitle"
            subtitleKey="datesSubtitle"
            formatConfiguration={(settings, t) => t(settings.mode === "week_days" ? "weekDays" : "monthsOnly")}
            renderSubjectSettings={() => null}
            renderGameCard={sessionProps => (
              <div>
                <button
                  type="button"
                  onClick={() => {
                    const questionId = ++nextQuestionId
                    sessionProps.onSessionEvent({ type: "answer-submitted", sessionId: sessionProps.sessionId, questionId, correct: false })
                    sessionProps.onQuestionMissed?.(`missed-${questionId}`)
                  }}
                >
                  Miss one
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const questionId = ++nextQuestionId
                    sessionProps.onSessionEvent({ type: "answer-submitted", sessionId: sessionProps.sessionId, questionId, correct: true })
                  }}
                >
                  Answer right
                </button>
                {sessionProps.awaitingSummary && (
                  <button type="button" onClick={sessionProps.onViewSummary}>
                    {en.viewSummary}
                  </button>
                )}
              </div>
            )}
          />
        </I18nProvider>
      </ThemeProvider>,
    )

    // Finish normal finite session with a miss: Switch to Infinite is visible on normal summary
    act(() => screen.getByText("Miss one").click())
    act(() => screen.getByRole("button", { name: en.viewSummary }).click())
    expect(screen.getByRole("button", { name: en.sessionSwitchToInfinite })).toBeTruthy()

    // Start Mistake Review and complete it
    act(() => screen.getByRole("button", { name: en["practice.review"] }).click())
    act(() => screen.getByText("Answer right").click())
    act(() => screen.getByRole("button", { name: en.viewSummary }).click())

    expect(screen.getByRole("heading", { level: 2, name: en.sessionCompleteTitle })).toBeTruthy()
    expect(screen.getByRole("button", { name: en.sessionRestart })).toBeTruthy()
    expect(screen.queryByRole("button", { name: en.sessionSwitchToInfinite })).toBeNull()
    expect(JSON.parse(localStorage.getItem(practiceKey("dates"))!).playMode).toBe("session")
  })
})

describe("PracticePageShell SSR and hydration", () => {
  const buildShellUi = () => (
    <ThemeProvider>
      <I18nProvider initialLang="en">
        <PracticePageShell<"dates", string>
          kind="dates"
          kicker="日付の練習"
          titleKey="datesTitle"
          subtitleKey="datesSubtitle"
          formatConfiguration={(settings, t) => t(settings.mode === "week_days" ? "weekDays" : settings.mode === "months" ? "monthsOnly" : "fullDates")}
          renderSubjectSettings={() => null}
          renderGameCard={(sessionProps, settings) => (
            <div data-testid="hydrated-card" data-mode={settings.mode} data-session-id={sessionProps.sessionId}>
              <button type="button">Active card</button>
            </div>
          )}
        />
      </I18nProvider>
    </ThemeProvider>
  )

  it("renders real h1, chrome, and interactive card on SSR and hydrates with empty localStorage without errors", async () => {
    const shellUi = buildShellUi()
    const ssrHtml = renderToString(shellUi)
    const container = document.createElement("div")
    container.innerHTML = ssrHtml

    expect(container.querySelector("header.site-header")).not.toBeNull()
    const main = container.querySelector('main#main-content[tabindex="-1"]')
    expect(main).not.toBeNull()
    expect(main?.getAttribute("role")).toBeNull()
    expect(main?.getAttribute("aria-busy")).toBeNull()
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(ssrHtml).not.toContain("animate-pulse")
    expect(container.querySelector("h1")?.textContent).toBe(en.datesTitle)
    expect(container.textContent).toContain("日付の練習")
    expect(container.textContent).toContain(en.datesSubtitle)
    expect(container.textContent).toContain(en.weekDays)
    expect(container.querySelector('[data-testid="settings-trigger"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="session-progress"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="hydrated-card"]')?.getAttribute("data-mode")).toBe("week_days")

    document.body.appendChild(container)
    const errors: unknown[] = []
    let root!: Root
    try {
      await act(async () => {
        root = hydrateRoot(container, shellUi, {
          onRecoverableError: (error) => errors.push(error),
        })
      })

      expect(container.querySelector('[data-testid="hydrated-card"]')?.getAttribute("data-mode")).toBe("week_days")
      expect(errors).toEqual([])
    } finally {
      act(() => root?.unmount())
      container.remove()
    }
  })

  it("hydrates PracticePageShell with stored settings without errors and ignores cross-tab storage edits mid-session", async () => {
    localStorage.setItem(practiceKey("dates"), JSON.stringify({
      version: 1,
      playMode: "infinite",
      targetCount: 20,
      mode: "months",
    }))

    const shellUi = buildShellUi()
    const ssrHtml = renderToString(shellUi)
    const container = document.createElement("div")
    container.innerHTML = ssrHtml

    // SSR renders deterministic defaults regardless of localStorage.
    expect(container.querySelector('[data-testid="hydrated-card"]')?.getAttribute("data-mode")).toBe("week_days")

    document.body.appendChild(container)
    const errors: unknown[] = []
    let root!: Root
    try {
      await act(async () => {
        root = hydrateRoot(container, shellUi, {
          onRecoverableError: (error) => errors.push(error),
        })
      })

      await waitFor(() => {
        const card = container.querySelector('[data-testid="hydrated-card"]')
        expect(card).not.toBeNull()
        expect(card?.getAttribute("data-mode")).toBe("months")
      })
      expect(errors).toEqual([])

      // Another tab changing localStorage mid-session must not overwrite the active session.
      act(() => {
        const next = JSON.stringify({ version: 1, playMode: "session", targetCount: 5, mode: "full" })
        localStorage.setItem(practiceKey("dates"), next)
        window.dispatchEvent(new StorageEvent("storage", { key: practiceKey("dates"), newValue: next }))
      })
      expect(container.querySelector('[data-testid="hydrated-card"]')?.getAttribute("data-mode")).toBe("months")
    } finally {
      act(() => root?.unmount())
      container.remove()
    }
  })

  it("hydrates numbers page dynamic subtitleKey from stored kanjiToArabic preference without hydration errors", async () => {
    localStorage.setItem(practiceKey("numbers"), JSON.stringify({
      version: 1,
      playMode: "infinite",
      targetCount: 10,
      difficulty: "easy",
      mode: "kanjiToArabic",
    }))

    const numbersShellUi = (
      <ThemeProvider>
        <I18nProvider initialLang="en">
          <NumbersPage />
        </I18nProvider>
      </ThemeProvider>
    )

    const ssrHtml = renderToString(numbersShellUi)
    const container = document.createElement("div")
    container.innerHTML = ssrHtml

    // SSR renders deterministic default mode subtitle regardless of localStorage.
    expect(container.textContent).toContain(en.numbersSubtitle)
    expect(container.textContent).not.toContain(en.numbersSubtitleKanjiToArabic)

    document.body.appendChild(container)
    const errors: unknown[] = []
    let root!: Root
    try {
      await act(async () => {
        root = hydrateRoot(container, numbersShellUi, {
          onRecoverableError: (error) => errors.push(error),
        })
      })

      await waitFor(() => {
        expect(container.textContent).toContain(en.numbersSubtitleKanjiToArabic)
        expect(container.textContent).not.toContain(en.numbersSubtitle)
      })
      expect(errors).toEqual([])
    } finally {
      act(() => root?.unmount())
      container.remove()
    }
  })
})
