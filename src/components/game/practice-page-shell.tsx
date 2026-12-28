"use client"

import dynamic from "next/dynamic"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { GamePageLayout } from "@/components/layouts/game-page-layout"
import { PracticeSettings } from "@/components/game/practice-settings"
import { ReviewDeckBanner } from "@/components/game/review-deck-banner"
import { SessionProgress } from "@/components/game/session-progress"
import { SessionSummaryCard } from "@/components/game/session-summary-card"
import { StatsDisplay } from "@/components/game/stats-display"
import { useAnnounce } from "@/components/ui/live-region"
import { useHydrated } from "@/hooks/use-hydrated"
import { usePracticePreferences } from "@/hooks/use-practice-preferences"
import { useMissedReviewPersistence } from "@/hooks/use-missed-review-persistence"
import { useReviewDeck, type ReviewDeckKindFor } from "@/hooks/use-review-deck"
import { useSessionProgress } from "@/hooks/use-session-progress"
import type { PracticeReviewProps } from "@/hooks/use-mistake-review"
import type { GameSessionProps } from "@/lib/core/game-session"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import { hasSubjectSettingsChanged, type PracticeKind, type PracticeSettingsByKind } from "@/lib/practice-preferences"
import {
  filterReviewDeckQuestions,
  getReviewStartedMessageKey,
  parseReviewItemSource,
  type ReviewDeckKind,
  type ReviewItemSource,
} from "@/lib/review-deck"

const ReviewDeckManagerDialog = dynamic(
  () => import("./review-deck-manager-dialog").then((m) => m.ReviewDeckManagerDialog),
  { ssr: false },
)
const preloadReviewDeckManagerDialog = () => { import("./review-deck-manager-dialog").catch(() => {}) }

type PracticeCardSessionProps<Question> = GameSessionProps & PracticeReviewProps<Question> & { disableNext: boolean; focusOnMount?: boolean }

export interface PracticePageShellProps<Kind extends PracticeKind, Question> {
  kind: Kind
  kicker: string
  titleKey: TranslationKey
  subtitleKey: TranslationKey
  reviewSubtitleKey?: TranslationKey
  /** Persists misses to this saved review deck and offers to practice it. */
  reviewDeck?: ReviewDeckKindFor<Question>
  formatConfiguration: (settings: PracticeSettingsByKind[Kind], t: (key: TranslationKey) => string, reviewing?: boolean) => ReactNode
  renderSubjectSettings: (draft: PracticeSettingsByKind[Kind], update: (next: Partial<PracticeSettingsByKind[Kind]>) => void, t: (key: TranslationKey) => string) => ReactNode
  renderGameCard: (sessionProps: PracticeCardSessionProps<Question>, settings: PracticeSettingsByKind[Kind]) => ReactNode
}

