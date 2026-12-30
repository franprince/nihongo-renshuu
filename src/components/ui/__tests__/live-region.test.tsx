import { describe, expect, it, mock } from "bun:test"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { I18nProvider } from "@/lib/i18n"
import {
  LiveAnnouncerProvider,
  LiveRegion,
  useAnnounce,
  useAnnounceStatus,
  type LiveAnnouncement,
  type StatusAnnouncement,
} from "@/components/ui/live-region"
import { ResultDisplay } from "@/components/game/primitives/result-display"
import { SessionSummaryCard } from "@/components/game/session-summary-card"
import { NumberGameCard } from "@/components/numbers/number-game-card"
import { CopyButton } from "@/features/reader/components/ui"
import { SpotifySource, type SpotifyState } from "@/features/reader/reader-app"

function AnnounceTrigger({ message, politeness }: { message: LiveAnnouncement; politeness?: "polite" | "assertive" }) {
  const announce = useAnnounce()
  return (
    <button type="button" onClick={() => announce(message, politeness)}>
      Announce
    </button>
  )
}

function politeSlots(container: HTMLElement) {
  return Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]'))
}

function assertiveSlots(container: HTMLElement) {
  return Array.from(container.querySelectorAll('[data-live-announcer] [role="alert"]'))
}

describe("LiveAnnouncerProvider and LiveRegion", () => {
  it("pre-mounts visually hidden polite and assertive live regions", () => {
    const { container } = render(
      <LiveAnnouncerProvider>
        <div>App</div>
      </LiveAnnouncerProvider>,
    )

    const announcer = container.querySelector("[data-live-announcer]")
    expect(announcer).not.toBeNull()
    expect(announcer?.className).toContain("sr-only")

    const polite = politeSlots(container)
    const assertive = assertiveSlots(container)
    expect(polite.length).toBe(2)
    expect(assertive.length).toBe(2)

    for (const slot of polite) {
      expect(slot.getAttribute("aria-live")).toBe("polite")
      expect(slot.getAttribute("aria-atomic")).toBe("true")
    }
    for (const slot of assertive) {
      expect(slot.getAttribute("aria-live")).toBe("assertive")
      expect(slot.getAttribute("aria-atomic")).toBe("true")
    }
  })

  it("alternates slots for repeated identical polite announcements", () => {
    const { container } = render(
      <LiveAnnouncerProvider>
        <AnnounceTrigger message="Copied" />
      </LiveAnnouncerProvider>,
    )

    const button = screen.getByRole("button", { name: "Announce" })
    fireEvent.click(button)
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Copied", ""])

    fireEvent.click(button)
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["", "Copied"])

    fireEvent.click(button)
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Copied", ""])
  })

  it("routes assertive announcements to the alert channel and preserves distinct polite slots", () => {
    function MultiTrigger() {
      const announce = useAnnounce()
      return (
        <>
          <button type="button" onClick={() => announce("First status")}>First</button>
          <button type="button" onClick={() => announce("Second status")}>Second</button>
          <button type="button" onClick={() => announce("Error occurred", "assertive")}>Alert</button>
        </>
      )
    }

    const { container } = render(
      <LiveAnnouncerProvider>
        <MultiTrigger />
      </LiveAnnouncerProvider>,
    )

    fireEvent.click(screen.getByRole("button", { name: "First" }))
    fireEvent.click(screen.getByRole("button", { name: "Second" }))
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["First status", "Second status"])

    // Reusing a slot with identical text must still change the live DOM.
    const firstChild = politeSlots(container)[0]!.firstChild
    fireEvent.click(screen.getByRole("button", { name: "First" }))
    expect(politeSlots(container)[0]!.firstChild).not.toBe(firstChild)
    expect(politeSlots(container)[0]!.textContent).toBe("First status")

    fireEvent.click(screen.getByRole("button", { name: "Alert" }))
    expect(assertiveSlots(container).map(slot => slot.textContent)).toEqual(["Error occurred", ""])
  })

  it("renders tagged segments with LangText and retains repeat and A -> B -> A deduplication", () => {
    function SegmentTrigger() {
      const announce = useAnnounce()
      return (
        <>
          <button
            type="button"
            onClick={() =>
              announce([
                "Incorrecto Respuesta correcta: ",
                { text: "storm", lang: "en" },
                " (",
                { text: "あらし", lang: "ja" },
                ")",
              ])
            }
          >
            First
          </button>
          <button
            type="button"
            onClick={() =>
              announce([
                "Correcto Respuesta correcta: ",
                { text: "agua" },
                " (",
                { text: "みず", lang: "ja" },
                ")",
              ])
            }
          >
            Second
          </button>
        </>
      )
    }

    const { container } = render(
      <LiveAnnouncerProvider>
        <SegmentTrigger />
      </LiveAnnouncerProvider>,
    )

    const firstButton = screen.getByRole("button", { name: "First" })
    const secondButton = screen.getByRole("button", { name: "Second" })

    fireEvent.click(firstButton)
    const firstSlot = politeSlots(container)[0]!
    expect(firstSlot.textContent).toBe("Incorrecto Respuesta correcta: storm (あらし)")
    expect(firstSlot.querySelector('span[lang="en"]')).toHaveTextContent("storm")
    expect(firstSlot.querySelector('span[lang="ja"]')).toHaveTextContent("あらし")

    // Repeating identical segmented announcement clears previous slot and uses alternate slot.
    fireEvent.click(firstButton)
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual([
      "",
      "Incorrecto Respuesta correcta: storm (あらし)",
    ])
    expect(politeSlots(container)[1]!.querySelector('span[lang="ja"]')).toHaveTextContent("あらし")

    // Distinct announcement B fills slot 0, then A -> B -> A mutates slot 1 with a fresh child.
    fireEvent.click(secondButton)
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual([
      "Correcto Respuesta correcta: agua (みず)",
      "Incorrecto Respuesta correcta: storm (あらし)",
    ])
    expect(politeSlots(container)[0]!.querySelector('span[lang="ja"]')).toHaveTextContent("みず")
    expect(politeSlots(container)[0]!.querySelector('span[lang="en"]')).toBeNull()

    const previousSlot1Child = politeSlots(container)[1]!.firstChild
    fireEvent.click(firstButton)
    expect(politeSlots(container)[1]!.firstChild).not.toBe(previousSlot1Child)
    expect(politeSlots(container)[1]!.textContent).toBe("Incorrecto Respuesta correcta: storm (あらし)")
    expect(politeSlots(container)[1]!.querySelector('span[lang="en"]')).toHaveTextContent("storm")
    expect(politeSlots(container)[1]!.querySelector('span[lang="ja"]')).toHaveTextContent("あらし")
  })

  it("renders persistent LiveRegion with polite status and assertive alert semantics", () => {
    const { rerender } = render(
      <>
        <LiveRegion data-testid="polite-region" />
        <LiveRegion role="alert" as="p" data-testid="alert-region" />
      </>,
    )

    const polite = screen.getByTestId("polite-region")
    const alert = screen.getByTestId("alert-region")
    expect(polite).toHaveAttribute("role", "status")
    expect(polite).toHaveAttribute("aria-live", "polite")
    expect(polite).toHaveAttribute("aria-atomic", "true")
    expect(alert.tagName).toBe("P")
    expect(alert).toHaveAttribute("role", "alert")
    expect(alert).toHaveAttribute("aria-live", "assertive")
    expect(alert).toHaveAttribute("aria-atomic", "true")

    rerender(
      <>
        <LiveRegion data-testid="polite-region">Saved</LiveRegion>
        <LiveRegion role="alert" as="p" data-testid="alert-region">Invalid</LiveRegion>
      </>,
    )

    expect(screen.getByTestId("polite-region")).toBe(polite)
    expect(screen.getByTestId("polite-region")).toHaveTextContent("Saved")
    expect(screen.getByTestId("alert-region")).toBe(alert)
    expect(screen.getByTestId("alert-region")).toHaveTextContent("Invalid")
  })
})

