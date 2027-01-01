import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { type ReactNode, useRef, useState } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime"
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime"
import HomePage from "../../../app/page"
import { LanguageSwitcher } from "@/components/language-switcher"
import { HomeReviewDeckCard } from "@/components/game/home-review-deck-card"
import { ReviewDeckBanner } from "@/components/game/review-deck-banner"
import { ReviewDeckSaveButton } from "@/components/game/review-deck-save-button"
import { KanjiGameCard } from "@/components/kanji/kanji-game-card"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import { SpeakButton } from "@/components/ui/speak-button"
import { JapaneseTextarea } from "@/features/reader/components/JapaneseTextarea"
import { KanjiDetails } from "@/features/reader/components/KanjiDetails"
import { LanguagePicker } from "@/features/reader/components/LanguagePicker"
import { TranslationContent, TranslationLinks } from "@/features/reader/components/SentenceView"
import { StudyBridgeBar } from "@/features/reader/components/StudyBridgeBar"
import { ActionButton, IconButton, ToggleChip } from "@/features/reader/components/ui"
import { SegmentCard } from "@/features/reader/components/WordCard"
import * as readerDictionary from "@/features/reader/lib/dictionary"
import * as readerLanguages from "@/features/reader/lib/languages"
import * as readerTokenizer from "@/features/reader/lib/tokenizer"
import ReaderApp, { SpotifySource, type SpotifyState } from "@/features/reader/reader-app"
import { I18nProvider } from "@/lib/i18n"
import * as kanjiLib from "@/lib/japanese/kanji"
import type { KanjiEntry } from "@/lib/japanese/kanji"
import type { WordQuestion } from "@/lib/japanese/words"
import { clearReviewDeck, saveReviewItem } from "@/lib/review-deck"
import { ThemeProvider } from "@/lib/theme"

const MIN_TOUCH_TARGET_PX = 44

const SAMPLE_WORD_QUESTION: WordQuestion = {
  word: {
    kana: "あいう",
    romaji: "aiu",
    type: "hiragana",
    groups: ["vowels"],
    meaning: "vowels",
    kanji: "愛",
  },
  options: null,
}

const SAMPLE_KANJI_ENTRIES: KanjiEntry[] = [
  { char: "日", reading: "ひ", meaning_en: "sun", meaning_es: "sol", jlpt: "jlpt-n5" },
  { char: "月", reading: "つき", meaning_en: "moon", meaning_es: "luna", jlpt: "jlpt-n5" },
  { char: "火", reading: "ひ", meaning_en: "fire", meaning_es: "fuego", jlpt: "jlpt-n5" },
  { char: "水", reading: "みず", meaning_en: "water", meaning_es: "agua", jlpt: "jlpt-n5" },
]

const SAMPLE_STROKES = [
  "M31.5,24.5c0.44,1,0.88,1.5,0.88,2.83c0,1.33-0.29,39.5,0,40.83",
]

function createMockRouter(): AppRouterInstance {
  return {
    back: mock(),
    forward: mock(),
    prefetch: mock(),
    push: mock(),
    refresh: mock(),
    replace: mock(),
  } as unknown as AppRouterInstance
}

function Providers({ children, pathname = "/" }: { children: ReactNode; pathname?: string }) {
  return (
    <AppRouterContext value={createMockRouter()}>
      <PathnameContext value={pathname}>
        <ThemeProvider>
          <I18nProvider initialLang="en">
            <LiveAnnouncerProvider>{children}</LiveAnnouncerProvider>
          </I18nProvider>
        </ThemeProvider>
      </PathnameContext>
    </AppRouterContext>
  )
}

function parseSpacingTokenPx(rawValue: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(rawValue)) {
    return Number(rawValue) * 4
  }
  const pxMatch = /^\[(\d+(?:\.\d+)?)px\]$/.exec(rawValue)
  if (pxMatch?.[1]) {
    return Number(pxMatch[1])
  }
  const remMatch = /^\[(\d+(?:\.\d+)?)rem\]$/.exec(rawValue)
  if (remMatch?.[1]) {
    return Number(remMatch[1]) * 16
  }
  return null
}

/**
 * Computes the guaranteed minimum size (in px) applied on mobile viewports (< 640px)
 * by inspecting unprefixed Tailwind utility classes on an element.
 */
function getMobileMinPx(className: string, axis: "height" | "width"): number {
  const tokens = className.trim().split(/\s+/).filter(Boolean)
  const minPrefix = axis === "height" ? "min-h-" : "min-w-"
  const fixedPrefix = axis === "height" ? "h-" : "w-"

  let minPx: number | null = null
  let fixedPx: number | null = null

  for (const token of tokens) {
    // Skip responsive (sm:, md:, ...) and state (hover:, focus:, ...) variants.
    if (token.includes(":")) continue

    if (token.startsWith(minPrefix)) {
      const parsed = parseSpacingTokenPx(token.slice(minPrefix.length))
      if (parsed !== null) minPx = parsed
    } else if (token.startsWith(fixedPrefix)) {
      const value = token.slice(fixedPrefix.length)
      if (value === "auto") {
        fixedPx = null
      } else {
        const parsed = parseSpacingTokenPx(value)
        if (parsed !== null) fixedPx = parsed
      }
    } else if (token.startsWith("size-")) {
      const parsed = parseSpacingTokenPx(token.slice("size-".length))
      if (parsed !== null) fixedPx = parsed
    }
  }

  if (minPx !== null && fixedPx !== null) return Math.max(minPx, fixedPx)
  if (minPx !== null) return minPx
  if (fixedPx !== null) return fixedPx
  return 0
}

