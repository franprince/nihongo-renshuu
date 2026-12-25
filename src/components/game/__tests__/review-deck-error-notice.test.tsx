import { afterEach, describe, expect, it } from "bun:test"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useRef, useState } from "react"
import { I18nProvider } from "@/lib/i18n"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import type { FocusTargetInput } from "@/lib/a11y/focus"
import { ReviewDeckErrorNotice } from "../review-deck-error-notice"
import { ReviewDeckBanner } from "../review-deck-banner"

afterEach(() => {
  cleanup()
})

function NoticeHarness({
  mode,
}: {
  mode: "single-ref" | "getter" | "ordered-candidates" | "main-fallback" | "handler-focuses"
}) {
  const [visible, setVisible] = useState(true)
  const primaryRef = useRef<HTMLButtonElement | null>(null)
  const secondaryRef = useRef<HTMLButtonElement | null>(null)
  const externalRef = useRef<HTMLButtonElement | null>(null)

  let returnFocusTarget: FocusTargetInput | undefined
  if (mode === "single-ref") {
    returnFocusTarget = primaryRef
  } else if (mode === "getter") {
    returnFocusTarget = () => primaryRef.current
  } else if (mode === "ordered-candidates") {
    returnFocusTarget = [
      () => null,
      primaryRef, // disabled in this mode
      secondaryRef,
    ]
  } else if (mode === "main-fallback") {
    returnFocusTarget = [primaryRef] // disabled in this mode
  } else if (mode === "handler-focuses") {
    returnFocusTarget = primaryRef
  }

  return (
    <I18nProvider initialLang="en">
      <main id="main-content" tabIndex={-1}>
        <button
          ref={primaryRef}
          type="button"
          disabled={mode === "ordered-candidates" || mode === "main-fallback"}
        >
          Primary action
        </button>
        {mode === "ordered-candidates" && (
          <button ref={secondaryRef} type="button">
            Secondary action
          </button>
        )}
        <button ref={externalRef} type="button">
          External action
        </button>
        {visible && (
          <ReviewDeckErrorNotice
            error="quota"
            returnFocusTarget={returnFocusTarget}
            onDismiss={() => {
              setVisible(false)
              if (mode === "handler-focuses") {
                externalRef.current?.focus()
              }
            }}
          />
        )}
      </main>
    </I18nProvider>
  )
}

function BannerHarness({
  count,
  reviewing,
}: {
  count: number
  reviewing: boolean
}) {
  const [storageError, setStorageError] = useState<"quota" | null>("quota")

  return (
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>
        <main id="main-content" tabIndex={-1}>
          <ReviewDeckBanner
            count={count}
            reviewing={reviewing}
            inProgress={false}
            onStartReview={() => {}}
            onExitReview={() => {}}
            storageError={storageError}
            onDismissStorageError={() => setStorageError(null)}
          />
        </main>
      </LiveAnnouncerProvider>
    </I18nProvider>
  )
}

describe("ReviewDeckErrorNotice focus restoration", () => {
  it("restores focus to a single returnFocusTarget ref on dismiss", async () => {
    render(<NoticeHarness mode="single-ref" />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement === screen.getByRole("button", { name: "Primary action" })).toBe(true)
    })
  })

  it("restores focus to a returnFocusTarget getter on dismiss", async () => {
    render(<NoticeHarness mode="getter" />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    await waitFor(() => {
      expect(document.activeElement === screen.getByRole("button", { name: "Primary action" })).toBe(true)
    })
  })

  it("skips null and disabled candidates in returnFocusTarget arrays", async () => {
    render(<NoticeHarness mode="ordered-candidates" />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    await waitFor(() => {
      expect(document.activeElement === screen.getByRole("button", { name: "Secondary action" })).toBe(true)
    })
  })

  it("falls back to #main-content when no returnFocusTarget candidate is focusable", async () => {
    render(<NoticeHarness mode="main-fallback" />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    const main = document.getElementById("main-content")
    await waitFor(() => {
      expect(document.activeElement === main).toBe(true)
    })
  })

  it("does not steal focus when focus was outside the notice at dismissal time", async () => {
    render(<NoticeHarness mode="single-ref" />)

    const external = screen.getByRole("button", { name: "External action" })
    external.focus()
    fireEvent.click(screen.getByRole("button", { name: "Dismiss storage warning" }))

    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(document.activeElement === external).toBe(true)
  })

  it("does not steal focus when onDismiss already moved focus to a valid element", async () => {
    render(<NoticeHarness mode="handler-focuses" />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(document.activeElement === screen.getByRole("button", { name: "External action" })).toBe(true)
  })

  it("restores focus to returnFocusTarget when a dialog focus scope falls back to role='dialog' tabindex='-1'", async () => {
    function DialogFallbackHarness() {
      const [visible, setVisible] = useState(true)
      const dialogRef = useRef<HTMLDivElement | null>(null)
      const closeRef = useRef<HTMLButtonElement | null>(null)

      return (
        <I18nProvider initialLang="en">
          <div ref={dialogRef} role="dialog" tabIndex={-1}>
            <button ref={closeRef} type="button">
              Close dialog
            </button>
            {visible && (
              <ReviewDeckErrorNotice
                error="quota"
                returnFocusTarget={closeRef}
                onDismiss={() => {
                  setVisible(false)
                  dialogRef.current?.focus()
                }}
              />
            )}
          </div>
        </I18nProvider>
      )
    }

    render(<DialogFallbackHarness />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    await waitFor(() => {
      expect(document.activeElement === screen.getByRole("button", { name: "Close dialog" })).toBe(true)
    })
  })

  it("renders Retry and Dismiss buttons with 44px minimum touch target classes", () => {
    render(
      <I18nProvider initialLang="en">
        <ReviewDeckErrorNotice error="quota" onDismiss={() => {}} onRetry={() => {}} />
      </I18nProvider>,
    )

    const retryBtn = screen.getByRole("button", { name: "Retry" })
    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    expect(retryBtn).toHaveClass("min-h-11")
    expect(dismissBtn).toHaveClass("size-11")
  })
})

describe("ReviewDeckBanner error notice dismiss focus handoff", () => {
  it("moves focus to Start Review button when banner stays mounted with a non-empty deck", async () => {
    render(<BannerHarness count={2} reviewing={false} />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement === screen.getByRole("button", { name: "Review saved & missed" })).toBe(true)
    })
  })

  it("moves focus to Exit Review button when banner stays mounted during active review", async () => {
    render(<BannerHarness count={2} reviewing />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement === screen.getByRole("button", { name: "Back to practice" })).toBe(true)
    })
  })

  it("moves focus to #main-content when dismissing unmounts the empty-deck banner", async () => {
    render(<BannerHarness count={0} reviewing={false} />)

    const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
    dismissBtn.focus()
    fireEvent.click(dismissBtn)

    expect(screen.queryByTestId("review-deck-banner")).toBeNull()
    const main = document.getElementById("main-content")
    await waitFor(() => {
      expect(document.activeElement === main).toBe(true)
    })
  })
})
