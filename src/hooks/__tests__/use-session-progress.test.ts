import { describe, expect, it } from "bun:test"
import { act, renderHook } from "@testing-library/react"
import { useSessionProgress } from "../use-session-progress"

function renderSession(defaultTargetCount = 3, defaultPlayMode: "session" | "infinite" = "session") {
    return renderHook(() => useSessionProgress<string>({ defaultTargetCount, defaultPlayMode, basePoints: 1 }))
}

type Session = ReturnType<typeof renderSession>["result"]

function answer(result: Session, correct: boolean, question = "q") {
    act(() => {
        const { sessionId, lastQuestionId } = result.current
        result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: lastQuestionId + 1, correct })
        if (!correct) result.current.onQuestionMissed?.(question)
    })
}

function finishWithMisses(result: Session) {
    answer(result, true)
    answer(result, false, "missed-1")
    answer(result, false, "missed-2")
    expect(result.current.sessionComplete).toBe(true)
    expect(result.current.sessionSummaryProps.missedCount).toBe(2)
    act(() => result.current.sessionSummaryProps.onReview())
    expect(result.current.reviewing).toBe(true)
    expect(result.current.reviewQuestions).toEqual(["missed-1", "missed-2"])
}

describe("useSessionProgress pacing updates", () => {
    it("preserves progress for session target changes and session to infinite", () => {
        const { result } = renderSession(5)
        answer(result, true)
        answer(result, false, "missed-1")
        const { sessionId } = result.current

        act(() => result.current.updatePacing("session", 10))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 2, correctCount: 1, score: 1, targetCount: 10, sessionComplete: false })
        expect(result.current.sessionSummaryProps.missedCount).toBe(1)

        act(() => result.current.updatePacing("infinite", 10))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 2, correctCount: 1, playMode: "infinite", sessionComplete: false })
    })

    it("ends an active review and starts a fresh session on a target change", () => {
        const { result } = renderSession()
        finishWithMisses(result)
        const reviewSessionId = result.current.sessionId

        act(() => result.current.updatePacing("session", 20))
        expect(result.current.reviewing).toBe(false)
        expect(result.current.reviewQuestions).toBeUndefined()
        expect(result.current.sessionId).toBeGreaterThan(reviewSessionId)
        expect(result.current).toMatchObject({ playMode: "session", targetCount: 20, answeredCount: 0, score: 0, sessionComplete: false, settingsTargetCount: 20 })
    })

    it("ends an active review and starts a fresh session when switching to infinite", () => {
        const { result } = renderSession()
        finishWithMisses(result)
        const reviewSessionId = result.current.sessionId

        act(() => result.current.updatePacing("infinite", 3))
        expect(result.current.reviewing).toBe(false)
        expect(result.current.reviewQuestions).toBeUndefined()
        expect(result.current.sessionId).toBeGreaterThan(reviewSessionId)
        expect(result.current).toMatchObject({ playMode: "infinite", targetCount: 3, answeredCount: 0, sessionComplete: false })
    })

    it("starts a fresh session when switching from infinite to session", () => {
        const { result } = renderSession(3, "infinite")
        answer(result, true)
        answer(result, false)
        answer(result, true)
        answer(result, true)
        const { sessionId } = result.current

        act(() => result.current.updatePacing("session", 3))
        expect(result.current.sessionId).toBeGreaterThan(sessionId)
        expect(result.current).toMatchObject({ playMode: "session", targetCount: 3, answeredCount: 0, score: 0, sessionComplete: false, remainingQuestions: 3 })
    })

    it("accepts fresh question IDs starting at 1 after resuming from an open summary via updatePacing", () => {
        const { result } = renderSession(2)
        const { sessionId } = result.current

        // Complete a 2-question session with 1-based question IDs and open the summary
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 1, correct: true }))
        expect(result.current.isFinalQuestion).toBe(true)
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 2, correct: true }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 2, score: 2, sessionComplete: true, awaitingSummary: true, summaryOpen: false })
        act(() => result.current.openSummary())
        expect(result.current).toMatchObject({ sessionComplete: true, awaitingSummary: false, summaryOpen: true })

        // Extend targetCount to 4: card remounts and emits questionId starting at 1 again
        act(() => result.current.updatePacing("session", 4))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 2, targetCount: 4, sessionComplete: false, summaryOpen: false })

        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 1, correct: true }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 3, score: 3, sessionComplete: false })

        // Duplicate and negative IDs from the remounted card are still rejected
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 1, correct: true }))
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: -1, correct: true }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 3, score: 3, sessionComplete: false })

        // Second resumed question completes the extended session; open summary then switch to infinite
        act(() => result.current.handleSessionEvent({ type: "question-skipped", sessionId, questionId: 2 }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 4, skippedCount: 1, score: 3, sessionComplete: true, awaitingSummary: true, summaryOpen: false })
        act(() => result.current.openSummary())

        // Extending again into infinite mode continues accepting 1-based IDs
        act(() => result.current.updatePacing("infinite", 4))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 4, playMode: "infinite", sessionComplete: false, summaryOpen: false })
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 1, correct: true }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 5, score: 4 })
    })

    it("resumes directly from final-question feedback without resetting question IDs when target is raised or switched to infinite", () => {
        const { result } = renderSession(2)
        const { sessionId } = result.current

        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 1, correct: true }))
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 2, correct: true }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 2, sessionComplete: true, awaitingSummary: true, summaryOpen: false })

        // Raising target while still on final-question feedback keeps the card mounted; next question ID is 3
        act(() => result.current.updatePacing("session", 3))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 2, targetCount: 3, sessionComplete: false, awaitingSummary: false, isFinalQuestion: true })
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 3, correct: true }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 3, score: 3, sessionComplete: true, awaitingSummary: true, summaryOpen: false })

        // Switching to infinite during final-question feedback keeps the session open for question ID 4
        act(() => result.current.updatePacing("infinite", 3))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 3, playMode: "infinite", sessionComplete: false, awaitingSummary: false })
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 4, correct: true }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 4, score: 4 })
    })

    it("keeps updatePacing referentially stable across turns while reading the latest session state", () => {
        const { result } = renderSession(2)
        const initialUpdatePacing = result.current.updatePacing
        const { sessionId } = result.current

        answer(result, true)
        expect(result.current.updatePacing).toBe(initialUpdatePacing)

        answer(result, true)
        expect(result.current.sessionComplete).toBe(true)
        act(() => result.current.openSummary())
        expect(result.current.summaryOpen).toBe(true)
        expect(result.current.updatePacing).toBe(initialUpdatePacing)

        // Calling the original stable reference still reads latest summaryOpen & lastQuestionId
        act(() => initialUpdatePacing("session", 4))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 2, targetCount: 4, sessionComplete: false, summaryOpen: false })

        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId, questionId: 1, correct: true }))
        expect(result.current).toMatchObject({ sessionId, answeredCount: 3, score: 3 })
    })

    it("reports answeredCount and sessionCompletedLabel in sessionSummaryProps after shortening targetCount below answeredCount", () => {
        const { result } = renderSession(10)
        for (let i = 0; i < 5; i++) answer(result, true, `ok-${i}`)
        answer(result, false, "missed-1")
        answer(result, false, "missed-2")

        expect(result.current).toMatchObject({ answeredCount: 7, correctCount: 5, targetCount: 10, sessionComplete: false, summaryOpen: false })

        act(() => result.current.updatePacing("session", 5))
        expect(result.current).toMatchObject({
            answeredCount: 7,
            correctCount: 5,
            targetCount: 5,
            accuracy: 71,
            sessionComplete: true,
            summaryOpen: true,
        })
        expect(result.current.sessionSummaryProps).toMatchObject({
            answeredCount: 7,
            targetCount: 5,
            targetLabel: "sessionCompletedLabel",
            accuracy: 71,
            missedCount: 2,
        })

        // Restarting uses the saved 5-question preference
        act(() => result.current.resetSession("session", 5))
        expect(result.current).toMatchObject({
            answeredCount: 0,
            correctCount: 0,
            targetCount: 5,
            sessionComplete: false,
            summaryOpen: false,
            remainingQuestions: 5,
        })
    })
})