function expectMobileTouchTarget(
  element: HTMLElement,
  options: { iconOnly?: boolean; desktopClasses?: string[] } = {},
) {
  const mobileHeight = getMobileMinPx(element.className, "height")
  expect(
    mobileHeight,
    `Expected mobile height >= ${MIN_TOUCH_TARGET_PX}px on <${element.tagName.toLowerCase()}> (${element.className})`,
  ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)

  if (options.iconOnly) {
    const mobileWidth = getMobileMinPx(element.className, "width")
    expect(
      mobileWidth,
      `Expected icon-only mobile width >= ${MIN_TOUCH_TARGET_PX}px on <${element.tagName.toLowerCase()}> (${element.className})`,
    ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)
  }

  if (options.desktopClasses?.length) {
    expect(element).toHaveClass(...options.desktopClasses)
  }
}

afterEach(() => {
  cleanup()
  clearReviewDeck("words")
  clearReviewDeck("kanji")
  localStorage.clear()
  document.documentElement.removeAttribute("data-theme")
})

describe("Mobile 44px touch targets", () => {
  describe("Home controls", () => {
    it("enforces >= 44px mobile height on Home beginner CTA and practice-again CTA", async () => {
      await act(async () => {
        render(
          <Providers pathname="/">
            <HomePage />
          </Providers>,
        )
      })

      const startBeginnerButton = screen.getByRole("button", { name: /Start hiragana/i })
      expectMobileTouchTarget(startBeginnerButton, { desktopClasses: ["sm:min-h-10"] })

      cleanup()
      localStorage.setItem("practice-last", "words")

      await act(async () => {
        render(
          <Providers pathname="/">
            <HomePage />
          </Providers>,
        )
      })

      const practiceAgainLink = screen.getByRole("link", { name: /Practice again/i })
      expectMobileTouchTarget(practiceAgainLink, { desktopClasses: ["sm:min-h-10"] })
    })

    it("enforces >= 44px mobile height on HomeReviewDeckCard links and Manage button in both word+kanji and kanji-only states", async () => {
      saveReviewItem("words", SAMPLE_WORD_QUESTION, "saved", 1)
      saveReviewItem("kanji", SAMPLE_KANJI_ENTRIES[0]!, "saved", 2)

      await act(async () => {
        render(
          <Providers pathname="/">
            <HomeReviewDeckCard />
          </Providers>,
        )
      })

      const card = screen.getByTestId("home-review-deck-card")
      expectMobileTouchTarget(within(card).getByRole("link", { name: /Practice words/i }), {
        desktopClasses: ["sm:min-h-9"],
      })
      expectMobileTouchTarget(within(card).getByRole("link", { name: /Practice kanji/i }), {
        desktopClasses: ["sm:min-h-9"],
      })
      expectMobileTouchTarget(within(card).getByRole("button", { name: "Manage" }), {
        desktopClasses: ["sm:min-h-9"],
      })

      // Also verify the kanji-only branch (wordsCount === 0)
      cleanup()
      clearReviewDeck("words")

      await act(async () => {
        render(
          <Providers pathname="/">
            <HomeReviewDeckCard />
          </Providers>,
        )
      })

      const kanjiOnlyCard = screen.getByTestId("home-review-deck-card")
      expectMobileTouchTarget(within(kanjiOnlyCard).getByRole("link", { name: /Practice kanji/i }), {
        desktopClasses: ["sm:min-h-9"],
      })
    })
  })

  describe("Review deck controls", () => {
    it("enforces >= 44px mobile height on ReviewDeckBanner actions across idle, confirming, and active review states", () => {
      const { rerender } = render(
        <Providers>
          <ReviewDeckBanner
            count={2}
            reviewing={false}
            inProgress={true}
            onStartReview={mock()}
            onExitReview={mock()}
            onManage={mock()}
          />
        </Providers>,
      )

      const idleManage = screen.getByRole("button", { name: "Manage" })
      const startReview = screen.getByRole("button", { name: "Review saved & missed" })
      expectMobileTouchTarget(idleManage, { desktopClasses: ["sm:min-h-9"] })
      expectMobileTouchTarget(startReview, { desktopClasses: ["sm:min-h-9"] })

      // Mid-session confirmation reveals Confirm + Cancel buttons
      fireEvent.click(startReview)
      expectMobileTouchTarget(screen.getByRole("button", { name: "End session & review" }), {
        desktopClasses: ["sm:min-h-9"],
      })
      expectMobileTouchTarget(screen.getByRole("button", { name: "Cancel" }), {
        desktopClasses: ["sm:min-h-9"],
      })

      // Active review mode
      rerender(
        <Providers>
          <ReviewDeckBanner
            count={2}
            reviewing={true}
            inProgress={false}
            onStartReview={mock()}
            onExitReview={mock()}
            onManage={mock()}
          />
        </Providers>,
      )

      expectMobileTouchTarget(screen.getByRole("button", { name: "Manage" }), {
        desktopClasses: ["sm:min-h-9"],
      })
      expectMobileTouchTarget(screen.getByRole("button", { name: "Back to practice" }), {
        desktopClasses: ["sm:min-h-9"],
      })
    })

    it("enforces >= 44px mobile touch targets on ReviewDeckSaveButton default, icon-only, and pill variants", () => {
      render(
        <Providers>
          <div data-testid="default-wrap">
            <ReviewDeckSaveButton kind="words" question={SAMPLE_WORD_QUESTION} variant="default" />
          </div>
          <div data-testid="icon-wrap">
            <ReviewDeckSaveButton kind="words" question={SAMPLE_WORD_QUESTION} variant="icon" />
          </div>
          <div data-testid="pill-wrap">
            <ReviewDeckSaveButton kind="words" question={SAMPLE_WORD_QUESTION} variant="pill" />
          </div>
        </Providers>,
      )

      expectMobileTouchTarget(within(screen.getByTestId("default-wrap")).getByRole("button"), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
      expectMobileTouchTarget(within(screen.getByTestId("icon-wrap")).getByRole("button"), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })
      expectMobileTouchTarget(within(screen.getByTestId("pill-wrap")).getByRole("button"), {
        desktopClasses: ["sm:min-h-8"],
      })
    })
  })

  describe("Practice game controls", () => {
    it("enforces >= 44px mobile touch targets on SpeakButton labeled and icon-only variants", () => {
      render(
        <Providers>
          <div data-testid="labeled-speak">
            <SpeakButton text="図書館" showLabel />
          </div>
          <div data-testid="icon-speak">
            <SpeakButton text="図書館" showLabel={false} />
          </div>
        </Providers>,
      )

      expectMobileTouchTarget(within(screen.getByTestId("labeled-speak")).getByRole("button"), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
      expectMobileTouchTarget(within(screen.getByTestId("icon-speak")).getByRole("button"), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })
    })

    it("enforces >= 44px mobile height on KanjiGameCard post-answer Analyzer link", async () => {
      const loadSpy = spyOn(kanjiLib, "loadKanjiByLevels").mockResolvedValue(SAMPLE_KANJI_ENTRIES)
      try {
        render(
          <Providers>
            <KanjiGameCard
              difficulty="easy"
              sessionId={1}
              onSessionEvent={mock()}
              reviewQuestions={[SAMPLE_KANJI_ENTRIES[0]!]}
            />
          </Providers>,
        )

        await waitFor(() => expect(screen.getByTestId("question-display")).toBeTruthy())
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: /sun/i }))
        })

        expectMobileTouchTarget(screen.getByRole("link", { name: /Inspect in Analyzer/i }), {
          desktopClasses: ["sm:h-8", "sm:min-h-8"],
        })
      } finally {
        loadSpy.mockRestore()
      }
    })
  })

  describe("Reader controls", () => {
    it("enforces >= 44px mobile touch targets on Reader IconButton (icon-only), ToggleChip, and ActionButton variants", () => {
      render(
        <Providers>
          <IconButton label="Copy" onClick={mock()}>
            <span aria-hidden="true">C</span>
          </IconButton>
          <ToggleChip label="Furigana" pressed={true} onChange={mock()}>
            Furigana
          </ToggleChip>
          <ActionButton variant="primary" onClick={mock()}>
            Primary action
          </ActionButton>
          <ActionButton variant="secondary" onClick={mock()}>
            Secondary action
          </ActionButton>
          <ActionButton variant="subtle" onClick={mock()}>
            Subtle action
          </ActionButton>
          <ActionButton variant="ghost" onClick={mock()}>
            Ghost action
          </ActionButton>
          <ActionButton variant="danger" onClick={mock()}>
            Danger action
          </ActionButton>
          <ActionButton variant="secondary" size="lg" onClick={mock()}>
            Large action
          </ActionButton>
        </Providers>,
      )

      expectMobileTouchTarget(screen.getByRole("button", { name: "Copy" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })
      expectMobileTouchTarget(screen.getByRole("button", { name: "Furigana" }), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
      for (const name of ["Primary action", "Secondary action", "Subtle action", "Ghost action", "Danger action"]) {
        expectMobileTouchTarget(screen.getByRole("button", { name }), {
          desktopClasses: ["sm:h-8", "sm:min-h-8"],
        })
      }
      expectMobileTouchTarget(screen.getByRole("button", { name: "Large action" }), {
        desktopClasses: ["sm:min-h-10"],
      })
    })

    it("enforces >= 44px mobile height on LanguagePicker chips, combobox input, and dropdown listbox options", () => {
      render(
        <Providers>
          <LanguagePicker
            languages={[
              { code: "EN", name: "English" },
              { code: "ES", name: "Spanish" },
              { code: "FR", name: "French" },
            ]}
            detected="EN"
            choice={{ mode: "auto" }}
            onChoice={mock()}
          />
        </Providers>,
      )

      for (const button of screen.getAllByRole("button")) {
        expectMobileTouchTarget(button, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })
      }
      const combobox = screen.getByRole("combobox", { name: "Other language" })
      expectMobileTouchTarget(combobox, {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })

      fireEvent.focus(combobox)
      const options = screen.getAllByRole("option")
      expect(options.length).toBeGreaterThanOrEqual(3)
      for (const option of options) {
        expectMobileTouchTarget(option, { desktopClasses: ["sm:min-h-8"] })
      }
    })

    it("enforces >= 44px mobile height on SentenceView provider links, unavailable links, and error retry button", () => {
      render(
        <Providers>
          <div data-testid="links-wrap">
            <TranslationLinks text="こんにちは" target="EN" />
          </div>
          <div data-testid="unavailable-wrap">
            <TranslationContent
              translation={{ status: "unavailable" }}
              text="こんにちは"
              target="EN"
            />
          </div>
          <div data-testid="error-wrap">
            <TranslationContent
              translation={{ status: "error", code: "unreachable", retryable: true }}
              onRetry={mock()}
            />
          </div>
        </Providers>,
      )

      const headerLinks = within(screen.getByTestId("links-wrap")).getAllByRole("link")
      expect(headerLinks.length).toBeGreaterThanOrEqual(2)
      for (const link of headerLinks) {
        expectMobileTouchTarget(link, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })
      }

      const unavailableLinks = within(screen.getByTestId("unavailable-wrap")).getAllByRole("link")
      expect(unavailableLinks.length).toBeGreaterThanOrEqual(2)
      for (const link of unavailableLinks) {
        expectMobileTouchTarget(link, { desktopClasses: ["sm:min-h-8"] })
      }

      const retryButton = within(screen.getByTestId("error-wrap")).getByRole("button", { name: /Retry/i })
      expectMobileTouchTarget(retryButton, { desktopClasses: ["sm:h-7", "sm:min-h-7"] })
    })

    it("enforces >= 44px mobile height on StudyBridgeBar inline and floating dock controls", async () => {
      saveReviewItem("words", SAMPLE_WORD_QUESTION, "saved", 1)
      saveReviewItem("kanji", SAMPLE_KANJI_ENTRIES[0]!, "saved", 2)

      let observerCallback: IntersectionObserverCallback | null = null
      let observedTarget: Element | null = null
      const originalObserver = globalThis.IntersectionObserver

      class MockIntersectionObserver implements IntersectionObserver {
        readonly root = null
        readonly rootMargin = ""
        readonly thresholds = [0]
        constructor(cb: IntersectionObserverCallback) {
          observerCallback = cb
        }
        observe(target: Element) {
          observedTarget = target
        }
        unobserve() {}
        disconnect() {}
        takeRecords(): IntersectionObserverEntry[] {
          return []
        }
      }

      globalThis.IntersectionObserver = MockIntersectionObserver

      try {
        render(
          <Providers>
            <StudyBridgeBar fromModule="words" />
          </Providers>,
        )

        const inlineBar = screen.getByTestId("study-bridge-bar")
        expectMobileTouchTarget(within(inlineBar).getByRole("link", { name: /Back to Words Practice/i }), {
          desktopClasses: ["sm:min-h-8"],
        })
        expectMobileTouchTarget(within(inlineBar).getByRole("link", { name: /Practice words/i }), {
          desktopClasses: ["sm:min-h-8"],
        })
        expectMobileTouchTarget(within(inlineBar).getByRole("link", { name: /Practice kanji/i }), {
          desktopClasses: ["sm:min-h-8"],
        })
        expectMobileTouchTarget(within(inlineBar).getByRole("button", { name: "Manage" }), {
          desktopClasses: ["sm:min-h-8"],
        })

        // Trigger the floating dock by simulating the inline bar scrolled above the viewport
        await act(async () => {
          observerCallback?.(
            [
              {
                target: observedTarget!,
                isIntersecting: false,
                boundingClientRect: { top: -80, bottom: -20 } as DOMRectReadOnly,
                intersectionRatio: 0,
                intersectionRect: {} as DOMRectReadOnly,
                rootBounds: null,
                time: 0,
              },
            ],
            {} as IntersectionObserver,
          )
        })

        const dock = await screen.findByTestId("study-bridge-dock")
        expectMobileTouchTarget(within(dock).getByRole("link", { name: /Practice words/i }), {
          desktopClasses: ["sm:min-h-8"],
        })
        expectMobileTouchTarget(within(dock).getByRole("link", { name: /Practice kanji/i }), {
          desktopClasses: ["sm:min-h-8"],
        })
        expectMobileTouchTarget(within(dock).getByRole("button", { name: "Manage" }), {
          desktopClasses: ["sm:min-h-8"],
        })
      } finally {
        globalThis.IntersectionObserver = originalObserver
      }
    })

    it("enforces >= 44px mobile touch targets on KanjiDetails back, practice-saved, close, stroke-replay, and example-word kanji controls", async () => {
      saveReviewItem("kanji", SAMPLE_KANJI_ENTRIES[0]!, "saved", 1)
      const kanjiSpy = spyOn(readerDictionary, "getKanji").mockImplementation((char) => {
        if (char === "日") {
          return {
            char,
            meanings: ["day", "sun"],
            onyomi: ["ニチ"],
            kunyomi: ["ひ"],
            strokeCount: 4,
            grade: 1,
            jlpt: "N5",
          }
        }
        if (char === "明") {
          return {
            char,
            meanings: ["bright"],
            onyomi: ["メイ"],
            kunyomi: ["あ.かり"],
            strokeCount: 8,
            grade: 2,
            jlpt: "N4",
          }
        }
        return undefined
      })
      const examplesSpy = spyOn(readerDictionary, "wordsWithKanjiIfReady").mockReturnValue([
        {
          id: 1,
          kanji: ["明日"],
          kana: ["あした"],
          senses: [{ pos: ["noun"], glosses: ["tomorrow"], notes: [] }],
          common: true,
          jlpt: "N5",
        },
      ])
      const strokesSpy = spyOn(readerDictionary, "getStrokes").mockResolvedValue(SAMPLE_STROKES)

      try {
        render(
          <Providers>
            <KanjiDetails
              char="日"
              previousKanji="月"
              onBack={mock()}
              onClose={mock()}
              onKanji={mock()}
            />
          </Providers>,
        )

        expectMobileTouchTarget(screen.getByRole("button", { name: /Back to 月/i }), {
          desktopClasses: ["sm:h-8", "sm:min-h-8"],
        })
        expectMobileTouchTarget(screen.getByRole("link", { name: /Practice saved kanji/i }), {
          desktopClasses: ["sm:min-h-8"],
        })
        expectMobileTouchTarget(screen.getByRole("button", { name: "Close" }), {
          iconOnly: true,
          desktopClasses: ["sm:size-8"],
        })
        expectMobileTouchTarget(screen.getByRole("button", { name: "明" }), {
          iconOnly: true,
          desktopClasses: ["sm:min-h-6", "sm:min-w-6"],
        })

        const replayButton = await screen.findByRole("button", { name: "Replay stroke order" })
        expectMobileTouchTarget(replayButton, {
          iconOnly: true,
          desktopClasses: ["sm:size-8"],
        })
      } finally {
        kanjiSpy.mockRestore()
        examplesSpy.mockRestore()
        strokesSpy.mockRestore()
      }
    })

    it("enforces >= 44px mobile touch targets on WordCard More toggles and KanjiChips buttons", () => {
      const kanjiSpy = spyOn(readerDictionary, "getKanji").mockImplementation((char) =>
        char === "日"
          ? {
              char,
              meanings: ["day", "sun"],
              onyomi: ["ニチ"],
              kunyomi: ["ひ"],
              strokeCount: 4,
              grade: 1,
              jlpt: "N5",
            }
          : undefined,
      )

      try {
        const makeSense = (i: number) => ({ pos: ["noun"], glosses: [`meaning ${i}`], notes: [] })
        render(
          <Providers>
            <SegmentCard
              segment={{
                index: 0,
                type: "word",
                surface: "日本",
                base: "日本",
                reading: "にほん",
                romaji: "nihon",
                furigana: [{ text: "日本", rt: "にほん" }],
                posLabel: "noun",
                parts: [],
                entries: [
                  {
                    id: 2,
                    kanji: ["日本"],
                    kana: ["にほん"],
                    senses: [makeSense(1), makeSense(2), makeSense(3), makeSense(4), makeSense(5), makeSense(6)],
                    common: true,
                    jlpt: "N5",
                  },
                  {
                    id: 3,
                    kanji: ["日本"],
                    kana: ["にっぽん"],
                    senses: [makeSense(7)],
                    common: true,
                    jlpt: "N5",
                  },
                ],
              }}
              onKanji={mock()}
            />
          </Providers>,
        )

        const moreMeanings = screen.getByRole("button", { name: /more meanings/i })
        expectMobileTouchTarget(moreMeanings, {
          iconOnly: true,
          desktopClasses: ["sm:min-h-6", "sm:min-w-6"],
        })

        const otherMatch = screen.getByRole("button", { name: /other dictionary match/i })
        expectMobileTouchTarget(otherMatch, {
          iconOnly: true,
          desktopClasses: ["sm:min-h-6", "sm:min-w-6"],
        })

        const kanjiChip = screen.getByRole("button", { name: /^日\s+day, sun$/i })
        expectMobileTouchTarget(kanjiChip, {
          desktopClasses: ["sm:min-h-0", "sm:p-1"],
        })
      } finally {
        kanjiSpy.mockRestore()
      }
    })

    it("enforces uniform 44px mobile and 32px desktop heights across SpotifySource banner states", () => {
      const link = { kind: "track" as const, url: "https://open.spotify.com/track/2hoKhipu6bG2FpYDXLUk7v" }
      const loadingState: SpotifyState = { status: "loading", link }
      const errorState: SpotifyState = { status: "error", link, code: "load_failed" }
      const idleLyricsState: SpotifyState = {
        status: "done",
        link,
        title: "花鬘",
        artist: "植田真梨恵",
      }
      const doneLyricsState: SpotifyState = {
        status: "done",
        link,
        title: "花鬘",
        artist: "植田真梨恵",
        lyrics: { status: "done", text: "手放した 花びらが" },
      }

      const { rerender } = render(
        <Providers>
          <SpotifySource state={loadingState} onDismiss={mock()} />
        </Providers>,
      )

      expectMobileTouchTarget(screen.getByRole("button", { name: "Dismiss" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })

      rerender(
        <Providers>
          <SpotifySource state={errorState} onRetry={mock()} onDismiss={mock()} />
        </Providers>,
      )

      expectMobileTouchTarget(screen.getByRole("button", { name: /Retry/i }), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
      expectMobileTouchTarget(screen.getByRole("link", { name: "Open in Spotify" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })
      expectMobileTouchTarget(screen.getByRole("button", { name: "Dismiss" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })

      rerender(
        <Providers>
          <SpotifySource state={idleLyricsState} activeText="花鬘" onRequestLyrics={mock()} onDismiss={mock()} />
        </Providers>,
      )

      expectMobileTouchTarget(screen.getByRole("button", { name: "Load lyrics" }), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
      expectMobileTouchTarget(screen.getByRole("link", { name: "Open in Spotify" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })
      expectMobileTouchTarget(screen.getByRole("button", { name: "Dismiss" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })

      rerender(
        <Providers>
          <SpotifySource
            state={doneLyricsState}
            activeText="手放した 花びらが"
            onSelectText={mock()}
            onDismiss={mock()}
          />
        </Providers>,
      )

      expectMobileTouchTarget(screen.getByRole("button", { name: "Show song lyrics" }), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
      expectMobileTouchTarget(screen.getByRole("button", { name: "Show song title" }), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
      expectMobileTouchTarget(screen.getByRole("link", { name: "Open in Spotify" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })
      expectMobileTouchTarget(screen.getByRole("button", { name: "Dismiss" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })
    })

    it("enforces >= 44px mobile touch targets on Analyzer toolbar, recovery cards, Show more, and English empty-state actions", async () => {
      localStorage.setItem("reader-history", JSON.stringify(["こんにちは"]))
      const loadCoreSpy = spyOn(readerDictionary, "loadCore").mockResolvedValue({
        words: "2026-01-01",
        kanji: "2026-01-01",
      })
      const loadRestSpy = spyOn(readerDictionary, "loadRest").mockResolvedValue(0)
      const loadKanjiSpy = spyOn(readerDictionary, "loadKanji").mockResolvedValue({
        words: "2026-01-01",
        kanji: "2026-01-01",
      })
      const detectLangSpy = spyOn(readerLanguages, "detectLanguages").mockResolvedValue({
        languages: [{ code: "EN", name: "English" }],
        detected: "EN",
        translationConfigured: true,
      })
      const warmUpSpy = spyOn(readerTokenizer, "warmUp").mockResolvedValue(undefined)
      const tokenizeSpy = spyOn(readerTokenizer, "tokenize").mockResolvedValue(
        Array.from({ length: 26 }, (_, i) => ({
          surface_form: `言葉${i}`,
          pos: "名詞",
          pos_detail_1: "一般",
          pos_detail_2: "*",
          pos_detail_3: "*",
          conjugated_type: "*",
          conjugated_form: "*",
          basic_form: `言葉${i}`,
          reading: "コトバ",
          pronunciation: "コトバ",
          word_id: i,
          word_type: "KNOWN",
          word_position: i + 1,
        })) as never,
      )
      const searchEnglishSpy = spyOn(readerDictionary, "searchEnglishAsync").mockResolvedValue([])

      try {
        render(
          <Providers pathname="/analyzer">
            <ReaderApp title="Analyzer" />
          </Providers>,
        )

        // Mode switch & toolbar tool buttons use CSS classes verified in globals.css
        expect(screen.getByRole("radiogroup", { name: "Input type" })).toHaveClass("seg-switch")
        expect(screen.getByRole("button", { name: "Paste" })).toHaveClass("reader-tool-button")

        // Examples / Recent toggle, chips, Clear history, and Japanese IME
        const examplesTab = screen.getByRole("button", { name: "Examples" })
        const recentTab = screen.getByRole("button", { name: "Recent" })
        expectMobileTouchTarget(examplesTab, { desktopClasses: ["sm:h-7", "sm:min-h-7"] })
        expectMobileTouchTarget(recentTab, { desktopClasses: ["sm:h-7", "sm:min-h-7"] })

        const imeToggle = screen.getByRole("button", { name: /Kana IME/i })
        expectMobileTouchTarget(imeToggle, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })

        fireEvent.click(recentTab)
        const historyChip = screen.getByRole("button", { name: "こんにちは" })
        expectMobileTouchTarget(historyChip, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })
        const clearHistory = screen.getByRole("button", { name: "Clear" })
        expectMobileTouchTarget(clearHistory, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })

        // Invalid Spotify recovery actions
        const textarea = screen.getByRole("textbox", { name: "Text to read" })
        fireEvent.change(textarea, { target: { value: "https://spotify.link/abc123" } })
        expectMobileTouchTarget(await screen.findByRole("button", { name: /Try example song/i }), {
          desktopClasses: ["sm:h-8", "sm:min-h-8"],
        })
        const clearButtons = screen.getAllByRole("button", { name: "Clear" })
        expect(clearButtons.some((btn) => btn.classList.contains("reader-tool-button"))).toBe(true)
        const recoveryClear = clearButtons.find((btn) => !btn.classList.contains("reader-tool-button"))
        expect(recoveryClear).toBeDefined()
        expectMobileTouchTarget(recoveryClear!, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })

        // Show more words button when > WORD_CARD_BATCH_SIZE words are analyzed
        fireEvent.change(textarea, { target: { value: "今日はいい天気です" } })
        const showMoreButton = await screen.findByRole("button", { name: /Show more \(\d+ remaining\)/i })
        expectMobileTouchTarget(showMoreButton, { desktopClasses: ["sm:min-h-10"] })

        // Analysis error Retry button
        tokenizeSpy.mockImplementationOnce(async () => {
          throw new Error("tokenizer failed")
        })
        fireEvent.change(textarea, { target: { value: "明日も晴れです" } })
        const analysisRetry = await screen.findByRole("button", { name: /Retry/i })
        expectMobileTouchTarget(analysisRetry, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })

        // English empty-state recovery actions (Try example + Open in DeepL)
        fireEvent.click(screen.getByRole("radio", { name: "English" }))
        fireEvent.change(textarea, { target: { value: "xyznonexistentword" } })
        const tryEnglishExample = await screen.findByRole("button", { name: /Try English example/i })
        expectMobileTouchTarget(tryEnglishExample, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })
        const openDeepl = screen.getByRole("link", { name: /Open in DeepL/i })
        expectMobileTouchTarget(openDeepl, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })

        // Locked English mismatch Switch to Auto button
        fireEvent.change(textarea, { target: { value: "日本語のテスト" } })
        const switchToAuto = await screen.findByRole("button", { name: "Switch to Auto" })
        expectMobileTouchTarget(switchToAuto, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })

        // Dictionary load error Retry button
        cleanup()
        loadCoreSpy.mockImplementationOnce(async () => {
          throw new Error("dictionary failed")
        })
        render(
          <Providers pathname="/analyzer">
            <ReaderApp title="Analyzer" />
          </Providers>,
        )
        fireEvent.change(screen.getByRole("textbox", { name: "Text to read" }), {
          target: { value: "辞書エラー" },
        })
        const dictRetry = await screen.findByRole("button", { name: /Retry/i })
        expectMobileTouchTarget(dictRetry, { desktopClasses: ["sm:h-8", "sm:min-h-8"] })
      } finally {
        loadCoreSpy.mockRestore()
        loadRestSpy.mockRestore()
        loadKanjiSpy.mockRestore()
        detectLangSpy.mockRestore()
        warmUpSpy.mockRestore()
        tokenizeSpy.mockRestore()
        searchEnglishSpy.mockRestore()
        window.history.replaceState(null, "", "/")
      }
    })

    it("enforces >= 44px mobile touch targets on Kana IME popup controls (.ime-hint, .ime-candidate, Previous, Next, Retry, Dismiss)", async () => {
      const user = userEvent.setup()
      let shouldFail = true
      const prepareSpy = spyOn(readerTokenizer, "prepareConversion").mockResolvedValue(undefined)
      const convertSpy = spyOn(readerTokenizer, "convertKana").mockImplementation((kana: string) => {
        if (shouldFail) return Promise.reject(new Error("Offline"))
        return Promise.resolve([{ reading: kana, candidates: ["花", "鼻", "はな"] }])
      })

      function ImeHarness() {
        const [value, setValue] = useState("")
        const textareaRef = useRef<HTMLTextAreaElement>(null)
        return (
          <JapaneseTextarea
            aria-label="IME mobile targets"
            value={value}
            onValueChange={setValue}
            ime={true}
            textareaRef={textareaRef}
          />
        )
      }

      try {
        render(
          <Providers pathname="/analyzer">
            <ImeHarness />
          </Providers>,
        )

        const textarea = screen.getByRole("combobox", { name: "IME mobile targets" })
        await user.click(textarea)
        await user.type(textarea, "hana")

        const hint = document.querySelector(".ime-hint") as HTMLButtonElement | null
        expect(hint).not.toBeNull()
        expect(hint).toHaveClass("ime-hint")
        expect(hint?.textContent).toContain("Tap for kanji")

        // Trigger conversion failure -> verify Retry and Dismiss meet >= 44px height & width on mobile
        await user.click(hint!)
        const retryBtn = await screen.findByRole("button", { name: "Retry" })
        const dismissBtn = screen.getByRole("button", { name: "Dismiss" })
        expectMobileTouchTarget(retryBtn, { iconOnly: true, desktopClasses: ["sm:min-h-8"] })
        expectMobileTouchTarget(dismissBtn, { iconOnly: true, desktopClasses: ["sm:min-h-8"] })

        // Retry with success -> verify .ime-candidate rows and Previous/Next pagination buttons
        shouldFail = false
        await user.click(retryBtn)

        const listbox = await screen.findByRole("listbox", { name: "Conversions" })
        const options = within(listbox).getAllByRole("option")
        expect(options.length).toBeGreaterThan(0)
        for (const option of options) {
          expect(option).toHaveClass("ime-candidate")
        }

        const prevBtn = screen.getByRole("button", { name: "Previous" })
        const nextBtn = screen.getByRole("button", { name: "Next" })
        expectMobileTouchTarget(prevBtn, { iconOnly: true, desktopClasses: ["sm:size-6"] })
        expectMobileTouchTarget(nextBtn, { iconOnly: true, desktopClasses: ["sm:size-6"] })
      } finally {
        prepareSpy.mockRestore()
        convertSpy.mockRestore()
      }
    })
  })

  describe("Language switcher controls and notebook CSS", () => {
    it("enforces >= 44px mobile height and identical sizing classes across pre-hydration and hydrated LanguageSwitcher states", () => {
      const containerSizingTokens = [
        "lang-switch",
        "flex",
        "flex-nowrap",
        "items-center",
        "gap-0.5",
        "p-0.5",
        "sm:gap-1",
        "sm:p-1",
        "rounded-full",
      ] as const
      const optionSizingTokens = [
        "flex",
        "min-h-11",
        "items-center",
        "justify-center",
        "px-2",
        "py-1",
        "sm:px-3",
        "sm:py-1.5",
        "rounded-full",
        "text-xs",
        "sm:text-sm",
        "font-medium",
      ] as const

      const ssrMarkup = renderToStaticMarkup(
        <Providers>
          <LanguageSwitcher />
        </Providers>,
      )
      const ssrWrapper = document.createElement("div")
      ssrWrapper.innerHTML = ssrMarkup
      const ssrGroup = ssrWrapper.querySelector<HTMLElement>(".lang-switch")
      expect(ssrGroup).not.toBeNull()
      const ssrOptions = Array.from(ssrGroup!.children).filter(
        (el): el is HTMLElement => el instanceof HTMLElement,
      )
      expect(ssrOptions).toHaveLength(3)

      render(
        <Providers>
          <LanguageSwitcher />
        </Providers>,
      )

      const group = screen.getByRole("radiogroup", { name: "Language" })
      for (const token of containerSizingTokens) {
        expect(ssrGroup).toHaveClass(token)
        expect(group).toHaveClass(token)
      }

      const radios = within(group).getAllByRole("radio")
      expect(radios).toHaveLength(3)
      for (const [index, radio] of radios.entries()) {
        const ssrOption = ssrOptions[index]!
        expectMobileTouchTarget(radio)
        expectMobileTouchTarget(ssrOption)
        for (const token of optionSizingTokens) {
          expect(ssrOption).toHaveClass(token)
          expect(radio).toHaveClass(token)
        }
        expect(radio).not.toHaveClass("px-3", "py-1.5", "text-sm")
        expect(ssrOption).not.toHaveClass("px-3", "py-1.5", "text-sm")
      }
    })

    it("enforces >= 44px mobile min-width and min-height on notebook .lang-switch > * and bottom-sheet rules on .mobile-wordset-dialog in app/globals.css", () => {
      const globalsCss = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8")

      // Strip @media blocks (both single-line and multi-line) so we inspect mobile-first base rules (< 640px)
      let mobileCss = ""
      let cursor = 0
      while (cursor < globalsCss.length) {
        const mediaStart = globalsCss.indexOf("@media", cursor)
        if (mediaStart === -1) {
          mobileCss += globalsCss.slice(cursor)
          break
        }
        mobileCss += globalsCss.slice(cursor, mediaStart)
        const openBrace = globalsCss.indexOf("{", mediaStart)
        if (openBrace === -1) break
        let depth = 1
        let pos = openBrace + 1
        while (pos < globalsCss.length && depth > 0) {
          if (globalsCss[pos] === "{") depth++
          else if (globalsCss[pos] === "}") depth--
          pos++
        }
        cursor = pos
      }
      const langSwitchRuleMatch = /\[data-theme\^="notebook"\]\s+\.lang-switch\s*>\s*\*\s*\{([^}]*)\}/.exec(mobileCss)
      expect(langSwitchRuleMatch?.[1]).toBeDefined()

      const declarations = langSwitchRuleMatch![1]!
      const minHeightMatch = /min-height\s*:\s*(\d+(?:\.\d+)?)px/.exec(declarations)
      const minWidthMatch = /min-width\s*:\s*(\d+(?:\.\d+)?)px/.exec(declarations)
      expect(Number(minHeightMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)
      expect(Number(minWidthMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)

      // Verify notebook bottom-sheet integration for .mobile-wordset-dialog
      expect(mobileCss).toMatch(
        /\[data-theme\^="notebook"\]\s+\.mobile-wordset-dialog\s*\{[^}]*border-radius:\s*20px 20px 0 0/,
      )
      expect(globalsCss).toMatch(
        /@media\s*\(min-width:\s*640px\)\s*\{[\s\S]*?\[data-theme\^="notebook"\]\s+\.mobile-wordset-dialog\s*\{[^}]*border-radius:\s*20px;/,
      )

      // Verify Analyzer .seg-switch > button and .reader-tool-button are >= 44px on mobile and compact to 40px at >= 640px
      const segSwitchRuleMatch = /\.seg-switch\s*>\s*button\s*\{([^}]*)\}/.exec(mobileCss)
      expect(segSwitchRuleMatch?.[1]).toBeDefined()
      const segMinHeight = /min-height\s*:\s*(\d+(?:\.\d+)?)px/.exec(segSwitchRuleMatch![1]!)
      expect(Number(segMinHeight?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)

      const toolButtonRuleMatch = /\.reader-tool-button\s*\{([^}]*)\}/.exec(mobileCss)
      expect(toolButtonRuleMatch?.[1]).toBeDefined()
      const toolWidth = /\bwidth\s*:\s*(\d+(?:\.\d+)?)px/.exec(toolButtonRuleMatch![1]!)
      const toolHeight = /\bheight\s*:\s*(\d+(?:\.\d+)?)px/.exec(toolButtonRuleMatch![1]!)
      expect(Number(toolWidth?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)
      expect(Number(toolHeight?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)

      expect(globalsCss).toMatch(
        /@media\s*\(min-width:\s*640px\)\s*\{[\s\S]*?\.seg-switch\s*>\s*button\s*\{[^}]*min-height:\s*40px;[\s\S]*?\.reader-tool-button\s*\{[^}]*width:\s*40px;\s*height:\s*40px;/,
      )

      // Verify Kana IME .ime-hint and .ime-candidate are >= 44px on mobile, .ime-candidates widens to 264px, and >= 640px restores compact sizing
      const imeHintRuleMatch = /\.ime-hint\s*\{([^}]*)\}/.exec(mobileCss)
      expect(imeHintRuleMatch?.[1]).toBeDefined()
      expect(Number(/min-height\s*:\s*(\d+(?:\.\d+)?)px/.exec(imeHintRuleMatch![1]!)?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)
      expect(Number(/min-width\s*:\s*(\d+(?:\.\d+)?)px/.exec(imeHintRuleMatch![1]!)?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)

      const imeCandidateRuleMatch = /\.ime-candidate\s*\{([^}]*)\}/.exec(mobileCss)
      expect(imeCandidateRuleMatch?.[1]).toBeDefined()
      expect(Number(/min-height\s*:\s*(\d+(?:\.\d+)?)px/.exec(imeCandidateRuleMatch![1]!)?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)
      expect(Number(/min-width\s*:\s*(\d+(?:\.\d+)?)px/.exec(imeCandidateRuleMatch![1]!)?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX)

      const imeCandidatesRuleMatch = /\.ime-candidates\s*\{([^}]*)\}/.exec(mobileCss)
      expect(imeCandidatesRuleMatch?.[1]).toBeDefined()
      expect(imeCandidatesRuleMatch![1]).toMatch(/width\s*:\s*264px/)
      expect(imeCandidatesRuleMatch![1]).toMatch(/max-width\s*:\s*calc\(100vw - 16px\)/)

      expect(globalsCss).toMatch(
        /@media\s*\(min-width:\s*640px\)\s*\{[\s\S]*?\.ime-candidates\s*\{[^}]*width:\s*176px;[\s\S]*?\.ime-candidate\s*\{[^}]*min-height:\s*0;[\s\S]*?\.ime-hint\s*\{[^}]*min-height:\s*0;/,
      )
    })
  })
})
