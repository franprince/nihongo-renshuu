import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import { KanjiPracticeClient } from "@/components/kanji/kanji-practice-client"
import { I18nProvider } from "@/lib/i18n"
import * as kanjiLib from "@/lib/japanese/kanji"
import { ThemeProvider } from "@/lib/theme"
import { practiceKey } from "@/lib/practice-preferences"
import { clearReviewDeck, readReviewDeck, saveReviewItem } from "@/lib/review-deck"
import { mockLocalStorageSetItem } from "@/test-utils/mock-storage"
import type { KanjiEntry } from "@/types/japanese"
import { PracticePageShell } from "../practice-page-shell"

const happyDOM = (window as unknown as { happyDOM?: { setURL: (url: string) => void; settings: { disableCSSFileLoading: boolean } } }).happyDOM
const initialURL = window.location.href
const initialCSSLoading = happyDOM?.settings.disableCSSFileLoading

beforeAll(() => {
  if (happyDOM) happyDOM.settings.disableCSSFileLoading = true
  happyDOM?.setURL("http://localhost:3000/kanji")
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  window.history.replaceState(null, "", "/kanji")
})

afterAll(() => {
  happyDOM?.setURL(initialURL)
  if (happyDOM) happyDOM.settings.disableCSSFileLoading = initialCSSLoading ?? false
})

const entry = (char: string): KanjiEntry => ({ char, reading: "ひ", meaning_en: "sun" })

function renderKanjiShell() {
  return render(
    <ThemeProvider>
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <PracticePageShell<"kanji", KanjiEntry>
            kind="kanji"
            kicker="漢字の練習"
            titleKey="kanjiTitle"
            subtitleKey="kanjiSubtitle"
            reviewSubtitleKey="kanjiReviewSubtitle"
            reviewDeck="kanji"
            formatConfiguration={(settings, t, reviewingDeck) => reviewingDeck
              ? `${t("reviewDeck.homeTitle")} · ${t("kanji")}`
              : settings.difficulty}
            renderSubjectSettings={() => null}
            renderGameCard={sessionProps => (
              <div>
                <span data-testid="review-size">{sessionProps.reviewQuestions?.length ?? 0}</span>
                <span data-testid="review-chars">{sessionProps.reviewQuestions?.map(q => q.char).join(",") ?? ""}</span>
                <button
                  type="button"
                  onClick={() => sessionProps.onSessionEvent({ type: "answer-submitted", sessionId: sessionProps.sessionId, questionId: 1, correct: false })}
                >
                  Answer once
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const first = sessionProps.reviewQuestions?.[0]
                    sessionProps.onSessionEvent({ type: "answer-submitted", sessionId: sessionProps.sessionId, questionId: 1, correct: true })
                    if (first) sessionProps.onQuestionCorrect?.(first)
                  }}
                >
                  Master first
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const second = sessionProps.reviewQuestions?.[1]
                    sessionProps.onSessionEvent({ type: "answer-submitted", sessionId: sessionProps.sessionId, questionId: 2, correct: true })
                    if (second) sessionProps.onQuestionCorrect?.(second)
                  }}
                >
                  Master second
                </button>
                <button type="button" onClick={() => sessionProps.onQuestionMissed?.(entry("月"))}>
                  Miss 月
                </button>
                {sessionProps.awaitingSummary && (
                  <button type="button" onClick={sessionProps.onViewSummary}>
                    View Summary
                  </button>
                )}
              </div>
            )}
          />
        </LiveAnnouncerProvider>
      </I18nProvider>
    </ThemeProvider>,
  )
}

