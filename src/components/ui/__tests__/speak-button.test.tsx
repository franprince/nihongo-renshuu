import { useState } from "react"
import { afterEach, describe, expect, it, mock } from "bun:test"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nProvider } from "@/lib/i18n"
import { LiveAnnouncerProvider } from "../live-region"
import { SpeakButton } from "../speak-button"

afterEach(() => {
  cleanup()
})

describe("SpeakButton", () => {
  it("renders a listen button and invokes speechSynthesis when available", () => {
    const cancel = mock()
    const speak = mock()
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")
    const originalUtteranceDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "SpeechSynthesisUtterance",
    )

    class FakeUtterance {
      text: string
      lang = ""
      rate = 1
      constructor(text: string) {
        this.text = text
      }
    }

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      writable: true,
      enumerable: true,
      value: { cancel, speak, getVoices: () => [] },
    })
    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
      configurable: true,
      writable: true,
      enumerable: true,
      value: FakeUtterance,
    })

    try {
      render(
        <I18nProvider initialLang="en">
          <SpeakButton text="図書館" showLabel />
        </I18nProvider>,
      )

      const button = screen.getByRole("button", { name: "Listen" })
      expect(button).toBeEnabled()
      fireEvent.click(button)
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(speak).toHaveBeenCalledTimes(1)
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      } else {
        delete (window as unknown as Record<string, unknown>).speechSynthesis
      }
      if (originalUtteranceDescriptor) {
        Object.defineProperty(globalThis, "SpeechSynthesisUtterance", originalUtteranceDescriptor)
      } else {
        delete (globalThis as unknown as Record<string, unknown>).SpeechSynthesisUtterance
      }
    }
  })

  it("marks the button aria-disabled with a localized no-Japanese-voice label when only non-Japanese voices exist", () => {
    const cancel = mock()
    const speak = mock()
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      writable: true,
      enumerable: true,
      value: {
        cancel,
        speak,
        getVoices: () => [
          { lang: "en-US", name: "English" },
          { lang: "es-ES", name: "Spanish" },
        ],
        addEventListener: mock(),
        removeEventListener: mock(),
      },
    })

    try {
      render(
        <I18nProvider initialLang="en">
          <SpeakButton text="ついたち" showLabel />
        </I18nProvider>,
      )

      const button = screen.getByRole("button", { name: "No Japanese voice installed" })
      expect(button).toBeEnabled()
      expect(button).toHaveAttribute("aria-disabled", "true")
      expect(button.getAttribute("title")).toBe("No Japanese voice installed")
      button.focus()
      expect(document.activeElement === button).toBe(true)
      // Inline label is already shown when showLabel is true -> no redundant tooltip
      expect(screen.queryByRole("tooltip")).toBeNull()
      fireEvent.click(button)
      expect(screen.queryByRole("tooltip")).toBeNull()
      expect(cancel).not.toHaveBeenCalled()
      expect(speak).not.toHaveBeenCalled()
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      } else {
        delete (window as unknown as Record<string, unknown>).speechSynthesis
      }
    }
  })

  it("reacts to voiceschanged events as async voices load", () => {
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")
    let voices: Array<{ lang: string; name: string }> = []
    const listeners = new Set<() => void>()

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      writable: true,
      enumerable: true,
      value: {
        cancel: mock(),
        speak: mock(),
        getVoices: () => voices,
        addEventListener: (event: string, listener: () => void) => {
          if (event === "voiceschanged") listeners.add(listener)
        },
        removeEventListener: (event: string, listener: () => void) => {
          if (event === "voiceschanged") listeners.delete(listener)
        },
      },
    })

    const emitVoicesChanged = () => {
      act(() => {
        for (const listener of listeners) listener()
      })
    }

    try {
      const { unmount } = render(
        <I18nProvider initialLang="es">
          <SpeakButton text="きんようび" showLabel />
        </I18nProvider>,
      )

      // Initial empty voice list remains enabled while voices load asynchronously
      const initialButton = screen.getByRole("button", { name: "Escuchar" })
      expect(initialButton).toBeEnabled()
      expect(initialButton).toHaveAttribute("aria-disabled", "false")

      // Voices load without Japanese -> marks aria-disabled with Spanish localized notice while staying focusable
      voices = [{ lang: "en-US", name: "English" }]
      emitVoicesChanged()
      const unavailableButton = screen.getByRole("button", { name: "No hay voz japonesa instalada" })
      expect(unavailableButton).toBeEnabled()
      expect(unavailableButton).toHaveAttribute("aria-disabled", "true")
      unavailableButton.focus()
      expect(document.activeElement === unavailableButton).toBe(true)

      // Japanese voice (including underscore locale tag) becomes available -> re-enables
      voices = [{ lang: "en-US", name: "English" }, { lang: "ja_JP", name: "Japanese" }]
      emitVoicesChanged()
      const reenabledButton = screen.getByRole("button", { name: "Escuchar" })
      expect(reenabledButton).toBeEnabled()
      expect(reenabledButton).toHaveAttribute("aria-disabled", "false")

      unmount()
      expect(listeners.size).toBe(0)
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      } else {
        delete (window as unknown as Record<string, unknown>).speechSynthesis
      }
    }
  })

  it("marks the button aria-disabled with noSpeech label when speechSynthesis is unsupported", () => {
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")
    delete (window as unknown as Record<string, unknown>).speechSynthesis

    try {
      render(
        <I18nProvider initialLang="en">
          <SpeakButton text="こんにちは" showLabel />
        </I18nProvider>,
      )

      const button = screen.getByRole("button", { name: "Speech is not available in this browser" })
      expect(button).toBeEnabled()
      expect(button).toHaveAttribute("aria-disabled", "true")
      button.focus()
      expect(document.activeElement === button).toBe(true)
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      }
    }
  })

  it("announces consecutive speech errors via LiveAnnouncerProvider without mounting inline live regions", () => {
    let lastUtterance: { onerror?: (e: { error: string }) => void } | undefined
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")
    const originalUtteranceDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "SpeechSynthesisUtterance",
    )

    class FakeUtterance {
      text: string
      lang = ""
      rate = 1
      onerror?: (e: { error: string }) => void
      constructor(text: string) {
        this.text = text
      }
    }

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      writable: true,
      enumerable: true,
      value: {
        cancel: mock(),
        speak: mock((utterance: FakeUtterance) => {
          lastUtterance = utterance
        }),
        getVoices: () => [],
      },
    })
    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
      configurable: true,
      writable: true,
      enumerable: true,
      value: FakeUtterance,
    })

    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <SpeakButton text="図書館" showLabel />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const politeSlots = () =>
        Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]')).map(
          slot => slot.textContent,
        )

      const button = screen.getByRole("button", { name: "Listen" })
      fireEvent.click(button)
      act(() => {
        lastUtterance?.onerror?.({ error: "synthesis-failed" })
      })

      const inlineStatuses = Array.from(container.querySelectorAll('[role="status"]')).filter(
        el => !el.closest("[data-live-announcer]"),
      )
      expect(inlineStatuses).toHaveLength(0)
      const errorSpan = screen
        .getAllByText("Could not play audio.")
        .find(el => !el.closest("[data-live-announcer]"))
      expect(errorSpan).toBeDefined()
      expect(errorSpan).not.toHaveAttribute("aria-live")
      expect(politeSlots()).toEqual(["Could not play audio.", ""])

      // Trigger a second identical failure and verify slot alternation for re-announcement.
      fireEvent.click(button)
      act(() => {
        lastUtterance?.onerror?.({ error: "synthesis-failed" })
      })
      expect(politeSlots()).toEqual(["", "Could not play audio."])
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      } else {
        delete (window as unknown as Record<string, unknown>).speechSynthesis
      }
      if (originalUtteranceDescriptor) {
        Object.defineProperty(globalThis, "SpeechSynthesisUtterance", originalUtteranceDescriptor)
      } else {
        delete (globalThis as unknown as Record<string, unknown>).SpeechSynthesisUtterance
      }
    }
  })

  it("shares one cached voice status and one voiceschanged listener across 50 SpeakButton instances", () => {
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")
    let voices: Array<{ lang: string; name: string }> = [
      ...Array.from({ length: 79 }, (_, i) => ({ lang: "en-US", name: `English ${i}` })),
      { lang: "ja-JP", name: "Japanese" },
    ]
    const listeners = new Set<() => void>()
    const getVoices = mock(() => voices)
    const addEventListener = mock((event: string, listener: () => void) => {
      if (event === "voiceschanged") listeners.add(listener)
    })
    const removeEventListener = mock((event: string, listener: () => void) => {
      if (event === "voiceschanged") listeners.delete(listener)
    })

    let synthReads = 0
    const synthMock = {
      cancel: mock(),
      speak: mock(),
      getVoices,
      addEventListener,
      removeEventListener,
    }

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      enumerable: true,
      get() {
        synthReads += 1
        return synthMock
      },
    })

    const emitVoicesChanged = () => {
      act(() => {
        for (const listener of listeners) listener()
      })
    }

    const lines = Array.from({ length: 50 }, (_, i) => `歌詞の行 ${i + 1}`)

    function LyricsHarness() {
      const [selectedWord, setSelectedWord] = useState(0)
      return (
        <div>
          <button type="button" onClick={() => setSelectedWord((w) => w + 1)}>
            Select word {selectedWord}
          </button>
          {lines.map((line, i) => (
            <SpeakButton key={i} text={line} label={`Listen line ${i + 1}`} />
          ))}
        </div>
      )
    }

    try {
      const { unmount } = render(
        <I18nProvider initialLang="en">
          <LyricsHarness />
        </I18nProvider>,
      )

      // Mount of 50 SpeakButton instances invokes getVoices once and attaches 1 listener
      expect(getVoices).toHaveBeenCalledTimes(1)
      expect(addEventListener).toHaveBeenCalledTimes(1)
      expect(listeners.size).toBe(1)

      // Parent re-renders twice with unchanged SpeakButton props -> 0 getVoices calls, 0 SpeakButton re-renders
      const synthReadsAfterMount = synthReads
      const selectBtn = screen.getByRole("button", { name: "Select word 0" })
      fireEvent.click(selectBtn)
      fireEvent.click(selectBtn)
      expect(screen.getByRole("button", { name: "Select word 2" })).toBeInTheDocument()
      expect(getVoices).toHaveBeenCalledTimes(1)
      expect(synthReads).toBe(synthReadsAfterMount)

      // voiceschanged with unchanged status ("available" -> "available") invokes getVoices once and notifies 0 subscribers
      voices = [
        ...voices,
        { lang: "fr-FR", name: "French" },
      ]
      emitVoicesChanged()
      expect(getVoices).toHaveBeenCalledTimes(2)
      expect(synthReads - synthReadsAfterMount).toBeLessThan(10)

      // voiceschanged transitioning "available" -> "no_ja_voice" invokes getVoices once and updates all 50 buttons
      voices = [{ lang: "en-US", name: "English" }]
      emitVoicesChanged()
      expect(getVoices).toHaveBeenCalledTimes(3)
      const disabledButtons = screen.getAllByRole("button", { name: "No Japanese voice installed" })
      expect(disabledButtons).toHaveLength(50)
      for (const btn of disabledButtons) {
        expect(btn).toBeEnabled()
        expect(btn).toHaveAttribute("aria-disabled", "true")
      }
      // No tooltip nodes mounted until a button is interacted with
      expect(screen.queryByRole("tooltip")).toBeNull()

      // voiceschanged transitioning "no_ja_voice" -> "available" invokes getVoices once and re-enables all 50 buttons
      voices = [{ lang: "en-US", name: "English" }, { lang: "ja-JP", name: "Japanese" }]
      emitVoicesChanged()
      expect(getVoices).toHaveBeenCalledTimes(4)
      expect(screen.getByRole("button", { name: "Listen line 1" })).toBeEnabled()
      expect(screen.getByRole("button", { name: "Listen line 50" })).toBeEnabled()

      // Unmounting all SpeakButton instances removes the single listener and clears cache
      unmount()
      expect(removeEventListener).toHaveBeenCalledTimes(1)
      expect(listeners.size).toBe(0)

      // Remounting after full unmount re-queries getVoices because cache was cleared
      const remount = render(
        <I18nProvider initialLang="en">
          <SpeakButton text="もう一度" showLabel />
        </I18nProvider>,
      )
      expect(getVoices).toHaveBeenCalledTimes(5)
      expect(addEventListener).toHaveBeenCalledTimes(2)
      remount.unmount()
      expect(removeEventListener).toHaveBeenCalledTimes(2)
      expect(listeners.size).toBe(0)
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      } else {
        delete (window as unknown as Record<string, unknown>).speechSynthesis
      }
    }
  })

  it("invalidates cached voice status when window.speechSynthesis is replaced with a new object", () => {
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")
    const getVoicesA = mock(() => [{ lang: "ja-JP", name: "Japanese" }])
    const getVoicesB = mock(() => [{ lang: "en-US", name: "English" }])

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      writable: true,
      enumerable: true,
      value: {
        cancel: mock(),
        speak: mock(),
        getVoices: getVoicesA,
        addEventListener: mock(),
        removeEventListener: mock(),
      },
    })

    try {
      const { rerender } = render(
        <I18nProvider initialLang="en">
          <SpeakButton text="日本語" showLabel />
        </I18nProvider>,
      )

      expect(screen.getByRole("button", { name: "Listen" })).toBeEnabled()
      expect(getVoicesA).toHaveBeenCalledTimes(1)

      // Replace window.speechSynthesis with a different object reference without unmounting
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        writable: true,
        enumerable: true,
        value: {
          cancel: mock(),
          speak: mock(),
          getVoices: getVoicesB,
          addEventListener: mock(),
          removeEventListener: mock(),
        },
      })

      rerender(
        <I18nProvider initialLang="en">
          <SpeakButton text="にほんご" showLabel />
        </I18nProvider>,
      )

      expect(getVoicesB).toHaveBeenCalledTimes(1)
      const replacedButton = screen.getByRole("button", { name: "No Japanese voice installed" })
      expect(replacedButton).toBeEnabled()
      expect(replacedButton).toHaveAttribute("aria-disabled", "true")
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      } else {
        delete (window as unknown as Record<string, unknown>).speechSynthesis
      }
    }
  })

  it("shows and announces a tooltip for icon-only SpeakButton when no Japanese voice is installed, and clears it on voiceschanged", () => {
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")
    const cancel = mock()
    const speak = mock()
    let voices: Array<{ lang: string; name: string }> = [{ lang: "en-US", name: "English" }]
    const listeners = new Set<() => void>()

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      writable: true,
      enumerable: true,
      value: {
        cancel,
        speak,
        getVoices: () => voices,
        addEventListener: (event: string, listener: () => void) => {
          if (event === "voiceschanged") listeners.add(listener)
        },
        removeEventListener: (event: string, listener: () => void) => {
          if (event === "voiceschanged") listeners.delete(listener)
        },
      },
    })

    const emitVoicesChanged = () => {
      act(() => {
        for (const listener of listeners) listener()
      })
    }

    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <SpeakButton text="日本語" label="Listen to line" />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const politeSlots = () =>
        Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]')).map(
          slot => slot.textContent,
        )

      const button = screen.getByRole("button", { name: "No Japanese voice installed" })
      expect(button).toBeEnabled()
      expect(button).toHaveAttribute("aria-disabled", "true")
      expect(button).not.toHaveAttribute("aria-describedby")
      expect(screen.queryByRole("tooltip")).toBeNull()

      // Focus opens tooltip linked via aria-describedby
      act(() => {
        button.focus()
      })
      expect(document.activeElement === button).toBe(true)
      const tooltipOnFocus = screen.getByRole("tooltip")
      expect(tooltipOnFocus).toHaveTextContent("No Japanese voice installed")
      expect(button).toHaveAttribute("aria-describedby", tooltipOnFocus.id)

      // Escape dismisses tooltip
      fireEvent.keyDown(button, { key: "Escape" })
      expect(screen.queryByRole("tooltip")).toBeNull()
      expect(button).not.toHaveAttribute("aria-describedby")

      // Hover opens, moving onto tooltip keeps it open, and leaving dismisses it
      act(() => {
        button.blur()
      })
      expect(document.activeElement === button).toBe(false)
      fireEvent.mouseEnter(button)
      const tooltipOnHover = screen.getByRole("tooltip")
      expect(tooltipOnHover).toHaveTextContent("No Japanese voice installed")
      expect(tooltipOnHover.className).not.toContain("pointer-events-none")
      fireEvent.mouseLeave(button, { relatedTarget: tooltipOnHover })
      fireEvent.mouseEnter(tooltipOnHover)
      expect(screen.getByRole("tooltip")).toHaveTextContent("No Japanese voice installed")
      fireEvent.mouseLeave(tooltipOnHover)
      expect(screen.queryByRole("tooltip")).toBeNull()

      // Escape dismisses hovered tooltip even without keyboard focus and stops propagation to ancestors
      const parentEscape = mock()
      container.addEventListener("keydown", (e) => {
        if (e.key === "Escape") parentEscape()
      })
      fireEvent.mouseEnter(button)
      expect(screen.getByRole("tooltip")).toHaveTextContent("No Japanese voice installed")
      expect(document.activeElement === button).toBe(false)
      fireEvent.keyDown(document.body, { key: "Escape" })
      expect(screen.queryByRole("tooltip")).toBeNull()
      expect(button).not.toHaveAttribute("aria-describedby")
      expect(parentEscape).not.toHaveBeenCalled()

      // Subsequent Escape after tooltip is closed propagates normally
      fireEvent.keyDown(container, { key: "Escape" })
      expect(parentEscape).toHaveBeenCalledTimes(1)

      // Click shows tooltip, announces via LiveAnnouncerProvider, and never calls speak/cancel
      fireEvent.click(button)
      expect(screen.getByRole("tooltip")).toHaveTextContent("No Japanese voice installed")
      expect(cancel).not.toHaveBeenCalled()
      expect(speak).not.toHaveBeenCalled()
      expect(politeSlots()).toEqual(["No Japanese voice installed", ""])

      const inlineStatuses = Array.from(container.querySelectorAll('[role="status"]')).filter(
        el => !el.closest("[data-live-announcer]"),
      )
      expect(inlineStatuses).toHaveLength(0)

      // Blur dismisses tooltip
      fireEvent.blur(button)
      expect(screen.queryByRole("tooltip")).toBeNull()

      // Open tooltip again, then enable a Japanese voice via voiceschanged -> tooltip clears
      fireEvent.click(button)
      expect(screen.getByRole("tooltip")).toHaveTextContent("No Japanese voice installed")
      voices = [{ lang: "en-US", name: "English" }, { lang: "ja-JP", name: "Japanese" }]
      emitVoicesChanged()
      expect(screen.queryByRole("tooltip")).toBeNull()
      const enabledButton = screen.getByRole("button", { name: "Listen to line" })
      expect(enabledButton).toHaveAttribute("aria-disabled", "false")
      expect(enabledButton).not.toHaveAttribute("aria-describedby")
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      } else {
        delete (window as unknown as Record<string, unknown>).speechSynthesis
      }
    }
  })

  it("shows and announces a tooltip for icon-only SpeakButton when speechSynthesis is unsupported", () => {
    const originalSpeechDescriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis")
    delete (window as unknown as Record<string, unknown>).speechSynthesis

    try {
      const { container } = render(
        <I18nProvider initialLang="en">
          <LiveAnnouncerProvider>
            <SpeakButton text="こんにちは" />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const politeSlots = () =>
        Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]')).map(
          slot => slot.textContent,
        )

      const button = screen.getByRole("button", { name: "Speech is not available in this browser" })
      expect(button).toBeEnabled()
      expect(button).toHaveAttribute("aria-disabled", "true")
      expect(screen.queryByRole("tooltip")).toBeNull()

      // Focus opens tooltip
      act(() => {
        button.focus()
      })
      expect(document.activeElement === button).toBe(true)
      const tooltip = screen.getByRole("tooltip")
      expect(tooltip).toHaveTextContent("Speech is not available in this browser")
      expect(button).toHaveAttribute("aria-describedby", tooltip.id)

      // Blur dismisses tooltip
      fireEvent.blur(button)
      expect(screen.queryByRole("tooltip")).toBeNull()

      // Click opens tooltip and announces localized reason
      fireEvent.click(button)
      expect(screen.getByRole("tooltip")).toHaveTextContent("Speech is not available in this browser")
      expect(politeSlots()).toEqual(["Speech is not available in this browser", ""])
    } finally {
      if (originalSpeechDescriptor) {
        Object.defineProperty(window, "speechSynthesis", originalSpeechDescriptor)
      }
    }
  })
})
