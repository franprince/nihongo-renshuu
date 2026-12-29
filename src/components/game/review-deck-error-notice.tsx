"use client"

import { useRef, type RefObject } from "react"
import { AlertTriangle, RotateCcw, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { focusFirstAvailableTarget, type FocusTargetInput } from "@/lib/a11y/focus"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import type { ReviewDeckStorageError } from "@/lib/review-deck"
import { cn } from "@/lib/core"

export function getReviewDeckStorageErrorKeys(error: ReviewDeckStorageError): {
  messageKey: TranslationKey
  hintKey: TranslationKey
} {
  if (error === "quota") {
    return {
      messageKey: "reviewDeck.storageErrorQuota",
      hintKey: "reviewDeck.storageErrorQuotaHint",
    }
  }
  return {
    messageKey: "reviewDeck.storageErrorUnavailable",
    hintKey: "reviewDeck.storageErrorUnavailableHint",
  }
}

export function getReviewDeckStorageErrorAnnouncement(
  error: ReviewDeckStorageError,
  t: (key: TranslationKey) => string,
): string {
  const { messageKey, hintKey } = getReviewDeckStorageErrorKeys(error)
  return `${t(messageKey)} ${t(hintKey)}`
}

export interface ReviewDeckErrorNoticeProps {
  error: ReviewDeckStorageError
  onDismiss: () => void
  onRetry?: () => void
  dismissButtonRef?: RefObject<HTMLButtonElement | null>
  returnFocusTarget?: FocusTargetInput
  className?: string
}

export function ReviewDeckErrorNotice({
  error,
  onDismiss,
  onRetry,
  dismissButtonRef,
  returnFocusTarget,
  className,
}: ReviewDeckErrorNoticeProps) {
  const { t } = useI18n()
  const noticeRef = useRef<HTMLDivElement | null>(null)
  const { messageKey, hintKey } = getReviewDeckStorageErrorKeys(error)

  const handleDismiss = () => {
    const activeElement = typeof document !== "undefined" ? document.activeElement : null
    const focusWasInsideNotice = Boolean(
      activeElement && noticeRef.current?.contains(activeElement),
    )

    onDismiss()

    if (!focusWasInsideNotice) return

    const restoreFocus = () => {
      focusFirstAvailableTarget(returnFocusTarget, {
        includeMainFallback: true,
        onlyIfFocusLost: true,
      })
    }

    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(restoreFocus)
    } else {
      restoreFocus()
    }
  }

  return (
    <div
      ref={noticeRef}
      data-testid="review-deck-storage-error"
      className={cn(
        "flex w-full items-start justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive-soft px-3.5 py-2.5 text-xs text-destructive-soft-foreground",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <p className="font-semibold text-foreground">{t(messageKey)}</p>
          <p className="text-muted-foreground">{t(hintKey)}</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {onRetry && (
          <Button
            type="button"
            variant="outline"
            className="h-auto min-h-11 min-w-11 gap-1.5 px-3 py-2 text-xs font-semibold"
            onClick={onRetry}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            {t("reviewDeck.storageErrorRetry")}
          </Button>
        )}
        <Button
          ref={dismissButtonRef}
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
          aria-label={t("reviewDeck.storageErrorDismiss")}
          onClick={handleDismiss}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
