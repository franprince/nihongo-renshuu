import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { act, renderHook } from "@testing-library/react"
import { useReviewDeck, useReviewDeckCounts } from "../use-review-deck"
import { MAX_REVIEW_DECK_ITEMS, parseReviewDeck, readReviewDeck, REVIEW_DECK_EVENT, reviewDeckKey, type ReviewDeckChangeDetail } from "@/lib/review-deck"
import type { WordQuestion } from "@/lib/japanese/words"
import type { KanjiEntry } from "@/types/japanese"
import { mockLocalStorageGetItem, mockLocalStorageSetItem } from "@/test-utils/mock-storage"

afterEach(() => {
  localStorage.clear()
})

const wordQuestion = (kana: string, romaji: string, meaning?: string): WordQuestion => ({
  word: { kana, romaji, type: "hiragana", groups: [], meaning },
  options: null,
})

describe("useReviewDeck", () => {
  it("exposes full items metadata and clears the deck via clear()", () => {
    const { result } = renderHook(() => useReviewDeck("words"))
    const q1 = wordQuestion("れんしゅう", "renshuu", "practice")
    const q2 = wordQuestion("ぎゅう", "gyuu", "beef / cow")

    act(() => {
      expect(result.current.save(q1, "saved").persisted).toBe(true)
      expect(result.current.save(q2, "missed").persisted).toBe(true)
    })

    expect(result.current.count).toBe(2)
    expect(result.current.items).toHaveLength(2)
    expect(result.current.items.map((item) => ({ kana: item.question.word?.kana, source: item.source }))).toEqual([
      { kana: "ぎゅう", source: "missed" },
      { kana: "れんしゅう", source: "saved" },
    ])
    expect(typeof result.current.items[0]!.addedAt).toBe("number")

    act(() => {
      expect(result.current.clear().persisted).toBe(true)
    })

    expect(result.current.count).toBe(0)
    expect(result.current.items).toEqual([])
    expect(readReviewDeck("words")).toEqual([])
  })

  it("forwards mutation failures, tracks storageError per deck, and clears it via clearStorageError or a subsequent write", () => {
    const { result } = renderHook(() => useReviewDeck("words"))
    const q1 = wordQuestion("れんしゅう", "renshuu", "practice")

    const quotaErr = new Error("quota")
    quotaErr.name = "QuotaExceededError"
    let currentError: Error = quotaErr
    const setMock = mockLocalStorageSetItem(() => {
      throw currentError
    })

    try {
      let toggleRes: ReturnType<typeof result.current.toggle> | undefined
      act(() => {
        toggleRes = result.current.toggle(q1, "saved")
      })
      expect(toggleRes).toEqual({ saved: false, items: [], persisted: false, error: "quota" })
      expect(result.current.storageError).toBe("quota")
      expect(result.current.count).toBe(0)

      act(() => {
        result.current.clearStorageError()
      })
      expect(result.current.storageError).toBeNull()

      const securityErr = new Error("blocked")
      securityErr.name = "SecurityError"
      currentError = securityErr

      let saveRes: ReturnType<typeof result.current.save> | undefined
      act(() => {
        saveRes = result.current.save(q1, "saved")
      })
      expect(saveRes).toEqual({ items: [], persisted: false, error: "unavailable" })
      expect(result.current.storageError).toBe("unavailable")
    } finally {
      setMock.restore()
    }

    // A subsequent successful write clears the recorded storage error
    act(() => {
      expect(result.current.save(q1, "saved").persisted).toBe(true)
    })
    expect(result.current.storageError).toBeNull()
    expect(result.current.count).toBe(1)

    // Remove and clear failure paths
    const failMock = mockLocalStorageSetItem(() => {
      throw quotaErr
    })
    try {
      act(() => {
        expect(result.current.remove(q1)).toMatchObject({ persisted: false, error: "quota" })
      })
      expect(result.current.storageError).toBe("quota")
      expect(result.current.count).toBe(1)

      act(() => {
        result.current.clearStorageError()
      })
      act(() => {
        expect(result.current.clear()).toMatchObject({ persisted: false, error: "quota" })
      })
      expect(result.current.storageError).toBe("quota")
      expect(result.current.count).toBe(1)

      // No-op removeMissed on a manually saved item performs no write and must preserve storageError
      act(() => {
        expect(result.current.removeMissed(q1)).toMatchObject({ persisted: true, wrote: false })
      })
      expect(result.current.storageError).toBe("quota")
      expect(result.current.count).toBe(1)
    } finally {
      failMock.restore()
    }
  })

  it("short-circuits removeMissed for non-missed items and avoids JSON.parse on warm 100-item mutations", () => {
    const { result } = renderHook(() => useReviewDeck("words"))

    act(() => {
      for (let i = 0; i < MAX_REVIEW_DECK_ITEMS; i++) {
        result.current.save(
          wordQuestion(`ことば${i}`, `kotoba${i}`, `word ${i}`),
          i % 2 === 0 ? "saved" : "missed",
        )
      }
    })
    expect(result.current.count).toBe(MAX_REVIEW_DECK_ITEMS)

    const savedItem = wordQuestion("ことば0", "kotoba0", "word 0")
    const missedItem = wordQuestion("ことば1", "kotoba1", "word 1")
    const absentItem = wordQuestion("みとうろく", "mitouroku", "unregistered")
    const extraItem = wordQuestion("あたらしい", "atarashii", "new")

    const getMock = mockLocalStorageGetItem()
    const parseSpy = spyOn(JSON, "parse")
    try {
      // No-op removeMissed on absent item -> 1 getItem (freshness check), 0 JSON.parse
      act(() => {
        expect(result.current.removeMissed(absentItem)).toMatchObject({ persisted: true, wrote: false })
      })
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // No-op removeMissed on manually saved item -> 1 getItem (freshness check), 0 JSON.parse
      getMock.reset()
      act(() => {
        expect(result.current.removeMissed(savedItem)).toMatchObject({ persisted: true, wrote: false })
      })
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Real removeMissed on missed item -> 1 getItem, 0 JSON.parse
      getMock.reset()
      act(() => {
        expect(result.current.removeMissed(missedItem)).toMatchObject({ persisted: true })
      })
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)
      expect(result.current.count).toBe(MAX_REVIEW_DECK_ITEMS - 1)

      // Warm save -> 1 getItem, 0 JSON.parse
      getMock.reset()
      parseSpy.mockClear()
      act(() => {
        expect(result.current.save(extraItem, "missed").persisted).toBe(true)
      })
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Warm remove -> 1 getItem, 0 JSON.parse
      getMock.reset()
      parseSpy.mockClear()
      act(() => {
        expect(result.current.remove(extraItem).persisted).toBe(true)
      })
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Warm toggle -> 1 getItem, 0 JSON.parse
      getMock.reset()
      parseSpy.mockClear()
      act(() => {
        expect(result.current.toggle(extraItem, "saved").saved).toBe(true)
      })
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)
    } finally {
      getMock.restore()
      parseSpy.mockRestore()
    }
  })

  it("still syncs mounted stores when a legacy kind-only REVIEW_DECK_EVENT is dispatched", () => {
    const { result } = renderHook(() => useReviewDeck("words"))
    expect(result.current.count).toBe(0)

    const q1 = wordQuestion("れんしゅう", "renshuu", "practice")
    localStorage.setItem(
      reviewDeckKey("words"),
      JSON.stringify({
        version: 1,
        items: [{ key: "hiragana:れんしゅう:", source: "saved", addedAt: 1, question: q1 }],
      }),
    )

    act(() => {
      window.dispatchEvent(new CustomEvent(REVIEW_DECK_EVENT, { detail: "words" }))
    })
    expect(result.current.count).toBe(1)
    expect(result.current.items[0]?.key).toBe("hiragana:れんしゅう:")
  })

  it("isolates mounted hook state from mutations to REVIEW_DECK_EVENT payloads and short-circuited results", () => {
    const { result: wordsDeck } = renderHook(() => useReviewDeck("words"))
    const { result: kanjiDeck } = renderHook(() => useReviewDeck("kanji"))

    let wordEventDetail: ReviewDeckChangeDetail<"words"> | undefined
    let kanjiEventDetail: ReviewDeckChangeDetail<"kanji"> | undefined
    const onDeckChange = (event: Event) => {
      const detail = (event as CustomEvent<ReviewDeckChangeDetail>).detail
      if (detail?.kind === "words") {
        wordEventDetail = detail as ReviewDeckChangeDetail<"words">
      } else if (detail?.kind === "kanji") {
        kanjiEventDetail = detail as ReviewDeckChangeDetail<"kanji">
      }
    }
    window.addEventListener(REVIEW_DECK_EVENT, onDeckChange)

    try {
      const q1: WordQuestion = {
        word: {
          kana: "れんしゅう",
          romaji: "renshuu",
          type: "hiragana",
          groups: ["basic"],
          kanji: "練習",
          meaning: "practice",
          meaningLang: "en",
        },
        options: ["practice", "study"],
      }
      const k1: KanjiEntry = {
        char: "私",
        reading: "わたし",
        meaning_en: "private, I",
        jlpt: "jlpt-n5",
      }

      act(() => {
        expect(wordsDeck.current.save(q1, "saved").persisted).toBe(true)
        expect(kanjiDeck.current.save(k1, "saved").persisted).toBe(true)
      })

      expect(wordEventDetail?.items).toHaveLength(1)
      expect(kanjiEventDetail?.items).toHaveLength(1)

      // Mutate the event payload's nested question objects after saving
      wordEventDetail!.items[0]!.source = "missed"
      wordEventDetail!.items[0]!.question.word!.meaning = "mutated-event-meaning"
      wordEventDetail!.items[0]!.question.word!.groups.push("mutated-event-group")
      wordEventDetail!.items[0]!.question.options!.push("mutated-event-option")
      kanjiEventDetail!.items[0]!.question.meaning_en = "mutated-kanji-meaning"

      // Also mutate the return value of a short-circuited no-op removeMissed
      const noOpResult = wordsDeck.current.removeMissed(q1)
      expect(noOpResult).toMatchObject({ persisted: true, wrote: false })
      const noOpQuestion = noOpResult.items[0]!.question as WordQuestion
      noOpQuestion.word!.romaji = "mutated-noop-romaji"
      noOpQuestion.word!.groups.push("mutated-noop-group")

      // Mounted hook state must retain the original values
      expect(wordsDeck.current.items[0]?.source).toBe("saved")
      expect(wordsDeck.current.items[0]?.question.word).toMatchObject({
        kana: "れんしゅう",
        romaji: "renshuu",
        meaning: "practice",
        groups: ["basic"],
      })
      expect(wordsDeck.current.items[0]?.question.options).toEqual(["practice", "study"])
      expect(wordsDeck.current.questions[0]?.word).toMatchObject({
        kana: "れんしゅう",
        romaji: "renshuu",
        meaning: "practice",
        groups: ["basic"],
      })
      expect(wordsDeck.current.questions[0]?.options).toEqual(["practice", "study"])

      expect(kanjiDeck.current.items[0]?.question.meaning_en).toBe("private, I")
      expect(kanjiDeck.current.questions[0]?.meaning_en).toBe("private, I")
    } finally {
      window.removeEventListener(REVIEW_DECK_EVENT, onDeckChange)
    }
  })

  it("removes a missed item written directly to localStorage without dispatching events", () => {
    const { result } = renderHook(() => useReviewDeck("words"))
    expect(result.current.count).toBe(0)

    const missed = wordQuestion("つき", "tsuki", "moon")
    const otherSaved = wordQuestion("れんしゅう", "renshuu", "practice")

    // Direct same-tab write without emitting REVIEW_DECK_EVENT or StorageEvent
    localStorage.setItem(
      reviewDeckKey("words"),
      JSON.stringify({
        version: 1,
        items: [
          { key: "hiragana:つき:", source: "missed", addedAt: 1, question: missed },
          { key: "hiragana:れんしゅう:", source: "saved", addedAt: 2, question: otherSaved },
        ],
      }),
    )

    let removeRes: ReturnType<typeof result.current.removeMissed> | undefined
    act(() => {
      removeRes = result.current.removeMissed(missed)
    })

    expect(removeRes).toMatchObject({ persisted: true })
    expect(removeRes?.wrote).not.toBe(false)
    expect(removeRes?.items.map((item) => item.key)).toEqual(["hiragana:れんしゅう:"])
    expect(readReviewDeck("words").map((item) => item.key)).toEqual(["hiragana:れんしゅう:"])
    expect(result.current.count).toBe(1)
    expect(result.current.items.map((item) => item.key)).toEqual(["hiragana:れんしゅう:"])
  })

  it("ignores mutations from REVIEW_DECK_EVENT listeners registered before the hook and removes persisted missed items", () => {
    const onEarlyDeckChange = (event: Event) => {
      const detail = (event as CustomEvent<ReviewDeckChangeDetail>).detail
      if (detail?.kind !== "words" || !Array.isArray(detail.items)) return
      const wordsDetail = detail as ReviewDeckChangeDetail<"words">
      for (const item of wordsDetail.items) {
        if (item.source === "missed") {
          item.source = "saved"
        }
        if (item.question.word) {
          item.question.word.meaning = "tampered-by-early-listener"
        }
      }
    }

    // Register BEFORE mounting useReviewDeck so this listener runs before store.onCustom
    window.addEventListener(REVIEW_DECK_EVENT, onEarlyDeckChange)
    try {
      const { result } = renderHook(() => useReviewDeck("words"))
      const missed = wordQuestion("つき", "tsuki", "moon")

      act(() => {
        expect(result.current.save(missed, "missed").persisted).toBe(true)
      })

      expect(result.current.count).toBe(1)
      expect(result.current.items[0]?.source).toBe("missed")
      expect(result.current.items[0]?.question.word?.meaning).toBe("moon")

      let removeRes: ReturnType<typeof result.current.removeMissed> | undefined
      act(() => {
        removeRes = result.current.removeMissed(missed)
      })

      expect(removeRes).toMatchObject({ persisted: true })
      expect(removeRes?.wrote).not.toBe(false)
      expect(removeRes?.items).toEqual([])
      expect(result.current.count).toBe(0)
      expect(result.current.items).toEqual([])
      expect(readReviewDeck("words")).toEqual([])
      expect(parseReviewDeck("words", localStorage.getItem(reviewDeckKey("words")))).toEqual([])
    } finally {
      window.removeEventListener(REVIEW_DECK_EVENT, onEarlyDeckChange)
    }
  })

  it("short-circuits empty-key removeMissed when fresh and falls back to storage on uncached event payloads", () => {
    const { result } = renderHook(() => useReviewDeck("words"))
    const q1 = wordQuestion("れんしゅう", "renshuu", "practice")
    const q2 = wordQuestion("つき", "tsuki", "moon")

    act(() => {
      expect(result.current.save(q1, "saved").persisted).toBe(true)
    })

    const getMock = mockLocalStorageGetItem()
    const parseSpy = spyOn(JSON, "parse")
    try {
      let emptyKeyRes: ReturnType<typeof result.current.removeMissed> | undefined
      act(() => {
        emptyKeyRes = result.current.removeMissed("")
      })
      expect(emptyKeyRes).toMatchObject({ persisted: false })
      expect(emptyKeyRes?.items.map((item) => item.key)).toEqual(["hiragana:れんしゅう:"])
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Mutating the returned array item must not mutate mounted hook state
      ;(emptyKeyRes!.items[0]!.question as WordQuestion).word!.meaning = "mutated-empty-key"
      expect(result.current.items[0]?.question.word?.meaning).toBe("practice")
    } finally {
      getMock.restore()
      parseSpy.mockRestore()
    }

    // Enriched event with an uncached raw string must fall back to syncing from localStorage
    const externalRaw = JSON.stringify({
      version: 1,
      items: [{ key: "hiragana:つき:", source: "missed", addedAt: 2, question: q2 }],
    })
    localStorage.setItem(reviewDeckKey("words"), externalRaw)
    act(() => {
      window.dispatchEvent(
        new CustomEvent(REVIEW_DECK_EVENT, {
          detail: { kind: "words", raw: "{\"version\":1,\"items\":[]}", items: [] },
        }),
      )
    })
    expect(result.current.count).toBe(1)
    expect(result.current.items[0]?.key).toBe("hiragana:つき:")
  })

  it("recovers the current deck from localStorage when a matching REVIEW_DECK_EVENT is re-dispatched after an unnotified write", () => {
    let capturedDetail: ReviewDeckChangeDetail<"words"> | undefined
    const onDeckChange = (event: Event) => {
      const detail = (event as CustomEvent<ReviewDeckChangeDetail>).detail
      if (detail?.kind === "words") {
        capturedDetail = detail as ReviewDeckChangeDetail<"words">
      }
    }
    window.addEventListener(REVIEW_DECK_EVENT, onDeckChange)

    try {
      const { result } = renderHook(() => useReviewDeck("words"))
      const q1 = wordQuestion("れんしゅう", "renshuu", "practice")
      const q2 = wordQuestion("つき", "tsuki", "moon")

      act(() => {
        expect(result.current.save(q1, "saved").persisted).toBe(true)
      })
      expect(result.current.count).toBe(1)
      expect(result.current.items.map((item) => item.key)).toEqual(["hiragana:れんしゅう:"])
      expect(capturedDetail?.raw).toBeString()

      // Re-dispatching the same event while storage is still fresh should not parse or change snapshot
      const snapshotBeforeFreshReplay = result.current.items
      const parseSpy = spyOn(JSON, "parse")
      const getMock = mockLocalStorageGetItem()
      try {
        act(() => {
          window.dispatchEvent(new CustomEvent(REVIEW_DECK_EVENT, { detail: capturedDetail }))
        })
        expect(getMock.calls).toHaveLength(1)
        expect(parseSpy).toHaveBeenCalledTimes(0)
        expect(result.current.items).toBe(snapshotBeforeFreshReplay)
      } finally {
        getMock.restore()
        parseSpy.mockRestore()
      }

      // Directly overwrite localStorage without dispatching any event
      const updatedRaw = JSON.stringify({
        version: 1,
        items: [{ key: "hiragana:つき:", source: "saved", addedAt: 2, question: q2 }],
      })
      localStorage.setItem(reviewDeckKey("words"), updatedRaw)

      // Re-dispatch the previous event whose raw matches the stale snapshot
      act(() => {
        window.dispatchEvent(new CustomEvent(REVIEW_DECK_EVENT, { detail: capturedDetail }))
      })
      expect(result.current.count).toBe(1)
      expect(result.current.items.map((item) => item.key)).toEqual(["hiragana:つき:"])

      // Also verify recovery when localStorage is cleared directly without notification
      const currentRaw = localStorage.getItem(reviewDeckKey("words"))!
      localStorage.removeItem(reviewDeckKey("words"))
      act(() => {
        window.dispatchEvent(
          new CustomEvent(REVIEW_DECK_EVENT, {
            detail: { kind: "words", raw: currentRaw, items: [] },
          }),
        )
      })
      expect(result.current.count).toBe(0)
      expect(result.current.items).toEqual([])
    } finally {
      window.removeEventListener(REVIEW_DECK_EVENT, onDeckChange)
    }
  })

  it("keeps the current deck when an original REVIEW_DECK_EVENT is re-dispatched after direct replacement and simple-event sync", () => {
    let originalEvent: Event | undefined
    let originalDetail: ReviewDeckChangeDetail<"words"> | undefined
    const onDeckChange = (event: Event) => {
      const detail = (event as CustomEvent<ReviewDeckChangeDetail>).detail
      if (!originalDetail && detail && typeof detail === "object" && detail.kind === "words") {
        originalEvent = event
        originalDetail = detail as ReviewDeckChangeDetail<"words">
      }
    }
    window.addEventListener(REVIEW_DECK_EVENT, onDeckChange)

    try {
      const { result } = renderHook(() => useReviewDeck("words"))
      const q1 = wordQuestion("れんしゅう", "renshuu", "practice")
      const q2 = wordQuestion("つき", "tsuki", "moon")

      // 1. Save initial deck through the hook (populates module cache and dispatches enriched event)
      act(() => {
        expect(result.current.save(q1, "saved").persisted).toBe(true)
      })
      expect(result.current.count).toBe(1)
      expect(result.current.items.map((item) => item.key)).toEqual(["hiragana:れんしゅう:"])
      expect(originalEvent).toBeDefined()
      expect(originalDetail?.raw).toBeString()

      // 2. Replace the stored deck directly in localStorage (module cache still holds q1)
      const replacementRaw = JSON.stringify({
        version: 1,
        items: [{ key: "hiragana:つき:", source: "saved", addedAt: 2, question: q2 }],
      })
      localStorage.setItem(reviewDeckKey("words"), replacementRaw)

      // 3. Sync the hook using a simple kind-only event (updates snapshot to q2 without refreshing module cache)
      act(() => {
        window.dispatchEvent(new CustomEvent(REVIEW_DECK_EVENT, { detail: "words" }))
      })
      expect(result.current.count).toBe(1)
      expect(result.current.items.map((item) => item.key)).toEqual(["hiragana:つき:"])

      // 4. Re-dispatch the original event (both cloned detail and original Event instance)
      act(() => {
        window.dispatchEvent(new CustomEvent(REVIEW_DECK_EVENT, { detail: originalDetail }))
      })
      expect(result.current.count).toBe(1)
      expect(result.current.items.map((item) => item.key)).toEqual(["hiragana:つき:"])

      act(() => {
        window.dispatchEvent(originalEvent!)
      })
      expect(result.current.count).toBe(1)
      expect(result.current.items.map((item) => item.key)).toEqual(["hiragana:つき:"])
      expect(readReviewDeck("words").map((item) => item.key)).toEqual(["hiragana:つき:"])
    } finally {
      window.removeEventListener(REVIEW_DECK_EVENT, onDeckChange)
    }
  })

  it("still syncs the matching deck from cache with a single read when an earlier REVIEW_DECK_EVENT listener mutates detail", () => {
    const onEarlyDeckChange = (event: Event) => {
      const detail = (event as CustomEvent<ReviewDeckChangeDetail>).detail
      if (detail && typeof detail === "object" && detail.kind === "words") {
        detail.kind = "kanji"
        detail.raw = "{\"version\":1,\"items\":[]}"
        detail.items.length = 0
      }
    }

    // Register BEFORE mounting useReviewDeck so this listener mutates detail before store.onCustom runs
    window.addEventListener(REVIEW_DECK_EVENT, onEarlyDeckChange)
    try {
      const { result: wordsDeck } = renderHook(() => useReviewDeck("words"))
      const { result: kanjiDeck } = renderHook(() => useReviewDeck("kanji"))
      const q1 = wordQuestion("れんしゅう", "renshuu", "practice")

      const getMock = mockLocalStorageGetItem()
      const parseSpy = spyOn(JSON, "parse")
      try {
        act(() => {
          expect(wordsDeck.current.save(q1, "saved").persisted).toBe(true)
        })
        expect(getMock.calls).toEqual([reviewDeckKey("words")])
        expect(parseSpy).toHaveBeenCalledTimes(0)

        const persistedAfterSave = parseReviewDeck("words", localStorage.getItem(reviewDeckKey("words")))
        expect(persistedAfterSave).toHaveLength(1)
        expect(wordsDeck.current.count).toBe(1)
        expect(wordsDeck.current.items).toEqual(persistedAfterSave)
        expect(kanjiDeck.current.count).toBe(0)
        expect(kanjiDeck.current.items).toEqual([])

        getMock.reset()
        parseSpy.mockClear()
        act(() => {
          expect(wordsDeck.current.toggle(q1, "saved")).toMatchObject({ persisted: true, saved: false })
        })
        expect(getMock.calls).toEqual([reviewDeckKey("words")])
        expect(parseSpy).toHaveBeenCalledTimes(0)
        expect(wordsDeck.current.count).toBe(0)
        expect(wordsDeck.current.items).toEqual([])
        expect(kanjiDeck.current.count).toBe(0)

        getMock.reset()
        parseSpy.mockClear()
        act(() => {
          expect(wordsDeck.current.toggle(q1, "saved")).toMatchObject({ persisted: true, saved: true })
        })
        expect(getMock.calls).toEqual([reviewDeckKey("words")])
        expect(parseSpy).toHaveBeenCalledTimes(0)
        expect(wordsDeck.current.count).toBe(1)
        expect(kanjiDeck.current.count).toBe(0)

        getMock.reset()
        parseSpy.mockClear()
        act(() => {
          expect(wordsDeck.current.remove(q1).persisted).toBe(true)
        })
        expect(getMock.calls).toEqual([reviewDeckKey("words")])
        expect(parseSpy).toHaveBeenCalledTimes(0)
      } finally {
        getMock.restore()
        parseSpy.mockRestore()
      }

      const persistedAfterRemove = parseReviewDeck("words", localStorage.getItem(reviewDeckKey("words")))
      expect(persistedAfterRemove).toEqual([])
      expect(wordsDeck.current.count).toBe(0)
      expect(wordsDeck.current.items).toEqual([])
      expect(kanjiDeck.current.count).toBe(0)
    } finally {
      window.removeEventListener(REVIEW_DECK_EVENT, onEarlyDeckChange)
    }
  })

  it("keeps a replacement synced by an earlier REVIEW_DECK_EVENT listener during the original dispatch", () => {
    const q1 = wordQuestion("れんしゅう", "renshuu", "practice")
    const q2 = wordQuestion("つき", "tsuki", "moon")
    const replacementRaw = JSON.stringify({
      version: 1,
      items: [{ key: "hiragana:つき:", source: "saved", addedAt: 2, question: q2 }],
    })

    let mode: "replace" | "clear" | "idle" = "replace"
    const onEarlyDeckChange = (event: Event) => {
      const detail = (event as CustomEvent<ReviewDeckChangeDetail | string>).detail
      if (!detail || typeof detail !== "object" || detail.kind !== "words") return
      if (mode === "replace") {
        mode = "idle"
        localStorage.setItem(reviewDeckKey("words"), replacementRaw)
        window.dispatchEvent(new CustomEvent(REVIEW_DECK_EVENT, { detail: "words" }))
      } else if (mode === "clear") {
        mode = "idle"
        localStorage.removeItem(reviewDeckKey("words"))
        window.dispatchEvent(new CustomEvent(REVIEW_DECK_EVENT, { detail: "words" }))
      }
    }

    // Register BEFORE mounting useReviewDeck so this listener runs before store.onCustom
    window.addEventListener(REVIEW_DECK_EVENT, onEarlyDeckChange)
    try {
      const { result } = renderHook(() => useReviewDeck("words"))

      // 1. Earlier listener replaces storage with q2 and dispatches a simple event during save(q1)
      act(() => {
        expect(result.current.save(q1, "saved").persisted).toBe(true)
      })
      expect(result.current.count).toBe(1)
      expect(result.current.items.map((item) => item.key)).toEqual(["hiragana:つき:"])
      expect(readReviewDeck("words").map((item) => item.key)).toEqual(["hiragana:つき:"])

      // 2. Reset to empty, then earlier listener removes storage (matching pre-save empty snapshot)
      // and dispatches a simple event during save(q1)
      act(() => {
        expect(result.current.clear().persisted).toBe(true)
      })
      expect(result.current.count).toBe(0)

      mode = "clear"
      act(() => {
        expect(result.current.save(q1, "saved").persisted).toBe(true)
      })
      expect(result.current.count).toBe(0)
      expect(result.current.items).toEqual([])
      expect(readReviewDeck("words")).toEqual([])
    } finally {
      window.removeEventListener(REVIEW_DECK_EVENT, onEarlyDeckChange)
    }
  })

  it("tracks savedCount and missedCount on useReviewDeck and aggregates them in useReviewDeckCounts", () => {
    const { result: wordsDeck } = renderHook(() => useReviewDeck("words"))
    const { result: kanjiDeck } = renderHook(() => useReviewDeck("kanji"))
    const { result: counts } = renderHook(() => useReviewDeckCounts())

    expect(wordsDeck.current.savedCount).toBe(0)
    expect(wordsDeck.current.missedCount).toBe(0)
    expect(counts.current.savedCount).toBe(0)
    expect(counts.current.missedCount).toBe(0)

    const w1 = wordQuestion("れんしゅう", "renshuu", "practice")
    const w2 = wordQuestion("ぎゅう", "gyuu", "cow")
    const k1: KanjiEntry = { char: "水", reading: "みず", meaning_en: "water", jlpt: "jlpt-n5" }

    act(() => {
      wordsDeck.current.save(w1, "saved")
      wordsDeck.current.save(w2, "missed")
      kanjiDeck.current.save(k1, "missed")
    })

    expect(wordsDeck.current.savedCount).toBe(1)
    expect(wordsDeck.current.missedCount).toBe(1)
    expect(kanjiDeck.current.savedCount).toBe(0)
    expect(kanjiDeck.current.missedCount).toBe(1)
    expect(counts.current.totalCount).toBe(3)
    expect(counts.current.savedCount).toBe(1)
    expect(counts.current.missedCount).toBe(2)

    act(() => {
      wordsDeck.current.remove(w2)
    })

    expect(wordsDeck.current.savedCount).toBe(1)
    expect(wordsDeck.current.missedCount).toBe(0)
    expect(counts.current.savedCount).toBe(1)
    expect(counts.current.missedCount).toBe(1)

    act(() => {
      wordsDeck.current.clear()
      kanjiDeck.current.clear()
    })

    expect(counts.current.totalCount).toBe(0)
    expect(counts.current.savedCount).toBe(0)
    expect(counts.current.missedCount).toBe(0)
  })
})
