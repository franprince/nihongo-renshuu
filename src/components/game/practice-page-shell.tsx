"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { GamePageLayout } from "@/components/layouts/game-page-layout"
import { LazyReviewDeckManagerDialog } from "@/components/game/lazy-review-deck-manager"
import { PracticeSettings } from "@/components/game/practice-settings"
import { ReviewDeckBanner } from "@/components/game/review-deck-banner"
import { SessionProgress } from "@/components/game/session-progress"
import { SessionSummaryCard } from "@/components/game/session-summary-card"
import { StatsDisplay } from "@/components/game/stats-display"
import { useHydrated } from "@/hooks/use-hydrated"
import { usePracticePreferences } from "@/hooks/use-practice-preferences"
import { usePracticeReviewDeck } from "@/hooks/use-practice-review-deck"
import { useMissedReviewPersistence } from "@/hooks/use-missed-review-persistence"
import { useReviewDeck, type ReviewDeckKindFor } from "@/hooks/use-review-deck"
import { useSessionProgress } from "@/hooks/use-session-progress"
import type { PracticeReviewProps } from "@/hooks/use-mistake-review"
import type { GameSessionProps } from "@/lib/core/game-session"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { hasSubjectSettingsChanged, type PracticeKind, type PracticeSettingsByKind } from "@/lib/practice-preferences"
import { parseReviewItemSource } from "@/lib/review-deck"

type PracticeCardSessionProps<Question> = GameSessionProps & PracticeReviewProps<Question> & { disableNext: boolean; focusOnMount?: boolean }

export interface PracticePageShellProps<Kind extends PracticeKind, Question> {
  kind: Kind
  kicker: string
  titleKey: TranslationKey
  subtitleKey: TranslationKey | ((settings: PracticeSettingsByKind[Kind], reviewing?: boolean) => TranslationKey)
  reviewSubtitleKey?: TranslationKey
  /** Persists misses to this saved review deck and offers to practice it. */
  reviewDeck?: ReviewDeckKindFor<Question>
  formatConfiguration: (settings: PracticeSettingsByKind[Kind], t: (key: TranslationKey) => string, reviewing?: boolean) => ReactNode
  renderSubjectSettings: (draft: PracticeSettingsByKind[Kind], update: (next: Partial<PracticeSettingsByKind[Kind]>) => void, t: (key: TranslationKey) => string) => ReactNode
  renderGameCard: (sessionProps: PracticeCardSessionProps<Question>, settings: PracticeSettingsByKind[Kind]) => ReactNode
}

