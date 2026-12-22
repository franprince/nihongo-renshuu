"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { getReviewDeckStorageErrorAnnouncement } from "@/components/game/review-deck-error-notice"
import { useAnnounce } from "@/components/ui/live-region"
import type { ReviewDeck } from "@/hooks/use-review-deck"
import { useI18n } from "@/lib/i18n"
import type { ReviewDeckStorageError } from "@/lib/review-deck"

export interface UseMissedReviewPersistenceOptions<Question> {
  deck: Pick<ReviewDeck<Question>, "save" | "storageError" | "clearStorageError" | "items">
  /** Optional predicate to skip background persistence for specific questions. */
  shouldPersist?: (question: Question) => boolean
  /** Optional session identifier; changing it resets dismissal state. */
  sessionId?: number
}

export interface MissedReviewPersistenceResult<Question> {
  onPersistMissed: (question: Question) => void
  handleDismissStorageError: () => void
  resetDismissal: () => void
}

interface PendingStorageAnnouncement {
  error: ReviewDeckStorageError
  seq: number
}

/**
 * Coordinates automatic missed-item persistence with polite, deduplicated
 * screen-reader announcements when browser storage writes fail.
 *
 * Announcements are deferred until after commit via useEffect so child
 * ResultDisplay wrong-answer feedback announces first and the storage warning
 * queues second in LiveAnnouncerProvider's dual polite slots.
 */
export function useMissedReviewPersistence<Question>({
  deck,
  shouldPersist,
  sessionId,
}: UseMissedReviewPersistenceOptions<Question>): MissedReviewPersistenceResult<Question> {
  const { t } = useI18n()
  const announce = useAnnounce()
  const { save, storageError, clearStorageError, items } = deck

  const dismissedRef = useRef(false)
  const storageErrorRef = useRef<ReviewDeckStorageError | null>(storageError)
  const prevItemsRef = useRef(items)
  const seqRef = useRef(0)
  const lastAnnouncedSeqRef = useRef(0)
  const [pendingAnnouncement, setPendingAnnouncement] = useState<PendingStorageAnnouncement | null>(null)

  useEffect(() => {
    storageErrorRef.current = storageError
  }, [storageError])

  useEffect(() => {
    if (prevItemsRef.current === items) return
    prevItemsRef.current = items
    dismissedRef.current = false
  }, [items])

  useEffect(() => {
    if (sessionId === undefined) return
    dismissedRef.current = false
  }, [sessionId])

  useEffect(() => {
    if (!pendingAnnouncement) return
    if (lastAnnouncedSeqRef.current === pendingAnnouncement.seq) return
    lastAnnouncedSeqRef.current = pendingAnnouncement.seq
    announce(getReviewDeckStorageErrorAnnouncement(pendingAnnouncement.error, t), "polite")
  }, [pendingAnnouncement, announce, t])

  const onPersistMissed = useCallback(
    (question: Question) => {
      if (shouldPersist && !shouldPersist(question)) return
      const previousVisibleError = storageErrorRef.current
      const dismissed = dismissedRef.current
      const result = save(question, "missed", { recordError: !dismissed })

      if (result.persisted && result.wrote !== false) {
        dismissedRef.current = false
        storageErrorRef.current = null
        setPendingAnnouncement(null)
        return
      }

      if (!dismissed && result.error) {
        storageErrorRef.current = result.error
        if (previousVisibleError !== result.error) {
          seqRef.current += 1
          setPendingAnnouncement({ error: result.error, seq: seqRef.current })
        }
      }
    },
    [save, shouldPersist],
  )

  const handleDismissStorageError = useCallback(() => {
    dismissedRef.current = true
    storageErrorRef.current = null
    setPendingAnnouncement(null)
    clearStorageError()
  }, [clearStorageError])

  const resetDismissal = useCallback(() => {
    dismissedRef.current = false
  }, [])

  return {
    onPersistMissed,
    handleDismissStorageError,
    resetDismissal,
  }
}
