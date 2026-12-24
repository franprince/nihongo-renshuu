/** Candidate composition, filtering and cache keys; never mutates source data. */
import { blacklist } from "../shared/blacklist"
import kanaDictionaryData from "../shared/kanaDictionary.json"
import {
  buildPoolGroupBitmasks,
  createWordGroupMatcher,
  getOverriddenGroupWordCount,
  getWordGroupMatcherBitmask,
  hasLazyDerivedBothForms,
  hasPoolOverriddenGroups,
  isLazyDerivedGroupPool,
  isPoolGroupBitmasksCurrent,
} from "../wordsets"
import type { PoolGroupBitmasks, WordGroupMatcher } from "../wordsets"
import type { GameMode } from "@/types/game"
import type { CharacterGroup, JapaneseWord, WordFilter } from "@/types/japanese"
import type { WordSets } from "@/types/api"

export const MOBILE_WORDSET_MAX = 1500
const ALL_HIRAGANA_GROUP_IDS = Object.keys(kanaDictionaryData.hiragana)
const ALL_KATAKANA_GROUP_IDS = Object.keys(kanaDictionaryData.katakana)
const HIRAGANA_GROUP_ID_SET: ReadonlySet<string> = new Set(ALL_HIRAGANA_GROUP_IDS)
const KATAKANA_GROUP_ID_SET: ReadonlySet<string> = new Set(ALL_KATAKANA_GROUP_IDS)
const ALL_HIRAGANA_GROUP_MATCHER = createWordGroupMatcher(ALL_HIRAGANA_GROUP_IDS)
const ALL_KATAKANA_GROUP_MATCHER = createWordGroupMatcher(ALL_KATAKANA_GROUP_IDS)
const NORMALIZED_BLACKLIST = blacklist
  .map(term => term.trim().toLowerCase())
  .filter(Boolean)
const escapeRegExp = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const BLACKLIST_PATTERN = NORMALIZED_BLACKLIST.length > 0
  ? new RegExp(NORMALIZED_BLACKLIST.map(escapeRegExp).join("|"), "i")
  : null

export type SanitizedWordSets = Pick<WordSets, "hiraganaWords" | "katakanaWords" | "bothForms">

/** The 10 foundational gojūon hiragana rows (46 basic characters, excluding dakuten and yōon). */
export const BASIC_HIRAGANA_GROUP_IDS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "h7",
  "h8",
  "h9",
  "h10",
] as const

const BASIC_HIRAGANA_GROUP_SET: ReadonlySet<string> = new Set(BASIC_HIRAGANA_GROUP_IDS)

export function isBasicHiraganaSelection(selectedGroups: readonly string[]): boolean {
  if (selectedGroups.length !== BASIC_HIRAGANA_GROUP_IDS.length) return false
  const unique = new Set(selectedGroups)
  if (unique.size !== BASIC_HIRAGANA_GROUP_IDS.length) return false
  for (const id of unique) {
    if (!BASIC_HIRAGANA_GROUP_SET.has(id)) return false
  }
  return true
}

/** Advanced groups and length apply only while the Custom subject is active. */
export function resolvePracticeFilter(mode: GameMode, customFilter: WordFilter, groups: CharacterGroup[]): WordFilter {
  if (mode === "custom") return customFilter
  return {
    selectedGroups: groups.filter(group => mode === "both" || group.type === mode).map(group => group.id),
    minLength: 3,
    maxLength: 6,
  }
}

export const buildFilterKey = (type: GameMode, filter: WordFilter | undefined, lang: string, isMobile: boolean) => {
  if (!filter) return `${type}:${lang}:${isMobile ? "mobile" : "desktop"}:none`
  const sortedGroups = [...filter.selectedGroups].sort()
  return `${type}:${lang}:${isMobile ? "mobile" : "desktop"}:${filter.minLength}-${filter.maxLength}:${sortedGroups.join("|")}`
}

