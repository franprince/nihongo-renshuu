import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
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
import { KanjiDetails } from "@/features/reader/components/KanjiDetails"
import { LanguagePicker } from "@/features/reader/components/LanguagePicker"
import { TranslationContent, TranslationLinks } from "@/features/reader/components/SentenceView"
import { StudyBridgeBar } from "@/features/reader/components/StudyBridgeBar"
import { IconButton, ToggleChip } from "@/features/reader/components/ui"
import * as readerDictionary from "@/features/reader/lib/dictionary"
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
    it("enforces >= 44px mobile touch targets on Reader IconButton (icon-only) and ToggleChip", () => {
      render(
        <Providers>
          <IconButton label="Copy" onClick={mock()}>
            <span aria-hidden="true">C</span>
          </IconButton>
          <ToggleChip label="Furigana" pressed={true} onChange={mock()}>
            Furigana
          </ToggleChip>
        </Providers>,
      )

      expectMobileTouchTarget(screen.getByRole("button", { name: "Copy" }), {
        iconOnly: true,
        desktopClasses: ["sm:size-8"],
      })
      expectMobileTouchTarget(screen.getByRole("button", { name: "Furigana" }), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
    })

    it("enforces >= 44px mobile height on LanguagePicker chips and combobox input", () => {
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
      expectMobileTouchTarget(screen.getByRole("combobox", { name: "Other language" }), {
        desktopClasses: ["sm:h-8", "sm:min-h-8"],
      })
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

    it("enforces >= 44px mobile touch targets on KanjiDetails back, practice-saved, close, and stroke-replay controls", async () => {
      saveReviewItem("kanji", SAMPLE_KANJI_ENTRIES[0]!, "saved", 1)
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

        const replayButton = await screen.findByRole("button", { name: "Replay stroke order" })
        expectMobileTouchTarget(replayButton, {
          iconOnly: true,
          desktopClasses: ["sm:size-8"],
        })
      } finally {
        kanjiSpy.mockRestore()
        strokesSpy.mockRestore()
      }
    })
  })

  describe("Language switcher controls and notebook CSS", () => {
    it("enforces >= 44px mobile height on LanguageSwitcher radio buttons", () => {
      render(
        <Providers>
          <LanguageSwitcher />
        </Providers>,
      )

      const group = screen.getByRole("radiogroup", { name: "Language" })
      expect(group).toHaveClass("lang-switch")

      const radios = within(group).getAllByRole("radio")
      expect(radios).toHaveLength(3)
      for (const radio of radios) {
        expectMobileTouchTarget(radio)
      }
    })

    it("enforces >= 44px mobile min-width and min-height on notebook .lang-switch > * and bottom-sheet rules on .mobile-wordset-dialog in app/globals.css", () => {
      const globalsCss = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8")

      // Strip @media blocks so we inspect mobile-first base rules (< 640px)
      const mobileCss = globalsCss.replace(/@media\s*\([^)]*\)\s*\{[\s\S]*?\n\}/g, "")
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
    })
  })
})
