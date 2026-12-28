"use client"

import dynamic from "next/dynamic"
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { GameCard } from "./game-card"
import { getWordsSubtitleKey } from "./words-subtitle"
import { Card, CardContent } from "@/components/ui/card"
import { StatsDisplay } from "@/components/game/stats-display"
import { SessionSummaryCard } from "@/components/game/session-summary-card"
import { ReviewDeckBanner } from "@/components/game/review-deck-banner"
import { GamePageLayout } from "@/components/layouts/game-page-layout"
import { PracticeSettingsTrigger } from "@/components/game/practice-settings-trigger"
import { SessionProgress } from "@/components/game/session-progress"
import { useAnnounce, useAnnounceStatus } from "@/components/ui/live-region"
import { isBasicHiraganaSelection, resolvePracticeFilter, type WordQuestion, type WordFilter, type CharacterGroup } from "@/lib/japanese/words"
import { getCharacterGroups, preloadKanaDictionary } from "@/lib/japanese/shared"
import { beginnerSettings, type WordsPracticeSettings } from "@/lib/practice-preferences"
import {
  filterReviewDeckQuestions,
  getReviewStartedMessageKey,
  parseReviewItemSource,
  wordReviewKey,
  type ReviewDeckKind,
  type ReviewItemSource,
} from "@/lib/review-deck"
import { usePracticePreferences } from "@/hooks/use-practice-preferences"
import { useHydrated } from "@/hooks/use-hydrated"
import { useMissedReviewPersistence } from "@/hooks/use-missed-review-persistence"
import { useReviewDeck } from "@/hooks/use-review-deck"
import { useSessionProgress } from "@/hooks/use-session-progress"
import { useMobileWordset } from "@/hooks/use-mobile-wordset"
import type { InitialWordQuestion } from "@/hooks/use-word-game"
import { useI18n } from "@/lib/i18n"
import { ensureNotebookExtendedCjkFonts, useTheme } from "@/lib/theme"
import type { GameMode, WordsGameType } from "@/types/game"

const WordsSettingsOverlay = dynamic(
  () => import("./words-settings-overlay").then((m) => m.WordsSettingsOverlay),
  { ssr: false },
)
const preloadWordsSettingsOverlay = () => { import("./words-settings-overlay").catch(() => {}) }
const MobileWordsetModal = dynamic(
  () => import("./mobile-wordset-modal").then((m) => m.MobileWordsetModal),
  { ssr: false },
)
const ReviewDeckManagerDialog = dynamic(
  () => import("@/components/game/review-deck-manager-dialog").then((m) => m.ReviewDeckManagerDialog),
  { ssr: false },
)
const preloadReviewDeckManagerDialog = () => { import("@/components/game/review-deck-manager-dialog").catch(() => {}) }