export function PracticePageShell<Kind extends PracticeKind, Question>({ kind, kicker, titleKey, subtitleKey, reviewSubtitleKey, reviewDeck, formatConfiguration, renderSubjectSettings, renderGameCard }: PracticePageShellProps<Kind, Question>) {
  const { t } = useI18n()
  const announce = useAnnounce()
  const [settings, saveSettings] = usePracticePreferences(kind)
  const deck = useReviewDeck<Question>(reviewDeck)
  const { keyOf, removeMissed: removeMissedFromDeck, items: deckItems } = deck
  const { onPersistMissed, handleDismissStorageError, resetDismissal } = useMissedReviewPersistence({ deck })
  const session = useSessionProgress<Question>({
    t,
    defaultTargetCount: settings.targetCount,
    defaultPlayMode: settings.playMode,
    ...(reviewDeck && { questionKey: keyOf, onPersistMissed, onPersistMastered: removeMissedFromDeck }),
  })
  const { startReviewWith, resetSession, updatePacing, syncDeckReview } = session
  useEffect(() => {
    resetDismissal()
  }, [session.sessionId, resetDismissal])
  const [managerOpen, setManagerOpen] = useState(false)
  const startDeckReview = useCallback((source?: ReviewItemSource) => {
    const questions = filterReviewDeckQuestions(deckItems, source)
    if (!questions.length) return
    startReviewWith(questions, "deck", source)
    announce(t(getReviewStartedMessageKey(questions.length, source), { count: questions.length }))
  }, [deckItems, startReviewWith, announce, t])
  const startDeckReviewFromDialog = useCallback((_kind: ReviewDeckKind, source?: ReviewItemSource) => {
    startDeckReview(source)
  }, [startDeckReview])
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
  const [focusCardOnMount, setFocusCardOnMount] = useState(false)
  const restart = useCallback(() => {
    resetDismissal()
    setFocusCardOnMount(false)
    resetSession(settings.playMode, settings.targetCount)
  }, [resetDismissal, resetSession, settings.playMode, settings.targetCount])
  useEffect(() => {
    if (!reviewDeck || !session.reviewing || session.reviewSource !== "deck" || session.sessionComplete) return
    syncDeckReview(filterReviewDeckQuestions(deckItems, session.reviewItemSource), { onEmpty: restart })
  }, [reviewDeck, session.reviewing, session.reviewSource, session.reviewItemSource, session.sessionComplete, deckItems, syncDeckReview, restart])
  const openManager = useCallback(() => setManagerOpen(true), [])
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
  const cardSessionProps: PracticeCardSessionProps<Question> = { sessionId: session.sessionId, onSessionEvent: session.handleSessionEvent, isFinalQuestion: session.isFinalQuestion, awaitingSummary: session.awaitingSummary, onViewSummary: session.openSummary, reviewQuestions: session.reviewQuestions, onQuestionMissed: session.onQuestionMissed, onQuestionCorrect: session.onQuestionCorrect, disableNext: session.summaryOpen, focusOnMount: focusCardOnMount }
  return <GamePageLayout
    kicker={kicker}
    title={t(titleKey)}
    subtitle={t(session.reviewing ? (reviewSubtitleKey ?? subtitleKey) : subtitleKey)}
    configuration={formatConfiguration(settings, t, session.reviewing)}
    progress={<SessionProgress {...session} />}
    topbarContent={reviewDeck && (
      <ReviewDeckBanner
        count={deck.count}
        reviewing={session.reviewing && !session.sessionComplete}
        reviewSource={session.reviewItemSource}
        inProgress={session.answeredCount > 0 && !session.sessionComplete}
        onStartReview={startDeckReview}
        onExitReview={restart}
        onManage={openManager}
        onPreload={preloadReviewDeckManagerDialog}
        storageError={deck.storageError}
        onDismissStorageError={handleDismissStorageError}
      />
    )}
    settingsTrigger={<PracticeSettings
      settings={settings}
      hasActiveSession={session.answeredCount > 0 && !session.sessionComplete}
      reviewing={session.reviewing}
      onApply={handleApplySettings}
    >
      {renderSettingsContent}
    </PracticeSettings>}
    stats={<StatsDisplay {...session} />}
  >
    {reviewDeck && managerOpen && (
      <ReviewDeckManagerDialog
        open={managerOpen}
        onOpenChange={setManagerOpen}
        kind={reviewDeck}
        initialFilter={session.reviewItemSource ?? "all"}
        inProgress={session.answeredCount > 0 && !session.sessionComplete}
        onStartReview={startDeckReviewFromDialog}
      />
    )}
    {session.summaryOpen
      ? <SessionSummaryCard
          {...session.sessionSummaryProps}
          onReview={session.sessionSummaryProps.onReview ? () => { setFocusCardOnMount(true); session.sessionSummaryProps.onReview?.() } : undefined}
          onRestart={() => { setFocusCardOnMount(true); session.resetSession(settings.playMode, settings.targetCount) }}
          onSwitchToInfinite={settings.playMode === "infinite" ? undefined : () => { setFocusCardOnMount(true); saveSettings({ ...settings, playMode: "infinite" }); session.resetSession("infinite") }}
        />
      : renderGameCard(cardSessionProps, settings)}
  </GamePageLayout>
}