export const clampWordsetForMobile = (words: JapaneseWord[], mobile: boolean, random: () => number = Math.random) => {
  if (!mobile || words.length <= MOBILE_WORDSET_MAX) return words
  const sample: JapaneseWord[] = new Array(MOBILE_WORDSET_MAX)
  const swaps = new Map<number, number>()
  const length = words.length
  for (let i = 0; i < MOBILE_WORDSET_MAX; i += 1) {
    const j = i + Math.floor(random() * (length - i))
    const valueAtI = swaps.get(i) ?? i
    const valueAtJ = swaps.get(j) ?? j
    sample[i] = words[valueAtJ]!
    if (j !== i) {
      swaps.set(j, valueAtI)
    }
  }
  return sample
}

export const isMeaningBlacklisted = (meaning?: string) => {
  if (!meaning || !BLACKLIST_PATTERN) return false
  return BLACKLIST_PATTERN.test(meaning)
}

function sanitizeWordArray(words: JapaneseWord[]): JapaneseWord[] {
  let clean: JapaneseWord[] | null = null
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!
    if (!word.romaji.trim() || isMeaningBlacklisted(word.meaning)) {
      if (!clean) clean = words.slice(0, i)
    } else if (clean) {
      clean.push(word)
    }
  }
  return clean ?? words
}

export function sanitizeWordSets(wordSets: WordSets): SanitizedWordSets {
  return {
    hiraganaWords: sanitizeWordArray(wordSets.hiraganaWords),
    katakanaWords: sanitizeWordArray(wordSets.katakanaWords),
    bothForms: wordSets.bothForms ? sanitizeWordArray(wordSets.bothForms) : undefined,
  }
}

type LengthBuckets = (JapaneseWord[] | undefined)[]

interface ScriptSpillCacheEntry {
  epoch: number
  hiraganaFromKatakana?: JapaneseWord[]
  katakanaFromHiragana?: JapaneseWord[]
}

const lengthBucketCache = new WeakMap<SanitizedWordSets, WeakMap<readonly JapaneseWord[], LengthBuckets>>()
const bucketSourcePool = new WeakMap<readonly JapaneseWord[], readonly JapaneseWord[]>()
const poolGroupBitmaskCache = new WeakMap<readonly JapaneseWord[], PoolGroupBitmasks | null>()
const scriptSpillCache = new WeakMap<SanitizedWordSets, ScriptSpillCacheEntry>()

function buildCrossScriptSpillPool(
  otherPool: readonly JapaneseWord[],
  matcher: WordGroupMatcher,
): JapaneseWord[] {
  const isLazyPool = isLazyDerivedGroupPool(otherPool)
  const spill: JapaneseWord[] = []
  for (let i = 0; i < otherPool.length; i += 1) {
    const word = otherPool[i]!
    if (matcher(word, isLazyPool)) {
      spill.push(word)
    }
  }
  if (isLazyPool && spill.length > 0) {
    bucketSourcePool.set(spill, bucketSourcePool.get(otherPool) ?? otherPool)
  }
  return spill
}

function getCrossScriptSpillPool(
  wordSets: SanitizedWordSets,
  scriptScope: "hiragana" | "katakana",
): JapaneseWord[] {
  const epoch = getOverriddenGroupWordCount()
  let entry = scriptSpillCache.get(wordSets)
  if (!entry || entry.epoch !== epoch) {
    entry = { epoch }
    scriptSpillCache.set(wordSets, entry)
  }
  if (scriptScope === "hiragana") {
    if (entry.hiraganaFromKatakana !== undefined) {
      return entry.hiraganaFromKatakana
    }
    const otherPool = wordSets.katakanaWords
    const spill = buildCrossScriptSpillPool(otherPool, ALL_HIRAGANA_GROUP_MATCHER)
    if (!isLazyDerivedGroupPool(otherPool) || !hasPoolOverriddenGroups(otherPool)) {
      entry.hiraganaFromKatakana = spill
    }
    return spill
  }
  if (entry.katakanaFromHiragana !== undefined) {
    return entry.katakanaFromHiragana
  }
  const otherPool = wordSets.hiraganaWords
  const spill = buildCrossScriptSpillPool(otherPool, ALL_KATAKANA_GROUP_MATCHER)
  if (!isLazyDerivedGroupPool(otherPool) || !hasPoolOverriddenGroups(otherPool)) {
    entry.katakanaFromHiragana = spill
  }
  return spill
}

