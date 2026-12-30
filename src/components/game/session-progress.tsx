"use client"
import { useI18n } from "@/lib/i18n"
import type { PlayMode, SessionOutcome } from "@/lib/core/game-session"
import type { ReviewSessionSource } from "@/hooks/use-mistake-review"
import { getReviewingDeckBadgeKey, type ReviewItemSource } from "@/lib/review-deck"

export interface SessionProgressProps {
  answeredCount: number
  targetCount: number
  playMode: PlayMode
  sessionComplete: boolean
  reviewing?: boolean
  reviewSource?: ReviewSessionSource
  reviewItemSource?: ReviewItemSource
  outcomes?: SessionOutcome[]
}

export function SessionProgress({ answeredCount, targetCount, playMode, sessionComplete, reviewing, reviewSource, reviewItemSource, outcomes = [] }: SessionProgressProps) {
  const { t } = useI18n()
  const label = playMode === "infinite" || sessionComplete
    ? t("practice.completedProgress").replace("{count}", String(answeredCount))
    : t("practice.questionProgress").replace("{current}", String(answeredCount)).replace("{total}", String(targetCount))
  return <div data-testid="session-progress" className="session-progress flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
    <span className="whitespace-nowrap text-xs font-bold text-foreground">{label}</span>
    {reviewing && !sessionComplete && (
      <span className="min-w-0 break-words text-xs font-medium text-primary">
        {t(reviewSource === "deck" ? getReviewingDeckBadgeKey(reviewItemSource) : "practice.reviewing")}
      </span>
    )}
    {playMode === "session" ? (
      <progress
        className="session-progress-bar block h-1.5 w-full basis-full overflow-hidden rounded-full sm:w-auto sm:min-w-12 sm:basis-auto sm:flex-1"
        max={targetCount}
        value={Math.min(answeredCount, targetCount)}
        aria-label={t("practice.progressSummary", {
          progress: label,
          correct: outcomes.filter(value => value === "correct").length,
          incorrect: outcomes.filter(value => value === "incorrect").length,
          skipped: outcomes.filter(value => value === "skipped").length,
        })}
      />
    ) : !reviewing && (
      <span className="ml-auto text-xs text-muted-foreground">{t("playModeInfinite")}</span>
    )}
  </div>
}
