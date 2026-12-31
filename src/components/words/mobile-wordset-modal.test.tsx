import { describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { MobileWordsetModal } from "./mobile-wordset-modal"

const baseProps = {
    open: true,
    title: "Download word list",
    message: "This downloads the word list (~2MB).",
    progress: null as number | null,
    onCancel: () => {},
    onConfirm: () => {},
    confirmLabel: "Download",
    cancelLabel: "Cancel",
}

describe("MobileWordsetModal", () => {
    it("exposes dialog ARIA attributes and data-testid when open", () => {
        render(<MobileWordsetModal {...baseProps} />)

        const dialog = screen.getByRole("dialog", { name: "Download word list" })
        expect(dialog).toHaveAttribute("data-testid", "mobile-wordset-modal")
        expect(dialog).toHaveAttribute("aria-modal", "true")
        expect(dialog).toHaveAttribute("aria-labelledby")
        expect(dialog).toHaveAttribute("aria-describedby")
        expect(dialog).toHaveAccessibleDescription("This downloads the word list (~2MB).")
    })

    it("dismisses on Escape when cancelDisabled is false and blocks Escape when cancelDisabled is true", () => {
        const onCancelEnabled = mock()
        const { rerender } = render(<MobileWordsetModal {...baseProps} onCancel={onCancelEnabled} cancelDisabled={false} />)

        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
        expect(onCancelEnabled).toHaveBeenCalledTimes(1)

        const onCancelBlocked = mock()
        rerender(<MobileWordsetModal {...baseProps} onCancel={onCancelBlocked} cancelDisabled={true} />)

        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
        expect(onCancelBlocked).not.toHaveBeenCalled()
    })

    it("exposes progressbar ARIA attributes for determinate and indeterminate states", () => {
        const { rerender } = render(
            <MobileWordsetModal {...baseProps} busy={true} statusMessage="Downloading…" progress={45} />
        )

        const determinate = screen.getByRole("progressbar")
        expect(determinate).toHaveAttribute("aria-valuemin", "0")
        expect(determinate).toHaveAttribute("aria-valuemax", "100")
        expect(determinate).toHaveAttribute("aria-valuenow", "45")
        expect(determinate).toHaveAttribute("aria-labelledby")

        rerender(
            <MobileWordsetModal {...baseProps} busy={true} statusMessage="Saving…" progress={null} />
        )

        const indeterminate = screen.getByRole("progressbar")
        expect(indeterminate).toHaveAttribute("aria-valuemin", "0")
        expect(indeterminate).toHaveAttribute("aria-valuemax", "100")
        expect(indeterminate).not.toHaveAttribute("aria-valuenow")
    })

    it("moves focus inside when opened and restores focus to the trigger when closed", async () => {
        function Harness() {
            const [open, setOpen] = useState(false)
            return (
                <div>
                    <button type="button" onClick={() => setOpen(true)}>Open modal</button>
                    <MobileWordsetModal {...baseProps} open={open} onCancel={() => setOpen(false)} />
                </div>
            )
        }

        render(<Harness />)
        const trigger = screen.getByRole("button", { name: "Open modal" })
        trigger.focus()
        fireEvent.click(trigger)

        const dialog = screen.getByRole("dialog")
        expect(dialog.contains(document.activeElement)).toBe(true)

        fireEvent.keyDown(dialog, { key: "Escape" })
        expect(screen.queryByRole("dialog")).toBeNull()
        await waitFor(() => {
            expect(document.activeElement === trigger).toBe(true)
        })
    })

    it("mounts persistent alert and status live regions before error or busy becomes true", () => {
        const { rerender } = render(
            <MobileWordsetModal {...baseProps} busy={false} error={null} />
        )

        const dialog = screen.getByRole("dialog")
        const alertRegion = dialog.querySelector('[role="alert"]')
        const statusRegion = dialog.querySelector('[role="status"]')

        expect(alertRegion).not.toBeNull()
        expect(alertRegion).toHaveAttribute("aria-live", "assertive")
        expect(alertRegion?.textContent).toBe("")

        expect(statusRegion).not.toBeNull()
        expect(statusRegion).toHaveAttribute("aria-live", "polite")
        expect(statusRegion?.textContent).toBe("")
        // Tailwind v4 space-y-* spaces siblings with margin-block-end, so idle regions must drop it.
        expect(alertRegion).toHaveClass("!mb-0")
        expect(statusRegion).toHaveClass("!mb-0")

        rerender(
            <MobileWordsetModal
                {...baseProps}
                busy={true}
                statusMessage="Downloading…"
                progress={42}
                error="Network timeout"
            />
        )

        expect(dialog.querySelector('[role="alert"]')).toBe(alertRegion)
        expect(alertRegion?.textContent).toBe("Network timeout")
        expect(dialog.querySelector('[role="status"]')).toBe(statusRegion)
        expect(statusRegion?.textContent).toContain("Downloading… 42%")
        expect(alertRegion).not.toHaveClass("!mb-0")
        expect(statusRegion).not.toHaveClass("!mb-0")

        rerender(
            <MobileWordsetModal {...baseProps} busy={false} error={null} />
        )

        expect(dialog.querySelector('[role="alert"]')).toBe(alertRegion)
        expect(alertRegion?.textContent).toBe("")
        expect(dialog.querySelector('[role="status"]')).toBe(statusRegion)
        expect(statusRegion?.textContent).toBe("")
    })

    it("uses the shared bottom-sheet layout, font-hand heading, safe-area footer, and 44px actions", () => {
        render(<MobileWordsetModal {...baseProps} />)

        const dialog = screen.getByRole("dialog", { name: "Download word list" })
        expect(dialog).toHaveClass("mobile-wordset-dialog", "rounded-t-2xl", "sm:rounded-2xl", "bottom-0", "inset-x-0")

        const heading = screen.getByRole("heading", { name: "Download word list" })
        expect(heading).toHaveClass("font-hand", "text-2xl")

        const footer = dialog.querySelector("footer")
        expect(footer).not.toBeNull()
        expect(footer).toHaveClass("pb-[max(1rem,env(safe-area-inset-bottom))]")

        const cancelButton = screen.getByRole("button", { name: "Cancel" })
        const confirmButton = screen.getByRole("button", { name: "Download" })
        expect(cancelButton).toHaveClass("min-h-11")
        expect(confirmButton).toHaveClass("min-h-11")
    })

    it("keeps long descriptions inside the scrollable body and both actions accessible on short viewports", () => {
        const onCancel = mock()
        const onConfirm = mock()
        const longMessage =
            "This downloads the offline Japanese vocabulary dataset (~2MB) so you can keep practicing on mobile connections. ".repeat(20).trim()

        render(
            <MobileWordsetModal
                {...baseProps}
                message={longMessage}
                onCancel={onCancel}
                onConfirm={onConfirm}
            />,
        )

        const dialog = screen.getByRole("dialog", { name: "Download word list" })
        expect(dialog).toHaveAccessibleDescription(longMessage)
        expect(dialog).toHaveClass("overflow-y-auto", "overflow-x-hidden", "overscroll-contain")
        expect(dialog).not.toHaveClass("overflow-hidden")

        const header = dialog.querySelector("header")
        const scrollBody = dialog.querySelector(".overflow-y-auto")
        const footer = dialog.querySelector("footer")
        const description = screen.getByText(longMessage)

        expect(header).not.toBeNull()
        expect(scrollBody).not.toBeNull()
        expect(footer).not.toBeNull()

        expect(header?.contains(description)).toBe(false)
        expect(scrollBody?.contains(description)).toBe(true)
        expect(scrollBody).toHaveClass("min-h-0", "flex-1", "overflow-y-auto")

        const cancelButton = screen.getByRole("button", { name: "Cancel" })
        const confirmButton = screen.getByRole("button", { name: "Download" })
        expect(footer).toHaveClass("shrink-0")
        expect(footer?.contains(cancelButton)).toBe(true)
        expect(footer?.contains(confirmButton)).toBe(true)
        expect(scrollBody?.contains(cancelButton)).toBe(false)
        expect(scrollBody?.contains(confirmButton)).toBe(false)

        fireEvent.click(cancelButton)
        fireEvent.click(confirmButton)
        expect(onCancel).toHaveBeenCalledTimes(1)
        expect(onConfirm).toHaveBeenCalledTimes(1)

        const globalsCss = readFileSync(resolve(import.meta.dir, "../../../app/globals.css"), "utf8")
        expect(globalsCss).toMatch(/\[data-theme\^="notebook"\]\s+\.mobile-wordset-dialog\s*\{[^}]*overflow-y:\s*auto/)
        expect(globalsCss).not.toMatch(/\[data-theme\^="notebook"\]\s+\.mobile-wordset-dialog\s*\{[^}]*overflow:\s*hidden/)
    })

    it("makes the scrollable body keyboard focusable as a named region with a focus-visible outline", () => {
        render(<MobileWordsetModal {...baseProps} />)

        const scrollBody = screen.getByRole("region", { name: baseProps.title })
        expect(scrollBody).toHaveAttribute("tabindex", "0")
        expect(scrollBody).toHaveClass(
            "overflow-y-auto",
            "focus-visible:outline-2",
            "focus-visible:-outline-offset-2",
            "focus-visible:outline-ring",
        )

        scrollBody.focus()
        expect(document.activeElement).toBe(scrollBody)

        const globalsCss = readFileSync(resolve(import.meta.dir, "../../../app/globals.css"), "utf8")
        expect(globalsCss).toMatch(/\.mobile-wordset-dialog\s+\[role="region"\]:focus-visible\s*\{\s*outline-offset:\s*-2px;\s*\}/)
    })
})