function getPoolGroupBitmasks(pool: readonly JapaneseWord[]): PoolGroupBitmasks | null {
  const cached = poolGroupBitmaskCache.get(pool)
  if (cached !== undefined) {
    if (cached === null || isPoolGroupBitmasksCurrent(cached)) return cached
  }
  const built = buildPoolGroupBitmasks(pool)
  poolGroupBitmaskCache.set(pool, built)
  return built
}

function getSelectedScriptScope(selectedGroups: readonly string[]): "hiragana" | "katakana" | "mixed" {
  let hasHiragana = false
  let hasKatakana = false
  for (let i = 0; i < selectedGroups.length; i += 1) {
    const id = selectedGroups[i]!
    if (HIRAGANA_GROUP_ID_SET.has(id)) {
      hasHiragana = true
      if (hasKatakana) return "mixed"
    } else if (KATAKANA_GROUP_ID_SET.has(id)) {
      hasKatakana = true
      if (hasHiragana) return "mixed"
    } else {
      return "mixed"
    }
  }
  if (hasHiragana) return "hiragana"
  if (hasKatakana) return "katakana"
  return "mixed"
}

export function isPoolLazyDerivedGroups(pool: readonly JapaneseWord[]): boolean {
  return isLazyDerivedGroupPool(bucketSourcePool.get(pool) ?? pool)
}

function getPoolLengthBuckets(wordSets: SanitizedWordSets, pool: readonly JapaneseWord[]): LengthBuckets {
  let perPool = lengthBucketCache.get(wordSets)
  if (!perPool) {
    perPool = new WeakMap<readonly JapaneseWord[], LengthBuckets>()
    lengthBucketCache.set(wordSets, perPool)
  }
  let buckets = perPool.get(pool)
  if (buckets !== undefined) return buckets

  buckets = []
  const sourcePool = bucketSourcePool.get(pool) ?? pool
  for (let i = 0; i < pool.length; i += 1) {
    const word = pool[i]!
    const len = word.kana.length
    let bucket = buckets[len]
    if (bucket === undefined) {
      bucket = []
      buckets[len] = bucket
      bucketSourcePool.set(bucket, sourcePool)
    }
    bucket.push(word)
  }
  perPool.set(pool, buckets)
  return buckets
}

export function getLengthBucketedPools(
  wordSets: SanitizedWordSets,
  pools: readonly (readonly JapaneseWord[])[],
  filter?: WordFilter,
): readonly (readonly JapaneseWord[])[] {
  if (!filter) return pools
  if (filter.minLength > filter.maxLength) return []
  const minLen = Math.max(0, filter.minLength)
  const maxLen = filter.maxLength
  const sliced: (readonly JapaneseWord[])[] = []
  for (let p = 0; p < pools.length; p += 1) {
    const pool = pools[p]!
    if (pool.length === 0) continue
    const buckets = getPoolLengthBuckets(wordSets, pool)
    const upper = Math.min(maxLen, buckets.length - 1)
    for (let len = minLen; len <= upper; len += 1) {
      const bucket = buckets[len]
      if (bucket !== undefined && bucket.length > 0) {
        sliced.push(bucket)
      }
    }
  }
  return sliced
}

