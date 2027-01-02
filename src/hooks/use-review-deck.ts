"use client"

import { useCallback, useMemo, useSyncExternalStore } from "react"
import {
  clearReviewDeck,
  cloneReviewDeckItems,
  getActiveReviewDeckDispatch,
  invalidateActiveReviewDeckDispatches,
  parseReviewDeck,
  readCachedReviewDeck,
  removeReviewItem,
  REVIEW_DECK_EVENT,
  reviewDeckKey,
  reviewItemKey,
  saveReviewItem,
  toggleReviewItem,
  type ReviewDeckChangeDetail,
  type ReviewDeckItem,
  type ReviewDeckKind,
  type ReviewDeckMutationResult,
  type ReviewDeckQuestionByKind,
  type ReviewDeckStorageError,
  type ReviewDeckToggleResult,
  type ReviewItemSource,
} from "@/lib/review-deck"

interface DeckSnapshot<Kind extends ReviewDeckKind = ReviewDeckKind> {
  raw: string | null
  items: readonly ReviewDeckItem<Kind>[]
  keys: ReadonlySet<string>
  questions: readonly ReviewDeckQuestionByKind[Kind][]
  savedCount: number
  missedCount: number
  storageError: ReviewDeckStorageError | null
}

const EMPTY_KEYS: ReadonlySet<string> = new Set()

const EMPTY_WORDS_SNAPSHOT: DeckSnapshot<"words"> = {
  raw: null,
  items: [],
  keys: EMPTY_KEYS,
  questions: [],
  savedCount: 0,
  missedCount: 0,
  storageError: null,
}

const EMPTY_KANJI_SNAPSHOT: DeckSnapshot<"kanji"> = {
  raw: null,
  items: [],
  keys: EMPTY_KEYS,
  questions: [],
  savedCount: 0,
  missedCount: 0,
  storageError: null,
}

function emptyDeckSnapshot<Kind extends ReviewDeckKind>(kind: Kind): DeckSnapshot<Kind> {
  return (kind === "words" ? EMPTY_WORDS_SNAPSHOT : EMPTY_KANJI_SNAPSHOT) as DeckSnapshot<Kind>
}

interface DeckStore<Kind extends ReviewDeckKind> {
  kind: Kind
  storageKey: string
  listeners: Set<() => void>
  attached: boolean
  snapshot: DeckSnapshot<Kind>
  onStorage: (event: StorageEvent) => void
  onCustom: (event: Event) => void
}

function emitStoreListeners<Kind extends ReviewDeckKind>(store: DeckStore<Kind>) {
  for (const listener of Array.from(store.listeners)) {
    listener()
  }
}

function setDeckStorageError(kind: ReviewDeckKind, error: ReviewDeckStorageError | null) {
  const store = getDeckStore(kind)
  if (store.snapshot.storageError === error) return
  store.snapshot = { ...store.snapshot, storageError: error }
  emitStoreListeners(store)
}

function buildStoreSnapshot<Kind extends ReviewDeckKind>(
  raw: string,
  items: readonly ReviewDeckItem<Kind>[],
): DeckSnapshot<Kind> {
  const keys = new Set(items.map((item) => item.key))
  const questions = items.map((item) => item.question)
  let savedCount = 0
  let missedCount = 0
  for (const item of items) {
    if (item.source === "saved") savedCount += 1
    else if (item.source === "missed") missedCount += 1
  }
  return { raw, items, keys, questions, savedCount, missedCount, storageError: null }
}

function isStoreSnapshotFresh<Kind extends ReviewDeckKind>(store: DeckStore<Kind>): boolean {
  if (typeof window === "undefined") return false
  try {
    return window.localStorage.getItem(store.storageKey) === store.snapshot.raw
  } catch {
    return false
  }
}

function syncStoreSnapshot<Kind extends ReviewDeckKind>(store: DeckStore<Kind>): DeckSnapshot<Kind> {
  if (typeof window === "undefined") {
    return emptyDeckSnapshot(store.kind)
  }
  invalidateActiveReviewDeckDispatches(store.kind)
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(store.storageKey)
  } catch {
    const empty = emptyDeckSnapshot(store.kind)
    store.snapshot = store.snapshot.storageError
      ? { ...empty, storageError: store.snapshot.storageError }
      : empty
    return store.snapshot
  }
  if (store.snapshot.raw === raw) {
    return store.snapshot
  }
  if (raw === null) {
    store.snapshot = emptyDeckSnapshot(store.kind)
    return store.snapshot
  }
  const items = readCachedReviewDeck(store.kind, raw) ?? parseReviewDeck(store.kind, raw)
  store.snapshot = buildStoreSnapshot(raw, items)
  return store.snapshot
}

function notifyStoreListeners<Kind extends ReviewDeckKind>(store: DeckStore<Kind>) {
  const prev = store.snapshot
  const next = syncStoreSnapshot(store)
  if (next === prev) return
  emitStoreListeners(store)
}

