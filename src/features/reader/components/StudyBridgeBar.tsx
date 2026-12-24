"use client"

import dynamic from "next/dynamic"
import Link from "next/link"
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react"
import { createPortal } from "react-dom"
import { ArrowLeft } from "lucide-react"
import { ReviewDeckErrorNotice } from "@/components/game/review-deck-error-notice"
import { Button } from "@/components/ui/button"
import { canFocusElement, isFocusLost, resolveFirstFocusableTarget } from "@/lib/a11y/focus"
import { useI18n } from "@/lib/i18n"
import { useReviewDeckCounts } from "@/hooks/use-review-deck"
import { buildReviewDeckUrl, type ReviewDeckKind, type ReviewItemSource } from "@/lib/review-deck"

const ReviewDeckManagerDialog = dynamic(
  () => import("@/components/game/review-deck-manager-dialog").then((m) => m.ReviewDeckManagerDialog),
  { ssr: false },
)
const preloadReviewDeckManagerDialog = () => { import("@/components/game/review-deck-manager-dialog").catch(() => {}) }

const STUDY_DOCK_OFFSET_PROPERTY = "--study-dock-offset"
const STUDY_DOCK_OFFSET_BUFFER_PX = 12
const DEFAULT_STUDY_DOCK_OFFSET_PX = 88

type StudyBridgeControlKey = "back" | "words" | "kanji" | "manage" | "dismiss"
type StudyBridgeSharedControlKey = Exclude<StudyBridgeControlKey, "back">

function measureDockOffsetPx(dockEl: HTMLElement, wrapperEl?: HTMLElement | null): number {
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 0
  const wrapperRect = wrapperEl?.getBoundingClientRect()
  if (
    wrapperRect &&
    wrapperRect.height > 0 &&
    viewportHeight > 0 &&
    wrapperRect.top > 0 &&
    wrapperRect.top < viewportHeight
  ) {
    return Math.ceil(viewportHeight - wrapperRect.top) + STUDY_DOCK_OFFSET_BUFFER_PX
  }

  const rect = dockEl.getBoundingClientRect()
  if (rect.height <= 0) {
    return DEFAULT_STUDY_DOCK_OFFSET_PX
  }
  const clearance =
    viewportHeight > 0 && rect.top > 0 && rect.top < viewportHeight
      ? Math.ceil(viewportHeight - rect.top)
      : Math.ceil(rect.height)
  return clearance + STUDY_DOCK_OFFSET_BUFFER_PX
}

function isControlVisibleInViewport(target: HTMLElement, fallbackContainer?: HTMLElement | null): boolean {
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 0
  if (viewportHeight <= 0) {
    return true
  }
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 0

  const targetRect = target.getBoundingClientRect()
  if (targetRect.height > 0 || targetRect.width > 0) {
    const isVerticallyVisible = targetRect.top >= 0 && targetRect.bottom <= viewportHeight
    const isHorizontallyVisible =
      viewportWidth <= 0 ||
      targetRect.width <= 0 ||
      (targetRect.left >= 0 && targetRect.right <= viewportWidth)
    return isVerticallyVisible && isHorizontallyVisible
  }

  const containerRect = fallbackContainer?.getBoundingClientRect()
  if (!containerRect || (containerRect.height <= 0 && containerRect.width <= 0)) {
    return true
  }
  return containerRect.top >= 0 && containerRect.bottom <= viewportHeight
}

export type StudyBridgeSource = "words" | "kanji"

export interface StudyBridgeBarProps {
  fromModule?: StudyBridgeSource
  onNavigate?: (href: string) => void
  onDockActiveChange?: (active: boolean) => void
  dockContainer?: Element | null
}

type StudyBridgeActionsVariant = "inline" | "dock"

interface StudyBridgeActionsProps {
  variant: StudyBridgeActionsVariant
  totalCount: number
  wordsCount: number
  kanjiCount: number
  wordsLinkRef: RefObject<HTMLAnchorElement | null>
  kanjiLinkRef: RefObject<HTMLAnchorElement | null>
  manageButtonRef: RefObject<HTMLButtonElement | null>
  onOpenManager: (trigger: HTMLButtonElement | null) => void
}

const STUDY_BRIDGE_ACTIONS_STYLES: Record<
  StudyBridgeActionsVariant,
  {
    container: string
    summary: string
    wordsLink: string
    kanjiLinkBase: string
    manageButton: string
  }
