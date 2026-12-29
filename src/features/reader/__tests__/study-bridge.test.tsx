import { readFileSync } from "node:fs"
import path from "node:path"
import { Profiler } from "react"
import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from "bun:test"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import ts from "typescript"
import { I18nProvider } from "@/lib/i18n"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import { StudyBridgeBar } from "../components/StudyBridgeBar"
import { EntryCard, SegmentCard } from "../components/WordCard"
import { KanjiDetails } from "../components/KanjiSheet"
import { evaluateWordAnswer } from "@/lib/japanese/words"
import { readReviewDeck, REVIEW_DECK_EVENT, saveReviewItem } from "@/lib/review-deck"
import { mockLocalStorageSetItem } from "@/test-utils/mock-storage"
import type { Segment } from "../lib/analyze"
import * as dictionary from "../lib/dictionary"
import type { Word } from "../lib/dictionary"
import { vi } from "./vi"

beforeAll(() => {
  vi.spyOn(dictionary, "getKanji").mockImplementation((char) => char === "私" ? {
    char, meanings: ["I", "private"], onyomi: ["シ"], kunyomi: ["わたし"], strokeCount: 7, grade: 6, jlpt: "N4",
  } : undefined)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

afterAll(() => {
  vi.restoreAllMocks()
})

const sampleWord: Word = {
  id: 1,
  kanji: ["図書館"],
  kana: ["としょかん"],
  common: true,
  jlpt: "N5",
  senses: [{ pos: ["noun"], glosses: ["library"], notes: [] }],
}

describe("Text Analyzer study bridge & review deck toggles", () => {
  it("toggles Save to review on EntryCard and updates StudyBridgeBar counts immediately", () => {
    render(
      <I18nProvider initialLang="en">
        <StudyBridgeBar fromModule="words" />
        <EntryCard word={sampleWord} onKanji={() => {}} />
      </I18nProvider>,
    )

    expect(screen.getByRole("link", { name: /Back to Words Practice/i }).getAttribute("href")).toBe("/words")
    expect(screen.queryByText("Review Deck · 0")).toBeNull()

    const saveBtn = screen.getByRole("button", { name: "Save to review" })
    expect(saveBtn).not.toHaveAttribute("aria-pressed")
    expect(saveBtn.getAttribute("title")).toBe("Save to review")
    fireEvent.click(saveBtn)

    expect(saveBtn).not.toHaveAttribute("aria-pressed")
    expect(screen.getByRole("button", { name: "Remove from review" })).toBe(saveBtn)
    expect(saveBtn.getAttribute("title")).toBe("Remove from review")
    expect(screen.getByText("Review Deck · 1")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Practice words (1)" }).getAttribute("href")).toBe("/words?review=1")
    expect(readReviewDeck("words")).toHaveLength(1)
  })

  it("omits the empty Review Deck counter when StudyBridgeBar is opened from Kanji Practice", () => {
    render(
      <I18nProvider initialLang="en">
        <StudyBridgeBar fromModule="kanji" />
      </I18nProvider>,
    )

    expect(screen.getByRole("link", { name: /Back to Kanji Practice/i }).getAttribute("href")).toBe("/kanji")
    expect(screen.queryByText("Review Deck · 0")).toBeNull()
    expect(screen.queryByRole("link", { name: /Practice words/i })).toBeNull()
    expect(screen.queryByRole("link", { name: /Practice kanji/i })).toBeNull()
  })

  it("toggles Save to review on KanjiDetails and surfaces Practice saved kanji link", () => {
    render(
      <I18nProvider initialLang="en">
        <StudyBridgeBar fromModule="kanji" />
        <KanjiDetails char="私" onKanji={() => {}} onClose={() => {}} />
      </I18nProvider>,
    )

    expect(screen.getByRole("link", { name: /Back to Kanji Practice/i }).getAttribute("href")).toBe("/kanji")
    expect(screen.queryByText("Review Deck · 0")).toBeNull()
    expect(screen.queryByRole("link", { name: /Practice saved kanji/i })).toBeNull()

    const saveBtn = screen.getByRole("button", { name: "Save to review" })
    const closeBtn = screen.getByRole("button", { name: "Close" })
    expect(saveBtn.parentElement).not.toBe(closeBtn.parentElement)
    expect(saveBtn).not.toHaveAttribute("aria-pressed")

    fireEvent.click(saveBtn)

    expect(saveBtn).not.toHaveAttribute("aria-pressed")
    expect(screen.getByRole("button", { name: "Remove from review" })).toBe(saveBtn)
    expect(screen.getByRole("link", { name: /Practice saved kanji/i }).getAttribute("href")).toBe("/kanji?review=1")
    expect(screen.getByRole("link", { name: "Practice kanji (1)" }).getAttribute("href")).toBe("/kanji?review=1")
    expect(readReviewDeck("kanji")).toHaveLength(1)

    fireEvent.click(saveBtn)

    expect(saveBtn).not.toHaveAttribute("aria-pressed")
    expect(screen.getByRole("button", { name: "Save to review" })).toBe(saveBtn)
    expect(screen.queryByText("Review Deck · 0")).toBeNull()
    expect(readReviewDeck("kanji")).toHaveLength(0)
  })

  it("switches localized save and remove labels in Spanish and Japanese on EntryCard and KanjiDetails", async () => {
    const cases = [
      { lang: "es" as const, save: "Guardar para repasar", remove: "Quitar del repaso" },
      { lang: "ja" as const, save: "復習に保存", remove: "復習から削除" },
    ]

    for (const { lang, save, remove } of cases) {
      cleanup()
      localStorage.clear()
      render(
        <I18nProvider initialLang={lang}>
          <EntryCard word={sampleWord} onKanji={() => {}} />
          <KanjiDetails char="私" onKanji={() => {}} />
        </I18nProvider>,
      )

      const buttons = await screen.findAllByRole("button", { name: save })
      expect(buttons).toHaveLength(2)
      const [wordSaveBtn, kanjiSaveBtn] = buttons as [HTMLElement, HTMLElement]
      expect(wordSaveBtn).not.toHaveAttribute("aria-pressed")
      expect(wordSaveBtn.getAttribute("title")).toBe(save)
      expect(kanjiSaveBtn).not.toHaveAttribute("aria-pressed")

      fireEvent.click(wordSaveBtn)
      fireEvent.click(kanjiSaveBtn)

      const removeButtons = screen.getAllByRole("button", { name: remove })
      expect(removeButtons).toHaveLength(2)
      expect(wordSaveBtn).not.toHaveAttribute("aria-pressed")
      expect(wordSaveBtn.getAttribute("title")).toBe(remove)
      expect(kanjiSaveBtn).not.toHaveAttribute("aria-pressed")

      fireEvent.click(wordSaveBtn)
      fireEvent.click(kanjiSaveBtn)

      expect(screen.getAllByRole("button", { name: save })).toHaveLength(2)
      expect(wordSaveBtn).not.toHaveAttribute("aria-pressed")
      expect(wordSaveBtn.getAttribute("title")).toBe(save)
      expect(kanjiSaveBtn).not.toHaveAttribute("aria-pressed")
    }
  })

  it("stores contextual particle romaji (wa, e, o) from SegmentCard and passes guess-mode grading", () => {
    const particles: Array<{ kana: string; romaji: string; rawRomaji: string; gloss: string }> = [
      { kana: "は", romaji: "wa", rawRomaji: "ha", gloss: "topic marker" },
      { kana: "へ", romaji: "e", rawRomaji: "he", gloss: "direction marker" },
      { kana: "を", romaji: "o", rawRomaji: "wo", gloss: "object marker" },
    ]

    for (const [index, particle] of particles.entries()) {
      cleanup()
      localStorage.clear()
      const segment: Segment = {
        index,
        type: "word",
        surface: particle.kana,
        reading: particle.kana,
        romaji: particle.romaji,
        base: particle.kana,
        posLabel: "particle",
        furigana: [{ text: particle.kana }],
        entries: [
          {
            id: 200 + index,
            kanji: [],
            kana: [particle.kana],
            common: true,
            jlpt: "N5",
            senses: [{ pos: ["particle"], glosses: [particle.gloss], notes: [] }],
          },
        ],
        parts: [],
      }

      render(
        <I18nProvider initialLang="en">
          <SegmentCard segment={segment} onKanji={() => {}} />
        </I18nProvider>,
      )

      const saveBtn = screen.getByRole("button", { name: "Save to review" })
      fireEvent.click(saveBtn)
      expect(screen.getByRole("button", { name: "Remove from review" })).toBe(saveBtn)

      const deck = readReviewDeck("words")
      expect(deck).toHaveLength(1)
      const savedWord = deck[0]!.question.word!
      expect(savedWord.kana).toBe(particle.kana)
      expect(savedWord.romaji).toBe(particle.romaji)

      const guessCorrect = evaluateWordAnswer(savedWord, particle.romaji, "guess")
      expect("isCorrect" in guessCorrect && guessCorrect.isCorrect).toBe(true)

      const guessRaw = evaluateWordAnswer(savedWord, particle.rawRomaji, "guess")
      expect("isCorrect" in guessRaw && guessRaw.isCorrect).toBe(false)
    }
  })

  it("keeps dictionary-form kana and romaji when saving a conjugated verb from SegmentCard", () => {
    const segment: Segment = {
      index: 0,
      type: "word",
      surface: "食べました",
      reading: "たべました",
      romaji: "tabemashita",
      base: "食べる",
      posLabel: "verb",
      furigana: [{ text: "食", rt: "た" }, { text: "べました" }],
      entries: [
        {
          id: 300,
          kanji: ["食べる"],
          kana: ["たべる"],
          common: true,
          jlpt: "N5",
          senses: [{ pos: ["ichidan verb"], glosses: ["to eat"], notes: [] }],
        },
      ],
      parts: [
        { surface: "食べ", base: "食べる" },
        { surface: "まし", base: "ます", note: "polite" },
        { surface: "た", base: "た", note: "past" },
      ],
    }

    render(
      <I18nProvider initialLang="en">
        <SegmentCard segment={segment} onKanji={() => {}} />
      </I18nProvider>,
    )

    fireEvent.click(screen.getByRole("button", { name: "Save to review" }))

    const deck = readReviewDeck("words")
    expect(deck).toHaveLength(1)
    expect(deck[0]!.question.word).toMatchObject({
      kana: "たべる",
      kanji: "食べる",
      romaji: "taberu",
    })
  })

  it("hides Save to review for a kanji the dictionary does not know", () => {
    render(
      <I18nProvider initialLang="en">
        <KanjiDetails char="龘" onKanji={() => {}} />
      </I18nProvider>,
    )

    expect(screen.queryByRole("button", { name: "Save to review" })).toBeNull()
  })

  it("offers no Save to review for a word without a kana reading", () => {
    render(
      <I18nProvider initialLang="en">
        <EntryCard word={{ ...sampleWord, kana: ["ABC"] }} onKanji={() => {}} />
      </I18nProvider>,
    )

    expect(screen.queryByRole("button", { name: "Save to review" })).toBeNull()
  })

  it("shares one window listener hub across many EntryCards and re-renders only the toggled card", () => {
    const words: Word[] = Array.from({ length: 40 }, (_, i) => ({
      id: 100 + i,
      kanji: [`詞${i}`],
      kana: [`ことば${"あ".repeat(i + 1)}`],
      common: true,
      jlpt: "N5",
      senses: [{ pos: ["noun"], glosses: [`word ${i}`], notes: [] }],
    }))
    const onKanji = () => {}

    const updatesByCard = new Map<string, number>()
    const onRender = (id: string, phase: "mount" | "update" | "nested-update") => {
      if (phase !== "mount") {
        updatesByCard.set(id, (updatesByCard.get(id) ?? 0) + 1)
      }
    }

    const { rerender } = render(<I18nProvider initialLang="en">{null}</I18nProvider>)

    const addSpy = vi.spyOn(window, "addEventListener")
    const removeSpy = vi.spyOn(window, "removeEventListener")
    const isDeckEvent = (type: string) => type === "storage" || type === REVIEW_DECK_EVENT

    rerender(
      <I18nProvider initialLang="en">
        {words.map((word) => (
          <Profiler key={word.id} id={`card-${word.id}`} onRender={onRender}>
            <EntryCard word={word} onKanji={onKanji} />
          </Profiler>
        ))}
      </I18nProvider>,
    )

    const attachedOnMount = addSpy.mock.calls.filter(([type]) => isDeckEvent(String(type)))
    expect(attachedOnMount).toHaveLength(2)

    let getItemCalls = 0
    const realStorage = window.localStorage
    const storageDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage")
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: new Proxy(realStorage, {
        get(target, prop, receiver) {
          if (prop === "getItem") {
            return (key: string) => {
              getItemCalls++
              return target.getItem(key)
            }
          }
          const value = Reflect.get(target, prop, receiver)
          return typeof value === "function" ? value.bind(target) : value
        },
      }),
    })

    const parseSpy = vi.spyOn(JSON, "parse")

    let keySetRebuilds = 0
    const OriginalSet = globalThis.Set
    globalThis.Set = class TrackedSet<T> extends OriginalSet<T> {
      constructor(iterable?: Iterable<T> | null) {
        super(iterable)
        if (Array.isArray(iterable) && iterable.some((v) => typeof v === "string" && v.startsWith("hiragana:"))) {
          keySetRebuilds++
        }
      }
    } as SetConstructor

    const saveButtons = screen.getAllByRole("button", { name: "Save to review" })
    expect(saveButtons).toHaveLength(40)

    let secondClickUpdates: Array<[string, number]> = []
    let secondClickKeySetRebuilds = 0
    let warmGetItemCalls = 0
    let warmParseCalls = 0
    try {
      fireEvent.click(saveButtons[0]!)
      expect(screen.getByRole("button", { name: "Remove from review" })).toBe(saveButtons[0]!)
      expect(saveButtons[0]!).not.toHaveAttribute("aria-pressed")
      expect(saveButtons[1]!.getAttribute("aria-label")).toBe("Save to review")
      expect(saveButtons[1]!).not.toHaveAttribute("aria-pressed")
      expect(Array.from(updatesByCard.entries())).toEqual([["card-100", 1]])
      expect(keySetRebuilds).toBe(1)
      expect(getItemCalls).toBe(1)
      expect(parseSpy).not.toHaveBeenCalled()

      // Clicking a second card while the deck is warm must also re-render only that card,
      // rebuild the keySet once, and perform 1 getItem and 0 JSON.parse calls
      updatesByCard.clear()
      const keySetRebuildsBeforeSecondClick = keySetRebuilds
      getItemCalls = 0
      parseSpy.mockClear()
      fireEvent.click(saveButtons[1]!)
      secondClickUpdates = Array.from(updatesByCard.entries())
      secondClickKeySetRebuilds = keySetRebuilds - keySetRebuildsBeforeSecondClick
      warmGetItemCalls = getItemCalls
      warmParseCalls = parseSpy.mock.calls.length
    } finally {
      parseSpy.mockRestore()
      globalThis.Set = OriginalSet
      if (storageDescriptor) {
        Object.defineProperty(window, "localStorage", storageDescriptor)
      }
    }

    expect(screen.getAllByRole("button", { name: "Remove from review" })).toEqual([saveButtons[0]!, saveButtons[1]!])
    expect(saveButtons[0]!).not.toHaveAttribute("aria-pressed")
    expect(saveButtons[1]!).not.toHaveAttribute("aria-pressed")
    expect(saveButtons[2]!.getAttribute("aria-label")).toBe("Save to review")
    expect(saveButtons[2]!).not.toHaveAttribute("aria-pressed")
    expect(secondClickUpdates).toEqual([["card-101", 1]])
    expect(secondClickKeySetRebuilds).toBe(1)
    expect(keySetRebuilds).toBe(2)
    // 1 read inside toggleReviewItem + 0 reads inside the shared hub handler (enriched event payload)
    expect(warmGetItemCalls).toBe(1)
    expect(warmParseCalls).toBe(0)

    rerender(<I18nProvider initialLang="en">{null}</I18nProvider>)

    const detachedOnUnmount = removeSpy.mock.calls.filter(([type]) => isDeckEvent(String(type)))
    expect(detachedOnUnmount).toHaveLength(2)
    addSpy.mockRestore()
    removeSpy.mockRestore()

    // Clearing localStorage while unmounted must be picked up on the next mount
    localStorage.clear()
    rerender(
      <I18nProvider initialLang="en">
        <EntryCard word={words[0]!} onKanji={onKanji} />
      </I18nProvider>,
    )
    expect(screen.getByRole("button", { name: "Save to review" })).not.toHaveAttribute("aria-pressed")
  })

  it("keeps bookmark unselected, announces assertively, and renders a dismissible notice in StudyBridgeBar when EntryCard or KanjiDetails write fails", () => {
    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    let currentError: Error = quotaErr
    const setMock = mockLocalStorageSetItem(() => {
      throw currentError
    })

    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <StudyBridgeBar />
            <EntryCard word={sampleWord} onKanji={() => {}} />
            <KanjiDetails char="私" onKanji={() => {}} onClose={() => {}} />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const saveButtons = screen.getAllByRole("button", { name: "Save to review" })
      expect(saveButtons).toHaveLength(2)

      // WordCard save fails
      fireEvent.click(saveButtons[0]!)
      expect(saveButtons[0]!).not.toHaveAttribute("aria-pressed")
      expect(screen.getAllByRole("button", { name: "Save to review" })).toContain(saveButtons[0]!)
      expect(screen.queryByText("Saved to review")).toBeNull()
      const notice = screen.getByTestId("review-deck-storage-error")
      expect(notice.textContent).toContain("Could not save your review deck because browser storage is full.")
      const assertiveText = Array.from(container.querySelectorAll('[data-live-announcer] [role="alert"]'))
        .map((el) => el.textContent)
        .join(" ")
      expect(assertiveText).toContain("Could not save your review deck because browser storage is full.")

      // Dismiss clears the StudyBridgeBar notice
      fireEvent.click(screen.getByRole("button", { name: "Dismiss storage warning" }))
      expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()

      // KanjiDetails save fails with SecurityError
      const securityErr = new Error("blocked")
      securityErr.name = "SecurityError"
      currentError = securityErr
      fireEvent.click(saveButtons[1]!)
      expect(saveButtons[1]!).not.toHaveAttribute("aria-pressed")
      expect(screen.getAllByRole("button", { name: "Save to review" })).toContain(saveButtons[1]!)
      expect(screen.queryByText("Saved to review")).toBeNull()
      expect(screen.getByTestId("review-deck-storage-error").textContent).toContain(
        "Could not save your review deck because browser storage is unavailable.",
      )
    } finally {
      setMock.restore()
    }
  })

  it("renders a Manage button in StudyBridgeBar when deck has items, opens ReviewDeckManagerDialog, and routes filtered launches", async () => {
    saveReviewItem("words", { word: { kana: "わたし", kanji: "私", romaji: "watashi", type: "hiragana", groups: [], meaning: "I; me" }, options: null }, "saved", 1)
    saveReviewItem("words", { word: { kana: "ぎゅう", romaji: "gyuu", type: "hiragana", groups: [], meaning: "beef" }, options: null }, "missed", 2)

    const onNavigate = mock()
    render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <StudyBridgeBar onNavigate={onNavigate} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    const manageBtn = screen.getByRole("button", { name: "Manage" })
    fireEvent.click(manageBtn)

    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("Review Deck · Words")).toBeTruthy()

    // Filter to Saved (1) and launch -> routes to /words?review=1&source=saved
    fireEvent.click(within(dialog).getByRole("button", { name: "Saved (1)" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Review saved (1)" }))
    expect(onNavigate).toHaveBeenCalledWith("/words?review=1&source=saved")

    // Reopen, switch to All (2), and launch -> routes to /words?review=1
    fireEvent.click(screen.getByRole("button", { name: "Manage" }))
    const dialog2 = await screen.findByRole("dialog")
    fireEvent.click(within(dialog2).getByRole("button", { name: "Review now (2)" }))
    expect(onNavigate).toHaveBeenCalledWith("/words?review=1")
  })

  it("hides the Manage button in StudyBridgeBar when deck is empty", () => {
    render(
      <I18nProvider initialLang="en">
        <StudyBridgeBar fromModule="words" />
      </I18nProvider>,
    )

    expect(screen.queryByRole("button", { name: "Manage" })).toBeNull()
  })

  it("moves focus to the back link when dismissing a storage error in StudyBridgeBar with fromModule", async () => {
    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })

    try {
      render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <main id="main-content" tabIndex={-1}>
              <StudyBridgeBar fromModule="words" />
              <EntryCard word={sampleWord} onKanji={() => {}} />
            </main>
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      fireEvent.click(screen.getByRole("button", { name: "Save to review" }))
      await new Promise((resolve) => setTimeout(resolve, 0))
      const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
      dismissBtn.focus()
      fireEvent.click(dismissBtn)

      expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()
      await waitFor(() => {
        expect(
          document.activeElement === screen.getByRole("link", { name: /Back to Words Practice/i }),
        ).toBe(true)
      })
    } finally {
      setMock.restore()
    }
  })

  it("moves focus to Manage button when dismissing a storage error in StudyBridgeBar with saved items and no fromModule", async () => {
    saveReviewItem("words", { word: { kana: "わたし", kanji: "私", romaji: "watashi", type: "hiragana", groups: [], meaning: "I; me" }, options: null }, "saved", 1)

    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })

    try {
      render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <main id="main-content" tabIndex={-1}>
              <StudyBridgeBar />
              <EntryCard word={sampleWord} onKanji={() => {}} />
            </main>
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      fireEvent.click(screen.getByRole("button", { name: "Save to review" }))
      const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
      dismissBtn.focus()
      fireEvent.click(dismissBtn)

      expect(screen.queryByTestId("review-deck-storage-error")).toBeNull()
      await waitFor(() => {
        expect(document.activeElement === screen.getByRole("button", { name: "Manage" })).toBe(true)
      })
    } finally {
      setMock.restore()
    }
  })

  it("moves focus to #main-content when dismissing a storage error unmounts StudyBridgeBar", async () => {
    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    const setMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })

    try {
      render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <main id="main-content" tabIndex={-1}>
              <StudyBridgeBar />
              <EntryCard word={sampleWord} onKanji={() => {}} />
            </main>
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      fireEvent.click(screen.getByRole("button", { name: "Save to review" }))
      const dismissBtn = screen.getByRole("button", { name: "Dismiss storage warning" })
      dismissBtn.focus()
      fireEvent.click(dismissBtn)

      expect(screen.queryByTestId("study-bridge-bar")).toBeNull()
      const main = document.getElementById("main-content")
      await waitFor(() => {
        expect(document.activeElement === main).toBe(true)
      })
    } finally {
      setMock.restore()
    }
  })

  it("hoists Practice saved kanji into the top action row beside Remove from review before readings", () => {
    render(
      <I18nProvider initialLang="en">
        <KanjiDetails char="私" onKanji={() => {}} />
      </I18nProvider>,
    )

    const saveBtn = screen.getByRole("button", { name: "Save to review" })
    fireEvent.click(saveBtn)

    const removeBtn = screen.getByRole("button", { name: "Remove from review" })
    const practiceLink = screen.getByRole("link", { name: /Practice saved kanji/i })
    expect(practiceLink.parentElement).toBe(removeBtn.parentElement)

    const onyomiGroup = screen.getByRole("group", { name: /on'yomi/i })
    expect(
      Boolean(practiceLink.compareDocumentPosition(onyomiGroup) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)
  })

  it("docks StudyBridgeBar at the bottom when scrolled above the viewport, updates counts in place, and hides when top bar returns", async () => {
    const observersByTarget = new Map<
      Element,
      { callback: IntersectionObserverCallback; observer: IntersectionObserver }
    >()
    const originalObserver = globalThis.IntersectionObserver

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null
      readonly rootMargin = ""
      readonly thresholds = [0]
      private readonly cb: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb
      }
      observe(target: Element) {
        observersByTarget.set(target, { callback: this.cb, observer: this })
      }
      unobserve(target: Element) {
        observersByTarget.delete(target)
      }
      disconnect() {
        for (const [el, entry] of observersByTarget.entries()) {
          if (entry.observer === this) observersByTarget.delete(el)
        }
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }

    globalThis.IntersectionObserver = MockIntersectionObserver

    const triggerIntersection = (isIntersecting: boolean, bottom: number) => {
      const target = screen.getByTestId("study-bridge-bar")
      const entry = observersByTarget.get(target)
      act(() => {
        entry?.callback(
          [
            {
              target,
              isIntersecting,
              intersectionRatio: isIntersecting ? 1 : 0,
              boundingClientRect: {
                top: bottom - 48,
                bottom,
                left: 0,
                right: 800,
                width: 800,
                height: 48,
                x: 0,
                y: bottom - 48,
                toJSON: () => ({}),
              },
              rootBounds: {
                top: 0,
                bottom: 800,
                left: 0,
                right: 1280,
                width: 1280,
                height: 800,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              },
              intersectionRect: {
                top: 0,
                bottom: 0,
                left: 0,
                right: 0,
                width: 0,
                height: 0,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              },
              time: 0,
            },
          ],
          entry.observer,
        )
      })
    }

    const secondWord: Word = {
      id: 2,
      kanji: ["本"],
      kana: ["ほん"],
      common: true,
      jlpt: "N5",
      senses: [{ pos: ["noun"], glosses: ["book"], notes: [] }],
    }

    const onDockActiveChange = mock()

    try {
      render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <main id="main-content" tabIndex={-1}>
              <StudyBridgeBar onDockActiveChange={onDockActiveChange} />
              <EntryCard word={sampleWord} onKanji={() => {}} />
              <EntryCard word={secondWord} onKanji={() => {}} />
              <KanjiDetails char="私" onKanji={() => {}} />
            </main>
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const saveButtons = screen.getAllByRole("button", { name: "Save to review" })
      fireEvent.click(saveButtons[0]!)

      // Inline bar is visible -> dock must not appear
      triggerIntersection(true, 120)
      await waitFor(() => {
        expect(screen.queryByTestId("study-bridge-dock")).toBeNull()
      })

      // Inline bar is below viewport -> dock must not appear
      triggerIntersection(false, 950)
      await waitFor(() => {
        expect(screen.queryByTestId("study-bridge-dock")).toBeNull()
      })

      // Inline bar scrolled above viewport -> dock appears
      triggerIntersection(false, -120)
      const dock = await screen.findByTestId("study-bridge-dock")
      expect(within(dock).getByText("Review Deck · 1")).toBeTruthy()
      expect(within(dock).getByRole("link", { name: "Practice words (1)" }).getAttribute("href")).toBe("/words?review=1")
      expect(within(dock).getByRole("button", { name: "Manage" })).toBeTruthy()
      expect(onDockActiveChange).toHaveBeenCalledWith(true)

      // Saving a second word and a kanji updates the dock counts in place
      fireEvent.click(saveButtons[1]!)
      fireEvent.click(saveButtons[2]!)
      expect(within(dock).getByText("Review Deck · 3")).toBeTruthy()
      expect(within(dock).getByRole("link", { name: "Practice words (2)" })).toBeTruthy()
      expect(within(dock).getByRole("link", { name: "Practice kanji (1)" }).getAttribute("href")).toBe("/kanji?review=1")

      // Clicking Manage in the dock opens the dialog and restores focus to the dock Manage button on Escape
      const dockManageBtn = within(dock).getByRole("button", { name: "Manage" })
      dockManageBtn.focus()
      fireEvent.click(dockManageBtn)
      const dialog = await screen.findByRole("dialog")
      fireEvent.keyDown(dialog, { key: "Escape" })
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull()
      })
      await waitFor(() => {
        expect(document.activeElement === dockManageBtn).toBe(true)
      })

      // Scrolling back to top hides the floating dock
      triggerIntersection(true, 100)
      await waitFor(() => {
        expect(screen.queryByTestId("study-bridge-dock")).toBeNull()
      })
      expect(onDockActiveChange).toHaveBeenLastCalledWith(false)
    } finally {
      globalThis.IntersectionObserver = originalObserver
    }
  })

  it("applies kanji-only primary emphasis styling and restores Manage focus identically in inline and docked variants", async () => {
    const observersByTarget = new Map<
      Element,
      { callback: IntersectionObserverCallback; observer: IntersectionObserver }
    >()
    const originalObserver = globalThis.IntersectionObserver

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null
      readonly rootMargin = ""
      readonly thresholds = [0]
      private readonly cb: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb
      }
      observe(target: Element) {
        observersByTarget.set(target, { callback: this.cb, observer: this })
      }
      unobserve(target: Element) {
        observersByTarget.delete(target)
      }
      disconnect() {
        for (const [el, entry] of observersByTarget.entries()) {
          if (entry.observer === this) observersByTarget.delete(el)
        }
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }

    globalThis.IntersectionObserver = MockIntersectionObserver

    try {
      render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <main id="main-content" tabIndex={-1}>
              <StudyBridgeBar />
              <EntryCard word={sampleWord} onKanji={() => {}} />
              <KanjiDetails char="私" onKanji={() => {}} />
            </main>
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const saveButtons = screen.getAllByRole("button", { name: "Save to review" })
      // Save only kanji (wordsCount === 0, kanjiCount === 1)
      fireEvent.click(saveButtons[1]!)

      const inlineBar = screen.getByTestId("study-bridge-bar")
      const entry = observersByTarget.get(inlineBar)
      act(() => {
        entry?.callback(
          [
            {
              target: inlineBar,
              isIntersecting: false,
              intersectionRatio: 0,
              boundingClientRect: {
                top: -168,
                bottom: -120,
                left: 0,
                right: 800,
                width: 800,
                height: 48,
                x: 0,
                y: -168,
                toJSON: () => ({}),
              },
              rootBounds: {
                top: 0,
                bottom: 800,
                left: 0,
                right: 1280,
                width: 1280,
                height: 800,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              },
              intersectionRect: {
                top: 0,
                bottom: 0,
                left: 0,
                right: 0,
                width: 0,
                height: 0,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              },
              time: 0,
            },
          ],
          entry.observer,
        )
      })

      const dock = await screen.findByTestId("study-bridge-dock")

      // Both inline and dock kanji links use primary emphasis when wordsCount === 0
      const inlineKanjiLink = within(inlineBar).getByRole("link", { name: "Practice kanji (1)" })
      const dockKanjiLink = within(dock).getByRole("link", { name: "Practice kanji (1)" })
      for (const link of [inlineKanjiLink, dockKanjiLink]) {
        expect(link.className).toContain("border-primary")
        expect(link.className).toContain("bg-primary-soft")
        expect(link.className).toContain("font-semibold")
        expect(link.className).not.toContain("border-border")
      }
      expect(inlineKanjiLink.className).toContain("rounded-lg")
      expect(dockKanjiLink.className).toContain("rounded-full")

      // Inline Manage button opens dialog and restores focus to inline Manage button
      const inlineManageBtn = within(inlineBar).getByRole("button", { name: "Manage" })
      inlineManageBtn.focus()
      fireEvent.click(inlineManageBtn)
      const inlineDialog = await screen.findByRole("dialog")
      fireEvent.keyDown(inlineDialog, { key: "Escape" })
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull()
      })
      await waitFor(() => {
        expect(document.activeElement === inlineManageBtn).toBe(true)
      })

      // Dock Manage button opens dialog and restores focus to dock Manage button
      const dockManageBtn = within(dock).getByRole("button", { name: "Manage" })
      dockManageBtn.focus()
      fireEvent.click(dockManageBtn)
      const dockDialog = await screen.findByRole("dialog")
      fireEvent.keyDown(dockDialog, { key: "Escape" })
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull()
      })
      await waitFor(() => {
        expect(document.activeElement === dockManageBtn).toBe(true)
      })

      // Saving a word switches both inline and dock kanji links back to secondary styling
      fireEvent.click(saveButtons[0]!)
      for (const link of [inlineKanjiLink, dockKanjiLink]) {
        expect(link.className).toContain("border-border")
        expect(link.className).toContain("bg-card")
        expect(link.className).toContain("font-medium")
        expect(link.className).not.toContain("border-primary")
      }
    } finally {
      globalThis.IntersectionObserver = originalObserver
    }
  })

  it("relies solely on IntersectionObserver without attaching window scroll/resize listeners or reading layout on scroll/resize", async () => {
    const observersByTarget = new Map<
      Element,
      { callback: IntersectionObserverCallback; observer: IntersectionObserver }
    >()
    const originalObserver = globalThis.IntersectionObserver

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null
      readonly rootMargin: string
      readonly thresholds = [0]
      private readonly cb: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.cb = cb
        this.rootMargin = options?.rootMargin ?? ""
      }
      observe(target: Element) {
        observersByTarget.set(target, { callback: this.cb, observer: this })
      }
      unobserve(target: Element) {
        observersByTarget.delete(target)
      }
      disconnect() {
        for (const [el, entry] of observersByTarget.entries()) {
          if (entry.observer === this) observersByTarget.delete(el)
        }
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }

    globalThis.IntersectionObserver = MockIntersectionObserver
    const addEventListenerSpy = vi.spyOn(window, "addEventListener")
    const getBoundingClientRectSpy = vi.spyOn(Element.prototype, "getBoundingClientRect")

    try {
      render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <main id="main-content" tabIndex={-1}>
              <StudyBridgeBar />
              <EntryCard word={sampleWord} onKanji={() => {}} />
            </main>
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const saveBtn = screen.getByRole("button", { name: "Save to review" })
      fireEvent.click(saveBtn)

      const inlineBar = screen.getByTestId("study-bridge-bar")
      const observed = observersByTarget.get(inlineBar)
      expect(observed).toBeDefined()
      expect(observed?.observer.rootMargin).toBe("0px 0px 100000px 0px")

      const registeredScrollOrResize = addEventListenerSpy.mock.calls.filter(
        ([type]) => type === "scroll" || type === "resize",
      )
      expect(registeredScrollOrResize).toHaveLength(0)

      getBoundingClientRectSpy.mockClear()
      act(() => {
        window.dispatchEvent(new Event("scroll"))
        window.dispatchEvent(new Event("scroll"))
        window.dispatchEvent(new Event("resize"))
      })
      expect(getBoundingClientRectSpy).not.toHaveBeenCalled()
      expect(screen.queryByTestId("study-bridge-dock")).toBeNull()

      // IntersectionObserver still toggles the floating dock on and off
      const entry = observersByTarget.get(inlineBar)
      act(() => {
        entry?.callback(
          [
            {
              target: inlineBar,
              isIntersecting: false,
              intersectionRatio: 0,
              boundingClientRect: {
                top: -168,
                bottom: -120,
                left: 0,
                right: 800,
                width: 800,
                height: 48,
                x: 0,
                y: -168,
                toJSON: () => ({}),
              },
              rootBounds: {
                top: 0,
                bottom: 800,
                left: 0,
                right: 1280,
                width: 1280,
                height: 800,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              },
              intersectionRect: {
                top: 0,
                bottom: 0,
                left: 0,
                right: 0,
                width: 0,
                height: 0,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              },
              time: 0,
            },
          ],
          entry.observer,
        )
      })
      await screen.findByTestId("study-bridge-dock")

      act(() => {
        entry?.callback(
          [
            {
              target: inlineBar,
              isIntersecting: true,
              intersectionRatio: 1,
              boundingClientRect: {
                top: 52,
                bottom: 100,
                left: 0,
                right: 800,
                width: 800,
                height: 48,
                x: 0,
                y: 52,
                toJSON: () => ({}),
              },
              rootBounds: {
                top: 0,
                bottom: 800,
                left: 0,
                right: 1280,
                width: 1280,
                height: 800,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              },
              intersectionRect: {
                top: 52,
                bottom: 100,
                left: 0,
                right: 800,
                width: 800,
                height: 48,
                x: 0,
                y: 52,
                toJSON: () => ({}),
              },
              time: 0,
            },
          ],
          entry.observer,
        )
      })
      await waitFor(() => {
        expect(screen.queryByTestId("study-bridge-dock")).toBeNull()
      })
    } finally {
      addEventListenerSpy.mockRestore()
      getBoundingClientRectSpy.mockRestore()
      globalThis.IntersectionObserver = originalObserver
    }
  })
})

