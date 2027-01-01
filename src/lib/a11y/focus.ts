import type { RefObject } from "react"

export type FocusTarget =
  | RefObject<HTMLElement | null>
  | (() => HTMLElement | null | undefined)

export type FocusTargetInput =
  | FocusTarget
  | readonly (FocusTarget | null | undefined)[]

export function isElementDisabled(element: HTMLElement): boolean {
  return (
    ("disabled" in element && Boolean((element as HTMLButtonElement | HTMLInputElement).disabled)) ||
    element.getAttribute("aria-disabled") === "true"
  )
}

export function isElementInertOrHidden(element: HTMLElement): boolean {
  if (element.closest("[inert], [aria-hidden='true']")) {
    return true
  }
  let current: HTMLElement | null = element
  while (current) {
    if ((current as HTMLElement & { inert?: boolean }).inert) {
      return true
    }
    current = current.parentElement
  }
  return false
}

export function canFocusElement(element: HTMLElement | null | undefined): element is HTMLElement {
  return Boolean(
    element &&
    element.isConnected &&
    !isElementDisabled(element) &&
    !isElementInertOrHidden(element),
  )
}

export function resolveFocusTarget(target?: FocusTarget | null): HTMLElement | null {
  if (!target) return null
  return (typeof target === "function" ? target() : target.current) ?? null
}

export function getMainContentFocusTarget(): HTMLElement | null {
  if (typeof document === "undefined") return null
  return document.getElementById("main-content")
}

export function isFocusLost(): boolean {
  if (typeof document === "undefined") return false
  const active = document.activeElement
  return (
    active === null ||
    !active.isConnected ||
    active === document.body ||
    active === document.documentElement ||
    (active instanceof HTMLElement &&
      active.getAttribute("role") === "dialog" &&
      active.getAttribute("tabindex") === "-1")
  )
}

export function resolveFirstFocusableTarget(
  targets?: FocusTargetInput,
  options?: { includeMainFallback?: boolean },
): HTMLElement | null {
  const candidates = Array.isArray(targets) ? targets : targets ? [targets] : []

  for (const candidate of candidates) {
    const resolved = resolveFocusTarget(candidate)
    if (canFocusElement(resolved)) {
      return resolved
    }
  }

  if (options?.includeMainFallback) {
    const mainFallback = getMainContentFocusTarget()
    if (canFocusElement(mainFallback)) {
      return mainFallback
    }
  }

  return null
}

export function focusFirstAvailableTarget(
  targets?: FocusTargetInput,
  options?: {
    includeMainFallback?: boolean
    onlyIfFocusLost?: boolean
    allowActiveElement?: HTMLElement | null
  },
): boolean {
  if (
    options?.onlyIfFocusLost &&
    !isFocusLost() &&
    !(
      options.allowActiveElement &&
      typeof document !== "undefined" &&
      document.activeElement === options.allowActiveElement
    )
  ) {
    return false
  }

  const target = resolveFirstFocusableTarget(targets, {
    includeMainFallback: options?.includeMainFallback,
  })
  if (!target) return false

  target.focus()
  return true
}

export function scheduleFocusRestore(
  targets?: FocusTargetInput,
  options?: {
    includeMainFallback?: boolean
    onlyIfFocusLost?: boolean
    allowActiveElement?: HTMLElement | null
  },
): () => void {
  const resolvedOptions = {
    includeMainFallback: options?.includeMainFallback ?? true,
    onlyIfFocusLost: options?.onlyIfFocusLost ?? true,
    allowActiveElement: options?.allowActiveElement,
  }
  const restore = () => {
    focusFirstAvailableTarget(targets, resolvedOptions)
  }

  if (typeof requestAnimationFrame === "function") {
    const frameId = requestAnimationFrame(restore)
    return () => {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frameId)
      }
    }
  }

  restore()
  return () => {}
}