> = {
  inline: {
    container: "ml-auto flex flex-wrap items-center gap-2.5",
    summary: "text-xs font-medium text-muted-foreground",
    wordsLink:
      "inline-flex min-h-8 items-center rounded-lg border border-primary bg-primary-soft px-3 py-1.5 text-xs font-semibold text-primary-soft-foreground transition hover:bg-primary-soft",
    kanjiLinkBase:
      "inline-flex min-h-8 items-center rounded-lg border px-3 py-1.5 text-xs transition",
    manageButton: "h-auto min-h-8 rounded-lg px-3 py-1.5 text-xs font-semibold",
  },
  dock: {
    container: "flex flex-wrap items-center justify-center gap-2 sm:gap-2.5",
    summary: "whitespace-nowrap pr-0.5 text-xs font-medium text-muted-foreground",
    wordsLink:
      "inline-flex min-h-8 items-center whitespace-nowrap rounded-full border border-primary bg-primary-soft px-3.5 py-1.5 text-xs font-semibold text-primary-soft-foreground transition hover:bg-primary-soft",
    kanjiLinkBase:
      "inline-flex min-h-8 items-center whitespace-nowrap rounded-full border px-3.5 py-1.5 text-xs transition",
    manageButton:
      "h-auto min-h-8 rounded-full bg-secondary/40 px-3.5 py-1.5 text-xs font-semibold hover:bg-secondary",
  },
}

function StudyBridgeActions({
  variant,
  totalCount,
  wordsCount,
  kanjiCount,
  wordsLinkRef,
  kanjiLinkRef,
  manageButtonRef,
  onOpenManager,
}: StudyBridgeActionsProps) {
  const { t } = useI18n()
  const styles = STUDY_BRIDGE_ACTIONS_STYLES[variant]

  return (
    <div className={styles.container}>
      <span className={styles.summary}>
        {t("reviewDeck.summary", { count: totalCount })}
      </span>
      {wordsCount > 0 && (
        <Link
          ref={wordsLinkRef}
          href="/words?review=1"
          className={styles.wordsLink}
        >
          {t("reviewDeck.practiceWords", { count: wordsCount })}
        </Link>
      )}
      {kanjiCount > 0 && (
        <Link
          ref={kanjiLinkRef}
          href="/kanji?review=1"
          className={`${styles.kanjiLinkBase} ${
            wordsCount === 0
              ? "border-primary bg-primary-soft font-semibold text-primary-soft-foreground hover:bg-primary-soft"
              : "border-border bg-card font-medium text-foreground hover:bg-secondary"
          }`}
        >
          {t("reviewDeck.practiceKanji", { count: kanjiCount })}
        </Link>
      )}
      <Button
        ref={manageButtonRef}
        type="button"
        variant="outline"
        size="sm"
        className={styles.manageButton}
        onClick={() => onOpenManager(manageButtonRef.current)}
        onPointerEnter={preloadReviewDeckManagerDialog}
        onPointerDown={preloadReviewDeckManagerDialog}
        onFocus={preloadReviewDeckManagerDialog}
      >
        {t("reviewDeck.manage")}
      </Button>
    </div>
  )
}

