import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, describe, expect, it, mock } from "bun:test"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { I18nProvider, type Language } from "@/lib/i18n"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import { readReviewDeck, saveReviewItem } from "@/lib/review-deck"
import { mockLocalStorageSetItem } from "@/test-utils/mock-storage"
import type { WordQuestion } from "@/lib/japanese/words"
import type { KanjiEntry } from "@/types/japanese"
import {
  NOTEBOOK_CJK_EXTENDED_FONTS_HREF,
  NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID,
} from "@/lib/theme"
import { ReviewDeckManagerDialog } from "../review-deck-manager-dialog"

function cleanupExtendedCjkStylesheet() {
  document.documentElement.removeAttribute("data-theme")
  document.head
    .querySelectorAll(`#${NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID}, link[href="${NOTEBOOK_CJK_EXTENDED_FONTS_HREF}"]`)
    .forEach((node) => node.remove())
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  cleanupExtendedCjkStylesheet()
})

const word = (
  kana: string,
  romaji: string,
  meaning: string,
  meaningLang?: "en" | "es",
): WordQuestion => ({
  word: { kana, romaji, type: "hiragana", groups: [], meaning, ...(meaningLang ? { meaningLang } : {}) },
  options: null,
})

const kanji = (char: string, reading: string, meaning_en?: string, meaning_es?: string): KanjiEntry => ({
  char,
  reading,
  meaning_en,
  meaning_es,
  jlpt: "jlpt-n5",
})

function renderDialog({
  open = true,
  lang = "en",
  kind,
  initialFilter,
  inProgress,
  onStartReview = mock(),
  onOpenChange = mock(),
}: {
  open?: boolean
  lang?: Language
  kind?: "words" | "kanji"
  initialFilter?: "all" | "saved" | "missed"
  inProgress?: boolean
  onStartReview?: (kind: "words" | "kanji", source?: "saved" | "missed") => void
  onOpenChange?: (open: boolean) => void
} = {}) {
  return render(
    <I18nProvider initialLang={lang}>
      <LiveAnnouncerProvider>
        <ReviewDeckManagerDialog
          open={open}
          onOpenChange={onOpenChange}
          kind={kind}
          initialFilter={initialFilter}
          inProgress={inProgress}
          onStartReview={onStartReview}
        />
      </LiveAnnouncerProvider>
    </I18nProvider>,
  )
}

