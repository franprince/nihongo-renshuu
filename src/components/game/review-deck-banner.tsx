"use client"

import { memo, useEffect, useId, useRef, useState } from "react"
import { Bookmark, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useAnnounce } from "@/components/ui/live-region"
import { useI18n } from "@/lib/i18n"
import { getReviewingBannerKey, type ReviewDeckStorageError, type ReviewItemSource } from "@/lib/review-deck"
import { ReviewDeckErrorNotice } from "./review-deck-error-notice"
import { ReviewDeckSourceBadges } from "./review-deck-source-badges"

export interface ReviewDeckBannerProps {
  count: number
  savedCount?: number
  missedCount?: number
  reviewing: boolean
  reviewSource?: ReviewItemSource
  /** Starting or exiting a review would discard answers in the current session, so it asks first. */
  inProgress: boolean
  onStartReview: () => void
  onExitReview: () => void
  onManage?: () => void
  onPreload?: () => void
  storageError?: ReviewDeckStorageError | null
  onDismissStorageError?: () => void
}

export const ReviewDeckBanner = memo(function ReviewDeckBanner({
  count,
  savedCount = 0,
  missedCount = 0,
  reviewing,
  reviewSource,
  inProgress,
  onStartReview,
  onExitReview,
  onManage,
  onPreload,
  storageError = null,
  onDismissStorageError,
}: ReviewDeckBannerProps) {
  const { t } = useI18n()
  const announce = useAnnounce()
  const confirmId = useId()
  const [confirmAction, setConfirmAction] = useState<"start" | "exit" | null>(null)
  const startButtonRef = useRef<HTMLButtonElement | null>(null)
  const exitButtonRef = useRef<HTMLButtonElement | null>(null)
  const focusFrameRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
      }
    }
  }, [])

  const expectedAction = reviewing ? "exit" : "start"
  if (confirmAction !== null && (!inProgress || confirmAction !== expectedAction)) {
    setConfirmAction(null)
  }
  const confirmingStart = confirmAction === "start" && inProgress && !reviewing
  const confirmingExit = confirmAction === "exit" && inProgress && reviewing

  const showDeckRow = reviewing || count > 0
  if (!showDeckRow && !storageError) return null

  const start = () => {
    if (inProgress && !confirmingStart) {
      setConfirmAction("start")
      announce(t("reviewDeck.confirmStart"))
      return
    }
    setConfirmAction(null)
    onStartReview()
  }

  const exit = () => {
    if (inProgress && !confirmingExit) {
      setConfirmAction("exit")
      announce(t("reviewDeck.confirmExit"))
      return
    }
    setConfirmAction(null)
    onExitReview()
  }

  const cancelConfirm = () => {
    const targetRef = reviewing ? exitButtonRef : startButtonRef
    setConfirmAction(null)
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
    }
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      const button = targetRef.current
      if (button && button.isConnected && !button.disabled) {
        button.focus()
      }
    })
  }

  return (
    <div
      data-testid="review-deck-banner"
      className="ink-card flex w-full flex-col gap-2.5 px-4 py-2.5"
    >
      {showDeckRow && (
        <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
            <Bookmark
              aria-hidden="true"
              className="size-4 shrink-0 text-primary fill-primary/15"
            />
            <span className="font-medium text-foreground">
              {reviewing
                ? t(getReviewingBannerKey(reviewSource))
                : t(count === 1 ? "reviewDeck.bannerCountOne" : "reviewDeck.bannerCount", { count })}
            </span>
            {!reviewing && (
              <ReviewDeckSourceBadges savedCount={savedCount} missedCount={missedCount} />
            )}
          </div>
          {reviewing ? (
            <div className="flex flex-wrap items-center gap-2">
              {confirmingExit && (
                <span id={confirmId} className="text-xs text-muted-foreground">
                  {t("reviewDeck.confirmExit")}
                </span>
              )}
              {onManage && !confirmingExit && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 text-xs font-semibold sm:min-h-9"
                  onClick={onManage}
                  onPointerEnter={onPreload}
                  onPointerDown={onPreload}
                  onFocus={onPreload}
                >
                  {t("reviewDeck.manage")}
                </Button>
              )}
              <Button
                ref={exitButtonRef}
                type="button"
                variant="outline"
                size="sm"
                aria-describedby={confirmingExit ? confirmId : undefined}
                className="min-h-11 gap-1.5 text-xs sm:min-h-9"
                onClick={exit}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                {t(confirmingExit ? "reviewDeck.confirmExitAction" : "reviewDeck.exitReview")}
              </Button>
              {confirmingExit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="min-h-11 text-xs sm:min-h-9"
                  onClick={cancelConfirm}
                >
                  {t("common.cancel")}
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {confirmingStart && (
                <span id={confirmId} className="text-xs text-muted-foreground">
                  {t("reviewDeck.confirmStart")}
                </span>
              )}
              {onManage && !confirmingStart && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 text-xs font-semibold sm:min-h-9"
                  onClick={onManage}
                  onPointerEnter={onPreload}
                  onPointerDown={onPreload}
                  onFocus={onPreload}
                >
                  {t("reviewDeck.manage")}
                </Button>
              )}
              <Button
                ref={startButtonRef}
                type="button"
                variant="outline"
                size="sm"
                aria-describedby={confirmingStart ? confirmId : undefined}
                className="min-h-11 border-primary bg-primary-soft text-xs font-semibold text-primary-soft-foreground hover:bg-primary-soft hover:text-primary-soft-foreground sm:min-h-9"
                onClick={start}
              >
                {t(confirmingStart ? "reviewDeck.confirmStartAction" : "reviewDeck.startReview")}
              </Button>
              {confirmingStart && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="min-h-11 text-xs sm:min-h-9"
                  onClick={cancelConfirm}
                >
                  {t("common.cancel")}
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {storageError && onDismissStorageError && (
        <ReviewDeckErrorNotice
          error={storageError}
          onDismiss={onDismissStorageError}
          returnFocusTarget={reviewing ? exitButtonRef : startButtonRef}
        />
      )}
    </div>
  )
})
