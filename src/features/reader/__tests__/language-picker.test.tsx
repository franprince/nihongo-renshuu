import { afterEach, describe, expect, it, mock } from "bun:test"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { LiveAnnouncerProvider } from "@/components/ui/live-region"
import { I18nProvider } from "@/lib/i18n"
import { LanguagePicker, targetOf, type LanguageChoice } from "../components/LanguagePicker"
import { FALLBACK_LANGUAGES, resetLanguageCacheForTests } from "../lib/languages"

afterEach(() => {
  localStorage.clear()
  resetLanguageCacheForTests()
})

describe("targetOf", () => {
  it("defaults auto mode to Spanish when app locale is es and keeps ES regional variants", () => {
    expect(targetOf({ mode: "auto" }, "EN-US", "es")).toBe("ES")
    expect(targetOf({ mode: "auto" }, undefined, "es")).toBe("ES")
    expect(targetOf({ mode: "auto" }, "ES-419", "es")).toBe("ES-419")
  })

  it("defaults auto mode to English when app locale is en and keeps EN regional variants", () => {
    expect(targetOf({ mode: "auto" }, "ES", "en")).toBe("EN-US")
    expect(targetOf({ mode: "auto" }, "EN-GB", "en")).toBe("EN-GB")
  })

  it("preserves explicit user overrides regardless of app locale", () => {
    expect(targetOf({ mode: "en" }, "ES", "es")).toBe("EN-US")
    expect(targetOf({ mode: "custom", lang: "FR" }, "EN-US", "es")).toBe("FR")
    expect(targetOf({ mode: "custom", lang: "DE" }, "ES", "en")).toBe("DE")
  })
})