describe("useSessionProgress syncDeckReview", () => {
    it("restarts an active deck review with remaining items when a non-mastered item is removed", () => {
        const { result } = renderHook(() => useSessionProgress<string>({ defaultTargetCount: 10, basePoints: 1, questionKey: q => q }))
        act(() => result.current.startReviewWith(["a", "b", "c"], "deck", "saved"))
        const initialSessionId = result.current.sessionId

        let restarted = false
        act(() => result.current.syncDeckReview(["a", "c"], { onRestart: () => { restarted = true } }))

        expect(restarted).toBe(true)
        expect(result.current.reviewing).toBe(true)
        expect(result.current.reviewSource).toBe("deck")
        expect(result.current.reviewItemSource).toBe("saved")
        expect(result.current.reviewQuestions).toEqual(["a", "c"])
        expect(result.current.targetCount).toBe(2)
        expect(result.current.settingsTargetCount).toBe(10)
        expect(result.current.sessionId).toBeGreaterThan(initialSessionId)
    })

    it("exits review when all active deck items are removed", () => {
        const { result } = renderHook(() => useSessionProgress<string>({ defaultTargetCount: 10, basePoints: 1, questionKey: q => q }))
        act(() => result.current.startReviewWith(["a", "b"], "deck"))

        act(() => result.current.syncDeckReview([]))

        expect(result.current.reviewing).toBe(false)
        expect(result.current.reviewQuestions).toBeUndefined()
        expect(result.current.targetCount).toBe(10)
    })

    it("invokes onEmpty when provided and all active deck items are removed", () => {
        const { result } = renderHook(() => useSessionProgress<string>({ defaultTargetCount: 10, basePoints: 1, questionKey: q => q }))
        act(() => result.current.startReviewWith(["a"], "deck"))

        let emptied = false
        act(() => result.current.syncDeckReview([], { onEmpty: () => { emptied = true; result.current.resetSession("infinite", 10) } }))

        expect(emptied).toBe(true)
        expect(result.current.reviewing).toBe(false)
        expect(result.current.playMode).toBe("infinite")
    })

    it("ignores items mastered via onQuestionCorrect so mastering a missed item does not reset the review", () => {
        const persistedMastered: string[] = []
        const { result } = renderHook(() =>
            useSessionProgress<string>({
                defaultTargetCount: 5,
                basePoints: 1,
                questionKey: q => q,
                onPersistMastered: q => persistedMastered.push(q),
            }),
        )
        act(() => result.current.startReviewWith(["m1", "m2"], "deck", "missed"))
        const reviewSessionId = result.current.sessionId

        act(() => {
            result.current.handleSessionEvent({ type: "answer-submitted", sessionId: reviewSessionId, questionId: 1, correct: true })
            result.current.onQuestionCorrect?.("m1")
        })
        expect(persistedMastered).toEqual(["m1"])

        // Deck no longer contains m1 because it was mastered; syncDeckReview must not reset the active review
        act(() => result.current.syncDeckReview(["m2"]))
        expect(result.current.sessionId).toBe(reviewSessionId)
        expect(result.current.answeredCount).toBe(1)
        expect(result.current.reviewQuestions).toEqual(["m1", "m2"])
    })

    it("records correctly-answered keys even without onPersistMastered so removing an answered card preserves session and progress", () => {
        const { result } = renderHook(() =>
            useSessionProgress<string>({
                defaultTargetCount: 5,
                basePoints: 1,
                questionKey: q => q,
            }),
        )
        act(() => result.current.startReviewWith(["c1", "c2"], "deck", "saved"))
        const reviewSessionId = result.current.sessionId

        expect(result.current.onQuestionCorrect).toBeDefined()
        act(() => {
            result.current.handleSessionEvent({ type: "answer-submitted", sessionId: reviewSessionId, questionId: 1, correct: true })
            result.current.onQuestionCorrect?.("c1")
        })

        // Removing the correctly-answered c1 from storage must not reset the active review even when onPersistMastered is omitted
        let restarted = false
        act(() => result.current.syncDeckReview(["c2"], { onRestart: () => { restarted = true } }))
        expect(restarted).toBe(false)
        expect(result.current.sessionId).toBe(reviewSessionId)
        expect(result.current.answeredCount).toBe(1)
        expect(result.current.correctCount).toBe(1)
        expect(result.current.reviewQuestions).toEqual(["c1", "c2"])
    })

    it("ignores missed items removed from storage while still restarting when an unanswered item is removed", () => {
        const persistedMissed: string[] = []
        const { result } = renderHook(() =>
            useSessionProgress<string>({
                defaultTargetCount: 5,
                basePoints: 1,
                questionKey: q => q,
                onPersistMissed: q => persistedMissed.push(q),
            }),
        )
        act(() => result.current.startReviewWith(["m1", "m2", "m3"], "deck", "saved"))
        const reviewSessionId = result.current.sessionId

        act(() => {
            result.current.handleSessionEvent({ type: "answer-submitted", sessionId: reviewSessionId, questionId: 1, correct: false })
            result.current.onQuestionMissed?.("m1")
        })
        expect(persistedMissed).toEqual(["m1"])

        // Removing the already-missed m1 from storage must not reset the active review
        let restarted = false
        act(() => result.current.syncDeckReview(["m2", "m3"], { onRestart: () => { restarted = true } }))
        expect(restarted).toBe(false)
        expect(result.current.sessionId).toBe(reviewSessionId)
        expect(result.current.answeredCount).toBe(1)
        expect(result.current.reviewQuestions).toEqual(["m1", "m2", "m3"])

        // Removing an unanswered card (m2) still restarts the review with remaining active items
        act(() => result.current.syncDeckReview(["m3"], { onRestart: () => { restarted = true } }))
        expect(restarted).toBe(true)
        expect(result.current.sessionId).toBeGreaterThan(reviewSessionId)
        expect(result.current.answeredCount).toBe(0)
        expect(result.current.reviewQuestions).toEqual(["m3"])
    })

    it("records missed keys even without onPersistMissed and clears answered keys across sessions", () => {
        const { result } = renderHook(() =>
            useSessionProgress<string>({
                defaultTargetCount: 5,
                basePoints: 1,
                questionKey: q => q,
            }),
        )
        act(() => result.current.startReviewWith(["a", "b"], "deck", "saved"))
        const firstSessionId = result.current.sessionId

        act(() => {
            result.current.handleSessionEvent({ type: "answer-submitted", sessionId: firstSessionId, questionId: 1, correct: false })
            result.current.onQuestionMissed?.("a")
        })

        // Removing missed "a" does not restart even when onPersistMissed is omitted
        act(() => result.current.syncDeckReview(["b"]))
        expect(result.current.sessionId).toBe(firstSessionId)
        expect(result.current.answeredCount).toBe(1)
        expect(result.current.reviewQuestions).toEqual(["a", "b"])

        // Starting a new deck review clears prior-session answered keys so removing "a" now restarts
        act(() => result.current.startReviewWith(["a", "b"], "deck", "saved"))
        const secondSessionId = result.current.sessionId
        expect(secondSessionId).toBeGreaterThan(firstSessionId)

        act(() => result.current.syncDeckReview(["b"]))
        expect(result.current.sessionId).toBeGreaterThan(secondSessionId)
        expect(result.current.reviewQuestions).toEqual(["b"])
    })

    it("is a no-op for mistake-only reviews and completed deck reviews", () => {
        const { result } = renderSession(3)
        finishWithMisses(result)
        const mistakesSessionId = result.current.sessionId

        act(() => result.current.syncDeckReview([]))
        expect(result.current.reviewing).toBe(true)
        expect(result.current.sessionId).toBe(mistakesSessionId)

        // Completed deck review stays complete
        act(() => result.current.startReviewWith(["only"], "deck"))
        const deckSessionId = result.current.sessionId
        act(() => result.current.handleSessionEvent({ type: "answer-submitted", sessionId: deckSessionId, questionId: 1, correct: true }))
        expect(result.current.sessionComplete).toBe(true)

        act(() => result.current.syncDeckReview([]))
        expect(result.current.sessionComplete).toBe(true)
        expect(result.current.sessionId).toBe(deckSessionId)
    })

    it("uses reviewDeck.exitReview for deck reviews and infinite-mode returns, while keeping sessionRestart for standard and session mistake reviews", () => {
        const { result: sessionHook } = renderSession(1, "session")
        expect(sessionHook.current.sessionSummaryProps.restartLabel).toBe("sessionRestart")

        // Mistake review started from session mode keeps sessionRestart
        answer(sessionHook, false, "m1")
        act(() => sessionHook.current.sessionSummaryProps.onReview())
        expect(sessionHook.current.reviewSource).toBe("mistakes")
        expect(sessionHook.current.sessionSummaryProps.restartLabel).toBe("sessionRestart")

        // Deck review in session mode uses reviewDeck.exitReview
        act(() => sessionHook.current.startReviewWith(["d1"], "deck", "saved"))
        expect(sessionHook.current.reviewSource).toBe("deck")
        expect(sessionHook.current.sessionSummaryProps.restartLabel).toBe("reviewDeck.exitReview")

        // Deck review and chained mistake review in saved infinite mode use reviewDeck.exitReview
        const { result: infiniteHook } = renderSession(10, "infinite")
        act(() => infiniteHook.current.startReviewWith(["d1"], "deck", "saved"))
        expect(infiniteHook.current.sessionSummaryProps.restartLabel).toBe("reviewDeck.exitReview")
        answer(infiniteHook, false, "d1")
        act(() => infiniteHook.current.sessionSummaryProps.onReview())
        expect(infiniteHook.current.reviewSource).toBe("mistakes")
        expect(infiniteHook.current.sessionSummaryProps.restartLabel).toBe("reviewDeck.exitReview")
    })
})
