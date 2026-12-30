"use client"

import { Bookmark } from "lucide-react"
import { getReviewDeckStorageErrorAnnouncement } from "@/components/game/review-deck-error-notice"
import { useAnnounce } from "@/components/ui/live-region"
import { toggleDeckItem, useIsReviewItemSaved } from "@/hooks/use-review-deck"
import { cn } from "@/lib/core"
import { useI18n } from "@/lib/i18n"
import {
  reviewItemKey,
  type ReviewDeckKind,
  type ReviewDeckQuestionByKind,
} from "@/lib/review-deck"

export type ReviewDeckSaveButtonVariant = "default" | "icon" | "pill"

export interface ReviewDeckSaveButtonProps<Kind extends ReviewDeckKind> {
  kind: Kind
  question: ReviewDeckQuestionByKind[Kind]
  variant?: ReviewDeckSaveButtonVariant
}

const VARIANT_CLASSES: Record<
  ReviewDeckSaveButtonVariant,
  {
    base: string
    saved: string
    unsaved: string
    icon: string
  }
> = {
  default: {
    base: "inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition sm:h-8 sm:min-h-8",
    saved: "border-primary bg-primary-soft text-primary-soft-foreground hover:bg-primary-soft",
    unsaved: "border-border bg-card/80 text-foreground hover:bg-secondary",
    icon: "size-3.5",
  },
  icon: {
    base: "inline-flex size-11 shrink-0 items-center justify-center rounded-lg transition sm:size-8",
    saved: "bg-primary-soft text-primary-soft-foreground hover:bg-primary-soft",
    unsaved: "text-muted-foreground hover:bg-primary-soft hover:text-primary-soft-foreground",
    icon: "size-4",
  },
  pill: {
    base: "inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-left text-xs font-medium transition sm:min-h-8",
    saved: "border-primary bg-primary-soft text-primary-soft-foreground hover:bg-primary-soft",
    unsaved: "border-border bg-card text-muted-foreground hover:border-primary hover:bg-primary-soft hover:text-primary-soft-foreground",
    icon: "size-3.5 shrink-0",
  },
}

export function ReviewDeckSaveButton<Kind extends ReviewDeckKind>({
  kind,
  question,
  variant = "default",
}: ReviewDeckSaveButtonProps<Kind>) {
  const { t } = useI18n()
  const announce = useAnnounce()
  const key = reviewItemKey(kind, question)
  const saved = useIsReviewItemSaved(kind, key)
  const label = t(saved ? "reviewDeck.removeFromReview" : "reviewDeck.saveToReview")
  const styles = VARIANT_CLASSES[variant]
  const isIcon = variant === "icon"

  return (
    <button
      type="button"
      aria-label={isIcon ? label : undefined}
      title={isIcon ? label : undefined}
      onClick={() => {
        const result = toggleDeckItem(kind, question, "saved")
        if (result.persisted) {
          announce(t(result.saved ? "reviewDeck.savedToReview" : "reviewDeck.removedFromReview"))
        } else if (result.error) {
          announce(getReviewDeckStorageErrorAnnouncement(result.error, t), "assertive")
        }
      }}
      className={cn(styles.base, saved ? styles.saved : styles.unsaved)}
    >
      <Bookmark className={cn(styles.icon, saved && "fill-current")} aria-hidden="true" />
      {!isIcon && <span>{label}</span>}
    </button>
  )
}
