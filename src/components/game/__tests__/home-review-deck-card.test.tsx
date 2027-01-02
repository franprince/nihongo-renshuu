import { afterEach, describe, expect, it, mock } from "bun:test"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { I18nProvider, type Language } from "@/lib/i18n"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import { saveReviewItem } from "@/lib/review-deck"
import type { WordQuestion } from "@/lib/japanese/words"
import type { KanjiEntry } from "@/types/japanese"
import { HomeReviewDeckCard } from "../home-review-deck-card"

const startReviewMock = mock()

afterEach(() => {
  cleanup()
  localStorage.clear()
  startReviewMock.mockClear()
})

const word = (kana: string, romaji: string): WordQuestion => ({
  word: { kana, romaji, type: "hiragana", groups: [] },
  options: null,
})

const kanji = (char: string): KanjiEntry => ({
  char,
  reading: "みず",
  meaning_en: "water",
  jlpt: "jlpt-n5",
})

function renderHomeCard(lang: Language = "en") {
  return render(
    <I18nProvider initialLang={lang}>
      <LiveAnnouncerProvider>
        <HomeReviewDeckCard onStartReview={startReviewMock} />
      </LiveAnnouncerProvider>
    </I18nProvider>,
  )
}

describe("HomeReviewDeckCard", () => {
  it("stays hidden when no review items exist", async () => {
    await act(async () => { renderHomeCard() })
    expect(screen.queryByTestId("home-review-deck-card")).toBeNull()
  })

  it("renders word and kanji launch links and opens the manager dialog when items exist", async () => {
    saveReviewItem("words", word("れんしゅう", "renshuu"), "saved", 1)
    saveReviewItem("words", word("ぎゅう", "gyuu"), "missed", 2)
    saveReviewItem("kanji", kanji("水"), "saved", 3)

    await act(async () => { renderHomeCard("en") })

    const card = screen.getByTestId("home-review-deck-card")
    expect(within(card).getByText("Review Deck")).toBeTruthy()
    expect(within(card).getByText("3 items ready to review")).toBeTruthy()
    expect(within(card).getByTestId("review-deck-saved-badge").textContent).toBe("2 saved")
    expect(within(card).getByTestId("review-deck-missed-badge").textContent).toBe("1 missed")

    const wordsLink = within(card).getByRole("link", { name: "Practice words (2)" })
    expect(wordsLink.getAttribute("href")).toBe("/words?review=1")

    const kanjiLink = within(card).getByRole("link", { name: "Practice kanji (1)" })
    expect(kanjiLink.getAttribute("href")).toBe("/kanji?review=1")

    fireEvent.click(within(card).getByRole("button", { name: "Manage" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("Review Deck · Words")).toBeTruthy()
  })

  it("uses singular subtitle copy in Spanish and shows only the saved badge for a saved-only deck", async () => {
    saveReviewItem("kanji", kanji("水"), "saved", 1)

    await act(async () => { renderHomeCard("es") })

    const card = screen.getByTestId("home-review-deck-card")
    expect(within(card).getByText("1 elemento para repasar")).toBeTruthy()
    expect(within(card).getByTestId("review-deck-saved-badge").textContent).toBe("1 guardado")
    expect(within(card).queryByTestId("review-deck-missed-badge")).toBeNull()
    expect(within(card).getByRole("link", { name: "Practicar kanji (1)" }).getAttribute("href")).toBe("/kanji?review=1")
  })

  it("shows only the missed badge and neutral copy for a missed-only deck", async () => {
    saveReviewItem("words", word("ぎゅう", "gyuu"), "missed", 1)

    await act(async () => { renderHomeCard("en") })

    const card = screen.getByTestId("home-review-deck-card")
    expect(within(card).getByText("1 item ready to review")).toBeTruthy()
    expect(within(card).getByTestId("review-deck-missed-badge").textContent).toBe("1 missed")
    expect(within(card).queryByTestId("review-deck-saved-badge")).toBeNull()
  })

  it("forwards the selected source filter from ReviewDeckManagerDialog to onStartReview", async () => {
    saveReviewItem("words", word("れんしゅう", "renshuu"), "saved", 1)
    saveReviewItem("words", word("ぎゅう", "gyuu"), "missed", 2)

    await act(async () => { renderHomeCard("en") })

    const card = screen.getByTestId("home-review-deck-card")
    fireEvent.click(within(card).getByRole("button", { name: "Manage" }))
    const dialog = await screen.findByRole("dialog")

    fireEvent.click(within(dialog).getByRole("button", { name: "Missed (1)" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Review missed (1)" }))

    expect(startReviewMock).toHaveBeenCalledWith("words", "missed")
  })
})
