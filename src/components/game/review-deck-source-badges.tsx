"use client"

import { useI18n } from "@/lib/i18n"

export interface ReviewDeckSourceBadgesProps {
  savedCount: number
  missedCount: number
}

export function ReviewDeckSourceBadges({ savedCount, missedCount }: ReviewDeckSourceBadgesProps) {
  const { t } = useI18n()

  if (savedCount <= 0 && missedCount <= 0) return null

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {savedCount > 0 && (
        <span
          data-testid="review-deck-saved-badge"
          className="inline-flex items-center whitespace-nowrap rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
        >
          {t(savedCount === 1 ? "reviewDeck.savedCountOne" : "reviewDeck.savedCount", { count: savedCount })}
        </span>
      )}
      {missedCount > 0 && (
        <span
          data-testid="review-deck-missed-badge"
          className="inline-flex items-center whitespace-nowrap rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
        >
          {t(missedCount === 1 ? "reviewDeck.missedCountOne" : "reviewDeck.missedCount", { count: missedCount })}
        </span>
      )}
    </span>
  )
}
