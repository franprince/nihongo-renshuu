import type { JapaneseWord, KanjiEntry } from "@/types/japanese"
import type { WordQuestion } from "@/lib/japanese/words"

export type ReviewDeckKind = "words" | "kanji"
export type ReviewItemSource = "saved" | "missed"
export type ReviewDeckStorageError = "quota" | "unavailable"

export interface ReviewDeckMutationResult<Kind extends ReviewDeckKind = ReviewDeckKind> {
  items: ReviewDeckItem<Kind>[]
  persisted: boolean
  wrote?: boolean
  error?: ReviewDeckStorageError
}

export interface ReviewDeckToggleResult<Kind extends ReviewDeckKind = ReviewDeckKind>
  extends ReviewDeckMutationResult<Kind> {
  saved: boolean
}

export interface ReviewDeckQuestionByKind {
  words: WordQuestion
  kanji: KanjiEntry
}

export interface ReviewDeckItem<Kind extends ReviewDeckKind = ReviewDeckKind> {
  key: string
  source: ReviewItemSource
  addedAt: number
  question: ReviewDeckQuestionByKind[Kind]
}

interface ReviewDeckStore<Kind extends ReviewDeckKind = ReviewDeckKind> {
  version: 1
  items: ReviewDeckItem<Kind>[]
}

export const MAX_REVIEW_DECK_ITEMS = 100
export const REVIEW_DECK_EVENT = "nihongo-review-deck-updated"

export const reviewDeckKey = (kind: ReviewDeckKind) => `review-deck-${kind}-v1`

export function parseReviewItemSource(value: string | null | undefined): ReviewItemSource | undefined {
  return value === "saved" || value === "missed" ? value : undefined
}

export function buildReviewDeckUrl(kind: ReviewDeckKind, source?: ReviewItemSource): string {
  return source ? `/${kind}?review=1&source=${source}` : `/${kind}?review=1`
}

export function filterReviewDeckQuestions<Question>(
  items: readonly { source: ReviewItemSource; question: Question }[],
  source?: ReviewItemSource,
): Question[] {
  const matching = source ? items.filter((item) => item.source === source) : items
  return matching.map((item) => item.question)
}

export function getReviewStartedMessageKey(count: number, source?: ReviewItemSource) {
  if (source === "saved") {
    return count === 1 ? "reviewDeck.reviewStartedSavedOne" : "reviewDeck.reviewStartedSaved"
  }
  if (source === "missed") {
    return count === 1 ? "reviewDeck.reviewStartedMissedOne" : "reviewDeck.reviewStartedMissed"
  }
  return count === 1 ? "reviewDeck.reviewStartedOne" : "reviewDeck.reviewStarted"
}

export function getReviewingBannerKey(source?: ReviewItemSource) {
  if (source === "saved") return "reviewDeck.reviewingBannerSaved"
  if (source === "missed") return "reviewDeck.reviewingBannerMissed"
  return "reviewDeck.reviewingBanner"
}

export function getReviewingDeckBadgeKey(source?: ReviewItemSource) {
  if (source === "saved") return "reviewDeck.reviewingDeckSaved"
  if (source === "missed") return "reviewDeck.reviewingDeckMissed"
  return "reviewDeck.reviewingDeck"
}

export function wordReviewKey(question: WordQuestion): string {
  const word = question.word
  if (!word) return ""
  return `${word.type}:${word.kana}:${word.kanji ?? ""}`
}

function kanjiReviewKey(entry: KanjiEntry): string {
  return entry.char.trim()
}

export function reviewItemKey<Kind extends ReviewDeckKind>(
  kind: Kind,
  question: ReviewDeckQuestionByKind[Kind],
): string {
  if (kind === "words") return wordReviewKey(question as WordQuestion)
  return kanjiReviewKey(question as KanjiEntry)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string"
}

function isOptionalLanguage(value: unknown): value is "en" | "es" | "ja" | undefined {
  return value === undefined || value === "en" || value === "es" || value === "ja"
}

function isValidJapaneseWord(value: unknown): value is JapaneseWord {
  if (!value || typeof value !== "object") return false
  const w = value as Record<string, unknown>
  if (!isNonEmptyString(w.kana) || !isNonEmptyString(w.romaji)) return false
  if (w.type !== "hiragana" && w.type !== "katakana") return false
  if (!Array.isArray(w.groups) || !w.groups.every((g) => typeof g === "string")) return false
  if (!isOptionalString(w.meaning) || !isOptionalLanguage(w.meaningLang) || !isOptionalString(w.kanji)) return false
  if (w.length !== undefined && (typeof w.length !== "number" || !Number.isFinite(w.length))) return false
  return true
}

