import { afterEach, describe, expect, it, spyOn } from "bun:test"
import {
  clearReviewDeck,
  extractFirstKanji,
  getReviewingBannerKey,
  getReviewingDeckBadgeKey,
  hasReviewItem,
  MAX_REVIEW_DECK_ITEMS,
  parseReviewDeck,
  readCachedReviewDeck,
  readReviewDeck,
  removeReviewItem,
  REVIEW_DECK_EVENT,
  reviewDeckKey,
  saveReviewItem,
  toggleReviewItem,
} from "../review-deck"
import { createKanjiReviewEntry, createWordReviewQuestion } from "../review-deck-analyzer"
import { mockLocalStorageGetItem, mockLocalStorageSetItem } from "@/test-utils/mock-storage"
import type { WordQuestion } from "@/lib/japanese/words"
import type { KanjiEntry } from "@/types/japanese"

afterEach(() => {
  localStorage.clear()
})

const wordQuestion = (kana: string, romaji: string, kanji?: string): WordQuestion => ({
  word: { kana, romaji, type: "hiragana", groups: [], kanji },
  options: null,
})

const kanjiEntry = (char: string, reading = "ひ", meaning_en = "sun"): KanjiEntry => ({
  char,
  reading,
  meaning_en,
  jlpt: "jlpt-n5",
})

