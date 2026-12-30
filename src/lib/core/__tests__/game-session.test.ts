import { describe, expect, it } from "bun:test"
import { createSession, pacingChangeCompletesSession, sessionReducer, type SessionState } from "../game-session"

function answer(state: SessionState, questionId: number, correct = true) {
    return sessionReducer(state, { type: "answer-submitted", sessionId: state.sessionId, questionId, correct })
}

describe("game session reducer", () => {
    it("starts with ten rounds and empty aggregates", () => {
        expect(createSession()).toMatchObject({
            score: 0, streak: 0, bestStreak: 0,
            answeredCount: 0, correctCount: 0, skippedCount: 0,
            targetCount: 10, playMode: "session", sessionComplete: false,
        })
    })

    it.each([
        { basePoints: 10, scores: [10, 20, 30, 40, 50, 65, 80, 95, 110, 125, 145] },
        { basePoints: 1, scores: [1, 2, 3, 4, 5, 11, 17, 23, 29, 35, 46] },
    ])("awards the first two streak bonuses on answers six and eleven (base $basePoints)", ({ basePoints, scores }) => {
        let state = createSession({ basePoints, playMode: "infinite" })
        for (const [index, expectedScore] of scores.entries()) {
            state = answer(state, index + 1)
            expect(state.score).toBe(expectedScore)
            expect(state.streak).toBe(index + 1)
            expect(state.bestStreak).toBe(index + 1)
        }
        expect(state.sessionComplete).toBe(false)
    })

    it("preserves score and best streak across incorrect answers and skips", () => {
        let state = createSession()
        state = answer(state, 1)
        state = answer(state, 2)
        state = answer(state, 3, false)
        expect(state).toMatchObject({ score: 20, streak: 0, bestStreak: 2, answeredCount: 3, correctCount: 2, skippedCount: 0 })
        state = answer(state, 4)
        state = sessionReducer(state, { type: "question-skipped", sessionId: state.sessionId, questionId: 5 })
        expect(state).toMatchObject({ score: 30, streak: 0, bestStreak: 2, answeredCount: 5, correctCount: 3, skippedCount: 1 })
        state = answer(state, 6)
        expect(state.score).toBe(40)
    })

    it("counts a final skip once and ignores every outcome after completion", () => {
        let state = answer(createSession({ targetCount: 2 }), 1)
        state = sessionReducer(state, { type: "question-skipped", sessionId: state.sessionId, questionId: 2 })
        expect(state).toMatchObject({ answeredCount: 2, correctCount: 1, skippedCount: 1, score: 10, sessionComplete: true })
        expect(answer(state, 3)).toBe(state)
        expect(sessionReducer(state, { type: "question-skipped", sessionId: state.sessionId, questionId: 4 })).toBe(state)
    })

    it("rejects duplicate, out-of-order and invalid question identifiers", () => {
        const state = answer(createSession(), 4)
        for (const questionId of [4, 3, -1, 4.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
            expect(answer(state, questionId, false)).toBe(state)
            expect(sessionReducer(state, { type: "question-skipped", sessionId: state.sessionId, questionId })).toBe(state)
        }
        expect(answer(state, 5).answeredCount).toBe(2)
    })

    it("restarts without losing settings and rejects a previous session's result", () => {
        const previous = answer(createSession({ playMode: "infinite", targetCount: 4, basePoints: 1 }), 10)
        const restarted = sessionReducer(previous, { type: "session-restarted" })
        expect(restarted).toMatchObject({
            score: 0, streak: 0, bestStreak: 0, answeredCount: 0, correctCount: 0, skippedCount: 0,
            playMode: "infinite", targetCount: 4, basePoints: 1, sessionComplete: false,
            sessionId: previous.sessionId + 1,
        })
        expect(sessionReducer(restarted, { type: "answer-submitted", sessionId: previous.sessionId, questionId: 11, correct: true })).toBe(restarted)
        expect(sessionReducer(restarted, { type: "question-skipped", sessionId: previous.sessionId, questionId: 12 })).toBe(restarted)
        expect(answer(restarted, 1).score).toBe(1)
    })

    it("changes mode and target as new sessions, including a combined settings restart", () => {
        let state = answer(createSession({ targetCount: 1 }), 1)
        expect(state.sessionComplete).toBe(true)
        state = sessionReducer(state, { type: "mode-changed", playMode: "infinite" })
        expect(state).toMatchObject({ playMode: "infinite", targetCount: 1, answeredCount: 0, score: 0, sessionId: 1, sessionComplete: false })
        state = answer(answer(state, 1), 2)
        expect(state).toMatchObject({ answeredCount: 2, sessionComplete: false })
        state = sessionReducer(state, { type: "target-changed", targetCount: 3 })
        expect(state).toMatchObject({ playMode: "infinite", targetCount: 3, answeredCount: 0, score: 0, sessionId: 2 })
        state = sessionReducer(answer(state, 1), { type: "session-restarted", playMode: "session", targetCount: 2 })
        expect(state).toMatchObject({ playMode: "session", targetCount: 2, answeredCount: 0, score: 0, sessionId: 3 })
        expect(answer(answer(state, 1), 2).sessionComplete).toBe(true)
    })

    it.each([0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("ignores invalid target %s", (targetCount) => {
        const state = answer(createSession(), 1)
        expect(createSession({ targetCount }).targetCount).toBe(10)
        expect(sessionReducer(state, { type: "target-changed", targetCount })).toBe(state)
        expect(sessionReducer(state, { type: "session-restarted", targetCount, playMode: "infinite" })).toBe(state)
    })

    it("records each outcome in order and clears them on restart", () => {
        let state = createSession({ targetCount: 5 })
        state = sessionReducer(state, { type: "answer-submitted", sessionId: 0, questionId: 0, correct: true })
        state = sessionReducer(state, { type: "answer-submitted", sessionId: 0, questionId: 1, correct: false })
        state = sessionReducer(state, { type: "question-skipped", sessionId: 0, questionId: 2 })
        expect(state.outcomes).toEqual(["correct", "incorrect", "skipped"])
        state = sessionReducer(state, { type: "session-restarted" })
        expect(state.outcomes).toEqual([])
    })

    it("updates pacing in place without resetting stats, outcomes, or sessionId", () => {
        let state = createSession({ targetCount: 10 })
        state = answer(state, 1, true)
        state = answer(state, 2, true)
        state = answer(state, 3, false)
        state = sessionReducer(state, { type: "question-skipped", sessionId: 0, questionId: 4 })
        state = answer(state, 5, true)
        const snapshot = {
            score: state.score,
            streak: state.streak,
            bestStreak: state.bestStreak,
            answeredCount: state.answeredCount,
            correctCount: state.correctCount,
            skippedCount: state.skippedCount,
            outcomes: state.outcomes,
            sessionId: state.sessionId,
            lastQuestionId: state.lastQuestionId,
        }

        // Raising targetCount keeps progress intact and stays incomplete
        state = sessionReducer(state, { type: "pacing-updated", targetCount: 20 })
        expect(state).toMatchObject({ ...snapshot, targetCount: 20, playMode: "session", sessionComplete: false })

        // Lowering targetCount to or below answeredCount marks sessionComplete immediately
        state = sessionReducer(state, { type: "pacing-updated", targetCount: 5 })
        expect(state).toMatchObject({ ...snapshot, targetCount: 5, playMode: "session", sessionComplete: true })

        // Raising targetCount after completion resumes without clearing progress
        state = sessionReducer(state, { type: "pacing-updated", targetCount: 8 })
        expect(state).toMatchObject({ ...snapshot, targetCount: 8, playMode: "session", sessionComplete: false })

        // Completing again then switching to infinite resumes without clearing progress
        state = sessionReducer(state, { type: "pacing-updated", targetCount: 4 })
        expect(state.sessionComplete).toBe(true)
        state = sessionReducer(state, { type: "pacing-updated", playMode: "infinite" })
        expect(state).toMatchObject({ ...snapshot, targetCount: 4, playMode: "infinite", sessionComplete: false })

        // Rejects invalid targetCount without mutating state
        for (const invalid of [0, -2, 1.5, NaN, Infinity]) {
            expect(sessionReducer(state, { type: "pacing-updated", targetCount: invalid })).toBe(state)
        }
    })

    it("keeps summaryOpen false on final answer or skip until summary-opened, and handles pacing updates", () => {
        let state = createSession({ targetCount: 2 })
        expect(state.summaryOpen).toBe(false)

        // summary-opened is ignored before completion
        expect(sessionReducer(state, { type: "summary-opened" })).toBe(state)

        state = answer(state, 1, true)
        expect(state).toMatchObject({ answeredCount: 1, sessionComplete: false, summaryOpen: false })

        // Final skip completes the session and locks outcomes while keeping summaryOpen false for final feedback
        state = sessionReducer(state, { type: "question-skipped", sessionId: state.sessionId, questionId: 2 })
        expect(state).toMatchObject({ answeredCount: 2, skippedCount: 1, sessionComplete: true, summaryOpen: false })
        expect(answer(state, 3, true)).toBe(state)

        // Raising target during final-question feedback reopens the session with progress intact
        state = sessionReducer(state, { type: "pacing-updated", targetCount: 3 })
        expect(state).toMatchObject({ answeredCount: 2, targetCount: 3, sessionComplete: false, summaryOpen: false })

        // Answering the new final question keeps summaryOpen false until summary-opened
        state = answer(state, 3, true)
        expect(state).toMatchObject({ answeredCount: 3, sessionComplete: true, summaryOpen: false })

        // Switching to infinite during final-question feedback keeps the session open
        state = sessionReducer(state, { type: "pacing-updated", playMode: "infinite" })
        expect(state).toMatchObject({ answeredCount: 3, playMode: "infinite", sessionComplete: false, summaryOpen: false })

        // Returning to session mode and finishing allows summary-opened to open summary once
        state = sessionReducer(state, { type: "session-restarted", playMode: "session", targetCount: 1 })
        state = answer(state, 1, true)
        expect(state).toMatchObject({ sessionComplete: true, summaryOpen: false })
        state = sessionReducer(state, { type: "summary-opened" })
        expect(state).toMatchObject({ sessionComplete: true, summaryOpen: true })
        expect(sessionReducer(state, { type: "summary-opened" })).toBe(state)

        // Lowering target to or below answeredCount mid-session opens summary immediately
        state = sessionReducer(state, { type: "session-restarted", playMode: "session", targetCount: 5 })
        state = answer(answer(state, 1, true), 2, false)
        state = sessionReducer(state, { type: "pacing-updated", targetCount: 2 })
        expect(state).toMatchObject({ answeredCount: 2, targetCount: 2, sessionComplete: true, summaryOpen: true })
    })

    it("detects when a pacing update completes an active session early without restarting", () => {
        // Active session mode: lowering target to or below answeredCount completes early
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", 5)).toBe(true)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", 7)).toBe(true)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, undefined, 5)).toBe(true)

        // Keeping or raising target above answeredCount does not complete early
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", 10)).toBe(false)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", 20)).toBe(false)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", 50)).toBe(false)

        // Switching to infinite does not complete early
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "infinite", 5)).toBe(false)

        // Paths that restart (reviewing or infinite -> session) do not flag early completion
        expect(pacingChangeCompletesSession({ reviewing: true, playMode: "session", answeredCount: 7 }, "session", 5)).toBe(false)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "infinite", answeredCount: 7 }, "session", 5)).toBe(false)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "infinite", answeredCount: 7 }, "infinite", 5)).toBe(false)

        // Zero answers or invalid/omitted target counts never complete early
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 0 }, "session", 5)).toBe(false)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", undefined)).toBe(false)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", 0)).toBe(false)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", -1)).toBe(false)
        expect(pacingChangeCompletesSession({ reviewing: false, playMode: "session", answeredCount: 7 }, "session", 2.5)).toBe(false)
    })
})