export function selectWordPools(
  wordSets: SanitizedWordSets,
  type: GameMode,
  filter?: WordFilter,
): JapaneseWord[][] {
  if (type === "hiragana") return [wordSets.hiraganaWords]
  if (type === "katakana") return [wordSets.katakanaWords]
  if (type === "custom" && filter && filter.selectedGroups.length > 0) {
    const scriptScope = getSelectedScriptScope(filter.selectedGroups)
    if (scriptScope === "hiragana") {
      const spill = getCrossScriptSpillPool(wordSets, "hiragana")
      const pools: JapaneseWord[][] = spill.length > 0
        ? [wordSets.hiraganaWords, spill]
        : [wordSets.hiraganaWords]
      if (!hasLazyDerivedBothForms(wordSets) && wordSets.bothForms) {
        pools.push(wordSets.bothForms)
      }
      return pools
    }
    if (scriptScope === "katakana") {
      const spill = getCrossScriptSpillPool(wordSets, "katakana")
      const pools: JapaneseWord[][] = spill.length > 0
        ? [wordSets.katakanaWords, spill]
        : [wordSets.katakanaWords]
      if (!hasLazyDerivedBothForms(wordSets) && wordSets.bothForms) {
        pools.push(wordSets.bothForms)
      }
      return pools
    }
  }
  if (hasLazyDerivedBothForms(wordSets)) {
    return [wordSets.hiraganaWords, wordSets.katakanaWords]
  }
  return wordSets.bothForms
    ? [wordSets.hiraganaWords, wordSets.katakanaWords, wordSets.bothForms]
    : [wordSets.hiraganaWords, wordSets.katakanaWords]
}

export function selectWordPool(wordSets: WordSets, type: GameMode): JapaneseWord[] {
  const { hiraganaWords, katakanaWords, bothForms } = wordSets
  if (type === "hiragana") return hiraganaWords
  if (type === "katakana") return katakanaWords
  return [...hiraganaWords, ...katakanaWords, ...(bothForms ?? [])]
}

export interface FilterWordPoolsOptions {
  skipBlacklist?: boolean
  matchesGroups?: WordGroupMatcher | null
  skipLengthCheck?: boolean
  mobile?: boolean
  maxResults?: number
  random?: () => number
  predicate?: (word: JapaneseWord) => boolean
}