describe("review-deck storage", () => {
  it("persists, deduplicates, toggles, and removes word and kanji items", () => {
    const q1 = wordQuestion("としょかん", "toshokan", "図書館")
    saveReviewItem("words", q1, "saved", 100)
    saveReviewItem("words", q1, "missed", 200)

    const words = readReviewDeck("words")
    expect(words).toHaveLength(1)
    expect(words[0]!.source).toBe("saved")
    expect(hasReviewItem("words", q1)).toBe(true)

    const toggledOff = toggleReviewItem("words", q1, "saved")
    expect(toggledOff.saved).toBe(false)
    expect(readReviewDeck("words")).toHaveLength(0)

    const k1 = kanjiEntry("私", "わたし", "private, I")
    saveReviewItem("kanji", k1, "saved", 300)
    expect(hasReviewItem("kanji", k1)).toBe(true)
    removeReviewItem("kanji", k1)
    expect(readReviewDeck("kanji")).toHaveLength(0)
  })

  it("removes only missed items when asked to clear mastered misses", () => {
    const saved = wordQuestion("としょかん", "toshokan", "図書館")
    const missed = wordQuestion("つき", "tsuki", "月")
    saveReviewItem("words", saved, "saved", 100)
    saveReviewItem("words", missed, "missed", 200)

    removeReviewItem("words", saved, "missed")
    removeReviewItem("words", missed, "missed")

    expect(readReviewDeck("words").map((item) => item.question)).toEqual([saved])
  })

  it("caps stored review deck items at MAX_REVIEW_DECK_ITEMS (100)", () => {
    for (let i = 0; i < MAX_REVIEW_DECK_ITEMS + 15; i++) {
      saveReviewItem("kanji", kanjiEntry(`漢${i}`, `かん${i}`), "missed", i)
    }
    const items = readReviewDeck("kanji")
    expect(items).toHaveLength(MAX_REVIEW_DECK_ITEMS)
    // Most recent items stay at the front
    expect(items[0]!.key).toBe(`漢${MAX_REVIEW_DECK_ITEMS + 14}`)
  })

  it("evicts missed items before manually saved ones when the deck is full", () => {
    for (let i = 0; i < 10; i++) {
      saveReviewItem("kanji", kanjiEntry(`保${i}`), "saved", i)
    }
    for (let i = 0; i < MAX_REVIEW_DECK_ITEMS + 20; i++) {
      saveReviewItem("kanji", kanjiEntry(`誤${i}`), "missed", 100 + i)
    }
    const items = readReviewDeck("kanji")
    expect(items).toHaveLength(MAX_REVIEW_DECK_ITEMS)
    expect(items.filter((item) => item.source === "saved").map((item) => item.key).sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `保${i}`).sort(),
    )
    expect(items[0]!.key).toBe(`誤${MAX_REVIEW_DECK_ITEMS + 19}`)
    expect(items.some((item) => item.key === "誤0")).toBe(false)
  })

  it("keeps a saved item saved when it is later missed", () => {
    const entry = kanjiEntry("私")
    saveReviewItem("kanji", entry, "saved", 1)
    saveReviewItem("kanji", entry, "missed", 2)
    expect(readReviewDeck("kanji")[0]).toMatchObject({ key: "私", source: "saved", addedAt: 2 })
  })

  it("validates versioned payloads and falls back gracefully on malformed or unavailable storage", () => {
    expect(parseReviewDeck("words", "not-json")).toEqual([])
    expect(parseReviewDeck("words", JSON.stringify({ version: 2, items: [] }))).toEqual([])
    expect(parseReviewDeck("words", JSON.stringify({
      version: 1,
      items: [
        { key: "bad", source: "saved", addedAt: 1, question: { word: { kana: "" } } },
        {
          key: "hiragana:わたし:私",
          source: "saved",
          addedAt: 2,
          question: wordQuestion("わたし", "watashi", "私"),
        },
      ],
    }))).toHaveLength(1)

    const getSpy = spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked")
    })
    try {
      expect(readReviewDeck("words")).toEqual([])
    } finally {
      getSpy.mockRestore()
    }
  })

  it("clears a deck cleanly", () => {
    saveReviewItem("kanji", kanjiEntry("日"), "saved")
    expect(localStorage.getItem(reviewDeckKey("kanji"))).not.toBeNull()
    const cleared = clearReviewDeck("kanji")
    expect(cleared).toEqual({ items: [], persisted: true })
    expect(readReviewDeck("kanji")).toEqual([])
  })

  it("reports QuotaExceededError and SecurityError failures without mutating stored decks", () => {
    const q1 = wordQuestion("としょかん", "toshokan", "図書館")
    const q2 = wordQuestion("つき", "tsuki", "月")

    const makeError = (name: string) => {
      const err = new Error(name)
      err.name = name
      return err
    }

    for (const [errorName, expectedReason] of [
      ["QuotaExceededError", "quota"],
      ["SecurityError", "unavailable"],
    ] as const) {
      localStorage.clear()
      let events = 0
      const onDeckChange = () => { events++ }
      window.addEventListener("nihongo-review-deck-updated", onDeckChange)

      const setMock = mockLocalStorageSetItem(() => {
        throw makeError(errorName)
      })
      try {
        // Save failure on empty deck
        const saveRes = saveReviewItem("words", q1, "saved", 100)
        expect(saveRes).toEqual({ items: [], persisted: false, error: expectedReason })
        expect(readReviewDeck("words")).toEqual([])

        // Toggle-on failure on empty deck
        const toggleOnRes = toggleReviewItem("words", q1, "saved", 100)
        expect(toggleOnRes).toEqual({ saved: false, items: [], persisted: false, error: expectedReason })
        expect(readReviewDeck("words")).toEqual([])
        expect(events).toBe(0)
      } finally {
        setMock.restore()
      }

      // Seed one item while storage works
      const seeded = saveReviewItem("words", q1, "saved", 100)
      expect(seeded.persisted).toBe(true)
      expect(readReviewDeck("words")).toHaveLength(1)
      events = 0

      const failMock = mockLocalStorageSetItem(() => {
        throw makeError(errorName)
      })
      try {
        // Save another item fails -> returns unchanged 1-item deck
        const saveSecond = saveReviewItem("words", q2, "saved", 200)
        expect(saveSecond.persisted).toBe(false)
        expect(saveSecond.error).toBe(expectedReason)
        expect(saveSecond.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

        // Remove existing item fails -> returns unchanged 1-item deck
        const removeRes = removeReviewItem("words", q1)
        expect(removeRes.persisted).toBe(false)
        expect(removeRes.error).toBe(expectedReason)
        expect(removeRes.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

        // Toggle-off existing item fails -> stays saved: true and unchanged
        const toggleOffRes = toggleReviewItem("words", q1, "saved", 200)
        expect(toggleOffRes.persisted).toBe(false)
        expect(toggleOffRes.saved).toBe(true)
        expect(toggleOffRes.error).toBe(expectedReason)
        expect(toggleOffRes.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

        // Clear fails -> returns unchanged 1-item deck
        const clearRes = clearReviewDeck("words")
        expect(clearRes.persisted).toBe(false)
        expect(clearRes.error).toBe(expectedReason)
        expect(clearRes.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

        expect(readReviewDeck("words")).toHaveLength(1)
        expect(events).toBe(0)
      } finally {
        failMock.restore()
        window.removeEventListener("nihongo-review-deck-updated", onDeckChange)
      }
    }
  })

  it("caches parsed 100-item decks by raw storage string so warm reads and mutations execute 0 JSON.parse calls", () => {
    for (let i = 0; i < MAX_REVIEW_DECK_ITEMS; i++) {
      saveReviewItem("words", wordQuestion(`ことば${i}`, `kotoba${i}`, `詞${i}`), i % 2 === 0 ? "saved" : "missed", i)
    }

    const getMock = mockLocalStorageGetItem()
    const parseSpy = spyOn(JSON, "parse")
    try {
      // Warm read hits the cache populated by the last write
      const warmItems = readReviewDeck("words")
      expect(warmItems).toHaveLength(MAX_REVIEW_DECK_ITEMS)
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Caller mutations to the returned array must not corrupt the module cache
      warmItems.pop()
      expect(readReviewDeck("words")).toHaveLength(MAX_REVIEW_DECK_ITEMS)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Warm save triggers 1 getItem and 0 JSON.parse
      getMock.reset()
      parseSpy.mockClear()
      const extra = wordQuestion("あたらしい", "atarashii", "新しい")
      expect(saveReviewItem("words", extra, "missed", 1000).persisted).toBe(true)
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Warm remove triggers 1 getItem and 0 JSON.parse
      getMock.reset()
      parseSpy.mockClear()
      expect(removeReviewItem("words", extra).persisted).toBe(true)
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Warm toggle (add + remove) triggers 1 getItem and 0 JSON.parse per toggle
      getMock.reset()
      parseSpy.mockClear()
      expect(toggleReviewItem("words", extra, "saved", 1001).saved).toBe(true)
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)

      getMock.reset()
      parseSpy.mockClear()
      expect(toggleReviewItem("words", extra, "saved", 1002).saved).toBe(false)
      expect(getMock.calls).toHaveLength(1)
      expect(parseSpy).toHaveBeenCalledTimes(0)
    } finally {
      getMock.restore()
      parseSpy.mockRestore()
    }
  })

  it("invalidates the parse cache immediately on out-of-band localStorage writes, clears, or read errors", () => {
    const q1 = wordQuestion("としょかん", "toshokan", "図書館")
    const q2 = wordQuestion("つき", "tsuki", "月")
    saveReviewItem("words", q1, "saved", 100)

    // Direct localStorage overwrite in the same tab is detected on the next read
    const externalPayload = JSON.stringify({
      version: 1,
      items: [{ key: "hiragana:つき:月", source: "missed", addedAt: 200, question: q2 }],
    })
    localStorage.setItem(reviewDeckKey("words"), externalPayload)

    const parseSpy = spyOn(JSON, "parse")
    try {
      const refreshed = readReviewDeck("words")
      expect(refreshed.map((item) => item.key)).toEqual(["hiragana:つき:月"])
      expect(parseSpy).toHaveBeenCalledTimes(1)

      // Second read with unchanged raw hits the cache
      parseSpy.mockClear()
      expect(readReviewDeck("words").map((item) => item.key)).toEqual(["hiragana:つき:月"])
      expect(parseSpy).toHaveBeenCalledTimes(0)

      // Direct localStorage.clear() invalidates the cache immediately
      localStorage.clear()
      expect(readReviewDeck("words")).toEqual([])
      expect(parseSpy).toHaveBeenCalledTimes(0)
    } finally {
      parseSpy.mockRestore()
    }

    // Storage read error invalidates cache so recovery reparses cleanly
    saveReviewItem("words", q1, "saved", 300)
    const getMock = mockLocalStorageGetItem(() => {
      throw new Error("blocked")
    })
    try {
      expect(readReviewDeck("words")).toEqual([])
    } finally {
      getMock.restore()
    }

    const recoveryParseSpy = spyOn(JSON, "parse")
    try {
      expect(readReviewDeck("words").map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])
      expect(recoveryParseSpy).toHaveBeenCalledTimes(1)
    } finally {
      recoveryParseSpy.mockRestore()
    }
  })

  it("isolates cached objects from caller mutations on reads, events, and saved inputs", () => {
    const q1: WordQuestion = {
      word: {
        kana: "としょかん",
        romaji: "toshokan",
        type: "hiragana",
        groups: ["basic"],
        kanji: "図書館",
        meaning: "library",
        meaningLang: "en",
      },
      options: ["library", "school"],
    }
    const q2 = wordQuestion("つき", "tsuki", "月")

    let eventItems: ReturnType<typeof readReviewDeck<"words">> | undefined
    const onDeckChange = (event: Event) => {
      const detail = (event as CustomEvent<{ items?: ReturnType<typeof readReviewDeck<"words">> }>).detail
      if (detail?.items) {
        eventItems = detail.items
      }
    }
    window.addEventListener("nihongo-review-deck-updated", onDeckChange)
    try {
      const saved = saveReviewItem("words", q1, "saved", 100)
      expect(saved.persisted).toBe(true)

      // Mutate caller input and mutation result after saving
      q1.word!.meaning = "mutated-input"
      q1.word!.groups.push("mutated-group")
      q1.options!.push("mutated-option")
      saved.items[0]!.question.word!.romaji = "mutated-result"

      // Mutate nested question fields on the event payload
      expect(eventItems).toBeDefined()
      eventItems![0]!.question.word!.meaning = "mutated-event"
      eventItems![0]!.question.word!.groups.push("event-group")

      // Mutate nested question fields on a read result
      const readFirst = readReviewDeck("words")
      readFirst[0]!.question.word!.meaning = "mutated-read"
      readFirst[0]!.question.word!.groups.push("read-group")
      readFirst[0]!.question.options!.push("read-option")

      // Subsequent read must still return the original nested values
      const readSecond = readReviewDeck("words")
      expect(readSecond[0]!.question.word).toMatchObject({
        kana: "としょかん",
        romaji: "toshokan",
        meaning: "library",
        groups: ["basic"],
      })
      expect(readSecond[0]!.question.options).toEqual(["library", "school"])

      // A subsequent write must persist the original nested values, not caller mutations
      expect(saveReviewItem("words", q2, "missed", 200).persisted).toBe(true)
      const persistedWords = parseReviewDeck("words", localStorage.getItem(reviewDeckKey("words")))
      const persistedQ1 = persistedWords.find((item) => item.key === "hiragana:としょかん:図書館")
      expect(persistedQ1?.question.word).toMatchObject({
        kana: "としょかん",
        romaji: "toshokan",
        meaning: "library",
        groups: ["basic"],
      })
      expect(persistedQ1?.question.options).toEqual(["library", "school"])

      // Kanji entries are also isolated from read mutations
      const k1 = kanjiEntry("私", "わたし", "private, I")
      saveReviewItem("kanji", k1, "saved", 300)
      const readKanji = readReviewDeck("kanji")
      readKanji[0]!.question.meaning_en = "mutated-kanji"

      expect(readReviewDeck("kanji")[0]!.question.meaning_en).toBe("private, I")
      saveReviewItem("kanji", kanjiEntry("日", "ひ", "sun"), "missed", 400)
      const persistedKanji = parseReviewDeck("kanji", localStorage.getItem(reviewDeckKey("kanji")))
      expect(persistedKanji.find((item) => item.key === "私")?.question.meaning_en).toBe("private, I")
    } finally {
      window.removeEventListener("nihongo-review-deck-updated", onDeckChange)
    }
  })

  it("returns a persistence failure without mutating storage or cache when JSON.stringify throws", () => {
    const q1 = wordQuestion("としょかん", "toshokan", "図書館")
    const q2 = wordQuestion("つき", "tsuki", "月")

    const seeded = saveReviewItem("words", q1, "saved", 100)
    expect(seeded.persisted).toBe(true)
    const initialRaw = localStorage.getItem(reviewDeckKey("words"))
    expect(initialRaw).not.toBeNull()

    let events = 0
    const onDeckChange = () => {
      events++
    }
    window.addEventListener(REVIEW_DECK_EVENT, onDeckChange)

    let setItemCalls = 0
    const setMock = mockLocalStorageSetItem(() => {
      setItemCalls++
    })
    const stringifySpy = spyOn(JSON, "stringify").mockImplementation(() => {
      throw new TypeError("Converting circular structure to JSON")
    })
    try {
      const saveRes = saveReviewItem("words", q2, "saved", 200)
      expect(saveRes.persisted).toBe(false)
      expect(saveRes.error).toBe("unavailable")
      expect(saveRes.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

      const toggleAddRes = toggleReviewItem("words", q2, "saved", 200)
      expect(toggleAddRes.persisted).toBe(false)
      expect(toggleAddRes.saved).toBe(false)
      expect(toggleAddRes.error).toBe("unavailable")
      expect(toggleAddRes.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

      const toggleRemoveRes = toggleReviewItem("words", q1, "saved", 200)
      expect(toggleRemoveRes.persisted).toBe(false)
      expect(toggleRemoveRes.saved).toBe(true)
      expect(toggleRemoveRes.error).toBe("unavailable")
      expect(toggleRemoveRes.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

      const removeRes = removeReviewItem("words", q1)
      expect(removeRes.persisted).toBe(false)
      expect(removeRes.error).toBe("unavailable")
      expect(removeRes.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

      const clearRes = clearReviewDeck("words")
      expect(clearRes.persisted).toBe(false)
      expect(clearRes.error).toBe("unavailable")
      expect(clearRes.items.map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])

      expect(setItemCalls).toBe(0)
      expect(events).toBe(0)
    } finally {
      stringifySpy.mockRestore()
      setMock.restore()
      window.removeEventListener(REVIEW_DECK_EVENT, onDeckChange)
    }

    // Persisted storage and warm module cache must remain completely intact
    expect(localStorage.getItem(reviewDeckKey("words"))).toBe(initialRaw)
    expect(readCachedReviewDeck("words", initialRaw)?.map((item) => item.key)).toEqual([
      "hiragana:としょかん:図書館",
    ])

    const parseSpy = spyOn(JSON, "parse")
    try {
      expect(readReviewDeck("words").map((item) => item.key)).toEqual(["hiragana:としょかん:図書館"])
      expect(parseSpy).toHaveBeenCalledTimes(0)
    } finally {
      parseSpy.mockRestore()
    }
  })

  it("aborts mutations and preserves the stored deck when storage reads fail while writes still work", () => {
    const q1 = wordQuestion("としょかん", "toshokan", "図書館")
    const q2 = wordQuestion("つき", "tsuki", "月")
    const q3 = wordQuestion("みず", "mizu", "水")

    expect(saveReviewItem("words", q1, "saved", 100).persisted).toBe(true)
    expect(saveReviewItem("words", q2, "missed", 200).persisted).toBe(true)
    const initialRaw = localStorage.getItem(reviewDeckKey("words"))
    expect(initialRaw).not.toBeNull()

    let events = 0
    const onDeckChange = () => {
      events++
    }
    window.addEventListener(REVIEW_DECK_EVENT, onDeckChange)

    const setSpy = spyOn(Storage.prototype, "setItem")
    const getMock = mockLocalStorageGetItem(() => {
      const err = new Error("read blocked")
      err.name = "SecurityError"
      throw err
    })
    try {
      const toggleExisting = toggleReviewItem("words", q1, "saved", 300)
      expect(toggleExisting).toEqual({
        saved: false,
        items: [],
        persisted: false,
        error: "unavailable",
      })

      const toggleNew = toggleReviewItem("words", q3, "saved", 301)
      expect(toggleNew).toEqual({
        saved: false,
        items: [],
        persisted: false,
        error: "unavailable",
      })

      const saveNew = saveReviewItem("words", q3, "saved", 302)
      expect(saveNew).toEqual({
        items: [],
        persisted: false,
        error: "unavailable",
      })

      const removeExisting = removeReviewItem("words", q1)
      expect(removeExisting).toEqual({
        items: [],
        persisted: false,
        error: "unavailable",
      })

      expect(setSpy).toHaveBeenCalledTimes(0)
      expect(events).toBe(0)
    } finally {
      getMock.restore()
      setSpy.mockRestore()
      window.removeEventListener(REVIEW_DECK_EVENT, onDeckChange)
    }

    expect(localStorage.getItem(reviewDeckKey("words"))).toBe(initialRaw)
    expect(readReviewDeck("words").map((item) => item.key)).toEqual([
      "hiragana:つき:月",
      "hiragana:としょかん:図書館",
    ])
  })
})

describe("analyzer review item builders", () => {
  it("builds a playable WordQuestion with ASCII romaji", () => {
    const q = createWordReviewQuestion({
      kana: "きのう",
      kanji: "昨日",
      meaning: "yesterday",
    })
    expect(q).not.toBeNull()
    expect(q!.word).toMatchObject({
      kana: "きのう",
      romaji: "kinou",
      type: "hiragana",
      kanji: "昨日",
      meaning: "yesterday",
    })
    expect(extractFirstKanji("図書館")).toBe("図")
    expect(extractFirstKanji("ひらがな")).toBeUndefined()
  })

  it("uses trimmed lowercased romaji override when provided and falls back to toRomaji when blank", () => {
    const particle = createWordReviewQuestion({
      kana: "は",
      meaning: "topic marker",
      romaji: " WA ",
    })
    expect(particle?.word).toMatchObject({
      kana: "は",
      romaji: "wa",
      type: "hiragana",
    })

    const blankOverride = createWordReviewQuestion({
      kana: "は",
      romaji: "   ",
    })
    expect(blankOverride?.word?.romaji).toBe("ha")
  })

  it("builds a playable KanjiEntry cleaning okurigana dots", () => {
    const entry = createKanjiReviewEntry({
      char: "読",
      meanings: ["read", "peruse"],
      kunyomi: ["よ.む"],
      onyomi: ["ドク"],
      jlpt: "N5",
    })
    expect(entry).toEqual({
      char: "読",
      meaning_en: "read, peruse",
      reading: "よむ",
      jlpt: "jlpt-n5",
    })
  })

  it("converts an onyomi-only reading to hiragana so review options share one script", () => {
    expect(createKanjiReviewEntry({ char: "員", meanings: ["member"], onyomi: ["イン"] })?.reading).toBe("いん")
  })

  it("maps review item sources to active banner and progress badge keys", () => {
    expect(getReviewingBannerKey(undefined)).toBe("reviewDeck.reviewingBanner")
    expect(getReviewingBannerKey("saved")).toBe("reviewDeck.reviewingBannerSaved")
    expect(getReviewingBannerKey("missed")).toBe("reviewDeck.reviewingBannerMissed")

    expect(getReviewingDeckBadgeKey(undefined)).toBe("reviewDeck.reviewingDeck")
    expect(getReviewingDeckBadgeKey("saved")).toBe("reviewDeck.reviewingDeckSaved")
    expect(getReviewingDeckBadgeKey("missed")).toBe("reviewDeck.reviewingDeckMissed")
  })
})
