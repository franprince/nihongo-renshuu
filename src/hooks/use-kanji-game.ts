"use client"
import type { PracticeReviewProps } from "./use-mistake-review"

import { useState, useEffect, useCallback, useRef } from "react"
import { getRandomKanji, getRandomOptions, loadKanjiByLevels, type KanjiEntry, type KanjiDifficulty } from "@/lib/japanese/kanji"
import { useBaseGame } from "./use-base-game"
import { useHydrated } from "./use-hydrated"
import type { GameSessionProps, SessionOutcome } from "@/lib/core/game-session"
import { useKeyboardNavigation } from "./use-keyboard-navigation"

export interface InitialKanjiQuestion {
    currentKanji: KanjiEntry
    options: KanjiEntry[]
    /** Small server sample the first client question is redrawn from at hydration, before the N5 pool loads. */
    candidates: KanjiEntry[]
}

export interface UseKanjiGameProps extends GameSessionProps, PracticeReviewProps<KanjiEntry> {
    difficulty: KanjiDifficulty
    disableNext?: boolean
    initialEasyQuestion?: InitialKanjiQuestion
}

export interface UseKanjiGameReturn {
    
    error: boolean
    retry: () => void
    currentKanji: KanjiEntry | null
    options: KanjiEntry[]
    selectedOption: KanjiEntry | null
    isRevealed: boolean
    isCorrect: boolean
    feedback: SessionOutcome | null

    
    handleOptionClick: (option: KanjiEntry) => void
    handleNext: () => void
    handleSkip: () => void
}

const VALID_JLPT_LEVELS = new Set(["n5", "n4", "n3", "n2", "n1"])

function getLevelsForDifficulty(difficulty: KanjiDifficulty): string[] {
    switch (difficulty) {
        case "easy":
            return ["n5"]
        case "medium":
            return ["n5", "n4", "n3"]
        case "hard":
            return ["n5", "n4", "n3", "n2", "n1"]
    }
}

export function parseKanjiJlptLevel(jlpt?: string): string | null {
    if (!jlpt) return null
    const normalized = jlpt.trim().toLowerCase().replace(/^jlpt-/, "")
    return VALID_JLPT_LEVELS.has(normalized) ? normalized : null
}

function getLevelsToLoad(difficulty: KanjiDifficulty, reviewQuestions?: readonly KanjiEntry[]): string[] {
    const levels = getLevelsForDifficulty(difficulty)
    if (!reviewQuestions?.length) return levels
    const reviewLevels = reviewQuestions
        .map(entry => parseKanjiJlptLevel(entry.jlpt))
        .filter((level): level is string => level !== null)
    return [...new Set([...levels, ...reviewLevels])]
}

function getKanjiOptions(
    list: KanjiEntry[],
    correct: KanjiEntry,
    matchJlptLevel: boolean,
    count = 3,
): KanjiEntry[] {
    if (matchJlptLevel) {
        const level = parseKanjiJlptLevel(correct.jlpt)
        if (level) {
            const sameLevel = list.filter(entry => parseKanjiJlptLevel(entry.jlpt) === level)
            const options = getRandomOptions(sameLevel, correct, count)
            if (options.length === count) return options
        }
    }
    return getRandomOptions(list, correct, count)
}

