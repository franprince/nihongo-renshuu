export type PlayMode = "infinite" | "session"

export type SessionOutcome = "correct" | "incorrect" | "skipped"

export interface SessionOptions {
    targetCount?: number
    playMode?: PlayMode
    basePoints?: number
}

export interface SessionState {
    score: number
    streak: number
    bestStreak: number
    answeredCount: number
    correctCount: number
    skippedCount: number
    /** Per-question results in answer order, used to draw the marked progress row. */
    outcomes: SessionOutcome[]
    targetCount: number
    playMode: PlayMode
    sessionComplete: boolean
    summaryOpen: boolean
    sessionId: number
    lastQuestionId: number
    basePoints: number
}

type QuestionIdentity = { sessionId: number; questionId: number }
export type SessionOutcomeEvent =
    | (QuestionIdentity & { type: "answer-submitted"; correct: boolean })
    | (QuestionIdentity & { type: "question-skipped" })

export type SessionEvent = SessionOutcomeEvent
    | { type: "summary-opened" }
    | { type: "session-restarted"; playMode?: PlayMode; targetCount?: number }
    | { type: "pacing-updated"; playMode?: PlayMode; targetCount?: number }
    | { type: "mode-changed"; playMode: PlayMode }
    | { type: "target-changed"; targetCount: number }

export interface GameSessionProps {
    sessionId: number
    onSessionEvent: (event: SessionOutcomeEvent) => void
    /** True when the current unanswered question is the final question of a fixed-length session. */
    isFinalQuestion?: boolean
    /** True when the session target is reached and final-question feedback is waiting to open the summary. */
    awaitingSummary?: boolean
    /** Opens the session summary from final-question feedback. */
    onViewSummary?: () => void
}

function validTarget(target: number) {
    return Number.isSafeInteger(target) && target > 0
}

export function createSession({ targetCount = 10, playMode = "session", basePoints = 10 }: SessionOptions = {}): SessionState {
    return {
        score: 0, streak: 0, bestStreak: 0,
        answeredCount: 0, correctCount: 0, skippedCount: 0, outcomes: [],
        targetCount: validTarget(targetCount) ? targetCount : 10,
        playMode, basePoints, sessionComplete: false, summaryOpen: false, sessionId: 0, lastQuestionId: -1,
    }
}

export function pacingChangeRestartsSession({ reviewing, playMode }: { reviewing: boolean; playMode: PlayMode }, nextPlayMode?: PlayMode): boolean {
    return reviewing || (playMode === "infinite" && nextPlayMode === "session")
}

export function pacingChangeCompletesSession(
    { reviewing, playMode, answeredCount }: { reviewing: boolean; playMode: PlayMode; answeredCount: number },
    nextPlayMode?: PlayMode,
    nextTargetCount?: number,
): boolean {
    if (answeredCount <= 0) return false
    if (pacingChangeRestartsSession({ reviewing, playMode }, nextPlayMode)) return false
    const resolvedPlayMode = nextPlayMode ?? playMode
    if (resolvedPlayMode !== "session") return false
    if (nextTargetCount === undefined || !validTarget(nextTargetCount)) return false
    return nextTargetCount <= answeredCount
}

export function sessionReducer(state: SessionState, event: SessionEvent): SessionState {
    switch (event.type) {
        case "summary-opened": {
            if (!state.sessionComplete || state.summaryOpen) return state
            return { ...state, summaryOpen: true }
        }
        case "pacing-updated": {
            const targetCount = event.targetCount ?? state.targetCount
            if (!validTarget(targetCount)) return state
            const playMode = event.playMode ?? state.playMode
            const sessionComplete = playMode === "session" && state.answeredCount >= targetCount
            return {
                ...state,
                playMode,
                targetCount,
                sessionComplete,
                summaryOpen: sessionComplete ? (state.sessionComplete ? state.summaryOpen : true) : false,
            }
        }
        case "session-restarted":
        case "mode-changed":
        case "target-changed": {
            const targetCount = "targetCount" in event ? event.targetCount ?? state.targetCount : state.targetCount
            if (!validTarget(targetCount)) return state
            const playMode = "playMode" in event ? event.playMode ?? state.playMode : state.playMode
            return {
                ...createSession({ targetCount, playMode, basePoints: state.basePoints }),
                sessionId: state.sessionId + 1,
            }
        }
        case "answer-submitted":
        case "question-skipped": {
            if (event.sessionId !== state.sessionId || state.sessionComplete ||
                !Number.isSafeInteger(event.questionId) || event.questionId <= state.lastQuestionId) return state
            const correct = event.type === "answer-submitted" && event.correct
            const streak = correct ? state.streak + 1 : 0
            const answeredCount = state.answeredCount + 1
            return {
                ...state,
                score: state.score + (correct ? state.basePoints + Math.floor(state.streak / 5) * 5 : 0),
                streak,
                bestStreak: Math.max(state.bestStreak, streak),
                answeredCount,
                correctCount: state.correctCount + Number(correct),
                skippedCount: state.skippedCount + Number(event.type === "question-skipped"),
                outcomes: [...state.outcomes, event.type === "question-skipped" ? "skipped" : correct ? "correct" : "incorrect"],
                sessionComplete: state.playMode === "session" && answeredCount >= state.targetCount,
                summaryOpen: false,
                lastQuestionId: event.questionId,
            }
        }
    }
}