function isValidWordQuestion(value: unknown): value is WordQuestion {
  if (!value || typeof value !== "object") return false
  const q = value as Record<string, unknown>
  if (!isValidJapaneseWord(q.word)) return false
  if (q.options !== null && (!Array.isArray(q.options) || !q.options.every((opt) => typeof opt === "string"))) {
    return false
  }
  return true
}

export function isValidKanjiEntry(value: unknown): value is KanjiEntry {
  if (!value || typeof value !== "object") return false
  const k = value as Record<string, unknown>
  if (!isNonEmptyString(k.char)) return false
  if (!isOptionalString(k.meaning_en) || !isOptionalString(k.meaning_es) || !isOptionalString(k.reading) || !isOptionalString(k.jlpt)) {
    return false
  }
  return true
}

function isValidDeckItem<Kind extends ReviewDeckKind>(kind: Kind, value: unknown): value is ReviewDeckItem<Kind> {
  if (!value || typeof value !== "object") return false
  const item = value as Record<string, unknown>
  if (!isNonEmptyString(item.key)) return false
  if (item.source !== "saved" && item.source !== "missed") return false
  if (typeof item.addedAt !== "number" || !Number.isFinite(item.addedAt)) return false
  return kind === "words" ? isValidWordQuestion(item.question) : isValidKanjiEntry(item.question)
}

export interface ReviewDeckChangeDetail<Kind extends ReviewDeckKind = ReviewDeckKind> {
  kind: Kind
  raw: string
  items: ReviewDeckItem<Kind>[]
}

interface ReviewDeckCacheEntry<Kind extends ReviewDeckKind = ReviewDeckKind> {
  raw: string | null
  items: ReviewDeckItem<Kind>[]
}

const reviewDeckCache: { [Kind in ReviewDeckKind]: ReviewDeckCacheEntry<Kind> | null } = {
  words: null,
  kanji: null,
}

function cloneWordQuestion(question: WordQuestion): WordQuestion {
  return {
    ...question,
    word: question.word
      ? {
          ...question.word,
          groups: question.word.groups.slice(),
        }
      : null,
    options: question.options ? question.options.slice() : null,
  }
}

function cloneKanjiEntry(entry: KanjiEntry): KanjiEntry {
  return { ...entry }
}

function cloneDeckItem<Kind extends ReviewDeckKind>(
  kind: Kind,
  item: ReviewDeckItem<Kind>,
): ReviewDeckItem<Kind> {
  return {
    ...item,
    question: (
      kind === "words"
        ? cloneWordQuestion(item.question as WordQuestion)
        : cloneKanjiEntry(item.question as KanjiEntry)
    ) as ReviewDeckQuestionByKind[Kind],
  }
}

export function cloneReviewDeckItems<Kind extends ReviewDeckKind>(
  kind: Kind,
  items: readonly ReviewDeckItem<Kind>[],
): ReviewDeckItem<Kind>[] {
  return items.map((item) => cloneDeckItem(kind, item))
}

function normalizeDeckItem<Kind extends ReviewDeckKind>(
  kind: Kind,
  item: ReviewDeckItem<Kind>,
): ReviewDeckItem<Kind> {
  if (kind !== "words") return item
  const wordItem = item as ReviewDeckItem<"words">
  const word = wordItem.question.word
  if (wordItem.source === "saved" && word?.meaning && !word.meaningLang) {
    return {
      ...wordItem,
      question: {
        ...wordItem.question,
        word: { ...word, meaningLang: "en" as const },
      },
    } as ReviewDeckItem<Kind>
  }
  return item
}

export function parseReviewDeck<Kind extends ReviewDeckKind>(
  kind: Kind,
  raw: string | null,
): ReviewDeckItem<Kind>[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object") return []
    const record = parsed as Record<string, unknown>
    if (record.version !== 1 || !Array.isArray(record.items)) return []
    const seen = new Set<string>()
    const valid: ReviewDeckItem<Kind>[] = []
    for (const candidate of record.items) {
      if (!isValidDeckItem(kind, candidate)) continue
      if (seen.has(candidate.key)) continue
      seen.add(candidate.key)
      valid.push(normalizeDeckItem(kind, candidate))
      if (valid.length >= MAX_REVIEW_DECK_ITEMS) break
    }
    return valid
  } catch {
    return []
  }
}

export interface ActiveReviewDeckDispatch<Kind extends ReviewDeckKind = ReviewDeckKind> {
  readonly kind: Kind
  readonly raw: string
}

const activeDeckChangeDispatches = new Map<Event, ActiveReviewDeckDispatch>()

export function getActiveReviewDeckDispatch(event: Event): ActiveReviewDeckDispatch | undefined {
  return activeDeckChangeDispatches.get(event)
}