export function PracticePageShell<Kind extends PracticeKind, Question>({ kind, kicker, titleKey, subtitleKey, reviewSubtitleKey, reviewDeck, formatConfiguration, renderSubjectSettings, renderGameCard }: PracticePageShellProps<Kind, Question>) {
  const { t } = useI18n()
  const [settings, saveSettings] = usePracticePreferences(kind)
  const deck = useReviewDeck<Question>(reviewDeck)
  const { keyOf, removeMissed: removeMissedFromDeck } = deck
  const { onPersistMissed, handleDismissStorageError, resetDismissal } = useMissedReviewPersistence({ deck })
  const session = useSessionProgress<Question>({
    t,
    defaultTargetCount: settings.targetCount,
    defaultPlayMode: settings.playMode,
    ...(reviewDeck && { questionKey: keyOf, onPersistMissed, onPersistMastered: removeMissedFromDeck }),
  })
  const { resetSession, updatePacing } = session
  const answeredCountRef = useRef(session.answeredCount)
  useEffect(() => {
    answeredCountRef.current = session.answeredCount
  }, [session.answeredCount])
  const getAnsweredCount = useCallback(() => answeredCountRef.current, [])
  const [focusCardOnMount, setFocusCardOnMount] = useState(false)
  const restart = useCallback(() => {
    resetDismissal()
    setFocusCardOnMount(false)
    resetSession(settings.playMode, settings.targetCount)
  }, [resetDismissal, resetSession, settings.playMode, settings.targetCount])
  const { managerOpen, startDeckReview, bannerProps, dialogProps } = usePracticeReviewDeck<Question>({
    kind: reviewDeck,
    deck,
    session,
    resetDismissal,
    onDismissStorageError: handleDismissStorageError,
    onExitReview: restart,
  })
  const hydrated = useHydrated()
  const autoReviewedRef = useRef(false)
  useEffect(() => {
    if (!hydrated || !reviewDeck || autoReviewedRef.current) return
    const params = new URLSearchParams(window.location.search)
    if (params.get("review") !== "1") return
    autoReviewedRef.current = true
    const source = parseReviewItemSource(params.get("source"))
    startDeckReview(source)
    params.delete("review")
    params.delete("source")
    const qs = params.toString()
    window.history.replaceState(null, "", qs ? `${window.location.pathname}?${qs}` : window.location.pathname)
  }, [hydrated, reviewDeck, startDeckReview])
  const handleApplySettings = useCallback((next: PracticeSettingsByKind[Kind]) => {
    setFocusCardOnMount(false)
    saveSettings(next)
    if (hasSubjectSettingsChanged(settings, next)) resetSession(next.playMode, next.targetCount)
    else updatePacing(next.playMode, next.targetCount)
  }, [saveSettings, settings, resetSession, updatePacing])
  const renderSettingsContent = useCallback(
    (draft: PracticeSettingsByKind[Kind], update: (next: Partial<PracticeSettingsByKind[Kind]>) => void) => (
      <div className="space-y-3">
        <h3 className="text-sm font-medium">{t("practice.subject")}</h3>
        {renderSubjectSettings(draft, update, t)}
      </div>
    ),
    [renderSubjectSettings, t],
  )
  const isDeckReview = session.reviewing && session.reviewSource === "deck" && !session.sessionComplete
  const activeSubtitleKey = isDeckReview && reviewSubtitleKey
    ? reviewSubtitleKey
    : typeof subtitleKey === "function"
      ? subtitleKey(settings, isDeckReview)
      : subtitleKey
  const cardSessionProps: PracticeCardSessionProps<Question> = { sessionId: session.sessionId, onSessionEvent: session.handleSessionEvent, isFinalQuestion: session.isFinalQuestion, awaitingSummary: session.awaitingSummary, onViewSummary: session.openSummary, reviewQuestions: session.reviewQuestions, reviewSource: session.reviewSource, onQuestionMissed: session.onQuestionMissed, onQuestionCorrect: session.onQuestionCorrect, disableNext: session.summaryOpen, focusOnMount: focusCardOnMount }
  return <GamePageLayout
    kicker={kicker}
    title={t(titleKey)}
    subtitle={t(activeSubtitleKey)}
    configuration={formatConfiguration(settings, t, isDeckReview)}
    progress={<SessionProgress {...session} />}
    topbarContent={reviewDeck && <ReviewDeckBanner {...bannerProps} />}
    settingsTrigger={<PracticeSettings
      settings={settings}
      hasActiveSession={session.answeredCount > 0 && !session.sessionComplete}
      reviewing={session.reviewing}
      answeredCount={getAnsweredCount}
      onApply={handleApplySettings}
    >
      {renderSettingsContent}
    </PracticeSettings>}
    stats={<StatsDisplay {...session} />}
  >
    {reviewDeck && managerOpen && <LazyReviewDeckManagerDialog {...dialogProps} />}
    {session.summaryOpen
      ? <SessionSummaryCard
          {...session.sessionSummaryProps}
          onReview={session.sessionSummaryProps.onReview ? () => { setFocusCardOnMount(true); session.sessionSummaryProps.onReview?.() } : undefined}
          onRestart={() => { setFocusCardOnMount(true); session.resetSession(settings.playMode, settings.targetCount) }}
          onSwitchToInfinite={settings.playMode === "infinite" || session.reviewing ? undefined : () => { setFocusCardOnMount(true); saveSettings({ ...settings, playMode: "infinite" }); session.resetSession("infinite") }}
        />
      : renderGameCard(cardSessionProps, settings)}
  </GamePageLayout>
}