function isTestRegistrationCallee(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) {
    return expression.text === "it" || expression.text === "test"
  }
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
    return expression.expression.text === "it" || expression.expression.text === "test"
  }
  return false
}

function isGlobalTimeoutOverrideCallee(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) {
    return expression.text === "setDefaultTimeout"
  }
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
    return (
      (expression.expression.text === "jest" && expression.name.text === "setTimeout") ||
      (expression.expression.text === "vi" && expression.name.text === "setConfig")
    )
  }
  return false
}

function parseTimeoutArgument(arg: ts.Expression, sourceFile: ts.SourceFile): number | string | null {
  if (ts.isNumericLiteral(arg)) {
    return Number(arg.text.replaceAll("_", ""))
  }
  if (ts.isObjectLiteralExpression(arg)) {
    for (const prop of arg.properties) {
      if (
        ts.isPropertyAssignment(prop) &&
        ((ts.isIdentifier(prop.name) && prop.name.text === "timeout") ||
          (ts.isStringLiteralLike(prop.name) && prop.name.text === "timeout"))
      ) {
        return ts.isNumericLiteral(prop.initializer)
          ? Number(prop.initializer.text.replaceAll("_", ""))
          : prop.initializer.getText(sourceFile)
      }
    }
    return null
  }
  return arg.getText(sourceFile)
}

