import { describe, expect, it, mock } from "bun:test"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { I18nProvider, seedTranslationCacheForTests } from "@/lib/i18n"
import en from "@/locales/en.json"
import es from "@/locales/es.json"
import ja from "@/locales/ja.json"
import { getCharacterGroups } from "@/lib/japanese/shared"
import type { CharacterGroup, WordFilter } from "@/types/japanese"
import { ModeSection } from "./mode-section"
import { SessionSection } from "@/components/game/session-settings-section"
import { FilterSection } from "./filter-section"

seedTranslationCacheForTests("en", en)
seedTranslationCacheForTests("es", es)
seedTranslationCacheForTests("ja", ja)

const allKanaGroups = await getCharacterGroups()

const groups: CharacterGroup[] = [
  { id: "a", label: "A", labelJp: "あ", type: "hiragana", characters: ["あ"] },
  { id: "ka", label: "Ka", labelJp: "か", type: "hiragana", characters: ["か"] },
  { id: "a-k", label: "A", labelJp: "ア", type: "katakana", characters: ["ア"] },
]
const initialFilter: WordFilter = { selectedGroups: ["a"], minLength: 3, maxLength: 6 }
function captureFilterUpdates() {
  let current = initialFilter
  const changes: WordFilter[] = []
  const onFilterChange: React.Dispatch<React.SetStateAction<WordFilter>> = action => {
    current = typeof action === "function" ? action(current) : action
    changes.push(current)
  }
  return { onFilterChange, changes }
}
const wrap = (children: React.ReactNode) => <I18nProvider initialLang="en">{children}</I18nProvider>