export function invalidateActiveReviewDeckDispatches(kind: ReviewDeckKind): void {
  for (const [event, active] of activeDeckChangeDispatches) {
    if (active.kind === kind) {
      activeDeckChangeDispatches.delete(event)
    }
  }
}

function notifyDeckChange<Kind extends ReviewDeckKind>(detail: ReviewDeckChangeDetail<Kind>) {
  if (typeof window === "undefined") return
  try {
    const event = new CustomEvent<ReviewDeckChangeDetail<Kind>>(REVIEW_DECK_EVENT, { detail })
    invalidateActiveReviewDeckDispatches(detail.kind)
    activeDeckChangeDispatches.set(event, Object.freeze({ kind: detail.kind, raw: detail.raw }))
    try {
      window.dispatchEvent(event)
    } finally {
      activeDeckChangeDispatches.delete(event)
    }
  } catch {
    /* ignore event dispatch failures */
  }
}

export function readCachedReviewDeck<Kind extends ReviewDeckKind>(
  kind: Kind,
  raw: string | null,
): ReviewDeckItem<Kind>[] | null {
  const cached = reviewDeckCache[kind] as ReviewDeckCacheEntry<Kind> | null
  if (cached && cached.raw === raw) {
    return cloneReviewDeckItems(kind, cached.items)
  }
  return null
}

type ReadReviewDeckResult<Kind extends ReviewDeckKind> =
  | { ok: true; items: ReviewDeckItem<Kind>[] }
  | { ok: false; items: ReviewDeckItem<Kind>[]; error: ReviewDeckStorageError }

function readReviewDeckResult<Kind extends ReviewDeckKind>(
  kind: Kind,
): ReadReviewDeckResult<Kind> {
  if (typeof window === "undefined") {
    return { ok: false, items: [], error: "unavailable" }
  }
  let raw: string | null
  try {
    raw = window.localStorage.getItem(reviewDeckKey(kind))
  } catch (err) {
    reviewDeckCache[kind] = null
    return { ok: false, items: [], error: classifyStorageError(err) }
  }
  const cachedItems = readCachedReviewDeck(kind, raw)
  if (cachedItems !== null) {
    return { ok: true, items: cachedItems }
  }
  const items = parseReviewDeck(kind, raw)
  reviewDeckCache[kind] = { raw, items } as (typeof reviewDeckCache)[Kind]
  return { ok: true, items: cloneReviewDeckItems(kind, items) }
}

export function readReviewDeck<Kind extends ReviewDeckKind>(kind: Kind): ReviewDeckItem<Kind>[] {
  return readReviewDeckResult(kind).items
}

type WriteReviewDeckResult =
  | { persisted: true }
  | { persisted: false; error: ReviewDeckStorageError }

function classifyStorageError(err: unknown): ReviewDeckStorageError {
  if (err && typeof err === "object") {
    const record = err as { name?: unknown; code?: unknown }
    if (
      record.name === "QuotaExceededError" ||
      record.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      record.code === 22 ||
      record.code === 1014
    ) {
      return "quota"
    }
  }
  return "unavailable"
}

function writeReviewDeck<Kind extends ReviewDeckKind>(
  kind: Kind,
  items: ReviewDeckItem<Kind>[],
): WriteReviewDeckResult {
  if (typeof window === "undefined") {
    return { persisted: false, error: "unavailable" }
  }
  const capped = items.slice(0, MAX_REVIEW_DECK_ITEMS)
  const payload: ReviewDeckStore<Kind> = {
    version: 1,
    items: capped,
  }
  try {
    const raw = JSON.stringify(payload)
    window.localStorage.setItem(reviewDeckKey(kind), raw)
    const cachedItems = capped.map((item) => normalizeDeckItem(kind, cloneDeckItem(kind, item)))
    reviewDeckCache[kind] = { raw, items: cachedItems } as (typeof reviewDeckCache)[Kind]
    notifyDeckChange({ kind, raw, items: cloneReviewDeckItems(kind, cachedItems) })
    return { persisted: true }
  } catch (err) {
    return { persisted: false, error: classifyStorageError(err) }
  }
}

function saveReviewItemInDeck<Kind extends ReviewDeckKind>(
  kind: Kind,
  current: ReviewDeckItem<Kind>[],
  key: string,
  question: ReviewDeckQuestionByKind[Kind],
  source: ReviewItemSource,
  now: number,
): ReviewDeckMutationResult<Kind> {
  const valid = kind === "words" ? isValidWordQuestion(question) : isValidKanjiEntry(question)
  if (!valid) return { items: current, persisted: false }

  const keepSaved = current.some((item) => item.key === key && item.source === "saved")
  const nextItem: ReviewDeckItem<Kind> = {
    key,
    source: keepSaved ? "saved" : source,
    addedAt: now,
    question,
  }
  const next = capReviewDeck([nextItem, ...current.filter((item) => item.key !== key)])
  const write = writeReviewDeck(kind, next)
  if (!write.persisted) {
    return { items: current, persisted: false, error: write.error }
  }
  return { items: next, persisted: true }
}

