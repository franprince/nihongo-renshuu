import { describe, expect, it } from "bun:test"
import { render, screen } from "@testing-library/react"
import { I18nProvider } from "@/lib/i18n"
import { SessionProgress } from "./session-progress"

describe("SessionProgress", () => {
  it("exposes exact correct, incorrect, and skipped counts in progress bar aria-label", () => {
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <SessionProgress
          answeredCount={5}
          targetCount={10}
          playMode="session"
          sessionComplete={false}
          outcomes={["correct", "correct", "correct", "incorrect", "skipped"]}
        />
      </I18nProvider>,
    )

    const marks = screen.getByRole("progressbar", {
      name: "5 of 10 completed: 3 correct, 1 incorrect, 1 skipped",
    })
    expect(marks).toBeTruthy()

    rerender(
      <I18nProvider initialLang="en">
        <SessionProgress
          answeredCount={6}
          targetCount={10}
          playMode="session"
          sessionComplete={false}
          outcomes={["correct", "correct", "correct", "incorrect", "skipped", "incorrect"]}
        />
      </I18nProvider>,
    )

    expect(
      screen.getByRole("progressbar", {
        name: "6 of 10 completed: 3 correct, 2 incorrect, 1 skipped",
      }),
    ).toBeTruthy()
  })

  it("localizes progress bar outcome summary in Spanish", () => {
    render(
      <I18nProvider initialLang="es">
        <SessionProgress
          answeredCount={2}
          targetCount={5}
          playMode="session"
          sessionComplete={false}
          outcomes={["correct", "skipped"]}
        />
      </I18nProvider>,
    )

    expect(
      screen.getByRole("progressbar", {
        name: "2 de 5 completadas: 1 correctas, 0 incorrectas, 1 saltadas",
      }),
    ).toBeTruthy()
  })

  it("renders filter-specific review deck badges for saved, missed, and combined reviews", () => {
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <SessionProgress
          answeredCount={0}
          targetCount={3}
          playMode="session"
          sessionComplete={false}
          reviewing
          reviewSource="deck"
          reviewItemSource="saved"
        />
      </I18nProvider>,
    )
    expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing saved")

    rerender(
      <I18nProvider initialLang="en">
        <SessionProgress
          answeredCount={0}
          targetCount={3}
          playMode="session"
          sessionComplete={false}
          reviewing
          reviewSource="deck"
          reviewItemSource="missed"
        />
      </I18nProvider>,
    )
    expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing missed")

    rerender(
      <I18nProvider initialLang="en">
        <SessionProgress
          answeredCount={0}
          targetCount={3}
          playMode="session"
          sessionComplete={false}
          reviewing
          reviewSource="deck"
        />
      </I18nProvider>,
    )
    expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing deck")
  })

  it("renders wrapping flex classes and responsive progress bar classes without dropping badge or progressbar label", () => {
    render(
      <I18nProvider initialLang="es">
        <SessionProgress
          answeredCount={0}
          targetCount={3}
          playMode="session"
          sessionComplete={false}
          reviewing
          reviewSource="deck"
          reviewItemSource="saved"
        />
      </I18nProvider>,
    )

    const container = screen.getByTestId("session-progress")
    expect(container.className).toContain("min-w-0")
    expect(container.className).toContain("flex-wrap")
    expect(container.className).toContain("gap-x-3")
    expect(container.className).toContain("gap-y-1.5")

    const badge = screen.getByText("Repasando guardados")
    expect(badge.className).toContain("min-w-0")
    expect(badge.className).toContain("break-words")
    expect(badge.className).not.toContain("whitespace-nowrap")

    const progressBar = screen.getByRole("progressbar", {
      name: "0 de 3 completadas: 0 correctas, 0 incorrectas, 0 saltadas",
    })
    expect(progressBar.className).toContain("w-full")
    expect(progressBar.className).toContain("basis-full")
    expect(progressBar.className).toContain("sm:w-auto")
    expect(progressBar.className).toContain("sm:min-w-12")
    expect(progressBar.className).toContain("sm:basis-auto")
    expect(progressBar.className).toContain("sm:flex-1")
  })

  it("allows infinite mode label to wrap while staying right-aligned", () => {
    render(
      <I18nProvider initialLang="en">
        <SessionProgress
          answeredCount={12}
          targetCount={10}
          playMode="infinite"
          sessionComplete={false}
        />
      </I18nProvider>,
    )

    const infiniteLabel = screen.getByText("Infinite")
    expect(infiniteLabel.className).toContain("ml-auto")
    expect(infiniteLabel.className).not.toContain("whitespace-nowrap")
  })

  it("hides the active reviewing badge once the review session completes", () => {
    const { rerender } = render(
      <I18nProvider initialLang="en">
        <SessionProgress
          answeredCount={1}
          targetCount={2}
          playMode="session"
          sessionComplete={false}
          reviewing
          reviewSource="deck"
          reviewItemSource="saved"
        />
      </I18nProvider>,
    )
    expect(screen.getByTestId("session-progress").textContent).toContain("Reviewing saved")

    rerender(
      <I18nProvider initialLang="en">
        <SessionProgress
          answeredCount={2}
          targetCount={2}
          playMode="session"
          sessionComplete={true}
          reviewing
          reviewSource="deck"
          reviewItemSource="saved"
        />
      </I18nProvider>,
    )
    const progress = screen.getByTestId("session-progress")
    expect(progress.textContent).toContain("2 questions completed")
    expect(progress.textContent).not.toContain("Reviewing saved")
    expect(progress.textContent).not.toContain("Reviewing deck")
    expect(progress.textContent).not.toContain("Reviewing missed")
  })
})