describe("settings sections", () => {
  it("emits controlled mode and game type changes", () => {
    const onModeChange = mock()
    const onGameTypeChange = mock()
    render(wrap(<ModeSection mode="hiragana" gameType="words" onModeChange={onModeChange} onGameTypeChange={onGameTypeChange} />))
    fireEvent.click(screen.getByRole("radio", { name: /Custom/ }))
    fireEvent.click(screen.getByRole("radio", { name: /Multiple choice/ }))
    expect(onModeChange).toHaveBeenCalledWith("custom")
    expect(onGameTypeChange).toHaveBeenCalledWith("guess")
  })

  it("emits session mode and target changes", () => {
    const onPlayModeChange = mock()
    const onTargetCountChange = mock()
    render(wrap(<SessionSection playMode="session" targetCount={10} onPlayModeChange={onPlayModeChange} onTargetCountChange={onTargetCountChange} />))
    fireEvent.click(screen.getByRole("button", { name: "Infinite" }))
    fireEvent.click(screen.getByRole("button", { name: "50" }))
    expect(onPlayModeChange).toHaveBeenCalledWith("infinite")
    expect(onTargetCountChange).toHaveBeenCalledWith(50)
  })

  it("emits copied filters for group and all/none controls", () => {
    const { onFilterChange, changes } = captureFilterUpdates()
    const ref = { current: null }
    render(wrap(<FilterSection mode="custom" gameType="characters" filter={initialFilter} characterGroups={groups} onFilterChange={onFilterChange} sectionRef={ref} />))
    fireEvent.click(screen.getByRole("button", { name: "Hiragana · Ka (か)" }))
    const toggled = changes[0]!
    expect(toggled.selectedGroups).toEqual(["a", "ka"])
    expect(toggled).not.toBe(initialFilter)
    fireEvent.click(screen.getByRole("button", { name: "Deselect all" }))
    expect(changes[1]!.selectedGroups).toEqual([])
    fireEvent.click(screen.getByRole("button", { name: "Select all" }))
    expect(changes[2]!.selectedGroups).toEqual(["a", "ka", "a-k"])
  })

  it("emits a new length range when the real slider changes", () => {
    const { onFilterChange, changes } = captureFilterUpdates()
    const original = structuredClone(initialFilter)
    render(wrap(<FilterSection mode="custom" gameType="words" filter={initialFilter} characterGroups={groups} onFilterChange={onFilterChange} sectionRef={{ current: null }} />))
    const lower = screen.getAllByRole("slider")[0]!
    fireEvent.keyDown(lower, { key: "ArrowRight" })
    expect(changes).toEqual([{ ...initialFilter, minLength: 4, maxLength: 6 }])
    expect(initialFilter).toEqual(original)
  })

  it("shows length controls for words and characters but not Guess", () => {
    const ref = { current: null }
    const { rerender } = render(wrap(<FilterSection mode="custom" gameType="words" filter={initialFilter} characterGroups={groups} onFilterChange={mock()} sectionRef={ref} />))
    expect(screen.getByText("Word Length")).toBeTruthy()
    rerender(wrap(<FilterSection mode="custom" gameType="guess" filter={initialFilter} characterGroups={groups} onFilterChange={mock()} sectionRef={ref} />))
    expect(screen.queryByText("Word Length")).toBeNull()
    expect(screen.queryByText("Character Length")).toBeNull()
    rerender(wrap(<FilterSection mode="custom" gameType="characters" filter={initialFilter} characterGroups={groups} onFilterChange={mock()} sectionRef={ref} />))
    expect(screen.getByText("Character Length")).toBeTruthy()
  })

  it("tags every hiragana and katakana filter button span with lang='ja'", () => {
    render(wrap(<FilterSection mode="custom" gameType="words" filter={initialFilter} characterGroups={groups} onFilterChange={mock()} sectionRef={{ current: null }} />))
    for (const kana of ["あ", "か", "ア"]) {
      expect(screen.getByText(kana)).toHaveAttribute("lang", "ja")
    }
  })

  it("renders Hiragana then Katakana subsections in order and toggles katakana groups", () => {
    const { onFilterChange, changes } = captureFilterUpdates()
    const ref = { current: null }
    const { rerender } = render(wrap(<FilterSection mode="custom" gameType="words" filter={initialFilter} characterGroups={groups} onFilterChange={onFilterChange} sectionRef={ref} />))

    const headings = screen.getAllByRole("heading", { level: 4 }).map(heading => heading.textContent)
    expect(headings.slice(-2)).toEqual(["Hiragana", "Katakana"])

    const katakanaButton = screen.getByRole("button", { name: "Katakana · A (ア)" })
    expect(katakanaButton).toHaveAttribute("aria-pressed", "false")

    fireEvent.click(katakanaButton)
    expect(changes[0]!.selectedGroups).toEqual(["a", "a-k"])

    rerender(wrap(<FilterSection mode="custom" gameType="words" filter={changes[0]!} characterGroups={groups} onFilterChange={onFilterChange} sectionRef={ref} />))
    expect(screen.getByRole("button", { name: "Katakana · A (ア)" })).toHaveAttribute("aria-pressed", "true")

    fireEvent.click(screen.getByRole("button", { name: "Katakana · A (ア)" }))
    expect(changes[1]!.selectedGroups).toEqual(["a"])

    rerender(wrap(<FilterSection mode="custom" gameType="words" filter={changes[1]!} characterGroups={groups} onFilterChange={onFilterChange} sectionRef={ref} />))
    expect(screen.getByRole("button", { name: "Katakana · A (ア)" })).toHaveAttribute("aria-pressed", "false")
  })

  it("hides the Any reset button when length is unlimited and reveals it for finite ranges", () => {
    const { onFilterChange, changes } = captureFilterUpdates()
    const ref = { current: null }
    const unlimitedFilter: WordFilter = { selectedGroups: ["a"], minLength: 1, maxLength: 100 }

    const { rerender } = render(wrap(<FilterSection mode="custom" gameType="words" filter={unlimitedFilter} characterGroups={groups} onFilterChange={onFilterChange} sectionRef={ref} />))
    expect(screen.queryByRole("button", { name: en["settings.any"] })).toBeNull()
    expect(screen.getByText(en["settings.any"])).toBeTruthy()

    rerender(wrap(<FilterSection mode="custom" gameType="words" filter={initialFilter} characterGroups={groups} onFilterChange={onFilterChange} sectionRef={ref} />))
    const anyButton = screen.getByRole("button", { name: en["settings.any"] })
    expect(anyButton).toBeTruthy()

    fireEvent.click(anyButton)
    expect(changes[0]).toEqual({ ...initialFilter, minLength: 1, maxLength: 100 })
  })

  it("renders characters heading as h4 without wide tracking and omits z-10 on selected kana tiles", () => {
    render(wrap(<FilterSection mode="custom" gameType="words" filter={initialFilter} characterGroups={groups} onFilterChange={mock()} sectionRef={{ current: null }} />))

    const charactersHeading = screen.getByRole("heading", { level: 4, name: en.characters })
    expect(charactersHeading.className).toContain("text-sm")
    expect(charactersHeading.className).not.toContain("tracking-[0.2em]")
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull()

    const selectedKana = screen.getByRole("button", { name: "Hiragana · A (あ)" })
    expect(selectedKana).toHaveAttribute("aria-pressed", "true")
    expect(selectedKana.className).not.toContain("z-10")
  })

  it("categorizes all 59 kana groups into 3 Hiragana and 5 Katakana localized subgroups across en, es, and ja", () => {
    const cases = [
      { lang: "en" as const, dict: en },
      { lang: "es" as const, dict: es },
      { lang: "ja" as const, dict: ja },
    ]

    for (const { lang, dict } of cases) {
      const { unmount } = render(
        <I18nProvider initialLang={lang}>
          <FilterSection
            mode="custom"
            gameType="guess"
            filter={{ selectedGroups: ["h1", "h2"], minLength: 1, maxLength: 100 }}
            characterGroups={allKanaGroups}
            onFilterChange={mock()}
            sectionRef={{ current: null }}
          />
        </I18nProvider>,
      )

      const subgroupHeadings = screen.getAllByRole("heading", { level: 5 }).map(h => h.textContent)
      expect(subgroupHeadings).toEqual([
        `${dict["kanaGroups.basic"]} (10)`,
        `${dict["kanaGroups.dakuten"]} (5)`,
        `${dict["kanaGroups.yoon"]} (11)`,
        `${dict["kanaGroups.basic"]} (10)`,
        `${dict["kanaGroups.lookAlikes"]} (2)`,
        `${dict["kanaGroups.dakuten"]} (5)`,
        `${dict["kanaGroups.yoon"]} (11)`,
        `${dict["kanaGroups.extended"]} (5)`,
      ])
      unmount()
    }
  })

  it("gives all 59 group buttons localized aria-label, title, aria-pressed, and separates kana lang='ja' from romaji/count cues", () => {
    const { container } = render(
      wrap(
        <FilterSection
          mode="custom"
          gameType="guess"
          filter={{ selectedGroups: ["h1", "k11_s", "k30_a"], minLength: 1, maxLength: 100 }}
          characterGroups={allKanaGroups}
          onFilterChange={mock()}
          sectionRef={{ current: null }}
        />,
      ),
    )

    const tileButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"))
    expect(tileButtons).toHaveLength(59)

    for (const button of tileButtons) {
      const ariaLabel = button.getAttribute("aria-label")
      const title = button.getAttribute("title")
      expect(ariaLabel?.trim().length).toBeGreaterThan(0)
      expect(title).toBe(ariaLabel)
      expect(["true", "false"]).toContain(button.getAttribute("aria-pressed") ?? "")

      const jaSpan = button.querySelector('span[lang="ja"]')
      expect(jaSpan?.textContent?.trim().length).toBeGreaterThan(0)

      const cueSpan = button.querySelector(".kana-tile-cue")
      expect(cueSpan?.textContent?.trim().length).toBeGreaterThan(0)
      expect(cueSpan?.getAttribute("lang")).toBeNull()
      expect(jaSpan?.contains(cueSpan)).toBe(false)
    }

    // Look-alike sets render in their own Katakana subgroup with multi-character previews and counts.
    const lookAlikesSection = container.querySelector<HTMLElement>('[data-kana-subgroup="katakana-lookAlikes"]')!
    expect(lookAlikesSection).toBeTruthy()
    const k11Button = within(lookAlikesSection).getByRole("button", {
      name: "Katakana · Look-alike set (シ / ツ / ソ / ン / ノ)",
    })
    expect(k11Button).toHaveAttribute("aria-pressed", "true")
    expect(k11Button.textContent).toContain("シ・ツ…")
    expect(k11Button.textContent).toContain("5 chars")

    const k12Button = within(lookAlikesSection).getByRole("button", {
      name: "Katakana · Look-alike set (ウ / フ / ワ / ラ / ス / ヌ / ヲ)",
    })
    expect(k12Button).toHaveAttribute("aria-pressed", "false")
    expect(k12Button.textContent).toContain("ウ・フ…")
    expect(k12Button.textContent).toContain("7 chars")

    // Extended digraph sets render in their own Katakana subgroup with member counts and full tooltips.
    const extendedSection = container.querySelector<HTMLElement>('[data-kana-subgroup="katakana-extended"]')!
    expect(extendedSection).toBeTruthy()
    const k30Button = within(extendedSection).getByRole("button", {
      name: "Katakana · wi (ウィ / ウェ / ウォ / ヴァ / ヴィ / ヴェ / ヴォ)",
    })
    expect(k30Button).toHaveAttribute("aria-pressed", "true")
    expect(k30Button.textContent).toContain("ウィ")
    expect(k30Button.textContent).toContain("wi · 7")

    // Toggling preserves exact kanaDictionary group IDs.
    const { onFilterChange, changes } = captureFilterUpdates()
    const { container: toggleContainer } = render(
      wrap(
        <FilterSection
          mode="custom"
          gameType="guess"
          filter={{ selectedGroups: ["h1"], minLength: 1, maxLength: 100 }}
          characterGroups={allKanaGroups}
          onFilterChange={onFilterChange}
          sectionRef={{ current: null }}
        />,
      ),
    )
    fireEvent.click(within(toggleContainer).getByRole("button", { name: "Hiragana · ga (が / ぎ / ぐ / げ / ご)" }))
    fireEvent.click(within(toggleContainer).getByRole("button", { name: "Katakana · Look-alike set (シ / ツ / ソ / ン / ノ)" }))
    expect(changes[0]?.selectedGroups).toEqual(["a", "h11_a"])
    expect(changes[1]?.selectedGroups).toEqual(["a", "h11_a", "k11_s"])
  })
})