function createDeckStore<Kind extends ReviewDeckKind>(kind: Kind): DeckStore<Kind> {
  const store: DeckStore<Kind> = {
    kind,
    storageKey: reviewDeckKey(kind),
    listeners: new Set(),
    attached: false,
    snapshot: emptyDeckSnapshot(kind),
    onStorage: (event: StorageEvent) => {
      if (event.key === store.storageKey || event.key === null) {
        notifyStoreListeners(store)
      }
    },
    onCustom: (event: Event) => {
      const active = getActiveReviewDeckDispatch(event)
      if (active) {
        if (active.kind !== store.kind) return
        if (store.snapshot.raw !== active.raw) {
          const cachedItems = readCachedReviewDeck(store.kind, active.raw)
          if (cachedItems !== null) {
            store.snapshot = buildStoreSnapshot(active.raw, cachedItems)
            emitStoreListeners(store)
            return
          }
        }
        notifyStoreListeners(store)
        return
      }

      const detail = (event as CustomEvent<ReviewDeckKind | ReviewDeckChangeDetail<Kind> | undefined>).detail
      if (!detail || detail === store.kind || (typeof detail === "object" && detail.kind === store.kind)) {
        notifyStoreListeners(store)
      }
    },
  }
  return store
}

const deckStores: { [Kind in ReviewDeckKind]: DeckStore<Kind> } = {
  words: createDeckStore("words"),
  kanji: createDeckStore("kanji"),
}

function getDeckStore<Kind extends ReviewDeckKind>(kind: Kind): DeckStore<Kind> {
  return deckStores[kind] as DeckStore<Kind>
}

function getDeckSnapshot<Kind extends ReviewDeckKind>(kind: Kind): DeckSnapshot<Kind> {
  if (typeof window === "undefined") {
    return emptyDeckSnapshot(kind)
  }
  const store = getDeckStore(kind)
  if (store.attached) {
    return store.snapshot
  }
  return syncStoreSnapshot(store)
}

function subscribeDeck(kind: ReviewDeckKind, notify: () => void) {
  if (typeof window === "undefined") return () => {}
  const store = getDeckStore(kind)
  store.listeners.add(notify)
  if (!store.attached) {
    syncStoreSnapshot(store)
    window.addEventListener("storage", store.onStorage)
    window.addEventListener(REVIEW_DECK_EVENT, store.onCustom)
    store.attached = true
  }
  return () => {
    store.listeners.delete(notify)
    if (store.listeners.size === 0 && store.attached) {
      window.removeEventListener("storage", store.onStorage)
      window.removeEventListener(REVIEW_DECK_EVENT, store.onCustom)
      store.attached = false
      if (store.snapshot.storageError !== null) {
        store.snapshot = { ...store.snapshot, storageError: null }
      }
    }
  }
}

function applyMutationResult<Result extends { persisted: boolean; wrote?: boolean; error?: ReviewDeckStorageError }>(
  kind: ReviewDeckKind,
  result: Result,
  recordError = true,
): Result {
  if (result.persisted && result.wrote !== false) {
    setDeckStorageError(kind, null)
  } else if (recordError && result.error) {
    setDeckStorageError(kind, result.error)
  }
  return result
}

export function toggleDeckItem<Kind extends ReviewDeckKind>(
  kind: Kind,
  question: ReviewDeckQuestionByKind[Kind],
  source: ReviewItemSource = "saved",
): ReviewDeckToggleResult<Kind> {
  return applyMutationResult(kind, toggleReviewItem(kind, question, source))
}

export interface ReviewDeckEntry<Question> {
  key: string
  source: ReviewItemSource
  addedAt: number
  question: Question
}

export interface ReviewDeckSaveOptions {
  recordError?: boolean
}

export interface ReviewDeck<Question> {
  items: readonly ReviewDeckEntry<Question>[]
  questions: readonly Question[]
  count: number
  savedCount: number
  missedCount: number
  storageError: ReviewDeckStorageError | null
  clearStorageError: () => void
  keyOf: (question: Question) => string
  has: (keyOrQuestion: string | Question) => boolean
  save: (question: Question, source?: ReviewItemSource, options?: ReviewDeckSaveOptions) => ReviewDeckMutationResult
  remove: (keyOrQuestion: string | Question) => ReviewDeckMutationResult
  removeMissed: (keyOrQuestion: string | Question) => ReviewDeckMutationResult
  toggle: (question: Question, source?: ReviewItemSource) => ReviewDeckToggleResult
  clear: () => ReviewDeckMutationResult
}

/** The deck kind whose stored questions have exactly this type, if any. */
export type ReviewDeckKindFor<Question> = {
  [Kind in ReviewDeckKind]: [Question] extends [ReviewDeckQuestionByKind[Kind]]
    ? [ReviewDeckQuestionByKind[Kind]] extends [Question] ? Kind : never
    : never
}[ReviewDeckKind]

type DeckQuestion = ReviewDeckQuestionByKind[ReviewDeckKind]

const noopSubscribe = () => () => {}
const emptySnapshot = () => EMPTY_WORDS_SNAPSHOT
const falseSnapshot = () => false