describe("PracticePageShell review deck", () => {
  it("starts a ?review=1 deck review and returns to the saved play mode on exit", async () => {
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "infinite", targetCount: 10, difficulty: "easy" }))
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)
    window.history.replaceState(null, "", "/kanji?review=1")

    await act(async () => { renderKanjiShell() })

    expect(screen.getByText("Reviewing deck items")).toBeTruthy()
    expect(screen.getByTestId("review-size").textContent).toBe("2")
    expect(screen.getByText("2 rounds left")).toBeTruthy()
    expect(window.location.search).toBe("")

    fireEvent.click(screen.getByRole("button", { name: "Back to practice" }))

    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(screen.queryByText(/rounds left/)).toBeNull()
  })

  it("asks before a deck review replaces a session in progress", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    await act(async () => { renderKanjiShell() })

    fireEvent.click(screen.getByRole("button", { name: "Answer once" }))
    const start = screen.getByRole("button", { name: "Start review" })
    fireEvent.click(start)

    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(start.textContent).toBe("End session & review")
    fireEvent.click(start)

    expect(screen.getByTestId("review-size").textContent).toBe("1")
  })

  it("restores focus to Start review button when cancelling inline confirmation", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    await act(async () => { renderKanjiShell() })

    fireEvent.click(screen.getByRole("button", { name: "Answer once" }))
    const start = screen.getByRole("button", { name: "Start review" })
    start.focus()
    fireEvent.click(start)

    const cancel = screen.getByRole("button", { name: "Cancel" })
    cancel.focus()
    fireEvent.click(cancel)

    await waitFor(() => {
      expect(document.activeElement === screen.getByRole("button", { name: "Start review" })).toBe(true)
    })
  })

  it("asks before exiting an in-progress review, preserves progress and restores focus on cancel, and exits on confirm", async () => {
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "infinite", targetCount: 10, difficulty: "easy" }))
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)
    window.history.replaceState(null, "", "/kanji?review=1")

    await act(async () => { renderKanjiShell() })

    fireEvent.click(screen.getByRole("button", { name: "Master first" }))
    expect(screen.getByText("1 rounds left")).toBeTruthy()

    const banner = screen.getByTestId("review-deck-banner")
    const exitBtn = within(banner).getByRole("button", { name: "Back to practice" })
    exitBtn.focus()
    fireEvent.click(exitBtn)

    // Still in review, Manage hidden, inline warning + confirm + Cancel shown, live region announced
    expect(screen.getByTestId("review-size").textContent).toBe("2")
    expect(within(banner).queryByRole("button", { name: "Manage" })).toBeNull()
    const warning = within(banner).getByText("This ends your current review.")
    expect(warning.id).toBeTruthy()
    const confirmBtn = within(banner).getByRole("button", { name: "End review" })
    expect(confirmBtn.getAttribute("aria-describedby")).toBe(warning.id)
    const politeTexts = Array.from(document.querySelectorAll('[data-live-announcer] [role="status"]')).map(
      slot => slot.textContent ?? "",
    )
    expect(politeTexts).toContain("This ends your current review.")

    // Cancel preserves review progress, restores Manage, and returns focus to Back to practice
    const cancelBtn = within(banner).getByRole("button", { name: "Cancel" })
    cancelBtn.focus()
    fireEvent.click(cancelBtn)

    expect(screen.getByTestId("review-size").textContent).toBe("2")
    expect(screen.getByText("1 rounds left")).toBeTruthy()
    expect(within(banner).queryByText("This ends your current review.")).toBeNull()
    expect(within(banner).getByRole("button", { name: "Manage" })).toBeTruthy()
    await waitFor(() => {
      expect(document.activeElement === within(banner).getByRole("button", { name: "Back to practice" })).toBe(true)
    })

    // Confirming exits review and returns to saved infinite practice settings
    fireEvent.click(within(banner).getByRole("button", { name: "Back to practice" }))
    fireEvent.click(within(banner).getByRole("button", { name: "End review" }))

    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(screen.queryByText(/rounds left/)).toBeNull()
  })

  it("auto-dismisses exit confirmation when completing the final review item and exits immediately afterward", async () => {
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "infinite", targetCount: 10, difficulty: "easy" }))
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "saved", 2)
    window.history.replaceState(null, "", "/kanji?review=1")

    await act(async () => { renderKanjiShell() })

    fireEvent.click(screen.getByRole("button", { name: "Master first" }))
    const banner = screen.getByTestId("review-deck-banner")
    fireEvent.click(within(banner).getByRole("button", { name: "Back to practice" }))
    expect(within(banner).getByText("This ends your current review.")).toBeTruthy()

    // Complete the final review item while the exit confirmation is open
    fireEvent.click(screen.getByRole("button", { name: "Master second" }))

    expect(within(banner).queryByText("This ends your current review.")).toBeNull()
    expect(within(banner).queryByRole("button", { name: "Cancel" })).toBeNull()
    expect(within(banner).getByRole("button", { name: "Manage" })).toBeTruthy()
    expect(within(banner).getByRole("button", { name: "Start review" })).toBeTruthy()

    // Opening the summary and clicking Back to practice exits immediately in one click
    fireEvent.click(screen.getByRole("button", { name: "View Summary" }))
    fireEvent.click(screen.getByRole("button", { name: "Back to practice" }))
    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(screen.queryByText(/rounds left/)).toBeNull()
  })

  it("persists misses into the kanji deck", async () => {
    await act(async () => { renderKanjiShell() })
    fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
    expect(readReviewDeck("kanji").map(item => [item.key, item.source])).toEqual([["月", "missed"]])
  })

  it("shows singular banner count with source badges in English and Spanish, offers Manage, and labels deck review in SessionProgress", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    await act(async () => { renderKanjiShell() })

    const banner = screen.getByTestId("review-deck-banner")
    expect(within(banner).getByText("1 item ready to review")).toBeTruthy()
    expect(within(banner).getByTestId("review-deck-saved-badge").textContent).toBe("1 saved")
    expect(within(banner).queryByTestId("review-deck-missed-badge")).toBeNull()
    expect(within(banner).getByRole("button", { name: "Manage" })).toBeTruthy()
    expect(within(banner).getByRole("button", { name: "Start review" })).toBeTruthy()

    fireEvent.click(within(banner).getByRole("button", { name: "Start review" }))
    expect(within(banner).queryByTestId("review-deck-saved-badge")).toBeNull()
    const progress = screen.getByTestId("session-progress")
    expect(progress.textContent).toContain("Reviewing deck")
    expect(progress.textContent).not.toContain("Reviewing missed items")

    cleanup()
    await act(async () => {
      render(
        <ThemeProvider>
          <I18nProvider initialLang="es">
            <PracticePageShell<"kanji", KanjiEntry>
              kind="kanji"
              kicker="漢字の練習"
              titleKey="kanjiTitle"
              subtitleKey="kanjiSubtitle"
              reviewDeck="kanji"
              formatConfiguration={settings => settings.difficulty}
              renderSubjectSettings={() => null}
              renderGameCard={() => <div />}
            />
          </I18nProvider>
        </ThemeProvider>,
      )
    })

    const esBanner = screen.getByTestId("review-deck-banner")
    expect(within(esBanner).getByText("1 elemento para repasar")).toBeTruthy()
    expect(within(esBanner).getByTestId("review-deck-saved-badge").textContent).toBe("1 guardado")
    expect(within(esBanner).queryByTestId("review-deck-missed-badge")).toBeNull()
    expect(within(esBanner).getByRole("button", { name: "Gestionar" })).toBeTruthy()
  })

  it("renders only missed badge for missed-only decks and both badges for mixed decks on idle ReviewDeckBanner", async () => {
    saveReviewItem("kanji", entry("月"), "missed", 1)
    await act(async () => { renderKanjiShell() })

    let banner = screen.getByTestId("review-deck-banner")
    expect(within(banner).getByText("1 item ready to review")).toBeTruthy()
    expect(within(banner).getByTestId("review-deck-missed-badge").textContent).toBe("1 missed")
    expect(within(banner).queryByTestId("review-deck-saved-badge")).toBeNull()

    await act(async () => {
      saveReviewItem("kanji", entry("日"), "saved", 2)
    })

    banner = screen.getByTestId("review-deck-banner")
    expect(within(banner).getByText("2 items ready to review")).toBeTruthy()
    expect(within(banner).getByTestId("review-deck-saved-badge").textContent).toBe("1 saved")
    expect(within(banner).getByTestId("review-deck-missed-badge").textContent).toBe("1 missed")
  })

  it("shows a single non-intrusive inline warning when background missed-item saves fail and stays dismissed for subsequent misses", async () => {
    await act(async () => { renderKanjiShell() })

    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })

    try {
      fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
      expect(screen.getAllByTestId("review-deck-storage-error")).toHaveLength(1)
      expect(screen.getByTestId("review-deck-storage-error").textContent).toContain(
        "Could not save your review deck because browser storage is full.",
      )

      // Dismissing suppresses repeat background warnings during the same session and restores focus to #main-content
      const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
      dismissBtn.focus()
      fireEvent.click(dismissBtn)
      expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()
      const main = document.getElementById("main-content")
      await waitFor(() => {
        expect(document.activeElement === main).toBe(true)
      })

      fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
      expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()
    } finally {
      setMock.restore()
    }
  })

  it("resurfaces the background storage warning after restarting a completed session", async () => {
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "session", targetCount: 1, difficulty: "easy" }))
    await act(async () => { renderKanjiShell() })

    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })

    try {
      fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
      expect(screen.getByTestId("review-deck-storage-error")).toBeTruthy()

      fireEvent.click(screen.getByRole("button", { name: "Dismiss storage warning" }))
      expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()

      // Complete the 1-question session, open SessionSummaryCard, and restart
      fireEvent.click(screen.getByRole("button", { name: "Answer once" }))
      fireEvent.click(screen.getByRole("button", { name: "View Summary" }))
      fireEvent.click(screen.getByRole("button", { name: "Restart session" }))

      // A miss in the restarted session should resurface the warning
      fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
      expect(screen.getByTestId("review-deck-storage-error")).toBeTruthy()
    } finally {
      setMock.restore()
    }
  })

  it("announces background missed-item storage errors politely once and suppresses repeats until restart", async () => {
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "session", targetCount: 1, difficulty: "easy" }))
    let rendered!: ReturnType<typeof renderKanjiShell>
    await act(async () => { rendered = renderKanjiShell() })
    const politeTexts = () =>
      Array.from(rendered.container.querySelectorAll('[data-live-announcer] [role="status"]')).map(
        slot => slot.textContent ?? "",
      )
    const assertiveTexts = () =>
      Array.from(rendered.container.querySelectorAll('[data-live-announcer] [role="alert"]')).map(
        slot => slot.textContent ?? "",
      )

    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })

    const expectedAnnouncement =
      "Could not save your review deck because browser storage is full. Remove items from your review deck that you no longer need, then try again. Clearing site data would delete the entire deck."

    try {
      fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
      expect(politeTexts()).toEqual([expectedAnnouncement, ""])
      expect(assertiveTexts()).toEqual(["", ""])

      // A second miss while the same warning is visible does not repeat the announcement
      fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
      expect(politeTexts()).toEqual([expectedAnnouncement, ""])

      // Dismissing suppresses further announcements for the session
      fireEvent.click(screen.getByRole("button", { name: "Dismiss storage warning" }))
      fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
      expect(politeTexts()).toEqual([expectedAnnouncement, ""])

      // Restarting the session allows the warning to announce again
      fireEvent.click(screen.getByRole("button", { name: "Answer once" }))
      fireEvent.click(screen.getByRole("button", { name: "View Summary" }))
      fireEvent.click(screen.getByRole("button", { name: "Restart session" }))
      fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
      expect(politeTexts()).toContain(expectedAnnouncement)
    } finally {
      setMock.restore()
    }
  })

  it("filters ?review=1&source=saved and ?review=1&source=missed and strips both params", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)
    window.history.replaceState(null, "", "/kanji?review=1&source=missed")

    await act(async () => { renderKanjiShell() })

    expect(screen.getByTestId("review-size").textContent).toBe("1")
    expect(screen.getByTestId("review-chars").textContent).toBe("水")
    expect(window.location.search).toBe("")
  })

  it("falls back to all deck items for invalid source query values", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)
    window.history.replaceState(null, "", "/kanji?review=1&source=invalid")

    await act(async () => { renderKanjiShell() })

    expect(screen.getByTestId("review-size").textContent).toBe("2")
    expect(window.location.search).toBe("")
  })

  it("skips auto-starting review and strips query params when a valid source filter matches zero items", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    window.history.replaceState(null, "", "/kanji?review=1&source=missed")

    await act(async () => { renderKanjiShell() })

    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(screen.queryByText("Reviewing deck items")).toBeNull()
    expect(window.location.search).toBe("")
  })

  it("starts a filtered review inline from ReviewDeckManagerDialog without reloading", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)

    await act(async () => { renderKanjiShell() })

    fireEvent.click(screen.getByRole("button", { name: "Manage" }))
    const dialog = await screen.findByRole("dialog")

    fireEvent.click(within(dialog).getByRole("button", { name: "Saved (1)" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Review saved (1)" }))

    expect(screen.getByTestId("review-size").textContent).toBe("1")
    expect(screen.getByTestId("review-chars").textContent).toBe("日")
    const banner = screen.getByTestId("review-deck-banner")
    expect(within(banner).getByText("Reviewing saved items")).toBeTruthy()
    expect(within(banner).getByRole("button", { name: "Manage" })).toBeTruthy()
    expect(within(banner).getByRole("button", { name: "Back to practice" })).toBeTruthy()
    expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing saved")

    // Clicking Manage during a Saved review pre-selects Saved and keeps the active review intact on close
    fireEvent.click(within(banner).getByRole("button", { name: "Manage" }))
    const activeDialog = await screen.findByRole("dialog")
    expect(within(activeDialog).getByRole("button", { name: "Saved (1)" }).getAttribute("aria-pressed")).toBe("true")
    expect(within(activeDialog).getByRole("button", { name: "All (2)" }).getAttribute("aria-pressed")).toBe("false")

    fireEvent.click(within(activeDialog).getByRole("button", { name: "Close review deck" }))
    expect(screen.getByTestId("review-size").textContent).toBe("1")
    expect(screen.getByTestId("review-chars").textContent).toBe("日")
    expect(within(screen.getByTestId("review-deck-banner")).getByText("Reviewing saved items")).toBeTruthy()

    // Exiting review clears the stored filter
    fireEvent.click(within(screen.getByTestId("review-deck-banner")).getByRole("button", { name: "Back to practice" }))
    expect(screen.getByTestId("review-size").textContent).toBe("0")
    fireEvent.click(screen.getByRole("button", { name: "Manage" }))
    const afterExitDialog = await screen.findByRole("dialog")
    expect(within(afterExitDialog).getByRole("button", { name: "All (2)" }).getAttribute("aria-pressed")).toBe("true")
  })

  it("renders localized active review banner and progress badge copy in en, es, and ja", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)

    const cases = [
      { lang: "en" as const, source: "saved" as const, banner: "Reviewing saved items", badge: "Reviewing saved", manage: "Manage" },
      { lang: "en" as const, source: "missed" as const, banner: "Reviewing missed items", badge: "Reviewing missed", manage: "Manage" },
      { lang: "es" as const, source: "saved" as const, banner: "Repasando elementos guardados", badge: "Repasando guardados", manage: "Gestionar" },
      { lang: "es" as const, source: "missed" as const, banner: "Repasando elementos fallados", badge: "Repasando fallados", manage: "Gestionar" },
      { lang: "ja" as const, source: "saved" as const, banner: "保存した項目を復習中", badge: "保存項目を復習中", manage: "管理" },
      { lang: "ja" as const, source: "missed" as const, banner: "間違えた項目を復習中", badge: "間違いを復習中", manage: "管理" },
    ]

    for (const testCase of cases) {
      window.history.replaceState(null, "", `/kanji?review=1&source=${testCase.source}`)
      await act(async () => {
        render(
          <ThemeProvider>
            <I18nProvider initialLang={testCase.lang}>
              <PracticePageShell<"kanji", KanjiEntry>
                kind="kanji"
                kicker="漢字の練習"
                titleKey="kanjiTitle"
                subtitleKey="kanjiSubtitle"
                reviewDeck="kanji"
                formatConfiguration={settings => settings.difficulty}
                renderSubjectSettings={() => null}
                renderGameCard={() => <div />}
              />
            </I18nProvider>
          </ThemeProvider>,
        )
      })

      const banner = screen.getByTestId("review-deck-banner")
      expect(within(banner).getByText(testCase.banner)).toBeTruthy()
      expect(within(banner).getByRole("button", { name: testCase.manage })).toBeTruthy()
      expect(screen.getByTestId("session-progress").textContent).toContain(testCase.badge)
      expect(window.location.search).toBe("")
      cleanup()
    }
  })

  it("requires inline confirmation in ReviewDeckManagerDialog when launching review during an active session", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)

    await act(async () => { renderKanjiShell() })

    fireEvent.click(screen.getByRole("button", { name: "Answer once" }))
    fireEvent.click(screen.getByRole("button", { name: "Manage" }))
    const dialog = await screen.findByRole("dialog")

    fireEvent.click(within(dialog).getByRole("button", { name: "Review now (2)" }))
    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(within(dialog).getByText("This ends your current session.")).toBeTruthy()

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))
    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(within(dialog).getByRole("button", { name: "Review now (2)" })).toBeTruthy()

    fireEvent.click(within(dialog).getByRole("button", { name: "Review now (2)" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "End session & review" }))
    expect(screen.getByTestId("review-size").textContent).toBe("2")
  })

  it("reconciles active deck review when removing an item or clearing the deck mid-review", async () => {
    saveReviewItem("kanji", entry("日"), "saved", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)

    await act(async () => { renderKanjiShell() })

    fireEvent.click(screen.getByRole("button", { name: "Start review" }))
    expect(screen.getByTestId("review-size").textContent).toBe("2")
    expect(screen.getByTestId("review-chars").textContent).toBe("水,日")

    // Remove 水 mid-review -> review restarts immediately with only 日
    fireEvent.click(screen.getByRole("button", { name: "Manage" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove 水 from review deck" }))

    await waitFor(() => {
      expect(screen.getByTestId("review-size").textContent).toBe("1")
      expect(screen.getByTestId("review-chars").textContent).toBe("日")
    })

    // Clear the remaining deck mid-review -> exits review cleanly and hides banner
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear deck" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, clear deck" }))

    await waitFor(() => {
      expect(screen.getByTestId("review-size").textContent).toBe("0")
      expect(screen.queryByTestId("review-deck-banner")).toBeNull()
    })
  })

  it("does not reset an active deck review when mastering missed items and preserves SessionSummaryCard on completion", async () => {
    saveReviewItem("kanji", entry("日"), "missed", 1)
    saveReviewItem("kanji", entry("水"), "missed", 2)

    await act(async () => { renderKanjiShell() })

    fireEvent.click(screen.getByRole("button", { name: "Start review" }))
    expect(screen.getByTestId("review-size").textContent).toBe("2")
    expect(screen.getByText("2 rounds left")).toBeTruthy()

    // Mastering first missed item removes it from storage without resetting the active review
    fireEvent.click(screen.getByRole("button", { name: "Master first" }))
    expect(readReviewDeck("kanji")).toHaveLength(1)
    expect(screen.getByTestId("review-size").textContent).toBe("2")
    expect(screen.getByText("1 rounds left")).toBeTruthy()

    // Mastering final missed item empties storage, holds final feedback, then shows SessionSummaryCard without stale reviewing indicators
    fireEvent.click(screen.getByRole("button", { name: "Master second" }))
    expect(readReviewDeck("kanji")).toHaveLength(0)
    expect(screen.queryByText("Session complete")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "View Summary" }))
    expect(screen.getByRole("heading", { level: 2, name: "Session complete" })).toBeTruthy()
    expect(screen.queryByTestId("review-deck-banner")).toBeNull()
    expect(screen.getByTestId("session-progress").textContent).not.toContain("Reviewing")
    expect(screen.getByRole("button", { name: "Back to practice" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Restart session" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Switch to Infinite" })).toBeNull()
    expect(screen.getByText("Match the kanji with its reading")).toBeTruthy()
    expect(screen.queryByText("Review Deck · Kanji")).toBeNull()
  })

  it("cleans up banner, progress badge, and summary actions when completing a review deck in saved infinite mode", async () => {
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "infinite", targetCount: 10, difficulty: "easy" }))
    saveReviewItem("kanji", entry("日"), "saved", 1)
    window.history.replaceState(null, "", "/kanji?review=1")

    await act(async () => { renderKanjiShell() })

    expect(within(screen.getByTestId("review-deck-banner")).getByText("Reviewing deck items")).toBeTruthy()
    expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing deck")
    expect(screen.getByText("Review Deck · Kanji")).toBeTruthy()
    expect(screen.getByText("Review Deck: Choose the matching reading (1, 2, or 3) for your review deck kanji, and press Enter to continue.")).toBeTruthy()

    // Complete the 1-item saved review deck and open summary
    fireEvent.click(screen.getByRole("button", { name: "Master first" }))
    fireEvent.click(screen.getByRole("button", { name: "View Summary" }))

    const heading = screen.getByRole("heading", { level: 2, name: "Session complete" })
    expect(document.activeElement).toBe(heading)

    // Header reverts to normal practice text matching idle banner and progress bar
    expect(screen.getByText("easy")).toBeTruthy()
    expect(screen.getByText("Match the kanji with its reading")).toBeTruthy()
    expect(screen.queryByText("Review Deck · Kanji")).toBeNull()
    expect(screen.queryByText("Review Deck: Choose the matching reading (1, 2, or 3) for your review deck kanji, and press Enter to continue.")).toBeNull()

    // Top banner hides active reviewing status text and its Back to practice button while saved item remains
    const banner = screen.getByTestId("review-deck-banner")
    expect(within(banner).queryByText("Reviewing deck items")).toBeNull()
    expect(within(banner).queryByRole("button", { name: "Back to practice" })).toBeNull()
    expect(within(banner).getByText("1 item ready to review")).toBeTruthy()
    expect(within(banner).getByTestId("review-deck-saved-badge").textContent).toBe("1 saved")

    // Progress bar hides active reviewing badge
    expect(screen.getByTestId("session-progress").textContent).not.toContain("Reviewing")

    // Summary shows only Back to practice (no Restart session, no duplicate Switch to Infinite)
    const exitButtons = screen.getAllByRole("button", { name: "Back to practice" })
    expect(exitButtons).toHaveLength(1)
    expect(screen.queryByRole("button", { name: "Restart session" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Switch to Infinite" })).toBeNull()

    // Clicking Back to practice returns directly to infinite practice
    fireEvent.click(exitButtons[0]!)
    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(screen.getByTestId("session-progress").textContent).toContain("Infinite")
  })

  it("keeps Practice missed items, hides Switch to Infinite, and preserves session mode across review deck and mistake review completion", async () => {
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "session", targetCount: 10, difficulty: "easy" }))
    saveReviewItem("kanji", entry("日"), "saved", 1)
    window.history.replaceState(null, "", "/kanji?review=1")

    await act(async () => { renderKanjiShell() })

    // Miss the single review deck item and open summary
    fireEvent.click(screen.getByRole("button", { name: "Miss 月" }))
    fireEvent.click(screen.getByRole("button", { name: "Answer once" }))
    fireEvent.click(screen.getByRole("button", { name: "View Summary" }))

    expect(screen.getByRole("heading", { level: 2, name: "Session complete" })).toBeTruthy()
    expect(screen.getByTestId("session-progress").textContent).not.toContain("Reviewing")
    expect(within(screen.getByTestId("review-deck-banner")).queryByText("Reviewing deck items")).toBeNull()
    expect(within(screen.getByTestId("review-deck-banner")).queryByRole("button", { name: "Back to practice" })).toBeNull()
    expect(screen.getByText("easy")).toBeTruthy()
    expect(screen.getByText("Match the kanji with its reading")).toBeTruthy()
    expect(screen.queryByText("Review Deck · Kanji")).toBeNull()

    // Summary offers Practice missed items and Back to practice, omitting Switch to Infinite
    expect(screen.getByRole("button", { name: "Practice missed items" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Back to practice" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Switch to Infinite" })).toBeNull()
    expect(JSON.parse(localStorage.getItem(practiceKey("kanji"))!).playMode).toBe("session")

    // Clicking Practice missed items starts a mistake review for only the missed question
    fireEvent.click(screen.getByRole("button", { name: "Practice missed items" }))
    expect(screen.getByTestId("review-chars").textContent).toBe("月")
    expect(within(screen.getByTestId("review-deck-banner")).queryByText("Reviewing deck items")).toBeNull()
    expect(within(screen.getByTestId("review-deck-banner")).queryByRole("button", { name: "Back to practice" })).toBeNull()
    expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing missed items")

    // Completing the mistake review also omits Switch to Infinite and preserves session mode
    fireEvent.click(screen.getByRole("button", { name: "Master first" }))
    fireEvent.click(screen.getByRole("button", { name: "View Summary" }))
    expect(screen.getByRole("heading", { level: 2, name: "Session complete" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Restart session" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Switch to Infinite" })).toBeNull()
    expect(JSON.parse(localStorage.getItem(practiceKey("kanji"))!).playMode).toBe("session")

    // Restarting returns to normal session practice without switching to infinite
    fireEvent.click(screen.getByRole("button", { name: "Restart session" }))
    expect(screen.getByTestId("review-size").textContent).toBe("0")
    expect(screen.getByTestId("session-progress").textContent).not.toContain("Infinite")
    expect(JSON.parse(localStorage.getItem(practiceKey("kanji"))!).playMode).toBe("session")
  })

  it("renders localized review deck completion labels in en, es, and ja and preserves heading focus", async () => {
    const cases = [
      { lang: "en" as const, title: "Session complete", exit: "Back to practice", switchInfinite: "Switch to Infinite" },
      { lang: "es" as const, title: "Sesión completa", exit: "Volver a la práctica", switchInfinite: "Cambiar a Infinito" },
      { lang: "ja" as const, title: "セッション完了", exit: "通常練習に戻る", switchInfinite: "無制限に切り替え" },
    ]

    for (const testCase of cases) {
      cleanup()
      localStorage.clear()
      localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "session", targetCount: 10, difficulty: "easy" }))
      saveReviewItem("kanji", entry("日"), "missed", 1)
      window.history.replaceState(null, "", "/kanji?review=1")

      await act(async () => {
        render(
          <ThemeProvider>
            <I18nProvider initialLang={testCase.lang}>
              <LiveAnnouncerProvider>
                <PracticePageShell<"kanji", KanjiEntry>
                  kind="kanji"
                  kicker="漢字の練習"
                  titleKey="kanjiTitle"
                  subtitleKey="kanjiSubtitle"
                  reviewDeck="kanji"
                  formatConfiguration={settings => settings.difficulty}
                  renderSubjectSettings={() => null}
                  renderGameCard={sessionProps => (
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          const first = sessionProps.reviewQuestions?.[0]
                          sessionProps.onSessionEvent({ type: "answer-submitted", sessionId: sessionProps.sessionId, questionId: 1, correct: true })
                          if (first) sessionProps.onQuestionCorrect?.(first)
                        }}
                      >
                        Finish
                      </button>
                      {sessionProps.awaitingSummary && (
                        <button type="button" onClick={sessionProps.onViewSummary}>
                          View Summary
                        </button>
                      )}
                    </div>
                  )}
                />
              </LiveAnnouncerProvider>
            </I18nProvider>
          </ThemeProvider>,
        )
      })

      fireEvent.click(screen.getByRole("button", { name: "Finish" }))
      fireEvent.click(screen.getByRole("button", { name: "View Summary" }))
      const heading = screen.getByRole("heading", { level: 2, name: testCase.title })
      expect(document.activeElement).toBe(heading)
      expect(screen.getByRole("button", { name: testCase.exit })).toBeTruthy()
      expect(screen.queryByRole("button", { name: testCase.switchInfinite })).toBeNull()
      expect(screen.queryByTestId("review-deck-banner")).toBeNull()
    }
  })

  it("updates KanjiPracticeClient header configuration and subtitle during review and restores them on exit", async () => {
    const mockKanji: KanjiEntry[] = [
      { char: "日", reading: "ひ", meaning_en: "sun", jlpt: "jlpt-n5" },
      { char: "月", reading: "つき", meaning_en: "moon", jlpt: "jlpt-n5" },
      { char: "水", reading: "みず", meaning_en: "water", jlpt: "jlpt-n5" },
    ]
    const loadSpy = spyOn(kanjiLib, "loadKanjiByLevels").mockResolvedValue(mockKanji)
    saveReviewItem("kanji", mockKanji[0]!, "saved", 1)

    try {
      await act(async () => {
        render(
          <ThemeProvider>
            <I18nProvider initialLang="en">
              <LiveAnnouncerProvider>
                <KanjiPracticeClient />
              </LiveAnnouncerProvider>
            </I18nProvider>
          </ThemeProvider>,
        )
      })

      expect(screen.getByText("Easy · N5")).toBeTruthy()
      expect(screen.getByText("Match the kanji with its reading")).toBeTruthy()
      expect(screen.queryByText("Review Deck · Kanji")).toBeNull()

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Start review" }))
      })

      expect(screen.getByText("Review Deck · Kanji")).toBeTruthy()
      expect(
        screen.getByText(
          "Review Deck: Choose the matching reading (1, 2, or 3) for your review deck kanji, and press Enter to continue.",
        ),
      ).toBeTruthy()
      expect(screen.queryByText("Easy · N5")).toBeNull()
      expect(screen.queryByText("Match the kanji with its reading")).toBeNull()

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Back to practice" }))
      })

      expect(screen.getByText("Easy · N5")).toBeTruthy()
      expect(screen.getByText("Match the kanji with its reading")).toBeTruthy()
      expect(screen.queryByText("Review Deck · Kanji")).toBeNull()

      // Verify localized review header labels in es and ja
      const localizedCases = [
        {
          lang: "es" as const,
          config: "Mazo de repaso · Kanji",
          subtitle:
            "Mazo de repaso: Elige la lectura correcta (1, 2 o 3) para los kanji de tu mazo y presiona Enter para continuar.",
        },
        {
          lang: "ja" as const,
          config: "復習デッキ · 漢字",
          subtitle: "復習デッキ: デッキの漢字の読み方を1・2・3キーで選び、Enterキーで次へ進みます。",
        },
      ]

      for (const testCase of localizedCases) {
        cleanup()
        window.history.replaceState(null, "", "/kanji?review=1")
        await act(async () => {
          render(
            <ThemeProvider>
              <I18nProvider initialLang={testCase.lang}>
                <LiveAnnouncerProvider>
                  <KanjiPracticeClient />
                </LiveAnnouncerProvider>
              </I18nProvider>
            </ThemeProvider>,
          )
        })

        expect(screen.getByText(testCase.config)).toBeTruthy()
        expect(screen.getByText(testCase.subtitle)).toBeTruthy()
      }
    } finally {
      loadSpy.mockRestore()
    }
  })

  it("keeps Kanji mode header, subtitle, and hides ReviewDeckBanner during in-session mistake review with an empty deck", async () => {
    const mockKanji: KanjiEntry[] = [
      { char: "日", reading: "ひ", meaning_en: "sun", jlpt: "jlpt-n5" },
      { char: "月", reading: "つき", meaning_en: "moon", jlpt: "jlpt-n5" },
      { char: "水", reading: "みず", meaning_en: "water", jlpt: "jlpt-n5" },
    ]
    localStorage.setItem(practiceKey("kanji"), JSON.stringify({ version: 1, playMode: "session", targetCount: 1, difficulty: "easy" }))
    const loadSpy = spyOn(kanjiLib, "loadKanjiByLevels").mockResolvedValue(mockKanji)

    try {
      await act(async () => {
        render(
          <ThemeProvider>
            <I18nProvider initialLang="en">
              <LiveAnnouncerProvider>
                <KanjiPracticeClient />
              </LiveAnnouncerProvider>
            </I18nProvider>
          </ThemeProvider>,
        )
      })

      // Skip the kanji so it is missed in the 1-question session
      const skipButton = await screen.findByRole("button", { name: "Skip" })
      await act(async () => {
        fireEvent.click(skipButton)
      })

      // Clear persisted deck before opening summary and starting mistake review so deck is empty
      await act(async () => {
        clearReviewDeck("kanji")
      })

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "View Summary" }))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Practice missed items" }))
      })

      expect(screen.queryByTestId("review-deck-banner")).toBeNull()
      expect(screen.queryByText("Reviewing deck items")).toBeNull()
      expect(screen.queryByText("Review Deck · Kanji")).toBeNull()
      expect(screen.getByText("Easy · N5")).toBeTruthy()
      expect(screen.getByText("Match the kanji with its reading")).toBeTruthy()
      expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing missed items")
      expect(screen.getByTestId("session-progress").textContent).not.toContain("Reviewing deck")
    } finally {
      loadSpy.mockRestore()
    }
  })

  it("preserves feedback and session progress when clicking inline Remove from review on a missed non-final card", async () => {
    const mockKanji: KanjiEntry[] = [
      { char: "日", reading: "ひ", meaning_en: "sun", jlpt: "jlpt-n5" },
      { char: "月", reading: "つき", meaning_en: "moon", jlpt: "jlpt-n5" },
      { char: "水", reading: "みず", meaning_en: "water", jlpt: "jlpt-n5" },
    ]
    const loadSpy = spyOn(kanjiLib, "loadKanjiByLevels").mockResolvedValue(mockKanji)
    saveReviewItem("kanji", mockKanji[0]!, "saved", 1)
    saveReviewItem("kanji", mockKanji[1]!, "saved", 2)

    try {
      await act(async () => {
        render(
          <ThemeProvider>
            <I18nProvider initialLang="en">
              <LiveAnnouncerProvider>
                <KanjiPracticeClient />
              </LiveAnnouncerProvider>
            </I18nProvider>
          </ThemeProvider>,
        )
      })

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Start review" }))
      })
      expect(screen.getByText("2 rounds left")).toBeTruthy()

      // Miss the first non-final card by choosing the wrong reading so inline feedback and Remove from review appear
      const wrongOption = await screen.findByRole("button", { name: "みず mizu water" })
      await act(async () => {
        fireEvent.click(wrongOption)
      })
      expect(screen.getByText("1 rounds left")).toBeTruthy()
      const removeButton = screen.getByRole("button", { name: "Remove from review" })
      expect(screen.getByRole("button", { name: "Next Kanji" })).toBeTruthy()

      // Clicking inline Remove from review removes the missed card from storage without resetting feedback or progress
      await act(async () => {
        fireEvent.click(removeButton)
      })
      expect(readReviewDeck("kanji")).toHaveLength(1)
      expect(screen.getByRole("button", { name: "Save to review" })).toBeTruthy()
      expect(screen.getByRole("button", { name: "Next Kanji" })).toBeTruthy()
      expect(screen.getByText("1 rounds left")).toBeTruthy()

      // Repeated inline toggle on the same missed card also preserves feedback and progress
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save to review" }))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Remove from review" }))
      })
      expect(readReviewDeck("kanji")).toHaveLength(1)
      expect(screen.getByRole("button", { name: "Next Kanji" })).toBeTruthy()
      expect(screen.getByText("1 rounds left")).toBeTruthy()

      // Advance to the second card and complete the review session
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Next Kanji" }))
      })
      const secondWrongOption = await screen.findByRole("button", { name: "みず mizu water" })
      await act(async () => {
        fireEvent.click(secondWrongOption)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "View Summary" }))
      })
      expect(screen.getByRole("heading", { level: 2, name: "Session complete" })).toBeTruthy()
    } finally {
      loadSpy.mockRestore()
    }
  })
})