export function StudyBridgeBar({
  fromModule,
  onNavigate,
  onDockActiveChange,
  dockContainer,
}: StudyBridgeBarProps) {
  const { t } = useI18n()
  const { wordsCount, kanjiCount, totalCount, storageError, clearStorageError } = useReviewDeckCounts()
  const [managerOpen, setManagerOpen] = useState(false)
  const [managerMounted, setManagerMounted] = useState(false)
  const [isScrolledPastInline, setIsScrolledPastInline] = useState(false)
  const [isInlineFocused, setIsInlineFocused] = useState(false)
  const inlineSectionRef = useRef<HTMLElement | null>(null)
  const dockWrapperRef = useRef<HTMLDivElement | null>(null)
  const dockSectionRef = useRef<HTMLElement | null>(null)
  const backLinkRef = useRef<HTMLAnchorElement | null>(null)
  const manageButtonRef = useRef<HTMLButtonElement | null>(null)
  const practiceWordsLinkRef = useRef<HTMLAnchorElement | null>(null)
  const practiceKanjiLinkRef = useRef<HTMLAnchorElement | null>(null)
  const inlineErrorDismissRef = useRef<HTMLButtonElement | null>(null)
  const dockManageButtonRef = useRef<HTMLButtonElement | null>(null)
  const dockPracticeWordsLinkRef = useRef<HTMLAnchorElement | null>(null)
  const dockPracticeKanjiLinkRef = useRef<HTMLAnchorElement | null>(null)
  const dockErrorDismissRef = useRef<HTMLButtonElement | null>(null)
  const managerTriggerRef = useRef<HTMLButtonElement | null>(null)
  const focusedInlineControlRef = useRef<StudyBridgeControlKey | null>(null)
  const focusedDockControlRef = useRef<StudyBridgeSharedControlKey | null>(null)
  const prevShowFloatingDockRef = useRef(false)

  const hasInlineBar = Boolean(fromModule || totalCount > 0 || storageError)
  if (!hasInlineBar && isInlineFocused) {
    setIsInlineFocused(false)
  }
  const hasDockContent = totalCount > 0 || Boolean(storageError)
  const showFloatingDock = hasInlineBar && isScrolledPastInline && hasDockContent
  const isInlineInert = showFloatingDock && !isInlineFocused

  useEffect(() => {
    const node = inlineSectionRef.current
    if (!hasInlineBar || !node || typeof IntersectionObserver === "undefined") {
      setIsScrolledPastInline(false)
      return
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1]
        if (!entry) return
        const rootTop = entry.rootBounds?.top ?? 0
        setIsScrolledPastInline(!entry.isIntersecting && entry.boundingClientRect.bottom <= rootTop)
      },
      { threshold: 0 },
    )

    const handleScrollOrResize = () => {
      const rect = node.getBoundingClientRect()
      setIsScrolledPastInline(rect.bottom <= 0)
    }

    observer.observe(node)
    window.addEventListener("scroll", handleScrollOrResize, { passive: true })
    window.addEventListener("resize", handleScrollOrResize, { passive: true })
    return () => {
      observer.disconnect()
      window.removeEventListener("scroll", handleScrollOrResize)
      window.removeEventListener("resize", handleScrollOrResize)
    }
  }, [hasInlineBar])

  useEffect(() => {
    onDockActiveChange?.(showFloatingDock)
    return () => {
      onDockActiveChange?.(false)
    }
  }, [onDockActiveChange, showFloatingDock])

  useEffect(() => {
    if (typeof document === "undefined") return
    const root = document.documentElement
    if (!showFloatingDock) {
      root.style.removeProperty(STUDY_DOCK_OFFSET_PROPERTY)
      return
    }

    const el = dockSectionRef.current
    if (!el) {
      root.style.setProperty(STUDY_DOCK_OFFSET_PROPERTY, `${DEFAULT_STUDY_DOCK_OFFSET_PX}px`)
      return () => {
        root.style.removeProperty(STUDY_DOCK_OFFSET_PROPERTY)
      }
    }

    const update = () => {
      const offsetPx = measureDockOffsetPx(el, dockWrapperRef.current)
      root.style.setProperty(STUDY_DOCK_OFFSET_PROPERTY, `${offsetPx}px`)
      return offsetPx
    }
    const initialOffsetPx = update()

    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement &&
      !el.contains(active) &&
      !inlineSectionRef.current?.contains(active) &&
      typeof active.scrollIntoView === "function"
    ) {
      const activeRect = active.getBoundingClientRect()
      const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 0
      if (
        viewportHeight > 0 &&
        activeRect.height > 0 &&
        activeRect.top >= 0 &&
        activeRect.top < viewportHeight &&
        activeRect.bottom > viewportHeight - initialOffsetPx
      ) {
        active.scrollIntoView({ block: "nearest", behavior: "instant" })
      }
    }

    window.addEventListener("resize", update, { passive: true })

    if (typeof ResizeObserver === "undefined") {
      return () => {
        window.removeEventListener("resize", update)
        root.style.removeProperty(STUDY_DOCK_OFFSET_PROPERTY)
      }
    }

    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", update)
      root.style.removeProperty(STUDY_DOCK_OFFSET_PROPERTY)
    }
  }, [showFloatingDock, dockContainer])

  useLayoutEffect(() => {
    const wasDocked = prevShowFloatingDockRef.current
    prevShowFloatingDockRef.current = showFloatingDock
    if (wasDocked === showFloatingDock || typeof document === "undefined") {
      return
    }

    const activeElement = document.activeElement

    if (showFloatingDock) {
      let inlineControl = focusedInlineControlRef.current
      if (!inlineControl && activeElement && inlineSectionRef.current?.contains(activeElement)) {
        if (activeElement === backLinkRef.current) inlineControl = "back"
        else if (activeElement === practiceWordsLinkRef.current) inlineControl = "words"
        else if (activeElement === practiceKanjiLinkRef.current) inlineControl = "kanji"
        else if (activeElement === manageButtonRef.current) inlineControl = "manage"
        else if (activeElement === inlineErrorDismissRef.current) inlineControl = "dismiss"
      }

      if (!inlineControl || inlineControl === "back") {
        return
      }

      const dockMap: Record<StudyBridgeSharedControlKey, HTMLElement | null> = {
        words: dockPracticeWordsLinkRef.current,
        kanji: dockPracticeKanjiLinkRef.current,
        manage: dockManageButtonRef.current,
        dismiss: dockErrorDismissRef.current,
      }
      const target =
        (canFocusElement(dockMap[inlineControl]) ? dockMap[inlineControl] : null) ??
        resolveFirstFocusableTarget([
          dockManageButtonRef,
          dockPracticeWordsLinkRef,
          dockPracticeKanjiLinkRef,
          dockErrorDismissRef,
        ])

      if (target) {
        focusedInlineControlRef.current = null
        focusedDockControlRef.current = inlineControl
        setIsInlineFocused(false)
        target.focus({ preventScroll: true })
      }
      return
    }

    const dockControl = focusedDockControlRef.current
    focusedDockControlRef.current = null
    if (!dockControl || !hasInlineBar) {
      return
    }
    if (!isFocusLost() && !dockSectionRef.current?.contains(activeElement)) {
      return
    }

    const inlineMap: Record<StudyBridgeSharedControlKey, HTMLElement | null> = {
      words: practiceWordsLinkRef.current,
      kanji: practiceKanjiLinkRef.current,
      manage: manageButtonRef.current,
      dismiss: inlineErrorDismissRef.current,
    }
    const target =
      (canFocusElement(inlineMap[dockControl]) ? inlineMap[dockControl] : null) ??
      resolveFirstFocusableTarget([
        manageButtonRef,
        practiceWordsLinkRef,
        practiceKanjiLinkRef,
        inlineErrorDismissRef,
        backLinkRef,
      ])

    if (target) {
      focusedInlineControlRef.current = target === backLinkRef.current ? "back" : dockControl
      const isTargetVisible =
        !isScrolledPastInline && isControlVisibleInViewport(target, inlineSectionRef.current)
      if (isTargetVisible) {
        target.focus({ preventScroll: true })
      } else {
        target.focus()
      }
    }
  }, [showFloatingDock, hasInlineBar, isScrolledPastInline])

  if (!hasInlineBar && !managerMounted) return null

  const getInlineControlKey = (target: EventTarget | null): StudyBridgeControlKey | null => {
    if (target === backLinkRef.current) return "back"
    if (target === practiceWordsLinkRef.current) return "words"
    if (target === practiceKanjiLinkRef.current) return "kanji"
    if (target === manageButtonRef.current) return "manage"
    if (target === inlineErrorDismissRef.current) return "dismiss"
    return null
  }

  const getDockControlKey = (target: EventTarget | null): StudyBridgeSharedControlKey | null => {
    if (target === dockPracticeWordsLinkRef.current) return "words"
    if (target === dockPracticeKanjiLinkRef.current) return "kanji"
    if (target === dockManageButtonRef.current) return "manage"
    if (target === dockErrorDismissRef.current) return "dismiss"
    return null
  }

  const handleInlineFocusCapture = (event: FocusEvent<HTMLElement>) => {
    focusedInlineControlRef.current = getInlineControlKey(event.target)
    setIsInlineFocused(true)
  }

  const handleInlineBlurCapture = (event: FocusEvent<HTMLElement>) => {
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && inlineSectionRef.current?.contains(nextTarget)) {
      return
    }
    if (nextTarget) {
      focusedInlineControlRef.current = null
      setIsInlineFocused(false)
      return
    }
    queueMicrotask(() => {
      const active = typeof document !== "undefined" ? document.activeElement : null
      if (!active || !inlineSectionRef.current?.contains(active)) {
        focusedInlineControlRef.current = null
        setIsInlineFocused(false)
      }
    })
  }

  const handleDockFocusCapture = (event: FocusEvent<HTMLElement>) => {
    focusedDockControlRef.current = getDockControlKey(event.target)
  }

  const handleDockBlurCapture = (event: FocusEvent<HTMLElement>) => {
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && dockSectionRef.current?.contains(nextTarget)) {
      return
    }
    if (nextTarget) {
      focusedDockControlRef.current = null
    } else {
      queueMicrotask(() => {
        const active = typeof document !== "undefined" ? document.activeElement : null
        if (!active || !dockSectionRef.current?.contains(active)) {
          focusedDockControlRef.current = null
        }
      })
    }
  }

  const openManager = (trigger: HTMLButtonElement | null) => {
    managerTriggerRef.current = trigger
    setManagerMounted(true)
    setManagerOpen(true)
  }

  const getManagerFallbackFocusTarget = () =>
    resolveFirstFocusableTarget([
      managerTriggerRef,
      dockManageButtonRef,
      manageButtonRef,
      backLinkRef,
      dockPracticeWordsLinkRef,
      dockPracticeKanjiLinkRef,
      practiceWordsLinkRef,
      practiceKanjiLinkRef,
    ])

  const handleStartReview = (deckKind: ReviewDeckKind, source?: ReviewItemSource) => {
    const href = buildReviewDeckUrl(deckKind, source)
    if (onNavigate) {
      onNavigate(href)
    } else if (typeof window !== "undefined") {
      window.location.assign(href)
    }
  }

  const dockAriaLabel = totalCount > 0
    ? t("reviewDeck.summary", { count: totalCount })
    : t("reviewDeck.homeTitle")

  const floatingDock = showFloatingDock ? (
    <div
      ref={dockWrapperRef}
      className="pointer-events-none fixed inset-x-0 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-30 flex justify-center px-3 sm:bottom-[calc(1.25rem+env(safe-area-inset-bottom))] sm:px-6"
    >
      <section
        ref={dockSectionRef}
        aria-label={dockAriaLabel}
        data-testid="study-bridge-dock"
        data-study-dock-active="true"
        onFocusCapture={handleDockFocusCapture}
        onBlurCapture={handleDockBlurCapture}
        className={`pointer-events-auto flex max-w-full flex-col gap-2 border border-border bg-card/95 px-4 py-2.5 shadow-[var(--shadow-popover)] backdrop-blur-sm motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-200 ${
          storageError ? "rounded-2xl" : "rounded-2xl sm:rounded-full"
        }`}
      >
        {totalCount > 0 && (
          <StudyBridgeActions
            variant="dock"
            totalCount={totalCount}
            wordsCount={wordsCount}
            kanjiCount={kanjiCount}
            wordsLinkRef={dockPracticeWordsLinkRef}
            kanjiLinkRef={dockPracticeKanjiLinkRef}
            manageButtonRef={dockManageButtonRef}
            onOpenManager={openManager}
          />
        )}

        {storageError && (
          <ReviewDeckErrorNotice
            error={storageError}
            onDismiss={clearStorageError}
            dismissButtonRef={dockErrorDismissRef}
            returnFocusTarget={[
              dockManageButtonRef,
              dockPracticeWordsLinkRef,
              dockPracticeKanjiLinkRef,
              backLinkRef,
              manageButtonRef,
              practiceWordsLinkRef,
              practiceKanjiLinkRef,
            ]}
          />
        )}
      </section>
    </div>
  ) : null

  return (
    <>
      {hasInlineBar && (
        <section
          ref={inlineSectionRef}
          aria-label={dockAriaLabel}
          aria-hidden={isInlineInert || undefined}
          inert={isInlineInert}
          data-testid="study-bridge-bar"
          onFocusCapture={handleInlineFocusCapture}
          onBlurCapture={handleInlineBlurCapture}
          className="ink-card flex flex-col gap-2.5 px-5 py-2.5"
        >
          {(fromModule || totalCount > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center">
                {fromModule && (
                  <Link
                    ref={backLinkRef}
                    href={`/${fromModule}`}
                    className="inline-flex min-h-8 items-center gap-1.5 text-xs font-medium text-muted-foreground transition hover:text-foreground"
                  >
                    <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {fromModule === "words"
                        ? t("studyBridge.backToWords")
                        : t("studyBridge.backToKanji")}
                    </span>
                  </Link>
                )}
              </div>

              {totalCount > 0 && (
                <StudyBridgeActions
                  variant="inline"
                  totalCount={totalCount}
                  wordsCount={wordsCount}
                  kanjiCount={kanjiCount}
                  wordsLinkRef={practiceWordsLinkRef}
                  kanjiLinkRef={practiceKanjiLinkRef}
                  manageButtonRef={manageButtonRef}
                  onOpenManager={openManager}
                />
              )}
            </div>
          )}

          {storageError && (
            <ReviewDeckErrorNotice
              error={storageError}
              onDismiss={clearStorageError}
              dismissButtonRef={inlineErrorDismissRef}
              returnFocusTarget={[
                backLinkRef,
                manageButtonRef,
                practiceWordsLinkRef,
                practiceKanjiLinkRef,
              ]}
            />
          )}
        </section>
      )}

      {floatingDock && (dockContainer ? createPortal(floatingDock, dockContainer) : floatingDock)}

      {managerMounted && (
        <ReviewDeckManagerDialog
          open={managerOpen}
          onOpenChange={setManagerOpen}
          onStartReview={handleStartReview}
          fallbackFocusTarget={getManagerFallbackFocusTarget}
        />
      )}
    </>
  )
}
