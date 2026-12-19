import { afterEach, describe, expect, it } from "bun:test"
import { act, renderHook } from "@testing-library/react"
import { useReviewDeck } from "../use-review-deck"
import { readReviewDeck } from "@/lib/review-deck"
import type { WordQuestion } from "@/lib/japanese/words"
import { mockLocalStorageSetItem } from "@/test-utils/mock-storage"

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
})