export function useIsReviewItemSaved(
  kind: ReviewDeckKind | undefined,
  key: string | null | undefined,
): boolean {
  const subscribe = useCallback(
    (notify: () => void) => (kind && key ? subscribeDeck(kind, notify) : noopSubscribe()),
    [kind, key],
  )
  const getSnapshot = useCallback(
    () => (kind && key ? getDeckSnapshot(kind).keys.has(key) : false),
    [kind, key],
  )
  return useSyncExternalStore(subscribe, getSnapshot, falseSnapshot)
}

export function useReviewDeck<Kind extends ReviewDeckKind>(kind: Kind): ReviewDeck<ReviewDeckQuestionByKind[Kind]>
export function useReviewDeck<Question>(kind: ReviewDeckKindFor<Question> | undefined): ReviewDeck<Question>
export function useReviewDeck(kind: ReviewDeckKind | undefined): ReviewDeck<DeckQuestion> {
  const subscribe = useCallback((notify: () => void) => (kind ? subscribeDeck(kind, notify) : noopSubscribe()), [kind])
  const getSnapshot = useCallback(
    (): DeckSnapshot => (kind ? getDeckSnapshot(kind) : EMPTY_WORDS_SNAPSHOT),
    [kind],
  )
  const snapshot: DeckSnapshot = useSyncExternalStore(subscribe, getSnapshot, emptySnapshot)

  const clearStorageError = useCallback(() => {
    if (kind) setDeckStorageError(kind, null)
  }, [kind])

  const keyOf = useCallback((question: DeckQuestion) => (kind ? reviewItemKey(kind, question) : ""), [kind])
  const save = useCallback(
    (question: DeckQuestion, source: ReviewItemSource = "saved", options?: ReviewDeckSaveOptions): ReviewDeckMutationResult => {
      if (!kind) return { items: [], persisted: false }
      return applyMutationResult(kind, saveReviewItem(kind, question, source), options?.recordError ?? true)
    },
    [kind],
  )
  const remove = useCallback(
    (keyOrQuestion: string | DeckQuestion): ReviewDeckMutationResult => {
      if (!kind) return { items: [], persisted: false }
      return applyMutationResult(kind, removeReviewItem(kind, keyOrQuestion))
    },
    [kind],
  )
  const removeMissed = useCallback(
    (keyOrQuestion: string | DeckQuestion): ReviewDeckMutationResult => {
      if (!kind) return { items: [], persisted: false }
      const store = getDeckStore(kind)
      if (store.attached) {
        const key = typeof keyOrQuestion === "string" ? keyOrQuestion : reviewItemKey(kind, keyOrQuestion)
        if (!key) {
          if (isStoreSnapshotFresh(store)) {
            return { items: cloneReviewDeckItems(kind, store.snapshot.items), persisted: false }
          }
        } else {
          const hasMissed =
            store.snapshot.keys.has(key) &&
            store.snapshot.items.some((item) => item.key === key && item.source === "missed")
          if (!hasMissed && isStoreSnapshotFresh(store)) {
            return { items: cloneReviewDeckItems(kind, store.snapshot.items), persisted: true, wrote: false }
          }
        }
      }
      return applyMutationResult(kind, removeReviewItem(kind, keyOrQuestion, "missed"), false)
    },
    [kind],
  )
  const toggle = useCallback(
    (question: DeckQuestion, source: ReviewItemSource = "saved"): ReviewDeckToggleResult => {
      if (!kind) return { saved: false, items: [], persisted: false }
      return applyMutationResult(kind, toggleReviewItem(kind, question, source))
    },
    [kind],
  )
  const clear = useCallback((): ReviewDeckMutationResult => {
    if (!kind) return { items: [], persisted: false }
    return applyMutationResult(kind, clearReviewDeck(kind))
  }, [kind])

  return useMemo(() => ({
    items: snapshot.items,
    questions: snapshot.questions,
    count: snapshot.items.length,
    savedCount: snapshot.savedCount,
    missedCount: snapshot.missedCount,
    storageError: snapshot.storageError,
    clearStorageError,
    keyOf,
    has: (keyOrQuestion) => {
      const key = typeof keyOrQuestion === "string" ? keyOrQuestion : keyOf(keyOrQuestion)
      return key ? snapshot.keys.has(key) : false
    },
    save,
    remove,
    removeMissed,
    toggle,
    clear,
  }), [snapshot, clearStorageError, keyOf, save, remove, removeMissed, toggle, clear])
}

export function useReviewDeckCounts() {
  const words = useReviewDeck("words")
  const kanji = useReviewDeck("kanji")
  const clearStorageError = useCallback(() => {
    words.clearStorageError()
    kanji.clearStorageError()
  }, [words, kanji])
  return {
    wordsCount: words.count,
    kanjiCount: kanji.count,
    totalCount: words.count + kanji.count,
    savedCount: words.savedCount + kanji.savedCount,
    missedCount: words.missedCount + kanji.missedCount,
    storageError: words.storageError ?? kanji.storageError,
    clearStorageError,
  }
}