describe("useAnnounceStatus", () => {
  function StatusAnnouncerHarness({ announcement }: { announcement: StatusAnnouncement | null }) {
    useAnnounceStatus(announcement)
    return null
  }

  it("announces initial status politely by default and deduplicates re-renders with the same key", () => {
    const { container, rerender } = render(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={{ key: "loading", message: "Loading..." }} />
      </LiveAnnouncerProvider>,
    )

    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Loading...", ""])
    expect(assertiveSlots(container).map(slot => slot.textContent)).toEqual(["", ""])

    const firstChild = politeSlots(container)[0]!.firstChild

    // Re-rendering with a new object but identical key must not re-announce.
    rerender(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={{ key: "loading", message: "Still loading..." }} />
      </LiveAnnouncerProvider>,
    )

    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Loading...", ""])
    expect(politeSlots(container)[0]!.firstChild).toBe(firstChild)
  })

  it("resets deduplication when announcement becomes null so recurring states announce again", () => {
    const { container, rerender } = render(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={{ key: "loading", message: "Loading..." }} />
      </LiveAnnouncerProvider>,
    )

    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Loading...", ""])

    rerender(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={null} />
      </LiveAnnouncerProvider>,
    )
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Loading...", ""])

    // Returning to the same key after null announces again in the alternate polite slot.
    rerender(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={{ key: "loading", message: "Loading..." }} />
      </LiveAnnouncerProvider>,
    )
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["", "Loading..."])
  })

  it("routes polite and assertive announcements to their respective channels and announces distinct key transitions", () => {
    const { container, rerender } = render(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={null} />
      </LiveAnnouncerProvider>,
    )

    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["", ""])
    expect(assertiveSlots(container).map(slot => slot.textContent)).toEqual(["", ""])

    rerender(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={{ key: "loading", message: "Loading...", politeness: "polite" }} />
      </LiveAnnouncerProvider>,
    )
    expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Loading...", ""])
    expect(assertiveSlots(container).map(slot => slot.textContent)).toEqual(["", ""])

    rerender(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={{ key: "loadError", message: "Failed to load", politeness: "assertive" }} />
      </LiveAnnouncerProvider>,
    )
    expect(assertiveSlots(container).map(slot => slot.textContent)).toEqual(["Failed to load", ""])

    // Direct transition to a distinct error key with identical text still announces in the alternate assertive slot.
    rerender(
      <LiveAnnouncerProvider>
        <StatusAnnouncerHarness announcement={{ key: "optionsError", message: "Failed to load", politeness: "assertive" }} />
      </LiveAnnouncerProvider>,
    )
    expect(assertiveSlots(container).map(slot => slot.textContent)).toEqual(["", "Failed to load"])
  })
})

