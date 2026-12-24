import { afterEach, describe, expect, it } from "bun:test"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nProvider } from "@/lib/i18n"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import type { KanjiEntry } from "@/lib/japanese/kanji"
import type { WordQuestion } from "@/lib/japanese/words"
import { readReviewDeck } from "@/lib/review-deck"
import { mockLocalStorageSetItem } from "@/test-utils/mock-storage"
import {
  ReviewDeckSaveButton,
  type ReviewDeckSaveButtonVariant,
} from "../review-deck-save-button"

const sampleWordQuestion: WordQuestion = {
  word: {
    kana: "としょかん",
    kanji: "図書館",
    romaji: "toshokan",
    type: "hiragana",
    groups: ["ta"],
    meaning: "library",
    meaningLang: "en",
  },
  options: null,
}

const sampleKanjiEntry: KanjiEntry = {
  char: "日",
  reading: "にち",
  meaning_en: "sun",
  meaning_es: "sol",
  jlpt: "jlpt-n5",
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe("ReviewDeckSaveButton", () => {
  for (const variant of ["default", "icon", "pill"] as const satisfies readonly ReviewDeckSaveButtonVariant[]) {
    it(`toggles saved state, attributes, and polite announcements for variant="${variant}"`, () => {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <ReviewDeckSaveButton kind="words" question={sampleWordQuestion} variant={variant} />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const button = screen.getByRole("button", { name: "Save to review" })
      expect(button).not.toHaveAttribute("aria-pressed")
      if (variant === "icon") {
        expect(button.getAttribute("aria-label")).toBe("Save to review")
        expect(button.getAttribute("title")).toBe("Save to review")
        expect(button.querySelector("span")).toBeNull()
      } else {
        expect(button.getAttribute("aria-label")).toBeNull()
        expect(button.getAttribute("title")).toBeNull()
        expect(button.querySelector("span")?.textContent).toBe("Save to review")
      }

      fireEvent.click(button)

      expect(button).not.toHaveAttribute("aria-pressed")
      expect(screen.getByRole("button", { name: "Remove from review" })).toBe(button)
      if (variant === "icon") {
        expect(button.getAttribute("aria-label")).toBe("Remove from review")
        expect(button.getAttribute("title")).toBe("Remove from review")
      } else {
        expect(button.querySelector("span")?.textContent).toBe("Remove from review")
      }
      expect(readReviewDeck("words")).toHaveLength(1)

      const politeAfterSave = Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]'))
        .map((el) => el.textContent)
        .join(" ")
      expect(politeAfterSave).toContain("Saved to review")

      fireEvent.click(button)

      expect(button).not.toHaveAttribute("aria-pressed")
      expect(screen.getByRole("button", { name: "Save to review" })).toBe(button)
      expect(readReviewDeck("words")).toHaveLength(0)

      const politeAfterRemove = Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]'))
        .map((el) => el.textContent)
        .join(" ")
      expect(politeAfterRemove).toContain("Removed from review")
    })
  }

  it("renders localized labels in Spanish and Japanese for kanji entries", async () => {
    const cases = [
      { lang: "es" as const, save: "Guardar para repasar", remove: "Quitar del repaso" },
      { lang: "ja" as const, save: "復習に保存", remove: "復習から削除" },
    ]

    for (const { lang, save, remove } of cases) {
      cleanup()
      localStorage.clear()
      render(
        <I18nProvider initialLang={lang}>
          <LiveAnnouncerProvider>
            <ReviewDeckSaveButton kind="kanji" question={sampleKanjiEntry} variant="pill" />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const button = await screen.findByRole("button", { name: save })
      expect(button).not.toHaveAttribute("aria-pressed")

      fireEvent.click(button)

      expect(button).not.toHaveAttribute("aria-pressed")
      expect(screen.getByRole("button", { name: remove })).toBe(button)
      expect(readReviewDeck("kanji")).toHaveLength(1)
    }
  })

  it("keeps Save to review label without aria-pressed and announces storage errors assertively", () => {
    const errorCases = [
      {
        errorName: "QuotaExceededError",
        expectedText: "Could not save your review deck because browser storage is full.",
      },
      {
        errorName: "SecurityError",
        expectedText: "Could not save your review deck because browser storage is unavailable.",
      },
    ]

    for (const { errorName, expectedText } of errorCases) {
      cleanup()
      localStorage.clear()

      const err = new Error(errorName)
      err.name = errorName
      const setMock = mockLocalStorageSetItem(() => {
        throw err
      })

      try {
        const { container } = render(
          <I18nProvider initialLang="en">
            <LiveAnnouncerProvider>
              <ReviewDeckSaveButton kind="kanji" question={sampleKanjiEntry} />
            </LiveAnnouncerProvider>
          </I18nProvider>,
        )

        const button = screen.getByRole("button", { name: "Save to review" })
        fireEvent.click(button)

        expect(button).not.toHaveAttribute("aria-pressed")
        expect(screen.getByRole("button", { name: "Save to review" })).toBe(button)
        expect(screen.queryByText("Saved to review")).toBeNull()
        const assertiveText = Array.from(container.querySelectorAll('[data-live-announcer] [role="alert"]'))
          .map((el) => el.textContent)
          .join(" ")
        expect(assertiveText).toContain(expectedText)
      } finally {
        setMock.restore()
      }
    }
  })
})