describe("ReviewDeckManagerDialog", () => {
  it("displays Saved and Missed badges, filters items, and removes single items with announcement", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("こきゃく", "kokyaku", "customer"), "saved", 2)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 3)

    renderDialog({ kind: "words" })

    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByText("Review Deck · Words")).toBeTruthy()
    expect(within(dialog).getByText("3 items (2 saved · 1 missed)")).toBeTruthy()
    expect(within(dialog).getAllByText("Saved")).toHaveLength(2)
    expect(within(dialog).getAllByText("Missed")).toHaveLength(1)

    fireEvent.click(within(dialog).getByRole("button", { name: "Missed (1)" }))
    expect(within(dialog).getByText("ぎゅう")).toBeTruthy()
    expect(within(dialog).queryByText("れんしゅう")).toBeNull()

    fireEvent.click(within(dialog).getByRole("button", { name: "All (3)" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove ぎゅう from review deck" }))

    expect(within(dialog).queryByText("ぎゅう")).toBeNull()
    expect(readReviewDeck("words")).toHaveLength(2)
    expect(screen.getByText("Removed from review")).toBeTruthy()
  })

  it("requires two-step inline confirmation before clearing the deck", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 2)

    renderDialog({ kind: "words" })
    const dialog = screen.getByRole("dialog")

    fireEvent.click(within(dialog).getByRole("button", { name: "Clear deck" }))
    expect(readReviewDeck("words")).toHaveLength(2)
    expect(within(dialog).getByText("Clear all 2 items?")).toBeTruthy()

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))
    expect(readReviewDeck("words")).toHaveLength(2)

    fireEvent.click(within(dialog).getByRole("button", { name: "Clear deck" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, clear deck" }))

    expect(readReviewDeck("words")).toEqual([])
    expect(screen.getByText("Review deck cleared")).toBeTruthy()
  })

  it("supports switching between words and kanji decks with RadioOptionGroup keyboard navigation and distinct labels", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("kanji", kanji("水", "みず", "water", "agua"), "missed", 2)

    const onStartReview = mock()
    const onOpenChange = mock()
    renderDialog({ onStartReview, onOpenChange })

    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByRole("button", { name: "Close review deck" })).toBeTruthy()
    expect(within(dialog).getByRole("group", { name: "Filter by source" })).toBeTruthy()
    expect(within(dialog).queryByRole("tablist")).toBeNull()

    const deckGroup = within(dialog).getByRole("radiogroup", { name: "Deck type" })
    const wordsRadio = within(deckGroup).getByRole("radio", { name: "Words (1)" })
    const kanjiRadio = within(deckGroup).getByRole("radio", { name: "Kanji (1)" })

    expect(wordsRadio.getAttribute("aria-checked")).toBe("true")
    expect(wordsRadio.getAttribute("tabindex")).toBe("0")
    expect(kanjiRadio.getAttribute("aria-checked")).toBe("false")
    expect(kanjiRadio.getAttribute("tabindex")).toBe("-1")
    expect(within(dialog).getByText("れんしゅう")).toBeTruthy()

    wordsRadio.focus()
    fireEvent.keyDown(wordsRadio, { key: "ArrowRight" })
    expect(document.activeElement).toBe(kanjiRadio)
    expect(kanjiRadio.getAttribute("aria-checked")).toBe("true")
    expect(kanjiRadio.getAttribute("tabindex")).toBe("0")
    expect(wordsRadio.getAttribute("aria-checked")).toBe("false")
    expect(wordsRadio.getAttribute("tabindex")).toBe("-1")
    expect(within(dialog).getByText("水")).toBeTruthy()
    expect(within(dialog).getByText("water")).toBeTruthy()

    fireEvent.keyDown(kanjiRadio, { key: "ArrowLeft" })
    expect(document.activeElement).toBe(wordsRadio)
    expect(wordsRadio.getAttribute("aria-checked")).toBe("true")
    expect(within(dialog).getByText("れんしゅう")).toBeTruthy()

    fireEvent.click(kanjiRadio)
    expect(within(dialog).getByText("水")).toBeTruthy()
    expect(within(dialog).getByText("water")).toBeTruthy()

    fireEvent.click(within(dialog).getByRole("button", { name: "Review now (1)" }))
    expect(onStartReview).toHaveBeenCalledWith("kanji", undefined)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("updates footer review button label, count, disabled state, and passes active source filter", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("こきゃく", "kokyaku", "customer"), "saved", 2)

    const onStartReview = mock()
    const onOpenChange = mock()
    renderDialog({ kind: "words", onStartReview, onOpenChange })

    const dialog = screen.getByRole("dialog")
    const allReviewBtn = within(dialog).getByRole("button", { name: "Review now (2)" }) as HTMLButtonElement
    expect(allReviewBtn.disabled).toBe(false)

    // Switch to Missed (0) -> button shows Review missed (0) and is disabled
    fireEvent.click(within(dialog).getByRole("button", { name: "Missed (0)" }))
    const emptyMissedBtn = within(dialog).getByRole("button", { name: "Review missed (0)" }) as HTMLButtonElement
    expect(emptyMissedBtn.disabled).toBe(true)
    expect(within(dialog).getByText("No items match this filter.")).toBeTruthy()
    fireEvent.click(emptyMissedBtn)
    expect(onStartReview).not.toHaveBeenCalled()

    // Switch to Saved (2) -> button shows Review saved (2), enabled, passes "saved"
    fireEvent.click(within(dialog).getByRole("button", { name: "Saved (2)" }))
    const savedBtn = within(dialog).getByRole("button", { name: "Review saved (2)" }) as HTMLButtonElement
    expect(savedBtn.disabled).toBe(false)
    fireEvent.click(savedBtn)
    expect(onStartReview).toHaveBeenCalledWith("words", "saved")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("launches missed-only review with source='missed' when Missed filter has items", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 2)

    const onStartReview = mock()
    renderDialog({ kind: "words", onStartReview })

    const dialog = screen.getByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "Missed (1)" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Review missed (1)" }))
    expect(onStartReview).toHaveBeenCalledWith("words", "missed")
  })

  it("hides the deck-type radiogroup when kind is fixed while keeping filter and close labels", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)

    renderDialog({ kind: "words" })

    const dialog = screen.getByRole("dialog")
    expect(within(dialog).queryByRole("radiogroup")).toBeNull()
    expect(within(dialog).getByRole("group", { name: "Filter by source" })).toBeTruthy()
    expect(within(dialog).getByRole("button", { name: "Close review deck" })).toBeTruthy()
  })

  it("moves focus to the next row, previous row, All filter, and Close button when removing items", async () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("こきゃく", "kokyaku", "customer"), "saved", 2)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 3)

    renderDialog({ kind: "words" })
    const dialog = screen.getByRole("dialog")

    // Removing the middle row focuses the next row's remove button
    const removeMiddle = within(dialog).getByRole("button", { name: "Remove こきゃく from review deck" })
    removeMiddle.focus()
    fireEvent.click(removeMiddle)

    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Remove れんしゅう from review deck" })).toBe(true)
    })

    // Filter to Missed (1 item), remove it -> focus moves to All filter button because saved items remain
    fireEvent.click(within(dialog).getByRole("button", { name: "Missed (1)" }))
    const removeMissed = within(dialog).getByRole("button", { name: "Remove ぎゅう from review deck" })
    removeMissed.focus()
    fireEvent.click(removeMissed)

    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "All (1)" })).toBe(true)
    })

    // Switch back to All and remove the last remaining item -> focus moves to Close button
    fireEvent.click(within(dialog).getByRole("button", { name: "All (1)" }))
    const removeLast = within(dialog).getByRole("button", { name: "Remove れんしゅう from review deck" })
    removeLast.focus()
    fireEvent.click(removeLast)

    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Close review deck" })).toBe(true)
    })
  })

  it("moves focus to the previous kanji row remove button when deleting the last kanji row", async () => {
    saveReviewItem("kanji", kanji("水", "みず", "water"), "saved", 1)
    saveReviewItem("kanji", kanji("火", "ひ", "fire"), "saved", 2)

    renderDialog({ kind: "kanji" })
    const dialog = screen.getByRole("dialog")

    // Newest item (火) renders first, oldest item (水) renders last
    const removeLast = within(dialog).getByRole("button", { name: "Remove 水 from review deck" })
    removeLast.focus()
    fireEvent.click(removeLast)

    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Remove 火 from review deck" })).toBe(true)
    })
  })

  it("hands focus across Clear deck -> Cancel -> Clear deck -> Confirm clear -> Close", async () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)

    renderDialog({ kind: "words" })
    const dialog = screen.getByRole("dialog")

    const clearBtn = within(dialog).getByRole("button", { name: "Clear deck" })
    clearBtn.focus()
    fireEvent.click(clearBtn)

    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Cancel" })).toBe(true)
    })

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))

    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Clear deck" })).toBe(true)
    })

    fireEvent.click(within(dialog).getByRole("button", { name: "Clear deck" }))
    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Cancel" })).toBe(true)
    })

    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, clear deck" }))

    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Close review deck" })).toBe(true)
    })
    expect(screen.getByText("Review deck cleared")).toBeTruthy()
  })

  it("tags cross-language word meanings with LangText across es, ja, and en locales", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice", "en"), "saved", 1)
    saveReviewItem("words", word("みず", "mizu", "agua", "es"), "saved", 2)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 3)

    const cases: Array<{
      uiLang: Language
      expected: Record<string, string | null>
    }> = [
      {
        uiLang: "es",
        expected: { practice: "en", agua: null, "beef / cow": null },
      },
      {
        uiLang: "ja",
        expected: { practice: "en", agua: "es", "beef / cow": "en" },
      },
      {
        uiLang: "en",
        expected: { practice: null, agua: "es", "beef / cow": null },
      },
    ]

    for (const { uiLang, expected } of cases) {
      const { unmount } = renderDialog({ kind: "words", lang: uiLang })
      const dialog = screen.getByRole("dialog")

      for (const [text, expectedLang] of Object.entries(expected)) {
        expect(within(dialog).getByText(text).getAttribute("lang")).toBe(expectedLang)
      }

      unmount()
    }
  })

  it("tags cross-language kanji meanings and fallback glosses with LangText across es, ja, and en locales", () => {
    saveReviewItem("kanji", kanji("水", "みず", "water", "agua"), "missed", 1)
    saveReviewItem("kanji", kanji("火", "ひ", "fire"), "saved", 2)
    saveReviewItem("kanji", kanji("木", "き", undefined, "árbol"), "missed", 3)
    saveReviewItem("kanji", kanji("空", "そら"), "saved", 4)

    const cases: Array<{
      uiLang: Language
      expected: Record<string, string | null>
    }> = [
      {
        uiLang: "es",
        expected: { agua: null, fire: "en", árbol: null },
      },
      {
        uiLang: "ja",
        expected: { water: "en", fire: "en", árbol: "es" },
      },
      {
        uiLang: "en",
        expected: { water: null, fire: null, árbol: "es" },
      },
    ]

    for (const { uiLang, expected } of cases) {
      const { unmount } = renderDialog({ kind: "kanji", lang: uiLang })
      const dialog = screen.getByRole("dialog")

      for (const [text, expectedLang] of Object.entries(expected)) {
        expect(within(dialog).getByText(text).getAttribute("lang")).toBe(expectedLang)
      }

      const emptyKanjiItem = within(dialog).getByText("空").closest("li")
      expect(emptyKanjiItem).toBeTruthy()
      expect(emptyKanjiItem?.querySelector("p")).toBeNull()

      unmount()
    }
  })

  it("shows inline error notice with retry, keeps item visible, keeps focus valid, and omits success announcement when remove or clear fails", async () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 2)

    const { container } = renderDialog({ kind: "words" })
    const dialog = screen.getByRole("dialog")

    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })

    try {
      const removeBtn = within(dialog).getByRole("button", { name: "Remove ぎゅう from review deck" })
      removeBtn.focus()
      fireEvent.click(removeBtn)

      // Item stays visible and no removal success is announced
      expect(within(dialog).getByText("ぎゅう")).toBeTruthy()
      expect(screen.queryByText("Removed from review")).toBeNull()

      // Inline error notice appears with recovery hint and retry button, and assertive live region announces it
      const notice = within(dialog).getByTestId("review-deck-storage-error")
      expect(notice.textContent).toContain("Could not save your review deck because browser storage is full.")
      expect(notice.textContent).toContain("Remove items from your review deck")
      expect(notice.textContent).toContain("Clearing site data would delete the entire deck.")
      const assertiveText = Array.from(container.querySelectorAll('[data-live-announcer] [role="alert"]'))
        .map((el) => el.textContent)
        .join(" ")
      expect(assertiveText).toContain("Could not save your review deck because browser storage is full.")

      // Focus remains valid on the still-mounted remove button
      await waitFor(() => {
        expect(document.activeElement === removeBtn).toBe(true)
      })

      // Retry succeeds once storage is writable again
      setMock.restore()
      fireEvent.click(within(notice).getByRole("button", { name: "Retry" }))
      expect(within(dialog).queryByText("ぎゅう")).toBeNull()
      expect(within(dialog).queryByTestId("review-deck-storage-error")).toBeNull()
      expect(screen.getByText("Removed from review")).toBeTruthy()
    } finally {
      setMock.restore()
    }

    // Now test clear failure
    const securityErr = new Error("blocked")
    securityErr.name = "SecurityError"
    const clearMock = mockLocalStorageSetItem(() => {
      throw securityErr
    })
    try {
      fireEvent.click(within(dialog).getByRole("button", { name: "Clear deck" }))
      fireEvent.click(within(dialog).getByRole("button", { name: "Yes, clear deck" }))

      expect(within(dialog).getByText("れんしゅう")).toBeTruthy()
      expect(screen.queryByText("Review deck cleared")).toBeNull()
      const notice = within(dialog).getByTestId("review-deck-storage-error")
      expect(notice.textContent).toContain("Could not save your review deck because browser storage is unavailable.")

      // Focus returns to Clear deck button because confirm controls unmounted
      await waitFor(() => {
        expect(document.activeElement === within(dialog).getByRole("button", { name: "Clear deck" })).toBe(true)
      })

      // Dismissing removes notice and keeps focus valid
      const dismissBtn = within(notice).getByRole("button", { name: "Dismiss storage warning" })
      dismissBtn.focus()
      fireEvent.click(dismissBtn)
      expect(within(dialog).queryByTestId("review-deck-storage-error")).toBeNull()
      await waitFor(() => {
        expect(document.activeElement === within(dialog).getByRole("button", { name: "Close review deck" })).toBe(true)
      })
    } finally {
      clearMock.restore()
    }
  })

  it("pre-selects the filter tab matching initialFilter on mount and when reopened", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 2)

    renderDialog({ kind: "words", initialFilter: "saved" })
    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByRole("button", { name: "Saved (1)" }).getAttribute("aria-pressed")).toBe("true")
    expect(within(dialog).getByText("れんしゅう")).toBeTruthy()
    expect(within(dialog).queryByText("ぎゅう")).toBeNull()

    cleanup()

    const onOpenChange = mock()
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReviewDeckManagerDialog open={false} onOpenChange={onOpenChange} kind="words" initialFilter="all" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    rerender(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReviewDeckManagerDialog open onOpenChange={onOpenChange} kind="words" initialFilter="missed" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    const reopenedDialog = screen.getByRole("dialog")
    expect(within(reopenedDialog).getByRole("button", { name: "Missed (1)" }).getAttribute("aria-pressed")).toBe("true")
    expect(within(reopenedDialog).getByText("ぎゅう")).toBeTruthy()
    expect(within(reopenedDialog).queryByText("れんしゅう")).toBeNull()
  })

  it("requires inline confirmation before starting review when inProgress is true and restores focus on cancel", async () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 2)

    const onStartReview = mock()
    const onOpenChange = mock()
    const { container } = renderDialog({ kind: "words", inProgress: true, onStartReview, onOpenChange })
    const dialog = screen.getByRole("dialog")

    const reviewBtn = within(dialog).getByRole("button", { name: "Review now (2)" })
    reviewBtn.focus()
    fireEvent.click(reviewBtn)

    expect(onStartReview).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(within(dialog).getByText("This ends your current session.")).toBeTruthy()
    expect(within(dialog).queryByRole("button", { name: "Clear deck" })).toBeNull()
    const confirmBtn = within(dialog).getByRole("button", { name: "End session & review" })
    expect(confirmBtn.getAttribute("aria-describedby")).toBeTruthy()
    const politeText = Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]'))
      .map((el) => el.textContent)
      .join(" ")
    expect(politeText).toContain("This ends your current session.")

    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Cancel" })).toBe(true)
    })

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))
    expect(within(dialog).queryByText("This ends your current session.")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Review now (2)" })).toBe(true)
    })

    fireEvent.click(within(dialog).getByRole("button", { name: "Review now (2)" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "End session & review" }))
    expect(onStartReview).toHaveBeenCalledWith("words", undefined)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("resets start confirmation on filter change, kind switch, item removal, and when inProgress becomes false", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("ぎゅう", "gyuu", "beef / cow"), "missed", 2)
    saveReviewItem("kanji", kanji("水", "みず", "water"), "saved", 3)

    const onStartReview = mock()
    const onOpenChange = mock()
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReviewDeckManagerDialog open onOpenChange={onOpenChange} inProgress onStartReview={onStartReview} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    const dialog = screen.getByRole("dialog")

    // Filter change resets confirmingStart
    fireEvent.click(within(dialog).getByRole("button", { name: "Review now (2)" }))
    expect(within(dialog).getByText("This ends your current session.")).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("button", { name: "Saved (1)" }))
    expect(within(dialog).queryByText("This ends your current session.")).toBeNull()

    // Kind switch resets confirmingStart
    fireEvent.click(within(dialog).getByRole("button", { name: "Review saved (1)" }))
    expect(within(dialog).getByText("This ends your current session.")).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("radio", { name: "Kanji (1)" }))
    expect(within(dialog).queryByText("This ends your current session.")).toBeNull()

    // Removing an item resets confirmingStart
    fireEvent.click(within(dialog).getByRole("radio", { name: "Words (2)" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Review now (2)" }))
    expect(within(dialog).getByText("This ends your current session.")).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove ぎゅう from review deck" }))
    expect(within(dialog).queryByText("This ends your current session.")).toBeNull()

    // inProgress becoming false resets confirmingStart
    fireEvent.click(within(dialog).getByRole("button", { name: "Review now (1)" }))
    expect(within(dialog).getByText("This ends your current session.")).toBeTruthy()
    rerender(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReviewDeckManagerDialog open onOpenChange={onOpenChange} inProgress={false} onStartReview={onStartReview} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    expect(within(dialog).queryByText("This ends your current session.")).toBeNull()
    expect(within(dialog).getByRole("button", { name: "Review now (1)" })).toBeTruthy()
  })

  it("renders saved word kanji and saved kanji characters with font-hand and lang='ja'", () => {
    saveReviewItem(
      "words",
      {
        word: {
          kana: "れんしゅう",
          romaji: "renshuu",
          type: "hiragana",
          groups: [],
          meaning: "practice",
          kanji: "練習",
        },
        options: null,
      },
      "saved",
      1,
    )
    saveReviewItem("kanji", kanji("水", "みず", "water", "agua"), "missed", 2)

    renderDialog()
    const dialog = screen.getByRole("dialog")

    const wordKanji = within(dialog).getByText("練習")
    expect(wordKanji).toHaveAttribute("lang", "ja")
    expect(wordKanji).toHaveClass("font-hand")

    fireEvent.click(within(dialog).getByRole("radio", { name: "Kanji (1)" }))
    const kanjiChar = within(dialog).getByText("水")
    expect(kanjiChar).toHaveAttribute("lang", "ja")
    expect(kanjiChar).toHaveClass("font-hand")
  })

  it("loads the extended CJK stylesheet in Notebook themes when opened with saved kanji, and skips when closed, without kanji, or in other themes", () => {
    const getExtendedLinks = () =>
      document.head.querySelectorAll(
        `#${NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID}, link[rel="stylesheet"][href="${NOTEBOOK_CJK_EXTENDED_FONTS_HREF}"]`,
      )

    const wordWithKanji: WordQuestion = {
      word: {
        kana: "れんしゅう",
        romaji: "renshuu",
        type: "hiragana",
        groups: [],
        meaning: "practice",
        kanji: "練習",
      },
      options: null,
    }

    // 1. Closed dialog with saved kanji in Notebook theme -> does NOT load
    document.documentElement.setAttribute("data-theme", "notebook")
    saveReviewItem("kanji", kanji("鬱", "うつ", "depression"), "saved", 1)
    const closed = renderDialog({ open: false })
    expect(getExtendedLinks()).toHaveLength(0)
    closed.unmount()

    // 2. Open dialog in non-Notebook theme with saved kanji -> does NOT load
    document.documentElement.setAttribute("data-theme", "daylight")
    const nonNotebook = renderDialog({ open: true })
    expect(getExtendedLinks()).toHaveLength(0)
    nonNotebook.unmount()

    // 3. Open dialog in Notebook theme without kanji (kana-only words, or kind="words" ignoring kanji deck) -> does NOT load
    document.documentElement.setAttribute("data-theme", "notebook")
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 2)
    const wordsOnlyNoKanji = renderDialog({ open: true, kind: "words" })
    expect(getExtendedLinks()).toHaveLength(0)
    wordsOnlyNoKanji.unmount()

    localStorage.clear()
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 3)
    const homeNoKanji = renderDialog({ open: true })
    expect(getExtendedLinks()).toHaveLength(0)
    homeNoKanji.unmount()

    // 4. Open dialog from Home in Notebook theme with saved kanji -> loads extended CJK stylesheet
    saveReviewItem("kanji", kanji("鬱", "うつ", "depression"), "saved", 4)
    const homeWithKanji = renderDialog({ open: true })
    expect(getExtendedLinks()).toHaveLength(1)
    const linkFromKanji = document.getElementById(NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID) as HTMLLinkElement | null
    expect(linkFromKanji).not.toBeNull()
    expect(linkFromKanji?.getAttribute("href")).toBe(NOTEBOOK_CJK_EXTENDED_FONTS_HREF)
    homeWithKanji.unmount()

    // 5. Open dialog in Notebook dark theme with saved word kanji -> loads extended CJK stylesheet
    cleanupExtendedCjkStylesheet()
    localStorage.clear()
    document.documentElement.setAttribute("data-theme", "notebook-dark")
    saveReviewItem("words", wordWithKanji, "saved", 5)
    const withWordKanji = renderDialog({ open: true })
    expect(getExtendedLinks()).toHaveLength(1)
    const linkFromWordKanji = document.getElementById(NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID) as HTMLLinkElement | null
    expect(linkFromWordKanji).not.toBeNull()
    expect(linkFromWordKanji?.getAttribute("href")).toBe(NOTEBOOK_CJK_EXTENDED_FONTS_HREF)
    withWordKanji.unmount()
  })

  it("renders practice-settings aligned header typography, review-deck-dialog chrome hook, and 540px width without worksheet numbering", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)

    renderDialog({ kind: "words" })
    const dialog = screen.getByRole("dialog")

    expect(dialog).toHaveClass("review-deck-dialog")
    expect(dialog).not.toHaveClass("practice-settings")
    expect(dialog.className).toContain("sm:w-[min(540px,calc(100vw_-_2rem))]")

    const heading = within(dialog).getByRole("heading", { name: "Review Deck · Words" })
    expect(heading).toHaveClass("font-hand", "text-2xl")

    const subtitle = within(dialog).getByText("1 item (1 saved · 0 missed)")
    expect(subtitle).toHaveClass("text-sm")

    const globalsCss = readFileSync(resolve(import.meta.dir, "../../../../app/globals.css"), "utf8")
    expect(globalsCss).toMatch(/\[data-theme\^="notebook"\]\s+\.review-deck-dialog\s*\{[^}]*border:\s*1px\s+solid\s+var\(--nb-hair\)/)
    expect(globalsCss).toMatch(/\[data-theme\^="notebook"\]\s+\.review-deck-dialog\s*\{[^}]*border-radius:\s*20px\s+20px\s+0\s+0/)
    expect(globalsCss).toMatch(/@media\s*\(min-width:\s*640px\)\s*\{[^}]*\[data-theme\^="notebook"\]\s+\.review-deck-dialog\s*\{[^}]*border-radius:\s*20px/)
    expect(globalsCss).toMatch(/\[data-theme\^="notebook"\]\s+\.review-deck-dialog\s*>\s*footer\s*\{[^}]*background:\s*var\(--background\)/)
    expect(globalsCss).toMatch(/\[data-theme\^="notebook"\]\s+\.review-deck-dialog\s+button\[aria-pressed="true"\][\s\S]*?border:\s*1\.5px\s+solid\s+var\(--primary\)/)
    expect(globalsCss).toMatch(/\[data-theme\^="notebook"\]\s+\.review-deck-dialog\s+button\[aria-checked="true"\][\s\S]*?border:\s*1\.5px\s+solid\s+var\(--primary\)/)
    expect(globalsCss).not.toMatch(/\.review-deck-dialog[^{]*\{[^}]*counter-reset:\s*worksheet/)
    expect(globalsCss).not.toMatch(/\.review-deck-dialog[^{]*h3::before/)
  })

  it("applies 44px minimum touch targets to close, deck tabs, filter pills, remove buttons, footer actions, and error notice controls", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("kanji", kanji("水", "みず", "water"), "missed", 2)

    renderDialog({ inProgress: true })
    const dialog = screen.getByRole("dialog")

    const assertAtLeast44 = (el: HTMLElement) => {
      const hasMinHeight = /\b(?:size-11|min-h-11)\b/.test(el.className)
      expect(hasMinHeight, `Expected >=44px target class on "${el.getAttribute("aria-label") || el.textContent}", got "${el.className}"`).toBe(true)
    }

    assertAtLeast44(within(dialog).getByRole("button", { name: "Close review deck" }))
    assertAtLeast44(within(dialog).getByRole("radio", { name: "Words (1)" }))
    assertAtLeast44(within(dialog).getByRole("radio", { name: "Kanji (1)" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "All (1)" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Saved (1)" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Missed (0)" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Remove れんしゅう from review deck" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Clear deck" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Review now (1)" }))

    // Check clear confirmation footer buttons
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear deck" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Yes, clear deck" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Cancel" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))

    // Check start confirmation footer buttons
    fireEvent.click(within(dialog).getByRole("button", { name: "Review now (1)" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "End session & review" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Cancel" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))

    // Check kanji remove button
    fireEvent.click(within(dialog).getByRole("radio", { name: "Kanji (1)" }))
    assertAtLeast44(within(dialog).getByRole("button", { name: "Remove 水 from review deck" }))

    // Check embedded error notice Retry and Dismiss buttons
    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })
    try {
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove 水 from review deck" }))
      const notice = within(dialog).getByTestId("review-deck-storage-error")
      assertAtLeast44(within(notice).getByRole("button", { name: "Retry" }))
      assertAtLeast44(within(notice).getByRole("button", { name: "Dismiss storage warning" }))
    } finally {
      setMock.restore()
    }
  })

  it("shows overflow scroll cue, resets scroll on deck and filter switch, and nudges focused rows clear of the cue", async () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)
    saveReviewItem("words", word("こきゃく", "kokyaku", "customer"), "missed", 2)
    saveReviewItem("kanji", kanji("水", "みず", "water"), "saved", 3)

    renderDialog()
    const dialog = screen.getByRole("dialog")
    const scrollContainer = dialog.querySelector(".overflow-y-auto") as HTMLDivElement | null
    expect(scrollContainer).not.toBeNull()
    if (!scrollContainer) return

    expect(scrollContainer.className).toContain("scroll-pb-16")

    Object.defineProperty(scrollContainer, "scrollHeight", { value: 900, configurable: true })
    Object.defineProperty(scrollContainer, "clientHeight", { value: 300, configurable: true })
    Object.defineProperty(scrollContainer, "scrollTop", { value: 0, writable: true, configurable: true })

    await act(async () => {
      fireEvent.scroll(scrollContainer)
    })
    expect(within(dialog).getByTestId("review-deck-scroll-cue")).toBeTruthy()

    // Keyboard focus on a row button overlapping the bottom cue nudges scrollTop
    const removeButton = within(dialog).getByRole("button", { name: "Remove こきゃく from review deck" })
    scrollContainer.getBoundingClientRect = () => ({
      top: 100,
      bottom: 400,
      left: 0,
      right: 500,
      width: 500,
      height: 300,
      x: 0,
      y: 100,
      toJSON: () => {},
    })
    removeButton.getBoundingClientRect = () => ({
      top: 340,
      bottom: 384,
      left: 420,
      right: 464,
      width: 44,
      height: 44,
      x: 420,
      y: 340,
      toJSON: () => {},
    })

    await act(async () => {
      fireEvent.focus(removeButton)
    })
    expect(scrollContainer.scrollTop).toBeGreaterThan(0)

    // Scrolling to the bottom hides the cue
    scrollContainer.scrollTop = 600
    await act(async () => {
      fireEvent.scroll(scrollContainer)
    })
    expect(within(dialog).queryByTestId("review-deck-scroll-cue")).toBeNull()

    // Switching filter resets scrollTop to 0
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Saved (1)" }))
    })
    expect(scrollContainer.scrollTop).toBe(0)

    // Scroll again, then switching deck resets scrollTop to 0
    scrollContainer.scrollTop = 250
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("radio", { name: "Kanji (1)" }))
    })
    expect(scrollContainer.scrollTop).toBe(0)
  })

  it("scopes Reader study dock footer padding to the site footer so the dialog footer has no extra dock clearance", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)

    const dock = document.createElement("section")
    dock.setAttribute("data-study-dock-active", "true")
    const siteFooter = document.createElement("footer")
    siteFooter.setAttribute("data-site-footer", "")
    document.body.append(dock, siteFooter)

    try {
      renderDialog({ kind: "words" })
      const dialog = screen.getByRole("dialog")
      const dialogFooter = dialog.querySelector("footer")
      expect(dialogFooter).not.toBeNull()
      expect(dialogFooter?.hasAttribute("data-site-footer")).toBe(false)

      const globalsCss = readFileSync(resolve(import.meta.dir, "../../../../app/globals.css"), "utf8")
      expect(globalsCss).toContain('body:has([data-study-dock-active="true"]) footer[data-site-footer]')
      expect(globalsCss).not.toMatch(/body:has\(\[data-study-dock-active="true"\]\)\s+footer\s*\{/)

      expect(siteFooter.matches('body:has([data-study-dock-active="true"]) footer[data-site-footer]')).toBe(true)
      expect(dialogFooter?.matches('body:has([data-study-dock-active="true"]) footer[data-site-footer]')).toBe(false)
    } finally {
      dock.remove()
      siteFooter.remove()
    }
  })

  it("allows dialog vertical scrolling on short viewports without clipping the list or footer", () => {
    saveReviewItem("words", word("れんしゅう", "renshuu", "practice"), "saved", 1)

    renderDialog()
    const dialog = screen.getByRole("dialog")

    expect(dialog).toHaveClass("overflow-y-auto", "overflow-x-hidden", "overscroll-contain")
    expect(dialog).not.toHaveClass("overflow-hidden")

    const scrollContainer = dialog.querySelector(".overflow-y-auto") as HTMLDivElement | null
    expect(scrollContainer).not.toBeNull()
    expect(scrollContainer?.className).toContain("[@media(max-height:520px)]:overflow-y-visible")
    expect(scrollContainer?.parentElement?.className).toContain("min-h-24")
    expect(scrollContainer?.parentElement?.className).toContain("[@media(max-height:520px)]:flex-none")

    const globalsCss = readFileSync(resolve(import.meta.dir, "../../../../app/globals.css"), "utf8")
    expect(globalsCss).toMatch(/\[data-theme\^="notebook"\]\s+\.review-deck-dialog\s*\{[^}]*overflow-y:\s*auto/)
  })
})