describe("Accessible live announcements across components", () => {
  it("announces ResultDisplay and SessionSummaryCard without duplicate inline role=status", () => {
    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ResultDisplay
            isCorrect={true}
            expectedAnswer="一"
            userAnswer="一"
            romaji="ichi"
            t={(key) => (key === "correct" ? "Correct!" : key === "correctAnswer" ? "Correct answer" : key)}
          />
          <SessionSummaryCard
            title="Session complete"
            targetLabel="Target"
            accuracyLabel="Accuracy"
            targetCount={5}
            accuracy={100}
            onRestart={mock()}
            onSwitchToInfinite={mock()}
            restartLabel="Restart"
            switchLabel="Infinite"
          />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    const inlineStatuses = Array.from(container.querySelectorAll('[role="status"]')).filter(
      el => !el.closest("[data-live-announcer]"),
    )
    expect(inlineStatuses).toHaveLength(0)

    const announced = politeSlots(container).map(slot => slot.textContent)
    expect(announced).toContain("Correct! Correct answer: 一 (ichi)")
    expect(announced).toContain("Session complete. 5 Target · 100% Accuracy")
  })

  it("displays and announces answeredCount instead of targetCount when a session ends early", () => {
    const { container, getByRole } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <SessionSummaryCard
            title="Session complete"
            targetLabel="Completed"
            accuracyLabel="Accuracy"
            answeredCount={7}
            targetCount={5}
            accuracy={71}
            missedCount={2}
            onRestart={mock()}
            onSwitchToInfinite={mock()}
            restartLabel="Restart session"
            switchLabel="Switch to Infinite"
          />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    const summary = getByRole("region", { name: "Session complete" })
    expect(summary.textContent).toContain("7 Completed")
    expect(summary.textContent).toContain("71% Accuracy")
    expect(summary.textContent).toContain("2 items to review")
    const announced = politeSlots(container).map(slot => slot.textContent)
    expect(announced).toContain("Session complete. 7 Completed · 71% Accuracy")
  })

  it("announces ResultDisplay expectedAnswer with expectedSubtext cleanly and preserves lang tags", () => {
    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ResultDisplay
            isCorrect={false}
            expectedAnswer="はじめて"
            expectedAnswerLang="ja"
            expectedSubtext="for the first time"
            expectedSubtextLang="en"
            userAnswer="はし"
            userAnswerLang="ja"
            userSubtext="bridge"
            t={(key) => (key === "incorrect" ? "Incorrect" : key === "correctAnswer" ? "Correct answer" : key)}
          />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    const slot = politeSlots(container)[0]!
    expect(slot.textContent).toBe("Incorrect Correct answer: はじめて (for the first time)")
    expect(slot.querySelector('span[lang="ja"]')).toHaveTextContent("はじめて")
    expect(slot.querySelector('span[lang="en"]')).toHaveTextContent("for the first time")
  })

  it("preserves expectedAnswerLang and romajiLang tags inside ResultDisplay live-region announcements", () => {
    const { container } = render(
      <I18nProvider initialLang="es">
        <LiveAnnouncerProvider>
          <ResultDisplay
            isCorrect={false}
            expectedAnswer="storm"
            expectedAnswerLang="en"
            userAnswer="agua"
            romaji="あらし"
            romajiLang="ja"
            t={(key) => (key === "incorrect" ? "Incorrecto" : key === "correctAnswer" ? "Respuesta correcta" : key)}
          />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    const slot = politeSlots(container)[0]!
    expect(slot.textContent).toBe("Incorrecto Respuesta correcta: storm (あらし)")
    expect(slot.querySelector('span[lang="en"]')).toHaveTextContent("storm")
    expect(slot.querySelector('span[lang="ja"]')).toHaveTextContent("あらし")
  })

  it("announces CopyButton confirmations on repeated clicks", async () => {
    const writeText = mock(() => Promise.resolve())
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    try {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      })

      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <CopyButton text="日本語" />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const button = screen.getByRole("button", { name: "Copy" })
      await act(async () => {
        fireEvent.click(button)
      })
      await waitFor(() => {
        expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Copied", ""])
      })

      await act(async () => {
        fireEvent.click(button)
      })
      await waitFor(() => {
        expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["", "Copied"])
      })
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original)
      else Reflect.deleteProperty(navigator, "clipboard")
    }
  })

  it("announces CopyButton errors on repeated failures without mounting inline live regions", async () => {
    const writeText = mock(async () => {
      throw new Error("denied")
    })
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    try {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
        writable: true,
        enumerable: true,
      })

      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <CopyButton text="日本語" />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const button = screen.getByRole("button", { name: "Copy" })
      await act(async () => {
        fireEvent.click(button)
      })
      await waitFor(() => {
        expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["Copy blocked", ""])
      })

      const inlineStatuses = Array.from(container.querySelectorAll('[role="status"]')).filter(
        el => !el.closest("[data-live-announcer]"),
      )
      expect(inlineStatuses).toHaveLength(0)

      await act(async () => {
        fireEvent.click(button)
      })
      await waitFor(() => {
        expect(politeSlots(container).map(slot => slot.textContent)).toEqual(["", "Copy blocked"])
      })
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original)
      else Reflect.deleteProperty(navigator, "clipboard")
    }
  })

  it("announces NumberGameCard keypad updates politely", async () => {
    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <NumberGameCard
            difficulty="easy"
            mode="kanjiToArabic"
            sessionId={1}
            onSessionEvent={mock()}
          />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "1" })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole("button", { name: "1" }))
    expect(politeSlots(container).map(slot => slot.textContent)).toContain("1")

    fireEvent.click(screen.getByRole("button", { name: "1" }))
    expect(politeSlots(container).map(slot => slot.textContent)).toContain("11")

    fireEvent.click(screen.getByRole("button", { name: "Clear" }))
    expect(politeSlots(container).map(slot => slot.textContent)).toContain("Clear")
  })

  it("routes SpotifySource status and error announcements through LiveAnnouncerProvider without inline live regions", () => {
    const link = { kind: "track" as const, url: "https://open.spotify.com/track/1" }
    const errorState: SpotifyState = { status: "error", link, code: "not_found" }

    const { container, rerender } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <SpotifySource state={errorState} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    const inlineLive = () =>
      Array.from(container.querySelectorAll('[role="status"], [role="alert"]')).filter(
        el => !el.closest("[data-live-announcer]"),
      )
    expect(inlineLive()).toHaveLength(0)
    expect(assertiveSlots(container).map(slot => slot.textContent)).toContain(
      "Spotify: Spotify has nothing at this link",
    )

    const doneMissing: SpotifyState = {
      status: "done",
      link,
      title: "Song",
      lyrics: { status: "missing" },
    }
    rerender(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <SpotifySource state={doneMissing} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    expect(inlineLive()).toHaveLength(0)
    expect(politeSlots(container).map(slot => slot.textContent)).toContain("No lyrics found")

    const doneError: SpotifyState = {
      status: "done",
      link,
      title: "Song",
      lyrics: { status: "error", code: "lyrics_unavailable" },
    }
    rerender(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <SpotifySource state={doneError} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    expect(inlineLive()).toHaveLength(0)
    expect(assertiveSlots(container).map(slot => slot.textContent)).toContain(
      "Lyrics are not available on this site",
    )
  })
})
