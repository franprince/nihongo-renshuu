"use client"

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react"
import { preloadReviewDeckManagerDialog } from "@/components/game/lazy-review-deck-manager"
import type { ReviewDeckBannerProps } from "@/components/game/review-deck-banner"
import type { ReviewDeckManagerDialogProps } from "@/components/game/review-deck-manager-dialog"
import { useAnnounce } from "@/components/ui/live-region"
import type { ReviewSessionSource } from "@/hooks/use-mistake-review"
import type { ReviewDeck, ReviewDeckEntry } from "@/hooks/use-review-deck"
import { useI18n } from "@/lib/i18n"
import {
  filterReviewDeckQuestions,
  getReviewStartedMessageKey,
  type ReviewDeckKind,
  type ReviewItemSource,
} from "@/lib/review-deck"

export interface UsePracticeReviewDeckSession<Question> {
  sessionId: number
  reviewing: boolean
  reviewSource: ReviewSessionSource | undefined
  reviewItemSource: ReviewItemSource | undefined
  answeredCount: number
  sessionComplete: boolean
  startReviewWith: (
    questions: readonly Question[],
    source?: ReviewSessionSource,
    itemSource?: ReviewItemSource,
  ) => void
  syncDeckReview: (
    activeQuestions: readonly Question[],
    options?: { onEmpty?: () => void; onRestart?: () => void },
  ) => void
}

export interface UsePracticeReviewDeckOptions<Question> {
  kind: ReviewDeckKind | undefined
  deck: Pick<ReviewDeck<Question>, "items" | "count" | "savedCount" | "missedCount" | "storageError">
  session: UsePracticeReviewDeckSession<Question>
  resetDismissal: () => void
  onDismissStorageError: () => void
  onExitReview: () => void
  onBeforeStartReview?: (questions: readonly Question[]) => void
  onBeforeOpenManager?: (items: readonly ReviewDeckEntry<Question>[]) => void
  onRestart?: () => void
}

export type PracticeReviewDeckDialogProps = Pick<
  ReviewDeckManagerDialogProps,
  "open" | "onOpenChange" | "kind" | "initialFilter" | "inProgress" | "onStartReview"
>

export interface UsePracticeReviewDeckResult {
  managerOpen: boolean
  setManagerOpen: Dispatch<SetStateAction<boolean>>
  startDeckReview: (source?: ReviewItemSource) => void
  bannerProps: ReviewDeckBannerProps
  dialogProps: PracticeReviewDeckDialogProps
}

export function usePracticeReviewDeck<Question>({
  kind,
  deck,
  session,
  resetDismissal,
  onDismissStorageError,
  onExitReview,
  onBeforeStartReview,
  onBeforeOpenManager,
  onRestart,
}: UsePracticeReviewDeckOptions<Question>): UsePracticeReviewDeckResult {
  const { t } = useI18n()
  const announce = useAnnounce()
  const { items: deckItems } = deck
  const { startReviewWith, syncDeckReview } = session

  useEffect(() => {
    resetDismissal()
  }, [session.sessionId, resetDismissal])

  const [managerOpen, setManagerOpen] = useState(false)

  const startDeckReview = useCallback(
    (source?: ReviewItemSource) => {
      const questions = filterReviewDeckQuestions(deckItems, source)
      if (!questions.length) return
      onBeforeStartReview?.(questions)
      startReviewWith(questions, "deck", source)
      announce(t(getReviewStartedMessageKey(questions.length, source), { count: questions.length }))
    },
    [deckItems, onBeforeStartReview, startReviewWith, announce, t],
  )

  const startDeckReviewFromDialog = useCallback(
    (_kind: ReviewDeckKind, source?: ReviewItemSource) => {
      startDeckReview(source)
    },
    [startDeckReview],
  )

  const openManager = useCallback(() => {
    onBeforeOpenManager?.(deckItems)
    setManagerOpen(true)
  }, [deckItems, onBeforeOpenManager])

  useEffect(() => {
    if (!kind || !session.reviewing || session.reviewSource !== "deck" || session.sessionComplete) return
    syncDeckReview(filterReviewDeckQuestions(deckItems, session.reviewItemSource), {
      onEmpty: onExitReview,
      ...(onRestart && { onRestart }),
    })
  }, [
    kind,
    session.reviewing,
    session.reviewSource,
    session.reviewItemSource,
    session.sessionComplete,
    deckItems,
    syncDeckReview,
    onExitReview,
    onRestart,
  ])

  const inProgress = session.answeredCount > 0 && !session.sessionComplete

  const bannerProps: ReviewDeckBannerProps = {
    count: deck.count,
    savedCount: deck.savedCount,
    missedCount: deck.missedCount,
    reviewing: session.reviewing && session.reviewSource === "deck" && !session.sessionComplete,
    reviewSource: session.reviewItemSource,
    inProgress,
    onStartReview: startDeckReview,
    onExitReview,
    onManage: openManager,
    onPreload: preloadReviewDeckManagerDialog,
    storageError: deck.storageError,
    onDismissStorageError,
  }

  const dialogProps: PracticeReviewDeckDialogProps = {
    open: managerOpen,
    onOpenChange: setManagerOpen,
    kind,
    initialFilter: session.reviewItemSource ?? "all",
    inProgress,
    onStartReview: startDeckReviewFromDialog,
  }

  return {
    managerOpen,
    setManagerOpen,
    startDeckReview,
    bannerProps,
    dialogProps,
  }
}
