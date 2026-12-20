import { afterEach, describe, expect, it } from "bun:test"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { ResultDisplay } from "@/components/game/primitives/result-display"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import { useMissedReviewPersistence } from "@/hooks/use-missed-review-persistence"
import { useReviewDeck } from "@/hooks/use-review-deck"
import { I18nProvider, useI18n } from "@/lib/i18n"
import type { WordQuestion } from "@/lib/japanese/words"
import { mockLocalStorageSetItem } from "@/test-utils/mock-storage"

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const wordQuestion = (kana: string, romaji: string, meaning?: string): WordQuestion => ({
  word: { kana, romaji, type: "hiragana", groups: [], meaning },
  options: null,
})

function politeTexts(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]')).map(
    (slot) => slot.textContent ?? "",
  )
}

function assertiveTexts(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[data-live-announcer] [role="alert"]')).map(
    (slot) => slot.textContent ?? "",
  )
}

function makeError(name: string): Error {
  const err = new Error(name)
  err.name = name
  return err
}

function Harness({
  sessionId = 1,
  shouldPersist,
}: {
  sessionId?: number
  shouldPersist?: (question: WordQuestion) => boolean
}) {
  const { t } = useI18n()
  const deck = useReviewDeck("words")
  const { onPersistMissed, handleDismissStorageError, resetDismissal } = useMissedReviewPersistence({
    deck,
    shouldPersist,
    sessionId,
  })
  const [showWrongResult, setShowWrongResult] = useState(false)

  return (
    <div>
      <span data-testid="storage-error">{deck.storageError ?? "none"}</span>
      <button
        type="button"
        onClick={() => {
          setShowWrongResult(true)
          onPersistMissed(wordQuestion("れんしゅう", "renshuu", "practice"))
        }}
      >
        Miss with result
      </button>
      <button
        type="button"
        onClick={() => onPersistMissed(wordQuestion("みず", "mizu", "water"))}
      >
        Miss second
      </button>
      <button
        type="button"
        onClick={() => deck.toggle(wordQuestion("さくら", "sakura", "cherry blossom"), "saved")}
      >
        Manual toggle
      </button>
      <button type="button" onClick={handleDismissStorageError}>
        Dismiss
      </button>
      <button type="button" onClick={resetDismissal}>
        Reset dismissal
      </button>
      {showWrongResult && (
        <ResultDisplay
          isCorrect={false}
          expectedAnswer="れんしゅう"
          expectedAnswerLang="ja"
          romaji="renshuu"
          userAnswer="wrong"
          t={t}
        />
      )}
    </div>
  )
}

function renderHarness(props?: {
  sessionId?: number
  shouldPersist?: (question: WordQuestion) => boolean
}) {
  return render(
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>
        <Harness {...props} />
      </LiveAnnouncerProvider>
    </I18nProvider>,
  )
}

const QUOTA_ANNOUNCEMENT =
  "Could not save your review deck because browser storage is full. Remove items from your review deck that you no longer need, then try again. Clearing site data would delete the entire deck."
const UNAVAILABLE_ANNOUNCEMENT =
  "Could not save your review deck because browser storage is unavailable. Check that cookies and site storage are allowed, or exit private browsing mode."

describe("useMissedReviewPersistence", () => {
  it("announces wrong-answer feedback first and queues the storage error politely second", () => {
    const { container } = renderHarness()
    const setMock = mockLocalStorageSetItem(() => {
      throw makeError("QuotaExceededError")
    })

    try {
      fireEvent.click(screen.getByRole("button", { name: "Miss with result" }))

      expect(screen.getByTestId("storage-error").textContent).toBe("quota")
      expect(politeTexts(container)).toEqual([
        "Incorrect Correct answer: れんしゅう (renshuu)",
        QUOTA_ANNOUNCEMENT,
      ])
      expect(assertiveTexts(container)).toEqual(["", ""])
    } finally {
      setMock.restore()
    }
  })

  it("deduplicates repeated failures of the same error kind and announces when the error kind transitions", () => {
    let currentError = makeError("QuotaExceededError")
    const { container } = renderHarness()
    const setMock = mockLocalStorageSetItem(() => {
      throw currentError
    })

    try {
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(politeTexts(container)).toEqual([QUOTA_ANNOUNCEMENT, ""])

      // Second failure of the same error kind while banner is visible must NOT repeat announcement
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(politeTexts(container)).toEqual([QUOTA_ANNOUNCEMENT, ""])

      // Transitioning from quota -> unavailable must announce the new error kind
      currentError = makeError("SecurityError")
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("unavailable")
      expect(politeTexts(container)).toEqual([QUOTA_ANNOUNCEMENT, UNAVAILABLE_ANNOUNCEMENT])
    } finally {
      setMock.restore()
    }
  })

  it("suppresses recording and announcements after dismissal until sessionId changes or resetDismissal is called", () => {
    const { container, rerender } = renderHarness({ sessionId: 1 })
    const setMock = mockLocalStorageSetItem(() => {
      throw makeError("QuotaExceededError")
    })

    try {
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("quota")
      expect(politeTexts(container)).toEqual([QUOTA_ANNOUNCEMENT, ""])

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("none")

      // Subsequent miss in same session stays suppressed
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("none")
      expect(politeTexts(container)).toEqual([QUOTA_ANNOUNCEMENT, ""])

      // Session reset via sessionId change resurfaces error and alternates polite slot
      rerender(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <Harness sessionId={2} />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("quota")
      expect(politeTexts(container)).toEqual(["", QUOTA_ANNOUNCEMENT])
    } finally {
      setMock.restore()
    }
  })

  it("resets dismissal state when a write succeeds and announces again if a later write fails", () => {
    let shouldFail = true
    const { container } = renderHarness()
    const setMock = mockLocalStorageSetItem(() => {
      if (shouldFail) throw makeError("QuotaExceededError")
    })

    try {
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(politeTexts(container)).toEqual([QUOTA_ANNOUNCEMENT, ""])

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("none")

      // Storage recovers and a write succeeds
      shouldFail = false
      setMock.restore()
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("none")

      // Storage fails again later in the same session -> must announce again
      const failAgain = mockLocalStorageSetItem(() => {
        throw makeError("QuotaExceededError")
      })
      try {
        fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
        expect(screen.getByTestId("storage-error").textContent).toBe("quota")
        expect(politeTexts(container)).toEqual(["", QUOTA_ANNOUNCEMENT])
      } finally {
        failAgain.restore()
      }
    } finally {
      setMock.restore()
    }
  })

  it("does not announce manual deck mutation failures and deduplicates a follow-up miss of the same error kind", () => {
    const { container } = renderHarness()
    const setMock = mockLocalStorageSetItem(() => {
      throw makeError("QuotaExceededError")
    })

    try {
      // Manual failure updates deck.storageError without triggering background polite announcement
      fireEvent.click(screen.getByRole("button", { name: "Manual toggle" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("quota")
      expect(politeTexts(container)).toEqual(["", ""])

      // Background miss with the same error kind while banner is already visible is deduplicated
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(politeTexts(container)).toEqual(["", ""])
    } finally {
      setMock.restore()
    }
  })

  it("respects the shouldPersist predicate", () => {
    const { container } = renderHarness({ shouldPersist: () => false })
    const setMock = mockLocalStorageSetItem(() => {
      throw makeError("QuotaExceededError")
    })

    try {
      fireEvent.click(screen.getByRole("button", { name: "Miss second" }))
      expect(screen.getByTestId("storage-error").textContent).toBe("none")
      expect(politeTexts(container)).toEqual(["", ""])
    } finally {
      setMock.restore()
    }
  })
})
