import { useMistakeReview, type ReviewSessionSource } from "./use-mistake-review"
import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import type { TranslationKey } from "@/lib/i18n"
import type { ReviewItemSource } from "@/lib/review-deck"
import { createSession, pacingChangeRestartsSession, sessionReducer, type PlayMode, type SessionOutcomeEvent } from "@/lib/core/game-session"

export type { PlayMode } from "@/lib/core/game-session"

type SessionProgressOptions<Question> = {
    defaultPlayMode?: PlayMode
    questionKey?: (question: Question) => string
    defaultTargetCount?: number
    basePoints?: number
    t?: (key: TranslationKey) => string
    onPersistMissed?: (question: Question) => void
    onPersistMastered?: (question: Question) => void
}

export function useSessionProgress<Question = never>({
    defaultTargetCount = 10,
    defaultPlayMode = "session",
    basePoints = 10,
    t,
    questionKey,
    onPersistMissed,
    onPersistMastered,
}: SessionProgressOptions<Question> = {}) {
    const [state, dispatch] = useReducer(sessionReducer, { targetCount: defaultTargetCount, playMode: defaultPlayMode, basePoints }, createSession)
    const [syncedDefaults, setSyncedDefaults] = useState({ targetCount: defaultTargetCount, playMode: defaultPlayMode })
    if (syncedDefaults.targetCount !== defaultTargetCount || syncedDefaults.playMode !== defaultPlayMode) {
        setSyncedDefaults({ targetCount: defaultTargetCount, playMode: defaultPlayMode })
        if (state.answeredCount === 0 && (state.targetCount !== defaultTargetCount || state.playMode !== defaultPlayMode)) {
            dispatch({ type: "session-restarted", playMode: defaultPlayMode, targetCount: defaultTargetCount })
        }
    }
    const { answeredCount, correctCount, skippedCount, playMode, targetCount } = state
    const questionIdOffsetRef = useRef(0)
    const handleSessionEvent = useCallback((event: SessionOutcomeEvent) => {
        const offset = questionIdOffsetRef.current
        const questionId = offset > 0 && Number.isSafeInteger(event.questionId) && event.questionId >= 0
            ? event.questionId + offset
            : event.questionId
        dispatch({ ...event, questionId })
    }, [])
    const resolveQuestionKey = useCallback(
        (question: Question) => (questionKey ? questionKey(question) : JSON.stringify(question)),
        [questionKey],
    )
    const answeredKeysRef = useRef<{ sessionId: number; keys: Set<string> }>({
        sessionId: state.sessionId,
        keys: new Set(),
    })
    const latestSessionRef = useRef<{
        state: typeof state
        reviewing: boolean
        review: ReturnType<typeof useMistakeReview<Question>>["review"]
    }>({ state, reviewing: false, review: null })
    const recordAnsweredKey = useCallback((question: Question) => {
        const currentSessionId = latestSessionRef.current.state.sessionId
        if (answeredKeysRef.current.sessionId !== currentSessionId) {
            answeredKeysRef.current = { sessionId: currentSessionId, keys: new Set() }
        }
        answeredKeysRef.current.keys.add(resolveQuestionKey(question))
    }, [resolveQuestionKey])
    const handlePersistMissed = useCallback((question: Question) => {
        recordAnsweredKey(question)
        onPersistMissed?.(question)
    }, [onPersistMissed, recordAnsweredKey])
    const handlePersistMastered = useCallback((question: Question) => {
        recordAnsweredKey(question)
        onPersistMastered?.(question)
    }, [onPersistMastered, recordAnsweredKey])
    const review = useMistakeReview<Question>(state.sessionId, questionKey, {
        onPersistMissed: handlePersistMissed,
        onPersistMastered: onPersistMastered ? handlePersistMastered : undefined,
    })
    const { clearReview, setReview } = review
    const reviewing = !!review.review
    const originalTarget = review.review?.originalTarget
    useEffect(() => {
        latestSessionRef.current = { state, reviewing, review: review.review }
    }, [state, reviewing, review.review])
    const resetSession = useCallback((playMode?: PlayMode, targetCount?: number) => {
        questionIdOffsetRef.current = 0
        clearReview()
        dispatch({ type: "session-restarted", playMode, targetCount: targetCount ?? originalTarget })
    }, [clearReview, originalTarget])
    const updatePacing = useCallback((nextPlayMode?: PlayMode, nextTargetCount?: number) => {
        const { state: currentState, reviewing: isReviewing } = latestSessionRef.current
        if (pacingChangeRestartsSession({ reviewing: isReviewing, playMode: currentState.playMode }, nextPlayMode)) {
            resetSession(nextPlayMode, nextTargetCount)
            return
        }
        const resolvedPlayMode = nextPlayMode ?? currentState.playMode
        const resolvedTargetCount = nextTargetCount ?? currentState.targetCount
        const validTargetCount = Number.isSafeInteger(resolvedTargetCount) && resolvedTargetCount > 0
        const willBeComplete = resolvedPlayMode === "session" && currentState.answeredCount >= resolvedTargetCount
        if (currentState.summaryOpen && validTargetCount && !willBeComplete) {
            questionIdOffsetRef.current = Math.max(0, currentState.lastQuestionId + 1)
        }
        dispatch({ type: "pacing-updated", playMode: nextPlayMode, targetCount: nextTargetCount })
    }, [resetSession])
    const openSummary = useCallback(() => {
        dispatch({ type: "summary-opened" })
    }, [])
    const setPlayMode = useCallback((playMode: PlayMode) => updatePacing(playMode), [updatePacing])
    const setTargetCount = useCallback((targetCount: number) => updatePacing(undefined, targetCount), [updatePacing])
    const accuracy = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0
    const submittedCount = answeredCount - skippedCount
    const answerAccuracy = submittedCount > 0 ? Math.round((correctCount / submittedCount) * 100) : 100
    const remainingQuestions = playMode === "session" ? Math.max(targetCount - answeredCount, 0) : undefined
    const isFinalQuestion = playMode === "session" && remainingQuestions === 1
    const awaitingSummary = state.sessionComplete && !state.summaryOpen
    const translate = (key: TranslationKey) => t ? t(key) : key
    const remainingLabel = playMode === "session"
        ? translate("roundsLeft").replace("{count}", String(remainingQuestions))
        : null
    const startReviewWith = useCallback((
        questions: readonly Question[],
        source: ReviewSessionSource = "deck",
        itemSource?: ReviewItemSource,
    ) => {
        if (!questions.length) return
        questionIdOffsetRef.current = 0
        setReview({ questions: [...questions], originalTarget: originalTarget ?? targetCount, source, itemSource })
        dispatch({ type: "session-restarted", playMode: "session", targetCount: questions.length })
    }, [setReview, originalTarget, targetCount])
    const syncDeckReview = useCallback((
        activeQuestions: readonly Question[],
        options?: { onEmpty?: () => void; onRestart?: () => void },
    ) => {
        const { state: currentState, review: currentReview } = latestSessionRef.current
        if (!currentReview || currentReview.source !== "deck" || currentState.sessionComplete) return
        const activeKeys = new Set(activeQuestions.map(resolveQuestionKey))
        const answeredKeys =
            answeredKeysRef.current.sessionId === currentState.sessionId
                ? answeredKeysRef.current.keys
                : null
        const hasRemovedUnanswered = currentReview.questions.some((question) => {
            const key = resolveQuestionKey(question)
            return !activeKeys.has(key) && !answeredKeys?.has(key)
        })
        if (!hasRemovedUnanswered) return
        const remaining = currentReview.questions.filter((question) =>
            activeKeys.has(resolveQuestionKey(question)),
        )
        if (remaining.length > 0) {
            options?.onRestart?.()
            startReviewWith(remaining, "deck", currentReview.itemSource)
            return
        }
        if (options?.onEmpty) {
            options.onEmpty()
        } else {
            resetSession()
        }
    }, [resolveQuestionKey, startReviewWith, resetSession])
    const startReview = () => {
        const questions = review.beginReview()
        if (!questions) return
        startReviewWith(questions, "mistakes")
    }
    const sessionSummaryProps = {
        missedCount: review.missedQuestions.length,
        onReview: startReview,
        title: translate("sessionCompleteTitle"),
        targetLabel: translate("sessionTargetLabel"),
        accuracyLabel: translate("sessionAccuracyLabel"),
        targetCount, accuracy,
        restartLabel: translate(
            review.review?.source === "deck" || defaultPlayMode === "infinite"
                ? "reviewDeck.exitReview"
                : "sessionRestart",
        ),
        switchLabel: translate("sessionSwitchToInfinite"),
    }
    return {
        ...state,
        reviewQuestions: review.review?.questions,
        onQuestionMissed: playMode === "session" || onPersistMissed ? review.onQuestionMissed : undefined,
        onQuestionCorrect: review.review && onPersistMastered ? review.onQuestionCorrect : undefined,
        reviewing,
        reviewSource: review.review?.source,
        reviewItemSource: review.review?.itemSource,
        settingsTargetCount: review.review?.originalTarget ?? targetCount,
        accuracy, submittedCount, answerAccuracy, remainingQuestions, isFinalQuestion, awaitingSummary,
        remainingLabel, sessionSummaryProps,
        handleSessionEvent, openSummary, resetSession, updatePacing, setTargetCount, setPlayMode, startReviewWith, syncDeckReview,
    }
}