function collectExplicitTestTimeouts(filePath: string, sourceText: string) {
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const timeouts: Array<{ name: string; timeout: number | string }> = []

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      if (isTestRegistrationCallee(node.expression) && node.arguments.length >= 3) {
        const timeout = parseTimeoutArgument(node.arguments[2]!, sourceFile)
        if (timeout !== null) {
          const titleArg = node.arguments[0]!
          const name = ts.isStringLiteralLike(titleArg) ? titleArg.text : titleArg.getText(sourceFile)
          timeouts.push({ name, timeout })
        }
      } else if (isGlobalTimeoutOverrideCallee(node.expression) && node.arguments.length >= 1) {
        const timeout = parseTimeoutArgument(node.arguments[0]!, sourceFile)
        if (timeout !== null) {
          timeouts.push({ name: node.expression.getText(sourceFile), timeout })
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return timeouts
}

function isWordsetAcquisitionRef(node: ts.Expression): boolean {
  if (ts.isIdentifier(node)) {
    return node.text === "wordsetAcquisition"
  }
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text === "wordsetAcquisition"
  }
  return false
}

function isStatePropertyName(node: ts.Expression): boolean {
  return ts.isStringLiteralLike(node) && node.text === "state"
}

function collectWordsetAcquisitionStateOverrides(filePath: string, sourceText: string) {
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const overrides: Array<{ line: number; text: string }> = []

  const record = (node: ts.Node) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    overrides.push({ line: line + 1, text: node.getText(sourceFile) })
  }

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const isSpyOn =
        (ts.isIdentifier(callee) && callee.text === "spyOn") ||
        (ts.isPropertyAccessExpression(callee) && callee.name.text === "spyOn")
      const isDefineProperty =
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        (callee.expression.text === "Object" || callee.expression.text === "Reflect") &&
        callee.name.text === "defineProperty"

      if (
        (isSpyOn || isDefineProperty) &&
        node.arguments.length >= 2 &&
        isWordsetAcquisitionRef(node.arguments[0]!) &&
        isStatePropertyName(node.arguments[1]!)
      ) {
        record(node)
      }
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = node.left
      const assignsStateProp =
        ts.isPropertyAccessExpression(left) &&
        isWordsetAcquisitionRef(left.expression) &&
        left.name.text === "state"
      const assignsStateIndex =
        ts.isElementAccessExpression(left) &&
        isWordsetAcquisitionRef(left.expression) &&
        isStatePropertyName(left.argumentExpression)

      if (assignsStateProp || assignsStateIndex) {
        record(node)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return overrides
}

describe("Preserves pre-existing reader test timeouts and words acquisition state controls", () => {
  it("does not widen test timeouts in reader-memoization.test.tsx or word-card-chunks.test.tsx", () => {
    const readerMemoPath = path.resolve(import.meta.dir, "./reader-memoization.test.tsx")
    const wordCardChunksPath = path.resolve(import.meta.dir, "./word-card-chunks.test.tsx")

    expect(
      collectExplicitTestTimeouts(readerMemoPath, readFileSync(readerMemoPath, "utf8")),
    ).toEqual([])

    expect(
      collectExplicitTestTimeouts(wordCardChunksPath, readFileSync(wordCardChunksPath, "utf8")),
    ).toEqual([
      {
        name: "expands rendered cards, scrolls to #word-{index}, and highlights the card when clicking the final token in an 880-word passage",
        timeout: 20_000,
      },
    ])
  })

  it("does not stub or replace wordsetAcquisition.state in words-page.test.tsx", () => {
    const wordsPageTestPath = path.resolve(import.meta.dir, "../../../components/words/words-page.test.tsx")

    expect(
      collectWordsetAcquisitionStateOverrides(wordsPageTestPath, readFileSync(wordsPageTestPath, "utf8")),
    ).toEqual([])
  })
})
