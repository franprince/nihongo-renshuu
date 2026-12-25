/** Own vocabulary acquisition and bounded LRU filtered cache with update invalidation. */
import {
  createWordGroupMatcher,
  isLazyBinaryWordList,
  loadWordSets,
  normalizeLang,
  isMobileDevice,
  subscribeWordsetUpdates,
} from "../wordsets"
import type { DatasetLanguage, WordGroupMatcher, WordSets } from "../wordsets"
import {
  buildFilterKey,
  filterWordPools,
  getLengthBucketedPools,
  isMeaningBlacklisted,
  isPoolLazyDerivedGroups,
  MOBILE_WORDSET_MAX,
  selectWordPools,
} from "./filtering"
import type { GameMode } from "@/types/game"
import type { JapaneseWord, WordFilter } from "@/types/japanese"

export const FILTERED_WORD_CACHE_MAX = 24
const REJECTION_SAMPLE_ATTEMPTS = 128

type WordValidationMap = WeakMap<JapaneseWord, boolean>

type CachedWordPool =
  | {
      kind: "filtered"
      lang: DatasetLanguage
      words: JapaneseWord[]
      validationMap: WordValidationMap
    }
  | {
      kind: "lazy"
      lang: DatasetLanguage
      mobile: boolean
      wordSets: WordSets
      pools: readonly (readonly JapaneseWord[])[]
      totalLength: number
      filter?: WordFilter
      skipLengthCheck: boolean
      matchesGroups: WordGroupMatcher | null
      validationMap: WordValidationMap
    }

const filteredWordCache = new Map<string, CachedWordPool>()
const wordValidationCache = new WeakMap<WordSets, WordValidationMap>()

function getCachedEntry(cacheKey: string): CachedWordPool | undefined {
  const entry = filteredWordCache.get(cacheKey)
  if (entry === undefined) return undefined
  filteredWordCache.delete(cacheKey)
  filteredWordCache.set(cacheKey, entry)
  return entry
}

function setCachedEntry(cacheKey: string, entry: CachedWordPool): void {
  if (filteredWordCache.has(cacheKey)) {
    filteredWordCache.delete(cacheKey)
  } else if (filteredWordCache.size >= FILTERED_WORD_CACHE_MAX) {
    const oldestKey = filteredWordCache.keys().next().value
    if (oldestKey !== undefined) {
      filteredWordCache.delete(oldestKey)
    }
  }
  filteredWordCache.set(cacheKey, entry)
}

function getValidationMap(wordSets: WordSets): WordValidationMap {
  let validationMap = wordValidationCache.get(wordSets)
  if (!validationMap) {
    validationMap = new WeakMap<JapaneseWord, boolean>()
    wordValidationCache.set(wordSets, validationMap)
  }
  return validationMap
}

function isWordPlayable(validationMap: WordValidationMap, word: JapaneseWord): boolean {
  const cached = validationMap.get(word)
  if (cached !== undefined) return cached
  const playable = word.romaji.trim().length > 0 && !isMeaningBlacklisted(word.meaning)
  validationMap.set(word, playable)
  return playable
}

function sampleValidWord(
  pools: readonly (readonly JapaneseWord[])[],
  totalLength: number,
  filter: WordFilter | undefined,
  matchesGroups: WordGroupMatcher | null,
  validationMap: WordValidationMap,
  skipLengthCheck = false,
): JapaneseWord | null {
  if (totalLength === 0) return null
  const minLength = filter?.minLength
  const maxLength = filter?.maxLength

  for (let attempt = 0; attempt < REJECTION_SAMPLE_ATTEMPTS; attempt += 1) {
    let offset = Math.floor(Math.random() * totalLength)
    let candidate: JapaneseWord | undefined
    let sourcePool: readonly JapaneseWord[] | undefined
    for (let p = 0; p < pools.length; p += 1) {
      const pool = pools[p]!
      if (offset < pool.length) {
        candidate = pool[offset]
        sourcePool = pool
        break
      }
      offset -= pool.length
    }
    if (!candidate) continue
    if (!skipLengthCheck && filter && (candidate.kana.length < minLength! || candidate.kana.length > maxLength!)) {
      continue
    }
    if (matchesGroups && !matchesGroups(candidate, isPoolLazyDerivedGroups(sourcePool!))) {
      continue
    }
    if (isWordPlayable(validationMap, candidate)) {
      return candidate
    }
  }
  return null
}