export function useKanjiGame({
    difficulty,
    sessionId,
    onSessionEvent,
    isFinalQuestion = false,
    awaitingSummary = false,
    onViewSummary,
    disableNext = false,
    reviewQuestions,
    onQuestionMissed,
    onQuestionCorrect,
    initialEasyQuestion,
}: UseKanjiGameProps): UseKanjiGameReturn {
    const canUseInitial = Boolean(
        initialEasyQuestion?.options.length &&
        difficulty === "easy" &&
        !reviewQuestions?.length
    )
    const levelsKey = getLevelsToLoad(difficulty, reviewQuestions).join(",")
    const [failed, setFailed] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const [kanjiPool, setKanjiPool] = useState<{ levelsKey: string; entries: KanjiEntry[] } | null>(null)
    const kanjiSet = kanjiPool?.levelsKey === levelsKey ? kanjiPool.entries : null
    const [loaded, setLoaded] = useState<{ sessionId: number; difficulty: KanjiDifficulty; id: number } | null>(() =>
        canUseInitial ? { sessionId, difficulty: "easy", id: 1 } : null,
    )
    const request = useRef(canUseInitial ? 1 : 0)
    const initialLoadKeyRef = useRef<string | null>(canUseInitial ? `${sessionId}:${difficulty}:0` : null)
    const reviewIndex = useRef(0)
    const pendingAdvanceRef = useRef<{ sessionId: number; difficulty: KanjiDifficulty; exclude: KanjiEntry | null } | null>(null)
    const backgroundErrorRef = useRef(false)
    const ready = loaded?.sessionId === sessionId && loaded.difficulty === difficulty
    const [currentKanji, setCurrentKanji] = useState<KanjiEntry | null>(() =>
        canUseInitial ? initialEasyQuestion!.currentKanji : null,
    )
    const [options, setOptions] = useState<KanjiEntry[]>(() =>
        canUseInitial ? initialEasyQuestion!.options : [],
    )
    const [selectedOption, setSelectedOption] = useState<KanjiEntry | null>(null)
    const hydrated = useHydrated()
    const [showingServerQuestion, setShowingServerQuestion] = useState(canUseInitial)
    if (hydrated && showingServerQuestion) {
        setShowingServerQuestion(false)
        const candidates = initialEasyQuestion?.candidates
        if (candidates?.length && ready && loaded?.id === 1 && selectedOption === null && currentKanji === initialEasyQuestion?.currentKanji) {
            const nextKanji = getRandomKanji(candidates, currentKanji)
            setCurrentKanji(nextKanji)
            setOptions(getRandomOptions(candidates, nextKanji, 3))
        }
    }

    const retry = useCallback(() => {
        pendingAdvanceRef.current = null
        backgroundErrorRef.current = false
        setFailed(false)
        setLoaded(null)
        setAttempt(value => value + 1)
    }, [])

    
    const {
        feedback,
        isCurrentQuestion,
        submitAnswer,
        skipQuestion
    } = useBaseGame({ sessionId, questionId: loaded?.id ?? 0, onSessionEvent, disabled: disableNext || !ready })

    const isRevealed = ready && feedback !== null
    const isCorrect = feedback === "correct"

    useEffect(() => {
        if (disableNext) return
        const loadKey = `${sessionId}:${difficulty}:${attempt}`
        const isBackgroundPrefetch = initialLoadKeyRef.current === loadKey && !reviewQuestions?.length
        if (!isBackgroundPrefetch) {
            initialLoadKeyRef.current = null
            pendingAdvanceRef.current = null
            backgroundErrorRef.current = false
        }

        const id = isBackgroundPrefetch ? request.current : ++request.current
        const levelsToLoad = getLevelsToLoad(difficulty, reviewQuestions)
        const effectLevelsKey = levelsToLoad.join(",")
        const isReview = Boolean(reviewQuestions?.length)
        let active = true

        loadKanjiByLevels(levelsToLoad)
            .then(list => list.filter(k => k.reading))
            .then(list => {
                if (!active) return
                if (!list.length) throw new Error("No kanji found")

                if (isBackgroundPrefetch) {
                    backgroundErrorRef.current = false
                    setKanjiPool({ levelsKey: effectLevelsKey, entries: list })
                    const pending = pendingAdvanceRef.current
                    if (pending && pending.sessionId === sessionId && pending.difficulty === difficulty) {
                        pendingAdvanceRef.current = null
                        const nextKanji = getRandomKanji(list, pending.exclude ?? undefined)
                        setFailed(false)
                        setCurrentKanji(nextKanji)
                        setOptions(getRandomOptions(list, nextKanji, 3))
                        setSelectedOption(null)
                        setLoaded({ sessionId, difficulty, id: ++request.current })
                    }
                    return
                }

                reviewIndex.current = 0
                const nextKanji = reviewQuestions?.[0] ?? getRandomKanji(list)
                setFailed(false)
                setKanjiPool({ levelsKey: effectLevelsKey, entries: list })
                setCurrentKanji(nextKanji)
                setOptions(getKanjiOptions(list, nextKanji, isReview, 3))
                setSelectedOption(null)
                setLoaded({ sessionId, difficulty, id })
            })
            .catch((err) => {
                if (!active) return
                console.error("Failed to load kanji:", err)
                if (isBackgroundPrefetch) {
                    backgroundErrorRef.current = true
                    const pending = pendingAdvanceRef.current
                    if (pending && pending.sessionId === sessionId && pending.difficulty === difficulty) {
                        pendingAdvanceRef.current = null
                        setFailed(true)
                        setKanjiPool(null)
                    }
                    return
                }
                setFailed(true)
                setKanjiPool(null)
            })
        return () => { active = false }
    }, [difficulty, sessionId, disableNext, reviewQuestions, attempt])

    const loadNewKanji = useCallback(
        (exclude?: KanjiEntry | null) => {
            if (!isCurrentQuestion()) return
            if (!kanjiSet?.length) {
                if (backgroundErrorRef.current) {
                    setFailed(true)
                    return
                }
                pendingAdvanceRef.current = { sessionId, difficulty, exclude: exclude ?? null }
                return
            }
            reviewIndex.current += 1
            const isReview = Boolean(reviewQuestions?.length)
            const newKanji = isReview ? reviewQuestions![reviewIndex.current % reviewQuestions!.length]! : getRandomKanji(kanjiSet, exclude ?? undefined)
            setCurrentKanji(newKanji)
            setOptions(getKanjiOptions(kanjiSet, newKanji, isReview, 3))
            setSelectedOption(null)
            setLoaded({ sessionId, difficulty, id: ++request.current })
        },
        [kanjiSet, isCurrentQuestion, sessionId, difficulty, reviewQuestions],
    )

    const handleSubmit = useCallback(
        (option?: KanjiEntry) => {
            const choice = option ?? selectedOption
            if (!choice || !currentKanji || disableNext) return

            const correct = choice.char === currentKanji.char
            if (submitAnswer(correct)) {
                setSelectedOption(choice)
                if (correct) onQuestionCorrect?.(currentKanji)
                else onQuestionMissed?.(currentKanji)
            }
        },
        [selectedOption, currentKanji, disableNext, submitAnswer, onQuestionMissed, onQuestionCorrect],
    )

    const handleOptionClick = useCallback((option: KanjiEntry) => {
        if (isRevealed || disableNext || !currentKanji) return
        handleSubmit(option)
    }, [isRevealed, disableNext, currentKanji, handleSubmit])

    const handleNext = useCallback(() => {
        if (disableNext) return
        if (awaitingSummary) {
            onViewSummary?.()
            return
        }
        loadNewKanji(currentKanji)
    }, [loadNewKanji, currentKanji, disableNext, awaitingSummary, onViewSummary])

    const handleSkip = useCallback(() => {
        if (disableNext || !currentKanji || !skipQuestion()) return
        onQuestionMissed?.(currentKanji)
        if (!isFinalQuestion) loadNewKanji(currentKanji)
    }, [disableNext, currentKanji, skipQuestion, isFinalQuestion, onQuestionMissed, loadNewKanji])

    const handleDigit = useCallback((digit: string) => {
        if (isRevealed || disableNext) return
        const index = Number(digit) - 1
        if (index < 0 || index >= options.length) return
        const option = options[index]
        if (option) handleOptionClick(option)
    }, [isRevealed, disableNext, options, handleOptionClick])

    useKeyboardNavigation(
        {
            onEnter: isRevealed && !disableNext ? handleNext : undefined,
            onDigit: !isRevealed && !disableNext && options.length > 0 ? handleDigit : undefined,
        },
        !disableNext
    )

    return {
        
        error: failed, retry,
        currentKanji: ready ? currentKanji : null,
        options,
        selectedOption: ready ? selectedOption : null,
        isRevealed,
        isCorrect,
        feedback: ready ? feedback : null,

        
        handleOptionClick,
        handleNext,
        handleSkip,
    }
}
