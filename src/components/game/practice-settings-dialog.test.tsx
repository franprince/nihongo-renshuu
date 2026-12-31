import { afterEach, describe, expect, it, mock } from "bun:test"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nProvider } from "@/lib/i18n"
import en from "@/locales/en.json"
import { PracticeSettingsDialog } from "./practice-settings-dialog"

afterEach(() => cleanup())

describe("PracticeSettingsDialog scroll cue", () => {
  it("shows the scroll cue when content overflows and hides it at the bottom", async () => {
    render(
      <I18nProvider initialLang="en">
        <PracticeSettingsDialog open onOpenChange={mock()} onApply={mock()}>
          <div style={{ height: "1200px" }}>Tall content</div>
        </PracticeSettingsDialog>
      </I18nProvider>
    )

    const dialog = screen.getByRole("dialog")
    const scrollContainer = dialog.querySelector(".overflow-y-auto") as HTMLDivElement
    expect(scrollContainer).toBeTruthy()

    Object.defineProperty(scrollContainer, "scrollHeight", { value: 900, configurable: true })
    Object.defineProperty(scrollContainer, "clientHeight", { value: 300, configurable: true })
    Object.defineProperty(scrollContainer, "scrollTop", { value: 0, writable: true, configurable: true })

    await act(async () => {
      fireEvent.scroll(scrollContainer)
    })
    const scrollCue = screen.getByTestId("settings-scroll-cue")
    expect(scrollCue).toBeTruthy()
    expect(scrollCue.className).toContain("z-20")

    scrollContainer.scrollTop = 600
    await act(async () => {
      fireEvent.scroll(scrollContainer)
    })
    expect(screen.queryByTestId("settings-scroll-cue")).toBeNull()
  })

  it("applies scroll-pb-16 and nudges scrollTop when a bottom control receives focus", async () => {
    render(
      <I18nProvider initialLang="en">
        <PracticeSettingsDialog open onOpenChange={mock()} onApply={mock()}>
          <div style={{ height: "1200px" }}>
            <button type="button">Bottom option</button>
          </div>
        </PracticeSettingsDialog>
      </I18nProvider>
    )

    const dialog = screen.getByRole("dialog")
    const scrollContainer = dialog.querySelector(".overflow-y-auto") as HTMLDivElement
    const bottomButton = screen.getByRole("button", { name: "Bottom option" })

    expect(scrollContainer.className).toContain("scroll-pb-16")

    Object.defineProperty(scrollContainer, "scrollHeight", { value: 348, configurable: true })
    Object.defineProperty(scrollContainer, "clientHeight", { value: 300, configurable: true })
    Object.defineProperty(scrollContainer, "scrollTop", { value: 0, writable: true, configurable: true })

    await act(async () => {
      fireEvent.scroll(scrollContainer)
    })
    expect(screen.getByTestId("settings-scroll-cue")).toBeTruthy()

    scrollContainer.getBoundingClientRect = () =>
      ({ top: 100, bottom: 400, left: 0, right: 500, width: 500, height: 300, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect
    bottomButton.getBoundingClientRect = () =>
      ({ top: 340, bottom: 384, left: 20, right: 200, width: 180, height: 44, x: 20, y: 340, toJSON: () => ({}) }) as DOMRect

    await act(async () => {
      fireEvent.focus(bottomButton)
    })

    expect(scrollContainer.scrollTop).toBe(48)
    expect(screen.queryByTestId("settings-scroll-cue")).toBeNull()
  })

  it("renders restartNotice only when showRestartNotice is true", () => {
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <PracticeSettingsDialog open onOpenChange={mock()} onApply={mock()} showRestartNotice={false}>
          <div>Settings body</div>
        </PracticeSettingsDialog>
      </I18nProvider>
    )
    expect(screen.queryByText(en["practice.restartNotice"])).toBeNull()

    rerender(
      <I18nProvider initialLang="en">
        <PracticeSettingsDialog open onOpenChange={mock()} onApply={mock()} showRestartNotice>
          <div>Settings body</div>
        </PracticeSettingsDialog>
      </I18nProvider>
    )
    expect(screen.getByText(en["practice.restartNotice"])).toBeTruthy()
  })

  it("renders earlyCompleteNotice in the footer live region when showEarlyCompleteNotice is true and yields to showRestartNotice", () => {
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <PracticeSettingsDialog open onOpenChange={mock()} onApply={mock()} showEarlyCompleteNotice={false}>
          <div>Settings body</div>
        </PracticeSettingsDialog>
      </I18nProvider>
    )
    const dialog = screen.getByRole("dialog")
    const statusRegion = dialog.querySelector('footer [role="status"]')
    expect(statusRegion).not.toBeNull()
    expect(screen.queryByText(en["practice.earlyCompleteNotice"])).toBeNull()

    rerender(
      <I18nProvider initialLang="en">
        <PracticeSettingsDialog open onOpenChange={mock()} onApply={mock()} showEarlyCompleteNotice>
          <div>Settings body</div>
        </PracticeSettingsDialog>
      </I18nProvider>
    )
    expect(statusRegion?.textContent).toContain(en["practice.earlyCompleteNotice"])
    expect(screen.queryByText(en["practice.restartNotice"])).toBeNull()

    rerender(
      <I18nProvider initialLang="en">
        <PracticeSettingsDialog open onOpenChange={mock()} onApply={mock()} showRestartNotice showEarlyCompleteNotice>
          <div>Settings body</div>
        </PracticeSettingsDialog>
      </I18nProvider>
    )
    expect(statusRegion?.textContent).toContain(en["practice.restartNotice"])
    expect(screen.queryByText(en["practice.earlyCompleteNotice"])).toBeNull()
  })
})