describe("LanguagePicker", () => {
  it("renders Español* active by default in Spanish mode even when detected is English", () => {
    const choice: LanguageChoice = { mode: "auto" }
    render(
      <I18nProvider initialLang="es">
        <LanguagePicker
          languages={FALLBACK_LANGUAGES}
          detected="EN-US"
          choice={choice}
          onChoice={() => {}}
        />
      </I18nProvider>
    )

    expect(screen.getByRole("group", { name: "Idioma de traducción" })).toBeInTheDocument()
    const spanishBtn = screen.getByRole("button", { name: /Español/ })
    const englishBtn = screen.getByRole("button", { name: "Inglés" })
    expect(spanishBtn).toHaveAttribute("aria-pressed", "true")
    expect(englishBtn).toHaveAttribute("aria-pressed", "false")
  })

  it("allocates zero Intl.DisplayNames instances during ArrowDown, ArrowUp, and hover navigation", () => {
    resetLanguageCacheForTests()
    const OriginalDisplayNames = Intl.DisplayNames
    let allocations = 0
    Reflect.set(
      Intl,
      "DisplayNames",
      new Proxy(OriginalDisplayNames, {
        construct(target, args, newTarget) {
          allocations += 1
          return Reflect.construct(target, args, newTarget)
        },
      })
    )

    try {
      render(
        <I18nProvider initialLang="en">
          <LanguagePicker
            languages={FALLBACK_LANGUAGES}
            detected="ES"
            choice={{ mode: "auto" }}
            onChoice={() => {}}
          />
        </I18nProvider>
      )

      const input = screen.getByRole("combobox", { name: "Other language" })
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: "a" } })

      const options = screen.getAllByRole("option")
      expect(options.length).toBeGreaterThan(2)

      // Reset counter once the initial language index and dropdown are rendered.
      allocations = 0

      fireEvent.keyDown(input, { key: "ArrowDown" })
      expect(options[1]).toHaveAttribute("aria-selected", "true")

      fireEvent.keyDown(input, { key: "ArrowUp" })
      expect(options[0]).toHaveAttribute("aria-selected", "true")

      fireEvent.mouseEnter(options[2]!)
      expect(options[2]).toHaveAttribute("aria-selected", "true")

      expect(allocations).toBe(0)
    } finally {
      Reflect.set(Intl, "DisplayNames", OriginalDisplayNames)
    }
  })

  it("recomputes the pre-folded index when languages prop updates from fallback to live list", () => {
    const choice: LanguageChoice = { mode: "auto" }
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <LanguagePicker
          languages={FALLBACK_LANGUAGES}
          detected="EN-US"
          choice={choice}
          onChoice={() => {}}
        />
      </I18nProvider>
    )

    const input = screen.getByRole("combobox", { name: "Other language" })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: "thai" } })
    expect(screen.queryAllByRole("option")).toHaveLength(0)

    const liveLanguages = [...FALLBACK_LANGUAGES, { code: "TH", name: "Thai" }]
    rerender(
      <I18nProvider initialLang="en">
        <LanguagePicker
          languages={liveLanguages}
          detected="EN-US"
          choice={choice}
          onChoice={() => {}}
        />
      </I18nProvider>
    )

    const options = screen.getAllByRole("option")
    expect(options).toHaveLength(1)
    expect(options[0]!.textContent).toContain("Thai")
  })

  it("opens up to 8 default supported languages immediately on focus before typing", () => {
    render(
      <I18nProvider initialLang="en">
        <LanguagePicker
          languages={FALLBACK_LANGUAGES}
          detected="EN-US"
          choice={{ mode: "auto" }}
          onChoice={() => {}}
        />
      </I18nProvider>
    )

    const input = screen.getByRole("combobox", { name: "Other language" })
    expect(screen.queryByRole("listbox")).toBeNull()

    fireEvent.focus(input)
    const listbox = screen.getByRole("listbox", { name: "Translation languages" })
    const options = screen.getAllByRole("option")
    expect(options).toHaveLength(8)
    expect(input).toHaveAttribute("aria-expanded", "true")
    expect(input).toHaveAttribute("aria-controls", listbox.id)
    expect(input).toHaveAttribute("aria-activedescendant", `${listbox.id}-0`)
    expect(options[0]).toHaveAttribute("aria-selected", "true")
  })

  it("shows localized muted empty-state messages in English, Spanish, and Japanese when no languages match", async () => {
    const cases = [
      { lang: "en" as const, label: "Other language", emptyText: "No matching languages" },
      { lang: "es" as const, label: "Otro idioma", emptyText: "No se encontraron idiomas" },
      { lang: "ja" as const, label: "その他の言語", emptyText: "一致する言語がありません" },
    ]

    for (const { lang, label, emptyText } of cases) {
      const { container, unmount } = render(
        <I18nProvider initialLang={lang}>
          <LiveAnnouncerProvider>
            <LanguagePicker
              languages={FALLBACK_LANGUAGES}
              detected="EN-US"
              choice={{ mode: "auto" }}
              onChoice={() => {}}
            />
          </LiveAnnouncerProvider>
        </I18nProvider>
      )

      const input = await screen.findByRole("combobox", { name: label })
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: "klingon" } })

      const emptyMessage = await screen.findByText(emptyText, { selector: "p" })
      expect(emptyMessage).toBeInTheDocument()
      expect(emptyMessage).not.toHaveAttribute("role")
      expect(emptyMessage).not.toHaveAttribute("aria-live")
      const inlineStatuses = Array.from(container.querySelectorAll('[role="status"]')).filter(
        (el) => !el.closest("[data-live-announcer]")
      )
      expect(inlineStatuses).toHaveLength(0)
      await waitFor(() => {
        const politeSlots = Array.from(
          document.querySelectorAll('[data-live-announcer] [role="status"]')
        ).map((slot) => slot.textContent)
        expect(politeSlots).toEqual([emptyText, ""])
      })
      expect(screen.queryByRole("listbox")).toBeNull()
      expect(input).toHaveAttribute("aria-expanded", "false")
      expect(input).not.toHaveAttribute("aria-controls")
      expect(input).not.toHaveAttribute("aria-activedescendant")

      // Editing the query immediately recovers matching results without refocusing.
      fireEvent.change(input, { target: { value: "espanol" } })
      expect(screen.queryByText(emptyText, { selector: "p" })).toBeNull()
      const options = screen.getAllByRole("option")
      expect(options.length).toBeGreaterThan(0)
      expect(options[0]!.textContent).toContain("Español")

      unmount()
    }
  })

  it("right-aligns the dropdown when near the right viewport edge and left-aligns when wrapped to the left edge", () => {
    const originalInnerWidth = window.innerWidth
    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 })
      const { unmount } = render(
        <I18nProvider initialLang="en">
          <LanguagePicker
            languages={FALLBACK_LANGUAGES}
            detected="ES"
            choice={{ mode: "auto" }}
            onChoice={() => {}}
          />
        </I18nProvider>
      )

      const input = screen.getByRole("combobox", { name: "Other language" })
      const wrapper = input.parentElement!
      wrapper.getBoundingClientRect = () =>
        ({ left: 176, right: 352, top: 40, bottom: 72, width: 176, height: 32, x: 176, y: 40, toJSON: () => ({}) })

      fireEvent.focus(input)
      const listbox = screen.getByRole("listbox")
      expect(listbox.className).toContain("right-0")
      expect(listbox.className).toContain("max-w-[calc(100vw-2rem)]")

      // Simulate wrapping to the left edge on a 320px viewport.
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 })
      wrapper.getBoundingClientRect = () =>
        ({ left: 26, right: 202, top: 80, bottom: 112, width: 176, height: 32, x: 26, y: 80, toJSON: () => ({}) })
      fireEvent(window, new Event("resize"))
      expect(screen.getByRole("listbox").className).toContain("left-0")

      unmount()
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth })
    }
  })

  it("reopens suggestions cleanly when typing immediately after Enter selection while focused", () => {
    const state: { choice: LanguageChoice } = { choice: { mode: "auto" } }
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <LanguagePicker
          languages={FALLBACK_LANGUAGES}
          detected="EN-US"
          choice={state.choice}
          onChoice={(next) => {
            state.choice = next
          }}
        />
      </I18nProvider>
    )

    const input = screen.getByRole("combobox", { name: "Other language" }) as HTMLInputElement
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: "espanol" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(state.choice).toEqual({ mode: "custom", lang: "ES" })

    rerender(
      <I18nProvider initialLang="en">
        <LanguagePicker
          languages={FALLBACK_LANGUAGES}
          detected="EN-US"
          choice={state.choice}
          onChoice={(next) => {
            state.choice = next
          }}
        />
      </I18nProvider>
    )
    expect(input.value).toBe("Español")

    // Browser appends the newly typed character to the displayed custom language name while focused.
    fireEvent.change(input, { target: { value: "Españolf" } })
    expect(input.value).toBe("f")
    fireEvent.change(input, { target: { value: "fr" } })
    expect(screen.getByRole("option", { name: /French/i })).toBeInTheDocument()
  })

  it("ignores Enter, Arrow navigation, and Escape during IME composition without changing the language or closing the menu", () => {
    const onChoice = mock()
    render(
      <I18nProvider initialLang="ja">
        <LanguagePicker
          languages={FALLBACK_LANGUAGES}
          detected="EN-US"
          choice={{ mode: "auto" }}
          onChoice={onChoice}
        />
      </I18nProvider>
    )

    const input = screen.getByRole("combobox", { name: "その他の言語" })
    fireEvent.focus(input)
    const options = screen.getAllByRole("option")
    expect(options[0]).toHaveAttribute("aria-selected", "true")

    // Standard IME composition flag on keydown (e.g., confirming Japanese text with Enter).
    fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true })
    expect(options[0]).toHaveAttribute("aria-selected", "true")
    fireEvent.keyDown(input, { key: "ArrowUp", isComposing: true })
    expect(options[0]).toHaveAttribute("aria-selected", "true")
    fireEvent.keyDown(input, { key: "Enter", isComposing: true })
    expect(onChoice).not.toHaveBeenCalled()
    expect(screen.getByRole("listbox")).toBeInTheDocument()
    expect(input).toHaveAttribute("aria-expanded", "true")
    fireEvent.keyDown(input, { key: "Escape", isComposing: true })
    expect(screen.getByRole("listbox")).toBeInTheDocument()

    // Composition lifecycle events and legacy keyCode 229 (WebKit/Safari IME confirmation).
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: "ArrowDown" })
    expect(options[0]).toHaveAttribute("aria-selected", "true")
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onChoice).not.toHaveBeenCalled()
    expect(screen.getByRole("listbox")).toBeInTheDocument()
    fireEvent.compositionEnd(input)

    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })
    expect(onChoice).not.toHaveBeenCalled()
    expect(screen.getByRole("listbox")).toBeInTheDocument()

    // Once composition has ended, navigation and Enter selection work normally.
    fireEvent.keyDown(input, { key: "ArrowDown" })
    expect(options[1]).toHaveAttribute("aria-selected", "true")
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(onChoice).toHaveBeenCalledWith({ mode: "custom", lang: FALLBACK_LANGUAGES[1]!.code })
    expect(screen.queryByRole("listbox")).toBeNull()
  })
})