function WordsSearchParamsSync({
  onBeginnerPreset,
  onAutoReview,
  onResolved,
}: {
  onBeginnerPreset: () => void
  onAutoReview: (source?: ReviewItemSource) => void
  onResolved: () => void
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const appliedBeginnerRef = useRef(false)
  const hydrated = useHydrated()
  const autoReviewedRef = useRef(false)
  const isBeginner = searchParams.get("preset") === "beginner"
  const isReview = searchParams.get("review") === "1"
  const reviewSource = parseReviewItemSource(searchParams.get("source"))

  useEffect(() => {
    // The server snapshot has an empty deck until the local store hydrates.
    if (!hydrated) return
    if (isBeginner && !appliedBeginnerRef.current) {
      appliedBeginnerRef.current = true
      onBeginnerPreset()
      if (searchParams.has("preset")) router.replace("/words", { scroll: false })
    }
    if (isReview && !autoReviewedRef.current) {
      autoReviewedRef.current = true
      onAutoReview(reviewSource)
      const nextParams = new URLSearchParams(searchParams.toString())
      nextParams.delete("review")
      nextParams.delete("source")
      const qs = nextParams.toString()
      router.replace(qs ? `/words?${qs}` : "/words", { scroll: false })
    }
    onResolved()
  }, [hydrated, isBeginner, isReview, reviewSource, onBeginnerPreset, onAutoReview, onResolved, searchParams, router])

  return null
}

export interface WordsPracticeClientProps {
  initialCharacterGroups?: CharacterGroup[]
  initialQuestion?: InitialWordQuestion
}

export function WordsPracticeClient({ initialCharacterGroups, initialQuestion }: WordsPracticeClientProps) {
  const { t, lang } = useI18n()
  const { theme } = useTheme()
  const announce = useAnnounce()
  const [settings, saveSettings, applyEphemeral] = usePracticePreferences("words")
  const [searchParamsReady, setSearchParamsReady] = useState(false)
  const markSearchParamsReady = useCallback(() => setSearchParamsReady(true), [])
  const gameTypeRef = useRef<WordsGameType>("characters")
  const settingsRef = useRef(settings)
  const pendingWordsSettingsRef = useRef<{ settings: WordsPracticeSettings; shouldReset: boolean } | null>(null)
  useEffect(() => {
    settingsRef.current = settings
  }, [settings])
  const wordsDeck = useReviewDeck("words")
  const { removeMissed: removeMissedWord, items: deckItems } = wordsDeck
  const initialWord = initialQuestion?.question.word
  const shouldPersistMissed = useCallback(
    (question: WordQuestion) => gameTypeRef.current === "words" && question.word !== initialWord,
    [initialWord],
  )
  const { onPersistMissed, handleDismissStorageError, resetDismissal } = useMissedReviewPersistence({
    deck: wordsDeck,
    shouldPersist: shouldPersistMissed,
  })
  const session = useSessionProgress<WordQuestion>({
    t,
    basePoints: 1,
    defaultTargetCount: settings.targetCount,
    defaultPlayMode: settings.playMode,
    questionKey: wordReviewKey,
    onPersistMissed,
    onPersistMastered: removeMissedWord,
  })
  const { startReviewWith, resetSession, updatePacing, syncDeckReview } = session
  const [incorrectChars, setIncorrectChars] = useState<Map<string, { count: number; romaji: string }>>(new Map())
  const reset = useCallback((mode?: "infinite" | "session", count?: number) => {
    resetDismissal()
    resetSession(mode, count)
    setIncorrectChars(new Map())
  }, [resetDismissal, resetSession])
  const handleWordsAcquired = useCallback((source: "auto" | "confirm") => {
    const pending = pendingWordsSettingsRef.current
    if (pending) {
      pendingWordsSettingsRef.current = null
      saveSettings(pending.settings)
      ensureNotebookExtendedCjkFonts(theme)
      if (pending.shouldReset) reset(pending.settings.playMode, pending.settings.targetCount)
      return
    }
    if (source === "confirm") {
      saveSettings({ ...settingsRef.current, gameType: "words" })
      ensureNotebookExtendedCjkFonts(theme)
    }
  }, [saveSettings, theme, reset])
  const acquisitionEnabled = searchParamsReady && !session.reviewing
  const {
    gameType, isMobile, mobileConfirmOpen, downloadProgress, busy, downloadError,
    persisting, wordsetSizeLabel, setGameType, confirmWordMode, cancelConfirm,
  } = useMobileWordset(lang, undefined, settings.gameType, {
    enabled: acquisitionEnabled,
    onWordsAcquired: handleWordsAcquired,
  })
  useEffect(() => {
    gameTypeRef.current = gameType
  }, [gameType])
  useEffect(() => {
    resetDismissal()
  }, [session.sessionId, resetDismissal])

  const [characterGroups, setCharacterGroups] = useState<CharacterGroup[]>(() => initialCharacterGroups ?? [])
  const [groupsReady, setGroupsReady] = useState(() => Boolean(initialCharacterGroups?.length))
  const [groupError, setGroupError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useAnnounceStatus(
    groupError
      ? { key: "error", message: t("practice.loadingError"), politeness: "assertive" }
      : !groupsReady
        ? { key: "loading", message: t("loading"), politeness: "polite" }
        : null,
  )
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [focusCardOnMount, setFocusCardOnMount] = useState(false)
  const [managerOpen, setManagerOpen] = useState(false)

  const startDeckReview = useCallback((source?: ReviewItemSource) => {
    const questions = filterReviewDeckQuestions(deckItems, source)
    if (!questions.length) return
    if (questions.some(q => Boolean(q.word?.kanji))) {
      ensureNotebookExtendedCjkFonts(theme)
    }
    setIncorrectChars(new Map())
    startReviewWith(questions, "deck", source)
    announce(t(getReviewStartedMessageKey(questions.length, source), { count: questions.length }))
  }, [deckItems, startReviewWith, announce, t, theme])

  const hasKanjiReviewSession = session.reviewing && Boolean(session.reviewQuestions?.some(q => Boolean(q.word?.kanji)))
  useEffect(() => {
    if (settings.gameType === "words" || hasKanjiReviewSession) {
      ensureNotebookExtendedCjkFonts(theme)
    }
  }, [settings.gameType, hasKanjiReviewSession, theme])

  const startDeckReviewFromDialog = useCallback((_kind: ReviewDeckKind, source?: ReviewItemSource) => {
    startDeckReview(source)
  }, [startDeckReview])

  const filter = useMemo<WordFilter>(
    () => settings.filter ?? { selectedGroups: characterGroups.map(group => group.id), minLength: 3, maxLength: 6 },
    [settings.filter, characterGroups],
  )
  const practiceFilter = useMemo(
    () => resolvePracticeFilter(settings.mode, filter, characterGroups),
    [settings.mode, filter, characterGroups],
  )

  useEffect(() => {
    preloadKanaDictionary()
    if (initialCharacterGroups?.length && attempt === 0) return
    let active = true
    getCharacterGroups()
      .then(groups => { if (active) { setCharacterGroups(groups); setGroupsReady(true) } })
      .catch(() => { if (active) setGroupError(true) })
    return () => { active = false }
  }, [attempt, initialCharacterGroups])

  const currentPlayMode = session.reviewing ? settings.playMode : session.playMode

  const clearIncorrectChars = useCallback(() => {
    setIncorrectChars(new Map())
  }, [])

  const exitReview = useCallback(() => {
    reset(settings.playMode, settings.targetCount)
  }, [reset, settings.playMode, settings.targetCount])

  useEffect(() => {
    if (!session.reviewing || session.reviewSource !== "deck" || session.sessionComplete) return
    syncDeckReview(filterReviewDeckQuestions(deckItems, session.reviewItemSource), {
      onEmpty: exitReview,
      onRestart: clearIncorrectChars,
    })
  }, [session.reviewing, session.reviewSource, session.reviewItemSource, session.sessionComplete, deckItems, syncDeckReview, exitReview, clearIncorrectChars])

  const openManager = useCallback(() => {
    if (deckItems.some(item => Boolean(item.question.word?.kanji))) {
      ensureNotebookExtendedCjkFonts(theme)
    }
    setManagerOpen(true)
  }, [deckItems, theme])
  const openSettings = useCallback(() => setSettingsOpen(true), [])

  const applyBeginnerPreset = useCallback(() => {
    applyEphemeral(beginnerSettings)
    reset(beginnerSettings.playMode, beginnerSettings.targetCount)
  }, [applyEphemeral, reset])

  const apply = (mode: GameMode, nextType: WordsGameType, playMode: "session" | "infinite", targetCount: number, nextFilter: WordFilter) => {
    const nonGameTypeSubjectChanged = mode !== settings.mode || JSON.stringify(nextFilter) !== JSON.stringify(filter)
    const gameTypeChanged = nextType !== gameType
    const subjectChanged = nonGameTypeSubjectChanged || gameTypeChanged
    const pacingChanged = playMode !== currentPlayMode || targetCount !== session.settingsTargetCount
    if (!subjectChanged && !pacingChanged) return
    setFocusCardOnMount(false)
    const hasPendingWordsAcquisition = pendingWordsSettingsRef.current !== null || (settings.gameType !== "words" && (busy || downloadError !== null))
    if (isMobile && nextType === "words" && (gameTypeChanged || hasPendingWordsAcquisition)) {
      if (nonGameTypeSubjectChanged || pacingChanged) {
        saveSettings({ version: 1, mode, gameType: settings.gameType, playMode, targetCount, filter: nextFilter })
      }
      pendingWordsSettingsRef.current = {
        settings: { version: 1, mode, gameType: "words", playMode, targetCount, filter: nextFilter },
        shouldReset: pendingWordsSettingsRef.current?.shouldReset || gameTypeChanged,
      }
      if (gameTypeChanged) setGameType("words")
      if (nonGameTypeSubjectChanged || session.reviewing) reset(playMode, targetCount)
      else if (pacingChanged) updatePacing(playMode, targetCount)
      return
    }
    pendingWordsSettingsRef.current = null
    saveSettings({ version: 1, mode, gameType: nextType, playMode, targetCount, filter: nextFilter })
    if (nextType === "words") ensureNotebookExtendedCjkFonts(theme)
    if (gameTypeChanged) setGameType(nextType)
    if (subjectChanged) reset(playMode, targetCount)
    else updatePacing(playMode, targetCount)
  }

  const modeLabel = t(
    settings.mode === "custom"
      ? (isBasicHiraganaSelection(filter.selectedGroups) ? "basicHiraganaLabel" : "custom")
      : settings.mode === "hiragana"
        ? "hiraganaLabel"
        : settings.mode === "katakana"
          ? "katakanaLabel"
          : "bothLabel",
  )
  const typeLabel = t(gameType === "words" ? "modeWords" : gameType === "characters" ? "modeCharacters" : "modeGuess")
  const configuration = session.reviewing
    ? `${t("reviewDeck.homeTitle")} · ${t(gameType === "guess" ? "modeGuess" : "modeWords")}`
    : `${modeLabel} · ${typeLabel}`
  const subtitle = t(getWordsSubtitleKey(settings.mode, gameType, session.reviewing))

  return <GamePageLayout kicker="ローマ字の練習" title={t("wordsLabel")} subtitle={subtitle}
    configuration={configuration} progress={<SessionProgress {...session} />}
    settingsTrigger={<PracticeSettingsTrigger onClick={openSettings} onPreload={preloadWordsSettingsOverlay} />}
    topbarContent={
      <ReviewDeckBanner
        count={wordsDeck.count}
        reviewing={session.reviewing}
        reviewSource={session.reviewItemSource}
        inProgress={session.answeredCount > 0 && !session.sessionComplete}
        onStartReview={startDeckReview}
        onExitReview={exitReview}
        onManage={openManager}
        onPreload={preloadReviewDeckManagerDialog}
        storageError={wordsDeck.storageError}
        onDismissStorageError={handleDismissStorageError}
      />
    }
    stats={<StatsDisplay {...session} />}
  >
    <Suspense fallback={null}>
      <WordsSearchParamsSync onBeginnerPreset={applyBeginnerPreset} onAutoReview={startDeckReview} onResolved={markSearchParamsReady} />
    </Suspense>
    {settingsOpen && (
      <WordsSettingsOverlay open={settingsOpen} onOpenChange={setSettingsOpen} mode={settings.mode} gameType={gameType} playMode={currentPlayMode} targetCount={session.settingsTargetCount} filter={filter} onApply={apply} characterGroups={characterGroups} hasActiveSession={session.answeredCount > 0 && !session.sessionComplete} reviewing={session.reviewing} />
    )}
    {managerOpen && (
      <ReviewDeckManagerDialog
        open={managerOpen}
        onOpenChange={setManagerOpen}
        kind="words"
        initialFilter={session.reviewItemSource ?? "all"}
        inProgress={session.answeredCount > 0 && !session.sessionComplete}
        onStartReview={startDeckReviewFromDialog}
      />
    )}
    {session.summaryOpen
      ? <SessionSummaryCard
          {...session.sessionSummaryProps}
          onReview={session.sessionSummaryProps.onReview ? () => { setFocusCardOnMount(true); setIncorrectChars(new Map()); session.sessionSummaryProps.onReview?.() } : undefined}
          onRestart={() => { setFocusCardOnMount(true); reset(settings.playMode, settings.targetCount) }}
          onSwitchToInfinite={() => {
            setFocusCardOnMount(true)
            if (pendingWordsSettingsRef.current) {
              pendingWordsSettingsRef.current = {
                ...pendingWordsSettingsRef.current,
                settings: { ...pendingWordsSettingsRef.current.settings, playMode: "infinite" },
              }
            }
            saveSettings({ ...settings, playMode: "infinite" })
            reset("infinite")
          }}
          incorrectChars={incorrectChars}
          incorrectCharsLabel={t("incorrectChars")}
          tableCharacterLabel={t("tableCharacter")}
          tableErrorsLabel={t("tableErrors")}
        />
      : groupError ? <div className="space-y-3 rounded-xl border p-5"><p>{t("practice.loadingError")}</p><button className="min-h-11 underline" onClick={() => { setGroupError(false); setAttempt(value => value + 1) }}>{t("practice.retry")}</button></div>
      : !groupsReady ? (
        <div className="w-full max-w-none mx-auto" aria-busy="true">
          <Card className="border-border/50 bg-card/80 backdrop-blur-sm">
            <CardContent className="py-12 text-center">
              <p className="text-muted-foreground motion-safe:animate-pulse">{t("loading")}</p>
            </CardContent>
          </Card>
        </div>
      )
      : <GameCard sessionId={session.sessionId} mode={settings.mode} filter={practiceFilter} onSessionEvent={session.handleSessionEvent} isFinalQuestion={session.isFinalQuestion} awaitingSummary={session.awaitingSummary} onViewSummary={session.openSummary} onRequestOpenSettings={openSettings} disableNext={session.summaryOpen || !searchParamsReady} focusOnMount={focusCardOnMount} suppressFocus={settingsOpen || mobileConfirmOpen || managerOpen} gameType={gameType} initialQuestion={initialQuestion} initialIncorrectChars={incorrectChars} onIncorrectCharsChange={setIncorrectChars} reviewQuestions={session.reviewQuestions} onQuestionMissed={session.onQuestionMissed} onQuestionCorrect={session.onQuestionCorrect} />}
    {mobileConfirmOpen && (
      <MobileWordsetModal open={mobileConfirmOpen} title={t("words.downloadTitle")} message={t("words.downloadMessage", { size: wordsetSizeLabel })} progress={downloadProgress} busy={busy} error={downloadError ? t(downloadError) : null} statusMessage={t(persisting ? "words.downloadPersisting" : "words.downloading")} onCancel={() => { pendingWordsSettingsRef.current = null; cancelConfirm() }} onConfirm={confirmWordMode} confirmLabel={t(downloadError ? "words.downloadRetry" : "common.download")} cancelLabel={t("common.cancel")} confirmDisabled={busy} />
    )}
  </GamePageLayout>
}
