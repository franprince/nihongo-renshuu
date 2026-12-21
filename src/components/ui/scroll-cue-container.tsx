"use client"

import { useCallback, useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/core"

const DEFAULT_BOTTOM_SCROLL_PADDING_PX = 64

export interface ScrollCueContainerProps {
  children: ReactNode
  className?: string
  scrollClassName?: string
  contentClassName?: string
  resetKey?: string | number
  "data-testid"?: string
}

export function ScrollCueContainer({
  children,
  className,
  scrollClassName,
  contentClassName,
  resetKey,
  "data-testid": testId,
}: ScrollCueContainerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const [hasMoreBelow, setHasMoreBelow] = useState(false)

  const updateScrollCue = useCallback(() => {
    const scrollEl = scrollRef.current
    if (!scrollEl) return
    const remaining = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight
    setHasMoreBelow(remaining > 4)
  }, [])

  useEffect(() => {
    const scrollEl = scrollRef.current
    if (!scrollEl || resetKey === undefined) return
    scrollEl.scrollTop = 0
    const frame = requestAnimationFrame(updateScrollCue)
    return () => cancelAnimationFrame(frame)
  }, [resetKey, updateScrollCue])

  useEffect(() => {
    const scrollEl = scrollRef.current
    if (!scrollEl) return
    const frame = requestAnimationFrame(updateScrollCue)
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateScrollCue) : null
    observer?.observe(scrollEl)
    if (contentRef.current) observer?.observe(contentRef.current)
    window.addEventListener("resize", updateScrollCue)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener("resize", updateScrollCue)
    }
  }, [updateScrollCue, children])

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      if (!hasMoreBelow) return
      const scrollEl = scrollRef.current
      const target = event.target as HTMLElement | null
      if (!scrollEl || !target || target === scrollEl || !scrollEl.contains(target)) return

      const parsedPadding = Number.parseFloat(getComputedStyle(scrollEl).scrollPaddingBottom)
      const bottomClearance = Number.isFinite(parsedPadding)
        ? parsedPadding
        : DEFAULT_BOTTOM_SCROLL_PADDING_PX
      if (bottomClearance <= 0) return

      const scrollRect = scrollEl.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      if (targetRect.height === 0 && targetRect.width === 0) return

      const overlap = targetRect.bottom - (scrollRect.bottom - bottomClearance)
      if (overlap <= 0) return

      const maxNudge = Math.max(0, targetRect.top - scrollRect.top)
      const nudge = Math.min(Math.ceil(overlap), Math.floor(maxNudge))
      if (nudge > 0) {
        scrollEl.scrollTop += nudge
        updateScrollCue()
      }
    },
    [hasMoreBelow, updateScrollCue],
  )

  return (
    <div className={cn("relative flex min-h-0 flex-1 flex-col", className)}>
      <div
        ref={scrollRef}
        onScroll={updateScrollCue}
        onFocus={handleFocus}
        className={cn("min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain scroll-pb-16", scrollClassName)}
      >
        <div ref={contentRef} className={contentClassName}>
          {children}
        </div>
      </div>
      {hasMoreBelow && (
        <div
          aria-hidden="true"
          data-testid={testId}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex h-14 items-end justify-center bg-gradient-to-t from-card via-card/90 to-transparent pb-2"
        >
          <span className="flex size-7 items-center justify-center rounded-full border border-border bg-card/95 text-muted-foreground shadow-sm">
            <ChevronDown className="size-4" />
          </span>
        </div>
      )}
    </div>
  )
}
