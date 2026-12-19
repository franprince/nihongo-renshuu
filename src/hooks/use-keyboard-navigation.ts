"use client"

import { useEffect, useLayoutEffect, useRef } from "react"

export interface KeyboardHandlers {
    onEnter?: () => void
    onEscape?: () => void
    onBackspace?: () => void
    onDigit?: (digit: string) => void
}


const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
const EDITABLE_SELECTOR = "input, textarea, select, [contenteditable=true]"

function hasOpenOverlay(): boolean {
    for (const el of Array.from(document.querySelectorAll(OVERLAY_SELECTOR))) {
        if (el.getAttribute("data-state") === "closed") continue
        if (el.closest('[hidden], [aria-hidden="true"]')) continue
        return true
    }
    return false
}

export function useKeyboardNavigation(
    handlers: KeyboardHandlers,
    enabled = true,
    focusScopeSelector = "[data-game-card]"
) {
    // Keep the window listener on the handlers of the latest commit. Re-subscribing in a
    // passive effect left a window after each commit where keys hit the previous render's
    // handlers (e.g. onDigit still undefined right after the options load).
    const handlersRef = useRef(handlers)
    useLayoutEffect(() => {
        handlersRef.current = handlers
    })

    useEffect(() => {
        if (!enabled) return

        const handleKeyDown = (e: KeyboardEvent) => {
            const handlers = handlersRef.current
            const target = e.target instanceof Element ? e.target : null
            const activeElement = document.activeElement instanceof Element ? document.activeElement : null
            if (e.defaultPrevented || e.isComposing || target?.closest("[role=dialog]")) return
            const isEditable = Boolean(
                target?.closest(EDITABLE_SELECTOR) ||
                activeElement?.closest(EDITABLE_SELECTOR)
            )
            const isInFocusScope = Boolean(
                focusScopeSelector &&
                activeElement &&
                !activeElement.closest(OVERLAY_SELECTOR) &&
                activeElement.closest(focusScopeSelector)
            )
            const isIdleFocus =
                (activeElement === null ||
                    activeElement === document.body ||
                    activeElement === document.documentElement) &&
                (target === null ||
                    target === document.body ||
                    target === document.documentElement)
            const canUseIdleDigitScope = Boolean(
                isIdleFocus &&
                focusScopeSelector &&
                document.querySelector(focusScopeSelector) &&
                !hasOpenOverlay()
            )
            if (
                handlers.onDigit &&
                (isInFocusScope || canUseIdleDigitScope) &&
                !isEditable &&
                !target?.closest(OVERLAY_SELECTOR) &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                /^[0-9]$/.test(e.key)
            ) {
                e.preventDefault()
                handlers.onDigit(e.key)
                return
            }
            const keypadEdit = target?.closest("#number-pad button") && (e.key === "Backspace" || e.key === "Escape")
            if (!keypadEdit && target?.closest("button, a, select, summary")) return
            // Native editing must retain selection, caret and IME behavior.
            if ((e.key === "Backspace" || e.key === "Escape") && target?.matches("input, textarea, [contenteditable=true]")) return
            if (e.key === "Enter" && handlers.onEnter) {
                e.preventDefault()
                handlers.onEnter()
            }
            if (e.key === "Escape" && handlers.onEscape) {
                handlers.onEscape()
            }
            if (e.key === "Backspace" && handlers.onBackspace) {
                handlers.onBackspace()
            }
        }

        window.addEventListener("keydown", handleKeyDown)
        return () => window.removeEventListener("keydown", handleKeyDown)
    }, [enabled, focusScopeSelector])
}