export function saveReviewItem<Kind extends ReviewDeckKind>(
  kind: Kind,
  question: ReviewDeckQuestionByKind[Kind],
  source: ReviewItemSource,
  now = Date.now(),
): ReviewDeckMutationResult<Kind> {
  const key = reviewItemKey(kind, question)
  if (!key) return { items: readReviewDeck(kind), persisted: false }
  const read = readReviewDeckResult(kind)
  if (!read.ok) {
    return { items: read.items, persisted: false, error: read.error }
  }
  return saveReviewItemInDeck(kind, read.items, key, question, source, now)
}

/** Drops the oldest missed items first, so manual saves outlive a run of misses. */
function capReviewDeck<Item extends { source: ReviewItemSource }>(items: Item[]): Item[] {
  let excess = items.length - MAX_REVIEW_DECK_ITEMS
  if (excess <= 0) return items
  const dropped = new Set<Item>()
  for (const source of ["missed", "saved"] as const) {
    for (let i = items.length - 1; i >= 0 && excess > 0; i--) {
      if (items[i]!.source === source) {
        dropped.add(items[i]!)
        excess--
      }
    }
  }
  return items.filter((item) => !dropped.has(item))
}

function removeReviewItemInDeck<Kind extends ReviewDeckKind>(
  kind: Kind,
  current: ReviewDeckItem<Kind>[],
  key: string,
  onlySource?: ReviewItemSource,
): ReviewDeckMutationResult<Kind> {
  const next = current.filter((item) => item.key !== key || (onlySource !== undefined && item.source !== onlySource))
  if (next.length === current.length) {
    return { items: current, persisted: true, wrote: false }
  }
  const write = writeReviewDeck(kind, next)
  if (!write.persisted) {
    return { items: current, persisted: false, error: write.error }
  }
  return { items: next, persisted: true }
}

export function removeReviewItem<Kind extends ReviewDeckKind>(
  kind: Kind,
  keyOrQuestion: string | ReviewDeckQuestionByKind[Kind],
  onlySource?: ReviewItemSource,
): ReviewDeckMutationResult<Kind> {
  const key = typeof keyOrQuestion === "string" ? keyOrQuestion : reviewItemKey(kind, keyOrQuestion)
  if (!key) return { items: readReviewDeck(kind), persisted: false }
  const read = readReviewDeckResult(kind)
  if (!read.ok) {
    return { items: read.items, persisted: false, error: read.error }
  }
  return removeReviewItemInDeck(kind, read.items, key, onlySource)
}

export function toggleReviewItem<Kind extends ReviewDeckKind>(
  kind: Kind,
  question: ReviewDeckQuestionByKind[Kind],
  source: ReviewItemSource = "saved",
  now = Date.now(),
): ReviewDeckToggleResult<Kind> {
  const key = reviewItemKey(kind, question)
  if (!key) return { saved: false, items: readReviewDeck(kind), persisted: false }
  const read = readReviewDeckResult(kind)
  if (!read.ok) {
    return { saved: false, items: read.items, persisted: false, error: read.error }
  }
  const current = read.items
  if (current.some((item) => item.key === key)) {
    const result = removeReviewItemInDeck(kind, current, key)
    return { ...result, saved: !result.persisted }
  }
  const result = saveReviewItemInDeck(kind, current, key, question, source, now)
  return { ...result, saved: result.persisted }
}

export function hasReviewItem<Kind extends ReviewDeckKind>(
  kind: Kind,
  keyOrQuestion: string | ReviewDeckQuestionByKind[Kind],
): boolean {
  const key = typeof keyOrQuestion === "string" ? keyOrQuestion : reviewItemKey(kind, keyOrQuestion)
  if (!key) return false
  return readReviewDeck(kind).some((item) => item.key === key)
}

export function clearReviewDeck<Kind extends ReviewDeckKind>(kind: Kind): ReviewDeckMutationResult<Kind> {
  const current = readReviewDeck(kind)
  const write = writeReviewDeck(kind, [])
  if (!write.persisted) {
    return { items: current, persisted: false, error: write.error }
  }
  return { items: [], persisted: true }
}

const KANJI_RE = /[\u4e00-\u9faf\u3400-\u4dbf]/

/** Find the first kanji character in a string, if any. */
export function extractFirstKanji(text: string | undefined): string | undefined {
  if (!text) return undefined
  for (const ch of text) {
    if (KANJI_RE.test(ch)) return ch
  }
  return undefined
}