function fallbackFilterAndDraw(
  wordSets: WordSets,
  pools: readonly (readonly JapaneseWord[])[],
  filter: WordFilter | undefined,
  matchesGroups: WordGroupMatcher | null,
  validationMap: WordValidationMap,
  mobile: boolean,
  skipLengthCheck: boolean,
): { choice: JapaneseWord | null; poolToCache: JapaneseWord[] } {
  const effectivePools = !skipLengthCheck && filter
    ? getLengthBucketedPools(wordSets, pools, filter)
    : pools
  const effectiveSkipLengthCheck = skipLengthCheck || filter !== undefined
  const filtered = filterWordPools(effectivePools, filter, {
    skipBlacklist: true,
    matchesGroups,
    skipLengthCheck: effectiveSkipLengthCheck,
    mobile,
  })
  const mayHaveBeenClamped = mobile && filtered.length >= MOBILE_WORDSET_MAX
  let choice = drawValidWord(filtered, validationMap)
  let poolToCache = filtered
  if (choice === null && mayHaveBeenClamped) {
    // A wholly invalid reservoir sample must not leave the full corpus in the mobile cache.
    poolToCache = filterWordPools(effectivePools, filter, {
      skipBlacklist: true,
      matchesGroups,
      skipLengthCheck: effectiveSkipLengthCheck,
      mobile,
      predicate: word => isWordPlayable(validationMap, word),
    })
    choice = drawValidWord(poolToCache, validationMap)
  }
  return { choice, poolToCache }
}

function drawValidWord(words: JapaneseWord[], validationMap: WordValidationMap): JapaneseWord | null {
  while (words.length > 0) {
    const index = Math.floor(Math.random() * words.length)
    const candidate = words[index]
    if (candidate && isWordPlayable(validationMap, candidate)) {
      return candidate
    }
    const last = words.pop()
    if (index < words.length && last !== undefined) {
      words[index] = last
    }
  }
  return null
}

export function handleWordsetUpdate(event: import("../wordsets").WordsetEvent) {
  if (event.type !== "updated" && event.type !== "tier-upgraded") return
  const targetLang = normalizeLang(event.lang)
  for (const [key, entry] of filteredWordCache) {
    if (entry.lang === targetLang) {
      filteredWordCache.delete(key)
    }
  }
}

subscribeWordsetUpdates(handleWordsetUpdate)

interface CodedError extends Error {
  code?: string
}

export async function getRandomWord(
  type: GameMode,
  filter?: WordFilter,
  lang?: "en" | "es" | "ja",
): Promise<JapaneseWord | null> {
  let wordSets
  try {
    wordSets = await loadWordSets(lang)
  } catch (err: unknown) {
    if (err instanceof Error) {
      const coded = err as CodedError
      if (coded.code === "MOBILE_AUTH_REQUIRED" || coded.message.includes("Wordset fetch blocked")) {
        if (!coded.code) coded.code = "MOBILE_AUTH_REQUIRED"
        throw coded
      }
    }
    throw err
  }

  const datasetLang = normalizeLang(lang)
  const mobile = isMobileDevice()
  const cacheKey = buildFilterKey(type, filter, datasetLang, mobile)
  const cached = getCachedEntry(cacheKey)

  if (cached) {
    if (cached.kind === "filtered") {
      return drawValidWord(cached.words, cached.validationMap)
    }
    const sampled = sampleValidWord(
      cached.pools,
      cached.totalLength,
      cached.filter,
      cached.matchesGroups,
      cached.validationMap,
      cached.skipLengthCheck,
    )
    if (sampled !== null) return sampled
    const { choice, poolToCache } = fallbackFilterAndDraw(
      cached.wordSets,
      cached.pools,
      cached.filter,
      cached.matchesGroups,
      cached.validationMap,
      cached.mobile,
      cached.skipLengthCheck,
    )
    setCachedEntry(cacheKey, {
      kind: "filtered",
      lang: cached.lang,
      words: poolToCache,
      validationMap: cached.validationMap,
    })
    return choice
  }

  const validationMap = getValidationMap(wordSets)
  if (filter && (filter.selectedGroups.length === 0 || filter.minLength > filter.maxLength)) {
    setCachedEntry(cacheKey, {
      kind: "filtered",
      lang: datasetLang,
      words: [],
      validationMap,
    })
    return null
  }

  const rawPools = selectWordPools(wordSets, type, filter)
  const hasLazyBinaryPool = rawPools.some(isLazyBinaryWordList)
  const pools = hasLazyBinaryPool ? rawPools : getLengthBucketedPools(wordSets, rawPools, filter)
  const skipLengthCheck = !hasLazyBinaryPool && filter !== undefined
  let totalLength = 0
  for (let p = 0; p < pools.length; p += 1) {
    totalLength += pools[p]!.length
  }

  const matchesGroups = filter ? createWordGroupMatcher(filter.selectedGroups) : null

  if (totalLength > 0) {
    const sampled = sampleValidWord(pools, totalLength, filter, matchesGroups, validationMap, skipLengthCheck)
    if (sampled !== null) {
      setCachedEntry(cacheKey, {
        kind: "lazy",
        lang: datasetLang,
        mobile,
        wordSets,
        pools,
        totalLength,
        filter: filter
          ? { selectedGroups: [...filter.selectedGroups], minLength: filter.minLength, maxLength: filter.maxLength }
          : undefined,
        skipLengthCheck,
        matchesGroups,
        validationMap,
      })
      return sampled
    }
  }

  const { choice, poolToCache } = fallbackFilterAndDraw(
    wordSets,
    pools,
    filter,
    matchesGroups,
    validationMap,
    mobile,
    skipLengthCheck,
  )
  setCachedEntry(cacheKey, {
    kind: "filtered",
    lang: datasetLang,
    words: poolToCache,
    validationMap,
  })
  return choice
}