export function filterWordPools(
  pools: readonly (readonly JapaneseWord[])[],
  filter?: WordFilter,
  options?: FilterWordPoolsOptions,
): JapaneseWord[] {
  if (filter && (filter.selectedGroups.length === 0 || filter.minLength > filter.maxLength)) return []
  const limit = options?.maxResults !== undefined
    ? options.maxResults
    : (options?.mobile ? MOBILE_WORDSET_MAX : undefined)
  if (limit !== undefined && limit <= 0) return []

  const matchesGroups = options?.matchesGroups !== undefined
    ? options.matchesGroups
    : (filter ? createWordGroupMatcher(filter.selectedGroups) : null)
  const matcherBitmask = matchesGroups ? getWordGroupMatcherBitmask(matchesGroups) : undefined
  if (matcherBitmask?.empty) return []
  const skipBlacklist = options?.skipBlacklist ?? false
  const skipLengthCheck = options?.skipLengthCheck ?? false
  const predicate = options?.predicate
  const minLength = filter?.minLength
  const maxLength = filter?.maxLength
  const filtered: JapaneseWord[] = []

  if (limit !== undefined) {
    const random = options?.random ?? Math.random
    let matchedCount = 0
    for (let p = 0; p < pools.length; p += 1) {
      const pool = pools[p]!
      const isLazyPool = matchesGroups !== null && isPoolLazyDerivedGroups(pool)
      if (isLazyPool && matcherBitmask !== undefined) {
        if (matcherBitmask.allDictionaryGroupsSelected) {
          if (!hasPoolOverriddenGroups(pool)) {
            for (let i = 0; i < pool.length; i += 1) {
              const word = pool[i]!
              if (!skipLengthCheck && filter && (word.kana.length < minLength! || word.kana.length > maxLength!)) {
                continue
              }
              if (!skipBlacklist && isMeaningBlacklisted(word.meaning)) {
                continue
              }
              if (predicate && !predicate(word)) {
                continue
              }
              if (filtered.length < limit) {
                filtered.push(word)
              } else {
                const j = Math.floor(random() * (matchedCount + 1))
                if (j < limit) {
                  filtered[j] = word
                }
              }
              matchedCount += 1
            }
            continue
          }
        } else {
          const masks = getPoolGroupBitmasks(pool)
          if (masks !== null) {
            const loArr = masks.lo
            const hiArr = masks.hi
            const disallowedLo = matcherBitmask.disallowedLo
            const disallowedHi = matcherBitmask.disallowedHi
            for (let i = 0; i < pool.length; i += 1) {
              if (((loArr[i]! & disallowedLo) | (hiArr[i]! & disallowedHi)) !== 0) {
                continue
              }
              const word = pool[i]!
              if (!skipLengthCheck && filter && (word.kana.length < minLength! || word.kana.length > maxLength!)) {
                continue
              }
              if (!skipBlacklist && isMeaningBlacklisted(word.meaning)) {
                continue
              }
              if (predicate && !predicate(word)) {
                continue
              }
              if (filtered.length < limit) {
                filtered.push(word)
              } else {
                const j = Math.floor(random() * (matchedCount + 1))
                if (j < limit) {
                  filtered[j] = word
                }
              }
              matchedCount += 1
            }
            continue
          }
        }
      }
      for (let i = 0; i < pool.length; i += 1) {
        const word = pool[i]!
        if (!skipLengthCheck && filter && (word.kana.length < minLength! || word.kana.length > maxLength!)) {
          continue
        }
        if (matchesGroups && !matchesGroups(word, isLazyPool)) {
          continue
        }
        if (!skipBlacklist && isMeaningBlacklisted(word.meaning)) {
          continue
        }
        if (predicate && !predicate(word)) {
          continue
        }
        if (filtered.length < limit) {
          filtered.push(word)
        } else {
          const j = Math.floor(random() * (matchedCount + 1))
          if (j < limit) {
            filtered[j] = word
          }
        }
        matchedCount += 1
      }
    }
    return filtered
  }

  for (let p = 0; p < pools.length; p += 1) {
    const pool = pools[p]!
    const isLazyPool = matchesGroups !== null && isPoolLazyDerivedGroups(pool)
    if (isLazyPool && matcherBitmask !== undefined) {
      if (matcherBitmask.allDictionaryGroupsSelected) {
        if (!hasPoolOverriddenGroups(pool)) {
          for (let i = 0; i < pool.length; i += 1) {
            const word = pool[i]!
            if (!skipLengthCheck && filter && (word.kana.length < minLength! || word.kana.length > maxLength!)) {
              continue
            }
            if (!skipBlacklist && isMeaningBlacklisted(word.meaning)) {
              continue
            }
            if (predicate && !predicate(word)) {
              continue
            }
            filtered.push(word)
          }
          continue
        }
      } else {
        const masks = getPoolGroupBitmasks(pool)
        if (masks !== null) {
          const loArr = masks.lo
          const hiArr = masks.hi
          const disallowedLo = matcherBitmask.disallowedLo
          const disallowedHi = matcherBitmask.disallowedHi
          for (let i = 0; i < pool.length; i += 1) {
            if (((loArr[i]! & disallowedLo) | (hiArr[i]! & disallowedHi)) !== 0) {
              continue
            }
            const word = pool[i]!
            if (!skipLengthCheck && filter && (word.kana.length < minLength! || word.kana.length > maxLength!)) {
              continue
            }
            if (!skipBlacklist && isMeaningBlacklisted(word.meaning)) {
              continue
            }
            if (predicate && !predicate(word)) {
              continue
            }
            filtered.push(word)
          }
          continue
        }
      }
    }
    for (let i = 0; i < pool.length; i += 1) {
      const word = pool[i]!
      if (!skipLengthCheck && filter && (word.kana.length < minLength! || word.kana.length > maxLength!)) {
        continue
      }
      if (matchesGroups && !matchesGroups(word, isLazyPool)) {
        continue
      }
      if (!skipBlacklist && isMeaningBlacklisted(word.meaning)) {
        continue
      }
      if (predicate && !predicate(word)) {
        continue
      }
      filtered.push(word)
    }
  }

  return filtered
}

export function filterWordPool(words: JapaneseWord[], filter?: WordFilter): JapaneseWord[] {
  return filterWordPools([words], filter)
}
