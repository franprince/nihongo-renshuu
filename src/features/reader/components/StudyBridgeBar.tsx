"use client"

import dynamic from "next/dynamic"
import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { ArrowLeft } from "lucide-react"
import { ReviewDeckErrorNotice } from "@/components/game/review-deck-error-notice"
import { Button } from "@/components/ui/button"
import { resolveFirstFocusableTarget } from "@/lib/a11y/focus"
import { useI18n } from "@/lib/i18n"
import { useReviewDeckCounts } from "@/hooks/use-review-deck"
import { buildReviewDeckUrl, type ReviewDeckKind, type ReviewItemSource } from "@/lib/review-deck"

const ReviewDeckManagerDialog = dynamic(
  () => import("@/components/game/review-deck-manager-dialog").then((m) => m.ReviewDeckManagerDialog),
  { ssr: false },
)
const preloadReviewDeckManagerDialog = () => { import("@/components/game/review-deck-manager-dialog").catch(() => {}) }

export type StudyBridgeSource = "words" | "kanji"

export interface StudyBridgeBarProps {
  fromModule?: StudyBridgeSource
  onNavigate?: (href: string) => void
  onDockActiveChange?: (active: boolean) => void
}

export function StudyBridgeBar({ fromModule, onNavigate, onDockActiveChange }: StudyBridgeBarProps) {
  const { t } = useI18n()
  const { wordsCount, kanjiCount, totalCount, storageError, clearStorageError } = useReviewDeckCounts()
  const [managerOpen, setManagerOpen] = useState(false)
  const [managerMounted, setManagerMounted] = useState(false)
  const [isScrolledPastInline, setIsScrolledPastInline] = useState(false)
  const inlineSectionRef = useRef<HTMLElement | null>(null)
  const backLinkRef = useRef<HTMLAnchorElement | null>(null)
  const manageButtonRef = useRef<HTMLButtonElement | null>(null)
  const practiceWordsLinkRef = useRef<HTMLAnchorElement | null>(null)
  const practiceKanjiLinkRef = useRef<HTMLAnchorElement | null>(null)
  const dockManageButtonRef = useRef<HTMLButtonElement | null>(null)
  const dockPracticeWordsLinkRef = useRef<HTMLAnchorElement | null>(null)
  const dockPracticeKanjiLinkRef = useRef<HTMLAnchorElement | null>(null)
  const managerTriggerRef = useRef<HTMLButtonElement | null>(null)

  const hasInlineBar = Boolean(fromModule || totalCount > 0 || storageError)
  const hasDockContent = totalCount > 0 || Boolean(storageError)
  const showFloatingDock = hasInlineBar && isScrolledPastInline && hasDockContent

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

  if (!hasInlineBar && !managerMounted) return null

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

  return (
    <>
      {hasInlineBar && (
        <section
          ref={inlineSectionRef}
          aria-label={dockAriaLabel}
          data-testid="study-bridge-bar"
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
                <div className="ml-auto flex flex-wrap items-center gap-2.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("reviewDeck.summary", { count: totalCount })}
                  </span>
                  {wordsCount > 0 && (
                    <Link
                      ref={practiceWordsLinkRef}
                      href="/words?review=1"
                      className="inline-flex min-h-8 items-center rounded-lg border border-primary bg-primary-soft px-3 py-1.5 text-xs font-semibold text-primary-soft-foreground transition hover:bg-primary-soft"
                    >
                      {t("reviewDeck.practiceWords", { count: wordsCount })}
                    </Link>
                  )}
                  {kanjiCount > 0 && (
                    <Link
                      ref={practiceKanjiLinkRef}
                      href="/kanji?review=1"
                      className={`inline-flex min-h-8 items-center rounded-lg border px-3 py-1.5 text-xs transition ${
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
                    className="h-auto min-h-8 rounded-lg px-3 py-1.5 text-xs font-semibold"
                    onClick={() => openManager(manageButtonRef.current)}
                    onPointerEnter={preloadReviewDeckManagerDialog}
                    onPointerDown={preloadReviewDeckManagerDialog}
                    onFocus={preloadReviewDeckManagerDialog}
                  >
                    {t("reviewDeck.manage")}
                  </Button>
                </div>
              )}
            </div>
          )}

          {storageError && (
            <ReviewDeckErrorNotice
              error={storageError}
              onDismiss={clearStorageError}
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

      {showFloatingDock && (
        <div
          className="pointer-events-none fixed inset-x-0 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-30 flex justify-center px-3 sm:bottom-[calc(1.25rem+env(safe-area-inset-bottom))] sm:px-6"
        >
          <section
            aria-label={dockAriaLabel}
            data-testid="study-bridge-dock"
            data-study-dock-active="true"
            className={`pointer-events-auto flex max-w-full flex-col gap-2 border border-border bg-card/95 px-4 py-2.5 shadow-[var(--shadow-popover)] backdrop-blur-sm motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-200 ${
              storageError ? "rounded-2xl" : "rounded-2xl sm:rounded-full"
            }`}
          >
            {totalCount > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-2.5">
                <span className="whitespace-nowrap pr-0.5 text-xs font-medium text-muted-foreground">
                  {t("reviewDeck.summary", { count: totalCount })}
                </span>
                {wordsCount > 0 && (
                  <Link
                    ref={dockPracticeWordsLinkRef}
                    href="/words?review=1"
                    className="inline-flex min-h-8 items-center whitespace-nowrap rounded-full border border-primary bg-primary-soft px-3.5 py-1.5 text-xs font-semibold text-primary-soft-foreground transition hover:bg-primary-soft"
                  >
                    {t("reviewDeck.practiceWords", { count: wordsCount })}
                  </Link>
                )}
                {kanjiCount > 0 && (
                  <Link
                    ref={dockPracticeKanjiLinkRef}
                    href="/kanji?review=1"
                    className={`inline-flex min-h-8 items-center whitespace-nowrap rounded-full border px-3.5 py-1.5 text-xs transition ${
                      wordsCount === 0
                        ? "border-primary bg-primary-soft font-semibold text-primary-soft-foreground hover:bg-primary-soft"
                        : "border-border bg-card font-medium text-foreground hover:bg-secondary"
                    }`}
                  >
                    {t("reviewDeck.practiceKanji", { count: kanjiCount })}
                  </Link>
                )}
                <Button
                  ref={dockManageButtonRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-8 rounded-full bg-secondary/40 px-3.5 py-1.5 text-xs font-semibold hover:bg-secondary"
                  onClick={() => openManager(dockManageButtonRef.current)}
                  onPointerEnter={preloadReviewDeckManagerDialog}
                  onPointerDown={preloadReviewDeckManagerDialog}
                  onFocus={preloadReviewDeckManagerDialog}
                >
                  {t("reviewDeck.manage")}
                </Button>
              </div>
            )}

            {storageError && (
              <ReviewDeckErrorNotice
                error={storageError}
                onDismiss={clearStorageError}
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
      )}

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
