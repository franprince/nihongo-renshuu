import { afterEach, describe, expect, it, mock } from "bun:test"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { PracticeStatusCard } from "../index"

afterEach(() => {
  cleanup()
})

describe("PracticeStatusCard", () => {
  it("renders standalone loading state on .ink-card with aria-busy and motion-safe pulse", () => {
    const { container } = render(
      <PracticeStatusCard status="loading" message="Loading..." />,
    )

    const card = container.querySelector('[data-practice-status="loading"]') as HTMLElement
    expect(card).not.toBeNull()
    expect(card).toHaveClass("ink-card")
    expect(card).toHaveAttribute("aria-busy", "true")
    expect(card).toHaveAttribute("data-surface", "standalone")

    const label = screen.getByText("Loading...", { selector: "p" })
    expect(label).toHaveClass("motion-safe:animate-pulse")
    expect(label.className.split(/\s+/)).not.toContain("animate-pulse")
    expect(screen.queryByRole("button")).toBeNull()
    expect(container.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull()
  })

  it("renders standalone error state on .ink-card with themed retry Button", () => {
    const onRetry = mock()
    const { container } = render(
      <PracticeStatusCard
        status="error"
        message="Could not load this practice. Try again."
        actionLabel="Try again"
        onAction={onRetry}
      />,
    )

    const card = container.querySelector('[data-practice-status="error"]') as HTMLElement
    expect(card).not.toBeNull()
    expect(card).toHaveClass("ink-card")
    expect(card).not.toHaveAttribute("aria-busy")
    expect(screen.getByText("Could not load this practice. Try again.", { selector: "p" })).toBeTruthy()

    const retryButton = screen.getByRole("button", { name: "Try again" })
    expect(retryButton).toHaveAttribute("data-slot", "button")
    expect(retryButton).toHaveAttribute("data-variant", "default")
    expect(retryButton).toHaveClass("min-h-11")

    fireEvent.click(retryButton)
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull()
  })

  it("renders standalone empty state with description and secondary Button", () => {
    const onSettings = mock()
    const { container } = render(
      <PracticeStatusCard
        status="empty"
        message="No words available"
        description="Try selecting more character groups."
        actionLabel="Settings"
        onAction={onSettings}
      />,
    )

    const card = container.querySelector('[data-practice-status="empty"]') as HTMLElement
    expect(card).not.toBeNull()
    expect(card).toHaveClass("ink-card")
    expect(card).not.toHaveAttribute("aria-busy")
    expect(screen.getByText("No words available", { selector: "p" })).toBeTruthy()
    expect(screen.getByText("Try selecting more character groups.", { selector: "p" })).toBeTruthy()

    const settingsButton = screen.getByRole("button", { name: "Settings" })
    expect(settingsButton).toHaveAttribute("data-slot", "button")
    expect(settingsButton).toHaveAttribute("data-variant", "secondary")
    expect(settingsButton).toHaveClass("min-h-11")

    fireEvent.click(settingsButton)
    expect(onSettings).toHaveBeenCalledTimes(1)
  })

  it("renders inline surface without .ink-card shadow and merges custom className", () => {
    const onRetry = mock()
    const { container } = render(
      <PracticeStatusCard
        status="error"
        surface="inline"
        className="col-span-full"
        message="Could not load this practice. Try again."
        actionLabel="Try again"
        onAction={onRetry}
      />,
    )

    const card = container.querySelector('[data-practice-status="error"]') as HTMLElement
    expect(card).not.toBeNull()
    expect(card).toHaveAttribute("data-surface", "inline")
    expect(card).not.toHaveClass("ink-card")
    expect(card).toHaveClass("border", "col-span-full")

    const retryButton = screen.getByRole("button", { name: "Try again" })
    expect(retryButton).toHaveAttribute("data-slot", "button")
    expect(retryButton).toHaveClass("min-h-11")
    fireEvent.click(retryButton)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
