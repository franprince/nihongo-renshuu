/** Lossless compact wire encoding (v2 with v1 decode compatibility) for published static wordset assets. */
import type { JapaneseWord } from "@/types/japanese"
import type { KanaDictionary, KanaGroup } from "@/types/kana"
import kanaDictionaryData from "../shared/kanaDictionary.json"
import { buildKanaRomajiMap } from "../shared/kana-dictionary-loader"
import { buildKanaRomajiTables, convertKanaWithTables, hasRomajiWithTables } from "../shared/romaji"
import type { WordSets } from "./contracts"
import { WordsetError } from "./errors"

export const COMPACT_WORDSET_V1_FORMAT = "compact-v1" as const
export const COMPACT_WORDSET_V2_FORMAT = "compact-v2" as const
export const COMPACT_WORDSET_BINARY_FORMAT = "compact-bin-v1" as const
export const EMPTY_ROMAJI_KANA_RE = /^[ゝゞゐゑヽヾヰヱー]$/

type CompactV2WordTuple =
  | [string]
  | [string, string | null]
  | [string, string | null, string | null]
  | [string, string | null, string | null, string | null]
  | [string, string | null, string | null, string | null, 0 | 1 | null]
  | [string, string | null, string | null, string | null, 0 | 1 | null, string[], number?]

export interface CompactV2WordsetPayload {
  format: typeof COMPACT_WORDSET_V2_FORMAT
  version: number
  hiraganaWords: CompactV2WordTuple[]
  katakanaWords: CompactV2WordTuple[]
  deriveBothForms?: true
  bothForms?: CompactV2WordTuple[]
}

const KANA_START = 0x3040
const KANA_RANGE = 0xc0 // 0x3040..0x30ff

const groupIds: string[] = []
const groupIdToIndex = new Map<string, number>()
let allGroupsLo = 0
let allGroupsHi = 0
const singleGroupLo = new Uint32Array(KANA_RANGE)
const singleGroupHi = new Uint32Array(KANA_RANGE)
const isSecondKanaChar = new Uint8Array(KANA_RANGE)
const multiGroupMap = new Map<number, [number, number]>()

const dictionary = kanaDictionaryData as unknown as KanaDictionary
for (const groups of Object.values(dictionary) as Record<string, KanaGroup>[]) {
  for (const [groupId, group] of Object.entries(groups)) {
    const idx = groupIds.length
    groupIds.push(groupId)
    groupIdToIndex.set(groupId, idx)
    const loBit = idx < 32 ? (1 << idx) >>> 0 : 0
    const hiBit = idx >= 32 ? (1 << (idx - 32)) >>> 0 : 0
    allGroupsLo = (allGroupsLo | loBit) >>> 0
    allGroupsHi = (allGroupsHi | hiBit) >>> 0
    for (const ch of Object.keys(group.characters)) {
      if (ch.length === 1) {
        const off = ch.charCodeAt(0) - KANA_START
        if (off >= 0 && off < KANA_RANGE) {
          singleGroupLo[off] = (singleGroupLo[off]! | loBit) >>> 0
          singleGroupHi[off] = (singleGroupHi[off]! | hiBit) >>> 0
        }
      } else if (ch.length === 2) {
        const c1 = ch.charCodeAt(0)
        const c2 = ch.charCodeAt(1)
        const off2 = c2 - KANA_START
        if (off2 >= 0 && off2 < KANA_RANGE) isSecondKanaChar[off2] = 1
        const key = (c1 << 16) | c2
        const prev = multiGroupMap.get(key)
        if (prev) {
          prev[0] = (prev[0] | loBit) >>> 0
          prev[1] = (prev[1] | hiBit) >>> 0
        } else {
          multiGroupMap.set(key, [loBit, hiBit])
        }
      }
    }
  }
}

const romajiTables = buildKanaRomajiTables(buildKanaRomajiMap(dictionary))

function hasDerivedRomaji(text: string): boolean {
  return hasRomajiWithTables(text, romajiTables)
}

export function deriveWordGroups(kana: string): string[] {
  let lo = 0
  let hi = 0
  const len = kana.length
  for (let i = 0; i < len; i += 1) {
    const c1 = kana.charCodeAt(i)
    const off1 = c1 - KANA_START
    if (off1 >= 0 && off1 < KANA_RANGE) {
      lo |= singleGroupLo[off1]!
      hi |= singleGroupHi[off1]!
      if (i + 1 < len) {
        const c2 = kana.charCodeAt(i + 1)
        const off2 = c2 - KANA_START
        if (off2 >= 0 && off2 < KANA_RANGE && isSecondKanaChar[off2]) {
          const m = multiGroupMap.get((c1 << 16) | c2)
          if (m) {
            lo |= m[0]
            hi |= m[1]
          }
        }
      }
    }
  }
  const out: string[] = []
  while (lo !== 0) {
    const lsb = lo & -lo
    out.push(groupIds[31 - Math.clz32(lsb)]!)
    lo ^= lsb
  }
  while (hi !== 0) {
    const lsb = hi & -hi
    out.push(groupIds[32 + (31 - Math.clz32(lsb))]!)
    hi ^= lsb
  }
  return out
}

function deriveWordRomaji(text: string): string {
  return convertKanaWithTables(text, romajiTables)
}

function kataToHira(text: string): string {
  let out = ""
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    out += code >= 0x30a0 && code <= 0x30ff ? String.fromCharCode(code - 0x60) : text[i]
  }
  return out
}

export function deriveBothForms(hiraganaWords: JapaneseWord[], katakanaWords: JapaneseWord[]): JapaneseWord[] {
  const hiraSet = new Set<string>()
  for (let i = 0; i < hiraganaWords.length; i += 1) {
    hiraSet.add(hiraganaWords[i]!.kana)
  }
  const result: JapaneseWord[] = []
  for (let i = 0; i < katakanaWords.length; i += 1) {
    const word = katakanaWords[i]!
    if (hiraSet.has(kataToHira(word.kana))) {
      result.push(word)
    }
  }
  return result
}

const arraysEqual = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

const wordsEqual = (a: JapaneseWord, b: JapaneseWord): boolean =>
  a.kana === b.kana &&
  a.romaji === b.romaji &&
  a.type === b.type &&
  a.meaning === b.meaning &&
  a.kanji === b.kanji &&
  a.length === b.length &&
  arraysEqual(a.groups, b.groups)

const wordListsEqual = (a: JapaneseWord[], b: JapaneseWord[]): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (!wordsEqual(a[i]!, b[i]!)) return false
  }
  return true
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const isCompactWordset = (value: unknown): boolean =>
  isRecord(value) && (value.format === COMPACT_WORDSET_V2_FORMAT || value.format === COMPACT_WORDSET_V1_FORMAT)

export function encodeCompactWordset(data: WordSets): CompactV2WordsetPayload {
  const encodeEntry = (word: JapaneseWord, defaultType: "hiragana" | "katakana"): CompactV2WordTuple => {
    const derivedRomaji = deriveWordRomaji(word.kana)
    const derivedGroups = deriveWordGroups(word.kana)
    const hasRomajiOverride = word.romaji !== derivedRomaji
    const hasTypeOverride = word.type !== defaultType
    const hasGroupsOverride = !arraysEqual(word.groups, derivedGroups)
    const hasKanji = word.kanji !== undefined
    const hasMeaning = word.meaning !== undefined

    if (word.length !== undefined) {
      return [word.kana, word.meaning ?? null, word.kanji ?? null, word.romaji, word.type === "katakana" ? 1 : 0, word.groups, word.length]
    }
    if (hasGroupsOverride) {
      return [
        word.kana,
        word.meaning ?? null,
        word.kanji ?? null,
        hasRomajiOverride ? word.romaji : null,
        hasTypeOverride ? (word.type === "katakana" ? 1 : 0) : null,
        word.groups,
      ]
    }
    if (hasTypeOverride) {
      return [
        word.kana,
        word.meaning ?? null,
        word.kanji ?? null,
        hasRomajiOverride ? word.romaji : null,
        word.type === "katakana" ? 1 : 0,
      ]
    }
    if (hasRomajiOverride) {
      return [word.kana, word.meaning ?? null, word.kanji ?? null, word.romaji]
    }
    if (hasKanji) {
      return [word.kana, word.meaning ?? null, word.kanji ?? null]
    }
    if (hasMeaning) {
      return [word.kana, word.meaning ?? null]
    }
    return [word.kana]
  }

  const payload: CompactV2WordsetPayload = {
    format: COMPACT_WORDSET_V2_FORMAT,
    version: data.version,
    hiraganaWords: data.hiraganaWords.map(word => encodeEntry(word, "hiragana")),
    katakanaWords: data.katakanaWords.map(word => encodeEntry(word, "katakana")),
  }

  if (data.bothForms !== undefined) {
    const derived = deriveBothForms(data.hiraganaWords, data.katakanaWords)
    if (wordListsEqual(data.bothForms, derived)) {
      payload.deriveBothForms = true
    } else {
      payload.bothForms = data.bothForms.map(word => encodeEntry(word, "katakana"))
    }
  }

  return payload
}

function decodeV1WordList(
  rawList: unknown,
  groupTable: string[],
  defaultType: "hiragana" | "katakana",
): JapaneseWord[] {
  if (!Array.isArray(rawList)) throw new WordsetError("validation")

  const words: JapaneseWord[] = new Array(rawList.length)
  for (let i = 0; i < rawList.length; i += 1) {
    const tuple = rawList[i]
    if (!Array.isArray(tuple) || tuple.length < 3 || tuple.length > 6) {
      throw new WordsetError("validation")
    }

    const [kana, romaji, groupIndexes, meaning, kanji, typeFlag] = tuple
    if (
      typeof kana !== "string" ||
      !kana.trim() ||
      typeof romaji !== "string" ||
      !Array.isArray(groupIndexes) ||
      (!romaji.trim() && !(romaji === "" && EMPTY_ROMAJI_KANA_RE.test(kana) && groupIndexes.length === 0))
    ) {
      throw new WordsetError("validation")
    }

    const groups: string[] = new Array(groupIndexes.length)
    for (let g = 0; g < groupIndexes.length; g += 1) {
      const idx = groupIndexes[g]
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= groupTable.length) {
        throw new WordsetError("validation")
      }
      groups[g] = groupTable[idx]!
    }

    if (meaning !== undefined && meaning !== null && typeof meaning !== "string") {
      throw new WordsetError("validation")
    }
    if (kanji !== undefined && kanji !== null && typeof kanji !== "string") {
      throw new WordsetError("validation")
    }

    let type: "hiragana" | "katakana" = defaultType
    if (typeFlag !== undefined) {
      if (typeFlag !== 0 && typeFlag !== 1) throw new WordsetError("validation")
      type = typeFlag === 1 ? "katakana" : "hiragana"
    }

    const word: JapaneseWord = { kana, romaji, type, groups }
    if (typeof meaning === "string") word.meaning = meaning
    if (typeof kanji === "string") word.kanji = kanji
    words[i] = word
  }

  return words
}

// Share descriptors across the corpus so unaccessed entries do not allocate closures.
const lazyDerivedGroupPools = new WeakSet<readonly JapaneseWord[]>()
const lazyBinaryWordLists = new WeakSet<readonly JapaneseWord[]>()
const overriddenGroupWords = new WeakSet<JapaneseWord>()
interface MaterializedGroupEntry {
  readonly ref: WeakRef<JapaneseWord>
  readonly expected: string[]
  readonly snapshot: string[]
}
const materializedDerivedGroups = new WeakMap<JapaneseWord, MaterializedGroupEntry>()
const materializedGroupEntries: MaterializedGroupEntry[] = []
let overriddenGroupWordCount = 0

function markOverriddenGroupWord(word: JapaneseWord): void {
  materializedDerivedGroups.delete(word)
  if (!overriddenGroupWords.has(word)) {
    overriddenGroupWords.add(word)
    overriddenGroupWordCount += 1
  }
}

function isWordGroupOverridden(word: JapaneseWord): boolean {
  if (overriddenGroupWordCount > 0 && overriddenGroupWords.has(word)) {
    return true
  }
  if (materializedGroupEntries.length === 0) {
    return false
  }
  const entry = materializedDerivedGroups.get(word)
  if (entry !== undefined && (word.groups !== entry.expected || !arraysEqual(word.groups, entry.snapshot))) {
    markOverriddenGroupWord(word)
    return true
  }
  return false
}

function syncMaterializedGroupOverrides(): void {
  if (materializedGroupEntries.length === 0) return
  let write = 0
  for (let i = 0; i < materializedGroupEntries.length; i += 1) {
    const entry = materializedGroupEntries[i]!
    const word = entry.ref.deref()
    if (word === undefined) continue
    if (overriddenGroupWords.has(word)) continue
    if (word.groups !== entry.expected || !arraysEqual(word.groups, entry.snapshot)) {
      markOverriddenGroupWord(word)
      continue
    }
    materializedGroupEntries[write] = entry
    write += 1
  }
  materializedGroupEntries.length = write
}

function lazyField<T>(
  key: string,
  derive: (kana: string) => T,
  hooks?: {
    onRead?: (target: JapaneseWord, value: T) => void
    onSet?: (target: JapaneseWord, value: T) => void
  },
): PropertyDescriptor {
  return {
    configurable: true,
    enumerable: true,
    get(this: JapaneseWord) {
      const value = derive(this.kana)
      Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true })
      hooks?.onRead?.(this, value)
      return value
    },
    set(this: JapaneseWord, value: T) {
      Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true })
      hooks?.onSet?.(this, value)
    },
  }
}

const lazyRomaji = lazyField("romaji", deriveWordRomaji)
const lazyGroups = lazyField("groups", deriveWordGroups, {
  onRead(target, value) {
    if (!overriddenGroupWords.has(target)) {
      const entry: MaterializedGroupEntry = {
        ref: new WeakRef(target),
        expected: value,
        snapshot: value.slice(),
      }
      materializedDerivedGroups.set(target, entry)
      materializedGroupEntries.push(entry)
    }
  },
  onSet(target) {
    markOverriddenGroupWord(target)
  },
})

export const compactWordPrototype = Object.defineProperties(
  {},
  {
    romaji: lazyRomaji,
    groups: lazyGroups,
  },
)

export type WordGroupMatcher = (word: JapaneseWord, assumeLazyGroups?: boolean) => boolean

export interface WordGroupMatcherBitmask {
  readonly disallowedLo: number
  readonly disallowedHi: number
  readonly allDictionaryGroupsSelected: boolean
  readonly empty: boolean
}

export interface PoolGroupBitmasks {
  readonly lo: Uint32Array
  readonly hi: Uint32Array
  readonly epoch: number
}

const matcherBitmasks = new WeakMap<WordGroupMatcher, WordGroupMatcherBitmask>()
const poolOverrideCheckCache = new WeakMap<readonly JapaneseWord[], { epoch: number; hasOverrides: boolean }>()

export function isLazyDerivedGroupPool(pool: readonly JapaneseWord[]): boolean {
  return lazyDerivedGroupPools.has(pool)
}

export function isLazyBinaryWordList(pool: readonly JapaneseWord[]): boolean {
  return lazyBinaryWordLists.has(pool)
}

export function getOverriddenGroupWordCount(): number {
  syncMaterializedGroupOverrides()
  return overriddenGroupWordCount
}

export function hasPoolOverriddenGroups(pool: readonly JapaneseWord[]): boolean {
  syncMaterializedGroupOverrides()
  const epoch = overriddenGroupWordCount
  if (epoch === 0) return false
  const cached = poolOverrideCheckCache.get(pool)
  if (cached !== undefined && cached.epoch === epoch) {
    return cached.hasOverrides
  }
  let hasOverrides = false
  for (let i = 0; i < pool.length; i += 1) {
    if (overriddenGroupWords.has(pool[i]!)) {
      hasOverrides = true
      break
    }
  }
  poolOverrideCheckCache.set(pool, { epoch, hasOverrides })
  return hasOverrides
}

export function getWordGroupMatcherBitmask(matcher: WordGroupMatcher): WordGroupMatcherBitmask | undefined {
  return matcherBitmasks.get(matcher)
}

export function isPoolGroupBitmasksCurrent(masks: PoolGroupBitmasks): boolean {
  syncMaterializedGroupOverrides()
  return masks.epoch === overriddenGroupWordCount
}

export function buildPoolGroupBitmasks(pool: readonly JapaneseWord[]): PoolGroupBitmasks | null {
  syncMaterializedGroupOverrides()
  const epoch = overriddenGroupWordCount
  const count = pool.length
  const loArr = new Uint32Array(count)
  const hiArr = new Uint32Array(count)
  for (let p = 0; p < count; p += 1) {
    const word = pool[p]!
    if (epoch > 0 && overriddenGroupWords.has(word)) {
      return null
    }
    const kana = word.kana
    const len = kana.length
    let lo = 0
    let hi = 0
    for (let i = 0; i < len; i += 1) {
      const c1 = kana.charCodeAt(i)
      const off1 = c1 - KANA_START
      if (off1 >= 0 && off1 < KANA_RANGE) {
        lo |= singleGroupLo[off1]!
        hi |= singleGroupHi[off1]!
        if (i + 1 < len) {
          const c2 = kana.charCodeAt(i + 1)
          const off2 = c2 - KANA_START
          if (off2 >= 0 && off2 < KANA_RANGE && isSecondKanaChar[off2]) {
            const m = multiGroupMap.get((c1 << 16) | c2)
            if (m) {
              lo |= m[0]
              hi |= m[1]
            }
          }
        }
      }
    }
    loArr[p] = lo
    hiArr[p] = hi
  }
  return { lo: loArr, hi: hiArr, epoch }
}

export function hasLazyDerivedGroups(word: JapaneseWord): boolean {
  const proto = Object.getPrototypeOf(word)
  if (proto === compactWordPrototype) {
    return !Object.hasOwn(word, "groups")
  }
  const ownDescriptor = Object.getOwnPropertyDescriptor(word, "groups")
  if (ownDescriptor !== undefined) {
    return ownDescriptor.get === lazyGroups.get
  }
  if (proto === Object.prototype || proto === null) {
    return false
  }
  return Object.getOwnPropertyDescriptor(proto, "groups")?.get === lazyGroups.get
}

export function createWordGroupMatcher(selectedGroups: readonly string[]): WordGroupMatcher {
  if (selectedGroups.length === 0) {
    const emptyMatcher: WordGroupMatcher = () => false
    matcherBitmasks.set(emptyMatcher, {
      disallowedLo: ~0,
      disallowedHi: ~0,
      allDictionaryGroupsSelected: false,
      empty: true,
    })
    return emptyMatcher
  }
  const selectedGroupSet = new Set(selectedGroups)
  let allowedLo = 0
  let allowedHi = 0
  for (let i = 0; i < selectedGroups.length; i += 1) {
    const idx = groupIdToIndex.get(selectedGroups[i]!)
    if (idx !== undefined) {
      if (idx < 32) {
        allowedLo = (allowedLo | (1 << idx)) >>> 0
      } else {
        allowedHi = (allowedHi | (1 << (idx - 32))) >>> 0
      }
    }
  }
  const allDictionaryGroupsSelected = allowedLo === allGroupsLo && allowedHi === allGroupsHi
  const disallowedLo = ~allowedLo
  const disallowedHi = ~allowedHi
  const disallowedSingleChar = allDictionaryGroupsSelected ? null : new Uint8Array(KANA_RANGE)
  if (disallowedSingleChar !== null) {
    for (let off = 0; off < KANA_RANGE; off += 1) {
      if (((singleGroupLo[off]! & disallowedLo) | (singleGroupHi[off]! & disallowedHi)) !== 0) {
        disallowedSingleChar[off] = 1
      }
    }
  }

  const matchByKana = (word: JapaneseWord): boolean => {
    if (allDictionaryGroupsSelected) return true
    const kana = word.kana
    const len = kana.length
    for (let i = 0; i < len; i += 1) {
      const c1 = kana.charCodeAt(i)
      const off1 = c1 - KANA_START
      if (off1 >= 0 && off1 < KANA_RANGE) {
        if (disallowedSingleChar![off1] !== 0) {
          return false
        }
        if (i + 1 < len) {
          const c2 = kana.charCodeAt(i + 1)
          const off2 = c2 - KANA_START
          if (off2 >= 0 && off2 < KANA_RANGE && isSecondKanaChar[off2]) {
            const m = multiGroupMap.get((c1 << 16) | c2)
            if (m && (((m[0] & disallowedLo) | (m[1] & disallowedHi)) !== 0)) {
              return false
            }
          }
        }
      }
    }
    return true
  }

  const matcher: WordGroupMatcher = (word: JapaneseWord, assumeLazyGroups = false): boolean => {
    if (
      (assumeLazyGroups && !isWordGroupOverridden(word)) ||
      hasLazyDerivedGroups(word)
    ) {
      return matchByKana(word)
    }

    const groups = word.groups
    for (let g = 0; g < groups.length; g += 1) {
      if (!selectedGroupSet.has(groups[g]!)) {
        return false
      }
    }
    return true
  }
  matcherBitmasks.set(matcher, {
    disallowedLo,
    disallowedHi,
    allDictionaryGroupsSelected,
    empty: false,
  })
  return matcher
}

function createCompactWord(kana: string, type: JapaneseWord["type"], romaji?: string, groups?: string[]): JapaneseWord {
  const word = { kana, type } as JapaneseWord
  if (romaji === undefined) Object.defineProperty(word, "romaji", lazyRomaji)
  else word.romaji = romaji
  if (groups === undefined) Object.defineProperty(word, "groups", lazyGroups)
  else word.groups = groups
  return word
}

function createTransferWord(kana: string, type: JapaneseWord["type"], romaji?: string, groups?: string[]): TransferWord {
  const word: TransferWord = { kana, type }
  if (romaji !== undefined) word.romaji = romaji
  if (groups !== undefined) word.groups = groups
  return word
}

function decodeV2WordList(
  rawList: unknown,
  defaultType: "hiragana" | "katakana",
  plainWords: true,
): TransferWord[]
function decodeV2WordList(
  rawList: unknown,
  defaultType: "hiragana" | "katakana",
  plainWords?: false,
): JapaneseWord[]
function decodeV2WordList(
  rawList: unknown,
  defaultType: "hiragana" | "katakana",
  plainWords = false,
): TransferWord[] {
  if (!Array.isArray(rawList)) throw new WordsetError("validation")

  const words: TransferWord[] = new Array(rawList.length)
  for (let i = 0; i < rawList.length; i += 1) {
    const tuple = rawList[i]
    if (!Array.isArray(tuple) || tuple.length < 1 || tuple.length > 7) {
      throw new WordsetError("validation")
    }

    const [kana, meaning, kanji, romajiOverride, typeFlag, groupsOverride] = tuple
    if (typeof kana !== "string" || !kana.trim()) {
      throw new WordsetError("validation")
    }
    if (meaning !== undefined && meaning !== null && typeof meaning !== "string") {
      throw new WordsetError("validation")
    }
    if (kanji !== undefined && kanji !== null && typeof kanji !== "string") {
      throw new WordsetError("validation")
    }
    if (romajiOverride !== undefined && romajiOverride !== null && typeof romajiOverride !== "string") {
      throw new WordsetError("validation")
    }

    let type: "hiragana" | "katakana" = defaultType
    if (typeFlag !== undefined && typeFlag !== null) {
      if (typeFlag !== 0 && typeFlag !== 1) throw new WordsetError("validation")
      type = typeFlag === 1 ? "katakana" : "hiragana"
    }

    let explicitGroups: string[] | undefined
    if (groupsOverride !== undefined) {
      if (!Array.isArray(groupsOverride)) {
        throw new WordsetError("validation")
      }
      for (let g = 0; g < groupsOverride.length; g += 1) {
        if (typeof groupsOverride[g] !== "string") {
          throw new WordsetError("validation")
        }
      }
      explicitGroups = groupsOverride as string[]
    }

    let explicitRomaji: string | undefined
    if (typeof romajiOverride === "string") {
      if (
        !romajiOverride.trim() &&
        !(
          romajiOverride === "" &&
          EMPTY_ROMAJI_KANA_RE.test(kana) &&
          (explicitGroups !== undefined ? explicitGroups.length === 0 : deriveWordGroups(kana).length === 0)
        )
      ) {
        throw new WordsetError("validation")
      }
      explicitRomaji = romajiOverride
    } else if (!hasDerivedRomaji(kana)) {
      const derivedGroups = explicitGroups ?? deriveWordGroups(kana)
      if (!(EMPTY_ROMAJI_KANA_RE.test(kana) && derivedGroups.length === 0)) {
        throw new WordsetError("validation")
      }
      explicitRomaji = ""
      explicitGroups = derivedGroups
    }

    const word = plainWords
      ? createTransferWord(kana, type, explicitRomaji, explicitGroups)
      : createCompactWord(kana, type, explicitRomaji, explicitGroups)
    if (!plainWords && explicitGroups !== undefined && !arraysEqual(explicitGroups, deriveWordGroups(kana))) {
      markOverriddenGroupWord(word as JapaneseWord)
    }

    if (tuple.length === 7) {
      if (!Number.isSafeInteger(tuple[6]) || tuple[6] < 0) throw new WordsetError("validation")
      word.length = tuple[6]
    }
    if (typeof meaning === "string") word.meaning = meaning
    if (typeof kanji === "string") word.kanji = kanji
    words[i] = word
  }

  if (!plainWords) {
    lazyDerivedGroupPools.add(words as JapaneseWord[])
  }

  return words
}

function decodeCompactWordsetInternal(value: unknown, plainWords: true): TransferWordSets
function decodeCompactWordsetInternal(value: unknown, plainWords: false): WordSets
function decodeCompactWordsetInternal(value: unknown, plainWords: boolean): TransferWordSets {
  if (!isRecord(value)) {
    throw new WordsetError("validation")
  }
  if (!Number.isSafeInteger(value.version) || Number(value.version) <= 0) {
    throw new WordsetError("validation")
  }
  if (value.format === COMPACT_WORDSET_V1_FORMAT) {
    if (!Array.isArray(value.groupTable)) {
      throw new WordsetError("validation")
    }
    for (let i = 0; i < value.groupTable.length; i += 1) {
      if (typeof value.groupTable[i] !== "string") {
        throw new WordsetError("validation")
      }
    }
    const groupTable = value.groupTable as string[]
    const decoded: WordSets = {
      version: value.version as number,
      hiraganaWords: decodeV1WordList(value.hiraganaWords, groupTable, "hiragana"),
      katakanaWords: decodeV1WordList(value.katakanaWords, groupTable, "katakana"),
    }
    if (value.bothForms !== undefined) {
      decoded.bothForms = decodeV1WordList(value.bothForms, groupTable, "katakana")
    }
    return decoded
  }

  if (value.format === COMPACT_WORDSET_V2_FORMAT) {
    if (value.groupTable !== undefined) {
      throw new WordsetError("validation")
    }
    if (value.deriveBothForms !== undefined && value.deriveBothForms !== true) {
      throw new WordsetError("validation")
    }
    const hiraganaWords = plainWords
      ? decodeV2WordList(value.hiraganaWords, "hiragana", true)
      : decodeV2WordList(value.hiraganaWords, "hiragana", false)
    const katakanaWords = plainWords
      ? decodeV2WordList(value.katakanaWords, "katakana", true)
      : decodeV2WordList(value.katakanaWords, "katakana", false)
    const decoded: TransferWordSets = {
      version: value.version as number,
      hiraganaWords,
      katakanaWords,
    }
    if (value.bothForms !== undefined) {
      decoded.bothForms = plainWords
        ? decodeV2WordList(value.bothForms, "katakana", true)
        : decodeV2WordList(value.bothForms, "katakana", false)
    } else if (value.deriveBothForms === true) {
      installLazyBothForms(decoded as WordSets)
    }
    return decoded
  }

  throw new WordsetError("validation")
}

export function decodeCompactWordset(value: unknown): WordSets {
  return decodeCompactWordsetInternal(value, false)
}

export function decodeCompactWordsetForTransfer(value: unknown): TransferWordSets {
  return decodeCompactWordsetInternal(value, true)
}


function lazyBothFormsGetter(this: WordSets): JapaneseWord[] {
  const derived = deriveBothForms(this.hiraganaWords, this.katakanaWords)
  Object.defineProperty(this, "bothForms", {
    value: derived,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  return derived
}

function installLazyBothForms(decoded: WordSets) {
  Object.defineProperty(decoded, "bothForms", {
    enumerable: true,
    configurable: true,
    get: lazyBothFormsGetter,
  })
}

export function hasLazyDerivedBothForms(wordSets: Pick<TransferWordSets, "bothForms">): boolean {
  return Object.getOwnPropertyDescriptor(wordSets, "bothForms")?.get === lazyBothFormsGetter
}

// Structured cloning invokes enumerable getters. The worker decodes plain
// transfer records directly and the main thread attaches a shared prototype.
export type TransferWord = Omit<JapaneseWord, "romaji" | "groups"> & Partial<Pick<JapaneseWord, "romaji" | "groups">>

export type TransferWordSets = Omit<WordSets, "hiraganaWords" | "katakanaWords" | "bothForms"> & {
  hiraganaWords: TransferWord[]
  katakanaWords: TransferWord[]
  bothForms?: TransferWord[]
}

const BINARY_MAGIC_0 = 0x4e // 'N'
const BINARY_MAGIC_1 = 0x52 // 'R'
const BINARY_MAGIC_2 = 0x57 // 'W'
const BINARY_MAGIC_3 = 0x42 // 'B'
const BINARY_FORMAT_VERSION = 1
const BINARY_HEADER_BYTES = 72

const HEADER_FLAG_HAS_CHECKSUM = 1 << 0
const HEADER_FLAG_HAS_BOTH_FORMS = 1 << 1
const HEADER_FLAG_DERIVE_BOTH_FORMS = 1 << 2
const HEADER_FLAG_KANA_NUL_SEPARATED = 1 << 3
const HEADER_FLAG_MEANING_NUL_SEPARATED = 1 << 4
const HEADER_FLAG_KANJI_NUL_SEPARATED = 1 << 5
const HEADER_FLAG_VALID_MASK =
  HEADER_FLAG_HAS_CHECKSUM |
  HEADER_FLAG_HAS_BOTH_FORMS |
  HEADER_FLAG_DERIVE_BOTH_FORMS |
  HEADER_FLAG_KANA_NUL_SEPARATED |
  HEADER_FLAG_MEANING_NUL_SEPARATED |
  HEADER_FLAG_KANJI_NUL_SEPARATED

const WORD_FLAG_TYPE_KATAKANA = 1 << 0
const WORD_FLAG_HAS_MEANING = 1 << 1
const WORD_FLAG_HAS_KANJI = 1 << 2
const WORD_FLAG_HAS_ROMAJI_OVERRIDE = 1 << 3
const WORD_FLAG_HAS_GROUPS_OVERRIDE = 1 << 4
const WORD_FLAG_HAS_LENGTH_OVERRIDE = 1 << 5
const WORD_FLAG_RESERVED_MASK = 0xc0

const BINARY_CHECKSUM_RE = /^[a-f0-9]{64}$/
const utf8Encoder = new TextEncoder()
// The columns contain independent fields, so a leading U+FEFF is data.
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return utf8Decoder.decode(bytes)
  } catch (error) {
    throw new WordsetError("validation", error)
  }
}

const align4 = (offset: number): number => Math.ceil(offset / 4) * 4

type PackedStringColumn = {
  bytes: Uint8Array
  offsets: Uint32Array
  nulSeparated: boolean
}

function packStringColumn(strings: string[], hasInternalNul: boolean): PackedStringColumn {
  const count = strings.length
  const offsets = new Uint32Array(count + 1)
  if (count === 0) {
    return { bytes: new Uint8Array(0), offsets, nulSeparated: true }
  }
  if (!hasInternalNul) {
    const bytes = utf8Encoder.encode(strings.join("\0"))
    offsets[0] = 0
    let entryIndex = 1
    let pos = bytes.indexOf(0, 0)
    while (pos !== -1) {
      offsets[entryIndex] = pos + 1
      entryIndex += 1
      pos = bytes.indexOf(0, pos + 1)
    }
    offsets[count] = bytes.byteLength
    return { bytes, offsets, nulSeparated: true }
  }
  const encodedParts = new Array<Uint8Array>(count)
  let totalBytes = 0
  for (let i = 0; i < count; i += 1) {
    offsets[i] = totalBytes
    const encoded = utf8Encoder.encode(strings[i]!)
    encodedParts[i] = encoded
    totalBytes += encoded.byteLength
  }
  offsets[count] = totalBytes
  const bytes = new Uint8Array(totalBytes)
  let pos = 0
  for (let i = 0; i < count; i += 1) {
    const part = encodedParts[i]!
    bytes.set(part, pos)
    pos += part.byteLength
  }
  return { bytes, offsets, nulSeparated: false }
}

function decodeStringColumn(
  colBytes: Uint8Array,
  offsets: Uint32Array,
  baseIndex: number,
  count: number,
  totalWords: number,
  nulSeparated: boolean,
): string[] {
  validateColumnBounds(colBytes, offsets, totalWords)
  if (baseIndex < 0 || count < 0 || baseIndex + count > totalWords) {
    throw new WordsetError("validation")
  }
  if (count === 0) return []
  if (nulSeparated) {
    const firstStart = offsets[baseIndex]!
    const lastIdx = baseIndex + count - 1
    const lastRawEnd = offsets[baseIndex + count]!
    let prev = firstStart
    for (let i = 1; i < count; i += 1) {
      const next = offsets[baseIndex + i]!
      if (next <= prev || next > colBytes.byteLength || colBytes[next - 1] !== 0) {
        throw new WordsetError("validation")
      }
      prev = next
    }
    let endByte: number
    if (lastIdx + 1 < totalWords) {
      if (lastRawEnd <= prev || lastRawEnd > colBytes.byteLength || colBytes[lastRawEnd - 1] !== 0) {
        throw new WordsetError("validation")
      }
      endByte = lastRawEnd - 1
    } else {
      if (lastRawEnd < prev || lastRawEnd > colBytes.byteLength) {
        throw new WordsetError("validation")
      }
      endByte = lastRawEnd
    }
    const slice = firstStart === 0 && endByte === colBytes.byteLength
      ? colBytes
      : colBytes.subarray(firstStart, endByte)
    const parts = decodeUtf8(slice).split("\0")
    if (parts.length !== count) {
      throw new WordsetError("validation")
    }
    return parts
  }
  const out = new Array<string>(count)
  let prev = offsets[baseIndex]!
  for (let i = 0; i < count; i += 1) {
    const next = offsets[baseIndex + i + 1]!
    if (next < prev || next > colBytes.byteLength) {
      throw new WordsetError("validation")
    }
    out[i] = decodeUtf8(colBytes.subarray(prev, next))
    prev = next
  }
  return out
}

function readOwnDataProperty<T>(target: object, key: string): T | undefined {
  if (!Object.hasOwn(target, key)) return undefined
  const desc = Object.getOwnPropertyDescriptor(target, key)
  if (!desc || desc.get !== undefined) return undefined
  return desc.value as T | undefined
}

function binaryLayout({
    checksumByteLength, totalWords, kanaBytesLength, meaningBytesLength,
    kanjiBytesLength, romajiOverrideCount, groupsOverrideCount, groupsOverrideTotalItems,
    lengthOverrideCount, overrideStringBytesLength,
}: {
  checksumByteLength: number
  totalWords: number
  kanaBytesLength: number
  meaningBytesLength: number
  kanjiBytesLength: number
  romajiOverrideCount: number
  groupsOverrideCount: number
  groupsOverrideTotalItems: number
  lengthOverrideCount: number
  overrideStringBytesLength: number
}) {
  let cursor = BINARY_HEADER_BYTES
  const checksumOffset = cursor
  cursor += checksumByteLength
  const flagsOffset = cursor
  cursor += totalWords
  cursor = align4(cursor)

  const offsetTableBytes = (totalWords + 1) * 4
  const kanaOffsetsPos = cursor
  cursor += offsetTableBytes
  const meaningOffsetsPos = cursor
  cursor += offsetTableBytes
  const kanjiOffsetsPos = cursor
  cursor += offsetTableBytes

  const kanaBytesPos = cursor
  cursor += kanaBytesLength
  const meaningBytesPos = cursor
  cursor += meaningBytesLength
  const kanjiBytesPos = cursor
  cursor += kanjiBytesLength
  cursor = align4(cursor)

  const romajiIndicesPos = cursor
  cursor += romajiOverrideCount * 4
  const romajiOffsetsPos = cursor
  cursor += (romajiOverrideCount + 1) * 4
  const groupsIndicesPos = cursor
  cursor += groupsOverrideCount * 4
  const groupsCountsPos = cursor
  cursor += groupsOverrideCount * 4
  const groupsOffsetsPos = cursor
  cursor += (groupsOverrideTotalItems + 1) * 4
  const lengthIndicesPos = cursor
  cursor += lengthOverrideCount * 4
  const lengthValuesPos = cursor
  cursor += lengthOverrideCount * 4
  const overrideBytesPos = cursor
  cursor += overrideStringBytesLength
  return {
    checksumOffset, flagsOffset, kanaOffsetsPos, meaningOffsetsPos,
    kanjiOffsetsPos, kanaBytesPos, meaningBytesPos, kanjiBytesPos,
    romajiIndicesPos, romajiOffsetsPos, groupsIndicesPos, groupsCountsPos,
    groupsOffsetsPos, lengthIndicesPos, lengthValuesPos, overrideBytesPos,
    cursor,
  }
}

export function encodeBinaryWordset(wordset: TransferWordSets): Uint8Array {
  if (!Number.isSafeInteger(wordset.version) || wordset.version <= 0) {
    throw new WordsetError("validation")
  }
  const checksum = wordset.assetChecksum
  if (checksum !== undefined && !BINARY_CHECKSUM_RE.test(checksum)) {
    throw new WordsetError("validation")
  }

  const deriveBoth = hasLazyDerivedBothForms(wordset)
  const bothForms = deriveBoth ? undefined : wordset.bothForms
  const hiraganaWords = wordset.hiraganaWords
  const katakanaWords = wordset.katakanaWords
  const hiraganaCount = hiraganaWords.length
  const katakanaCount = katakanaWords.length
  const bothFormsCount = bothForms ? bothForms.length : 0
  const totalWords = hiraganaCount + katakanaCount + bothFormsCount

  const flags = new Uint8Array(totalWords)
  const kanaStrings = new Array<string>(totalWords)
  const meaningStrings = new Array<string>(totalWords)
  const kanjiStrings = new Array<string>(totalWords)

  let kanaHasNul = false
  let meaningHasNul = false
  let kanjiHasNul = false

  const romajiWordIndices: number[] = []
  const romajiStrings: string[] = []
  const groupsWordIndices: number[] = []
  const groupsItemCounts: number[] = []
  const groupsFlatStrings: string[] = []
  const lengthWordIndices: number[] = []
  const lengthValues: number[] = []

  const lists: readonly TransferWord[][] = bothForms
    ? [hiraganaWords, katakanaWords, bothForms]
    : [hiraganaWords, katakanaWords]

  let wordIdx = 0
  for (let l = 0; l < lists.length; l += 1) {
    const list = lists[l]!
    for (let i = 0; i < list.length; i += 1) {
      const word = list[i]!
      let flag = word.type === "katakana" ? WORD_FLAG_TYPE_KATAKANA : 0

      const kana = word.kana
      if (!kanaHasNul && kana.includes("\0")) kanaHasNul = true
      kanaStrings[wordIdx] = kana

      if (word.meaning !== undefined) {
        flag |= WORD_FLAG_HAS_MEANING
        if (!meaningHasNul && word.meaning.includes("\0")) meaningHasNul = true
        meaningStrings[wordIdx] = word.meaning
      } else {
        meaningStrings[wordIdx] = ""
      }

      if (word.kanji !== undefined) {
        flag |= WORD_FLAG_HAS_KANJI
        if (!kanjiHasNul && word.kanji.includes("\0")) kanjiHasNul = true
        kanjiStrings[wordIdx] = word.kanji
      } else {
        kanjiStrings[wordIdx] = ""
      }

      // Inspect own data descriptors without invoking lazy getters.
      const ownRomaji = readOwnDataProperty<string>(word, "romaji")
      if (ownRomaji !== undefined) {
        flag |= WORD_FLAG_HAS_ROMAJI_OVERRIDE
        romajiWordIndices.push(wordIdx)
        romajiStrings.push(ownRomaji)
      }

      const ownGroups = readOwnDataProperty<string[]>(word, "groups")
      if (ownGroups !== undefined) {
        flag |= WORD_FLAG_HAS_GROUPS_OVERRIDE
        groupsWordIndices.push(wordIdx)
        groupsItemCounts.push(ownGroups.length)
        for (let g = 0; g < ownGroups.length; g += 1) {
          groupsFlatStrings.push(ownGroups[g]!)
        }
      }

      if (word.length !== undefined) {
        if (!Number.isSafeInteger(word.length) || word.length < 0 || word.length > 0xffffffff) {
          throw new WordsetError("validation")
        }
        flag |= WORD_FLAG_HAS_LENGTH_OVERRIDE
        lengthWordIndices.push(wordIdx)
        lengthValues.push(word.length)
      }

      flags[wordIdx] = flag
      wordIdx += 1
    }
  }

  const kanaCol = packStringColumn(kanaStrings, kanaHasNul)
  const meaningCol = packStringColumn(meaningStrings, meaningHasNul)
  const kanjiCol = packStringColumn(kanjiStrings, kanjiHasNul)

  // Pack sparse override strings (romaji overrides followed by flattened groups overrides).
  const romajiOverrideCount = romajiWordIndices.length
  const groupsOverrideCount = groupsWordIndices.length
  const groupsOverrideTotalItems = groupsFlatStrings.length
  const lengthOverrideCount = lengthWordIndices.length

  const romajiStringOffsets = new Uint32Array(romajiOverrideCount + 1)
  const groupsStringOffsets = new Uint32Array(groupsOverrideTotalItems + 1)
  const overrideEncodedParts = new Array<Uint8Array>(romajiOverrideCount + groupsOverrideTotalItems)
  let overrideBytesTotal = 0

  for (let i = 0; i < romajiOverrideCount; i += 1) {
    romajiStringOffsets[i] = overrideBytesTotal
    const encoded = utf8Encoder.encode(romajiStrings[i]!)
    overrideEncodedParts[i] = encoded
    overrideBytesTotal += encoded.byteLength
  }
  romajiStringOffsets[romajiOverrideCount] = overrideBytesTotal

  for (let i = 0; i < groupsOverrideTotalItems; i += 1) {
    groupsStringOffsets[i] = overrideBytesTotal
    const encoded = utf8Encoder.encode(groupsFlatStrings[i]!)
    overrideEncodedParts[romajiOverrideCount + i] = encoded
    overrideBytesTotal += encoded.byteLength
  }
  groupsStringOffsets[groupsOverrideTotalItems] = overrideBytesTotal

  const checksumBytes = checksum !== undefined ? utf8Encoder.encode(checksum) : new Uint8Array(0)

  const {
    checksumOffset, flagsOffset, kanaOffsetsPos, meaningOffsetsPos,
    kanjiOffsetsPos, kanaBytesPos, meaningBytesPos, kanjiBytesPos,
    romajiIndicesPos, romajiOffsetsPos, groupsIndicesPos, groupsCountsPos,
    groupsOffsetsPos, lengthIndicesPos, lengthValuesPos, overrideBytesPos,
    cursor,
  } = binaryLayout({
    checksumByteLength: checksumBytes.byteLength, totalWords, kanaBytesLength: kanaCol.bytes.byteLength, meaningBytesLength: meaningCol.bytes.byteLength,
    kanjiBytesLength: kanjiCol.bytes.byteLength, romajiOverrideCount, groupsOverrideCount, groupsOverrideTotalItems,
    lengthOverrideCount, overrideStringBytesLength: overrideBytesTotal,
  })

  const buffer = new ArrayBuffer(cursor)
  const out = new Uint8Array(buffer)
  const view = new DataView(buffer)

  let headerFlags = 0
  if (checksum !== undefined) headerFlags |= HEADER_FLAG_HAS_CHECKSUM
  if (bothForms !== undefined) headerFlags |= HEADER_FLAG_HAS_BOTH_FORMS
  if (deriveBoth) headerFlags |= HEADER_FLAG_DERIVE_BOTH_FORMS
  if (kanaCol.nulSeparated) headerFlags |= HEADER_FLAG_KANA_NUL_SEPARATED
  if (meaningCol.nulSeparated) headerFlags |= HEADER_FLAG_MEANING_NUL_SEPARATED
  if (kanjiCol.nulSeparated) headerFlags |= HEADER_FLAG_KANJI_NUL_SEPARATED

  out[0] = BINARY_MAGIC_0
  out[1] = BINARY_MAGIC_1
  out[2] = BINARY_MAGIC_2
  out[3] = BINARY_MAGIC_3
  view.setUint32(4, BINARY_FORMAT_VERSION, true)
  view.setUint32(8, headerFlags, true)
  view.setUint32(12, 0, true)
  view.setFloat64(16, wordset.version, true)
  view.setUint32(24, hiraganaCount, true)
  view.setUint32(28, katakanaCount, true)
  view.setUint32(32, bothFormsCount, true)
  view.setUint32(36, kanaCol.bytes.byteLength, true)
  view.setUint32(40, meaningCol.bytes.byteLength, true)
  view.setUint32(44, kanjiCol.bytes.byteLength, true)
  view.setUint32(48, romajiOverrideCount, true)
  view.setUint32(52, groupsOverrideCount, true)
  view.setUint32(56, lengthOverrideCount, true)
  view.setUint32(60, overrideBytesTotal, true)
  view.setUint32(64, groupsOverrideTotalItems, true)
  view.setUint32(68, checksumBytes.byteLength, true)

  if (checksumBytes.byteLength > 0) {
    out.set(checksumBytes, checksumOffset)
  }
  out.set(flags, flagsOffset)

  new Uint32Array(buffer, kanaOffsetsPos, totalWords + 1).set(kanaCol.offsets)
  new Uint32Array(buffer, meaningOffsetsPos, totalWords + 1).set(meaningCol.offsets)
  new Uint32Array(buffer, kanjiOffsetsPos, totalWords + 1).set(kanjiCol.offsets)

  out.set(kanaCol.bytes, kanaBytesPos)
  out.set(meaningCol.bytes, meaningBytesPos)
  out.set(kanjiCol.bytes, kanjiBytesPos)

  if (romajiOverrideCount > 0) {
    new Uint32Array(buffer, romajiIndicesPos, romajiOverrideCount).set(romajiWordIndices)
  }
  new Uint32Array(buffer, romajiOffsetsPos, romajiOverrideCount + 1).set(romajiStringOffsets)
  if (groupsOverrideCount > 0) {
    new Uint32Array(buffer, groupsIndicesPos, groupsOverrideCount).set(groupsWordIndices)
    new Uint32Array(buffer, groupsCountsPos, groupsOverrideCount).set(groupsItemCounts)
  }
  new Uint32Array(buffer, groupsOffsetsPos, groupsOverrideTotalItems + 1).set(groupsStringOffsets)
  if (lengthOverrideCount > 0) {
    new Uint32Array(buffer, lengthIndicesPos, lengthOverrideCount).set(lengthWordIndices)
    new Uint32Array(buffer, lengthValuesPos, lengthOverrideCount).set(lengthValues)
  }

  let overridePos = overrideBytesPos
  for (let i = 0; i < overrideEncodedParts.length; i += 1) {
    const part = overrideEncodedParts[i]!
    out.set(part, overridePos)
    overridePos += part.byteLength
  }

  return out
}

interface ParsedBinaryWordsetViews {
  version: number
  assetChecksum: string | undefined
  hiraganaCount: number
  katakanaCount: number
  bothFormsCount: number
  totalWords: number
  hasExplicitBothForms: boolean
  shouldDeriveBothForms: boolean
  kanaNulSeparated: boolean
  meaningNulSeparated: boolean
  kanjiNulSeparated: boolean
  flags: Uint8Array
  kanaOffsets: Uint32Array
  meaningOffsets: Uint32Array
  kanjiOffsets: Uint32Array
  kanaBytes: Uint8Array
  meaningBytes: Uint8Array
  kanjiBytes: Uint8Array
  romajiOverrideCount: number
  groupsOverrideCount: number
  groupsOverrideTotalItems: number
  lengthOverrideCount: number
  romajiWordIndices: Uint32Array
  romajiStringOffsets: Uint32Array
  groupsWordIndices: Uint32Array
  groupsItemCounts: Uint32Array
  groupsFlatStarts: Uint32Array
  groupsStringOffsets: Uint32Array
  lengthWordIndices: Uint32Array
  lengthValues: Uint32Array
  overrideStringBytes: Uint8Array
}

function binarySearchUint32(sorted: Uint32Array, target: number): number {
  let lo = 0
  let hi = sorted.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const value = sorted[mid]!
    if (value === target) return mid
    if (value < target) lo = mid + 1
    else hi = mid - 1
  }
  return -1
}

function readColumnString(
  colBytes: Uint8Array,
  offsets: Uint32Array,
  index: number,
  totalWords: number,
  nulSeparated: boolean,
): string {
  const start = offsets[index]!
  const rawEnd = offsets[index + 1]!
  if (nulSeparated) {
    let end: number
    if (index + 1 < totalWords) {
      if (rawEnd <= start || rawEnd > colBytes.byteLength || colBytes[rawEnd - 1] !== 0) {
        throw new WordsetError("validation")
      }
      end = rawEnd - 1
    } else {
      if (rawEnd < start || rawEnd > colBytes.byteLength) {
        throw new WordsetError("validation")
      }
      end = rawEnd
    }
    const slice = colBytes.subarray(start, end)
    if (slice.indexOf(0) !== -1) {
      throw new WordsetError("validation")
    }
    return decodeUtf8(slice)
  }
  if (rawEnd < start || rawEnd > colBytes.byteLength) {
    throw new WordsetError("validation")
  }
  return decodeUtf8(colBytes.subarray(start, rawEnd))
}

function validateColumnBounds(colBytes: Uint8Array, offsets: Uint32Array, totalWords: number): void {
  if (totalWords === 0) {
    if (offsets.length !== 1 || offsets[0] !== 0 || colBytes.byteLength !== 0) {
      throw new WordsetError("validation")
    }
    return
  }
  if (offsets.length !== totalWords + 1 || offsets[0] !== 0 || offsets[totalWords] !== colBytes.byteLength) {
    throw new WordsetError("validation")
  }
}

function copyBytes(inputBytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(inputBytes.byteLength)
  copy.set(inputBytes)
  return copy
}

function parseBinaryWordsetViews(
  inputBytes: Uint8Array,
  expected?: { version?: number; assetChecksum?: string },
): ParsedBinaryWordsetViews {
  if (inputBytes.byteLength < BINARY_HEADER_BYTES) {
    throw new WordsetError("validation")
  }
  // Ensure 4-byte alignment for zero-copy Uint32Array views when given an unaligned subarray.
  const bytes = inputBytes.byteOffset % 4 === 0 ? inputBytes : copyBytes(inputBytes)
  const baseOffset = bytes.byteOffset
  const buffer = bytes.buffer

  if (
    bytes[0] !== BINARY_MAGIC_0 ||
    bytes[1] !== BINARY_MAGIC_1 ||
    bytes[2] !== BINARY_MAGIC_2 ||
    bytes[3] !== BINARY_MAGIC_3
  ) {
    throw new WordsetError("validation")
  }

  const view = new DataView(buffer, baseOffset, bytes.byteLength)
  const formatVersion = view.getUint32(4, true)
  if (formatVersion !== BINARY_FORMAT_VERSION) {
    throw new WordsetError("validation")
  }
  const headerFlags = view.getUint32(8, true)
  if ((headerFlags & ~HEADER_FLAG_VALID_MASK) !== 0) {
    throw new WordsetError("validation")
  }
  if (view.getUint32(12, true) !== 0) {
    throw new WordsetError("validation")
  }

  const hasChecksum = (headerFlags & HEADER_FLAG_HAS_CHECKSUM) !== 0
  const hasExplicitBothForms = (headerFlags & HEADER_FLAG_HAS_BOTH_FORMS) !== 0
  const shouldDeriveBothForms = (headerFlags & HEADER_FLAG_DERIVE_BOTH_FORMS) !== 0
  if (hasExplicitBothForms && shouldDeriveBothForms) {
    throw new WordsetError("validation")
  }

  const version = view.getFloat64(16, true)
  if (!Number.isSafeInteger(version) || version <= 0) {
    throw new WordsetError("validation")
  }
  if (expected?.version !== undefined && version !== expected.version) {
    throw new WordsetError("validation")
  }

  const hiraganaCount = view.getUint32(24, true)
  const katakanaCount = view.getUint32(28, true)
  const bothFormsCount = view.getUint32(32, true)
  if (!hasExplicitBothForms && bothFormsCount !== 0) {
    throw new WordsetError("validation")
  }
  const totalWords = hiraganaCount + katakanaCount + bothFormsCount
  if (!Number.isSafeInteger(totalWords)) {
    throw new WordsetError("validation")
  }

  const kanaBytesLength = view.getUint32(36, true)
  const meaningBytesLength = view.getUint32(40, true)
  const kanjiBytesLength = view.getUint32(44, true)
  const romajiOverrideCount = view.getUint32(48, true)
  const groupsOverrideCount = view.getUint32(52, true)
  const lengthOverrideCount = view.getUint32(56, true)
  const overrideStringBytesLength = view.getUint32(60, true)
  const groupsOverrideTotalItems = view.getUint32(64, true)
  const checksumByteLength = view.getUint32(68, true)

  if (hasChecksum ? checksumByteLength !== 64 : checksumByteLength !== 0) {
    throw new WordsetError("validation")
  }
  if (
    romajiOverrideCount > totalWords ||
    groupsOverrideCount > totalWords ||
    lengthOverrideCount > totalWords
  ) {
    throw new WordsetError("validation")
  }

  const {
    checksumOffset, flagsOffset, kanaOffsetsPos, meaningOffsetsPos,
    kanjiOffsetsPos, kanaBytesPos, meaningBytesPos, kanjiBytesPos,
    romajiIndicesPos, romajiOffsetsPos, groupsIndicesPos, groupsCountsPos,
    groupsOffsetsPos, lengthIndicesPos, lengthValuesPos, overrideBytesPos,
    cursor,
  } = binaryLayout({
    checksumByteLength, totalWords, kanaBytesLength, meaningBytesLength,
    kanjiBytesLength, romajiOverrideCount, groupsOverrideCount, groupsOverrideTotalItems,
    lengthOverrideCount, overrideStringBytesLength,
  })

  if (cursor !== bytes.byteLength) {
    throw new WordsetError("validation")
  }

  let assetChecksum: string | undefined
  if (hasChecksum) {
    assetChecksum = decodeUtf8(bytes.subarray(checksumOffset, checksumOffset + checksumByteLength))
    if (!BINARY_CHECKSUM_RE.test(assetChecksum)) {
      throw new WordsetError("validation")
    }
  }
  if (expected?.assetChecksum !== undefined) {
    if (assetChecksum !== undefined && assetChecksum !== expected.assetChecksum) {
      throw new WordsetError("validation")
    }
    assetChecksum = expected.assetChecksum
  }

  const flags = bytes.subarray(flagsOffset, flagsOffset + totalWords)
  const kanaOffsets = new Uint32Array(buffer, baseOffset + kanaOffsetsPos, totalWords + 1)
  const meaningOffsets = new Uint32Array(buffer, baseOffset + meaningOffsetsPos, totalWords + 1)
  const kanjiOffsets = new Uint32Array(buffer, baseOffset + kanjiOffsetsPos, totalWords + 1)
  const kanaBytes = bytes.subarray(kanaBytesPos, kanaBytesPos + kanaBytesLength)
  const meaningBytes = bytes.subarray(meaningBytesPos, meaningBytesPos + meaningBytesLength)
  const kanjiBytes = bytes.subarray(kanjiBytesPos, kanjiBytesPos + kanjiBytesLength)

  validateColumnBounds(kanaBytes, kanaOffsets, totalWords)
  validateColumnBounds(meaningBytes, meaningOffsets, totalWords)
  validateColumnBounds(kanjiBytes, kanjiOffsets, totalWords)

  const romajiWordIndices = new Uint32Array(buffer, baseOffset + romajiIndicesPos, romajiOverrideCount)
  const romajiStringOffsets = new Uint32Array(buffer, baseOffset + romajiOffsetsPos, romajiOverrideCount + 1)
  const groupsWordIndices = new Uint32Array(buffer, baseOffset + groupsIndicesPos, groupsOverrideCount)
  const groupsItemCounts = new Uint32Array(buffer, baseOffset + groupsCountsPos, groupsOverrideCount)
  const groupsStringOffsets = new Uint32Array(buffer, baseOffset + groupsOffsetsPos, groupsOverrideTotalItems + 1)
  const lengthWordIndices = new Uint32Array(buffer, baseOffset + lengthIndicesPos, lengthOverrideCount)
  const lengthValues = new Uint32Array(buffer, baseOffset + lengthValuesPos, lengthOverrideCount)
  const overrideStringBytes = bytes.subarray(overrideBytesPos, overrideBytesPos + overrideStringBytesLength)

  // Validate override offset tables and index monotonicity.
  if (romajiStringOffsets[0] !== 0) {
    throw new WordsetError("validation")
  }
  for (let i = 0; i < romajiOverrideCount; i += 1) {
    const idx = romajiWordIndices[i]!
    if (idx >= totalWords || (i > 0 && idx <= romajiWordIndices[i - 1]!)) {
      throw new WordsetError("validation")
    }
    const start = romajiStringOffsets[i]!
    const end = romajiStringOffsets[i + 1]!
    if (end < start || end > overrideStringBytesLength) {
      throw new WordsetError("validation")
    }
  }
  const romajiBytesEnd = romajiStringOffsets[romajiOverrideCount]!
  if (groupsStringOffsets[0] !== romajiBytesEnd) {
    throw new WordsetError("validation")
  }
  const groupsFlatStarts = new Uint32Array(groupsOverrideCount)
  let groupItemsSum = 0
  for (let i = 0; i < groupsOverrideCount; i += 1) {
    const idx = groupsWordIndices[i]!
    if (idx >= totalWords || (i > 0 && idx <= groupsWordIndices[i - 1]!)) {
      throw new WordsetError("validation")
    }
    groupsFlatStarts[i] = groupItemsSum
    groupItemsSum += groupsItemCounts[i]!
  }
  if (groupItemsSum !== groupsOverrideTotalItems) {
    throw new WordsetError("validation")
  }
  for (let i = 0; i < groupsOverrideTotalItems; i += 1) {
    const start = groupsStringOffsets[i]!
    const end = groupsStringOffsets[i + 1]!
    if (end < start || end > overrideStringBytesLength) {
      throw new WordsetError("validation")
    }
  }
  if (groupsStringOffsets[groupsOverrideTotalItems] !== overrideStringBytesLength) {
    throw new WordsetError("validation")
  }
  for (let i = 0; i < lengthOverrideCount; i += 1) {
    const idx = lengthWordIndices[i]!
    if (idx >= totalWords || (i > 0 && idx <= lengthWordIndices[i - 1]!)) {
      throw new WordsetError("validation")
    }
  }

  return {
    version,
    assetChecksum,
    hiraganaCount,
    katakanaCount,
    bothFormsCount,
    totalWords,
    hasExplicitBothForms,
    shouldDeriveBothForms,
    kanaNulSeparated: (headerFlags & HEADER_FLAG_KANA_NUL_SEPARATED) !== 0,
    meaningNulSeparated: (headerFlags & HEADER_FLAG_MEANING_NUL_SEPARATED) !== 0,
    kanjiNulSeparated: (headerFlags & HEADER_FLAG_KANJI_NUL_SEPARATED) !== 0,
    flags,
    kanaOffsets,
    meaningOffsets,
    kanjiOffsets,
    kanaBytes,
    meaningBytes,
    kanjiBytes,
    romajiOverrideCount,
    groupsOverrideCount,
    groupsOverrideTotalItems,
    lengthOverrideCount,
    romajiWordIndices,
    romajiStringOffsets,
    groupsWordIndices,
    groupsItemCounts,
    groupsFlatStarts,
    groupsStringOffsets,
    lengthWordIndices,
    lengthValues,
    overrideStringBytes,
  }
}

const WORD_FLAG_CHECK_MASK =
  WORD_FLAG_RESERVED_MASK |
  WORD_FLAG_HAS_ROMAJI_OVERRIDE |
  WORD_FLAG_HAS_GROUPS_OVERRIDE |
  WORD_FLAG_HAS_LENGTH_OVERRIDE

function validateFlagsAndOverrides(views: ParsedBinaryWordsetViews): void {
  const {
    totalWords,
    flags,
    romajiOverrideCount,
    groupsOverrideCount,
    lengthOverrideCount,
    romajiWordIndices,
    groupsWordIndices,
    lengthWordIndices,
  } = views

  let romajiCursor = 0
  let groupsCursor = 0
  let lengthCursor = 0

  for (let idx = 0; idx < totalWords; idx += 1) {
    const flag = flags[idx]!
    if ((flag & WORD_FLAG_CHECK_MASK) === 0) continue
    if ((flag & WORD_FLAG_RESERVED_MASK) !== 0) {
      throw new WordsetError("validation")
    }
    if ((flag & WORD_FLAG_HAS_ROMAJI_OVERRIDE) !== 0) {
      if (romajiCursor >= romajiOverrideCount || romajiWordIndices[romajiCursor] !== idx) {
        throw new WordsetError("validation")
      }
      romajiCursor += 1
    }
    if ((flag & WORD_FLAG_HAS_GROUPS_OVERRIDE) !== 0) {
      if (groupsCursor >= groupsOverrideCount || groupsWordIndices[groupsCursor] !== idx) {
        throw new WordsetError("validation")
      }
      groupsCursor += 1
    }
    if ((flag & WORD_FLAG_HAS_LENGTH_OVERRIDE) !== 0) {
      if (lengthCursor >= lengthOverrideCount || lengthWordIndices[lengthCursor] !== idx) {
        throw new WordsetError("validation")
      }
      lengthCursor += 1
    }
  }

  if (
    romajiCursor !== romajiOverrideCount ||
    groupsCursor !== groupsOverrideCount ||
    lengthCursor !== lengthOverrideCount
  ) {
    throw new WordsetError("validation")
  }
}

const BLANK_NUL_SEGMENT_RE = /(?:^|\0)\s*(?:\0|$)/

function countNulBytes(bytes: Uint8Array): number {
  let count = 0
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0) count += 1
  }
  return count
}

function validateStringColumn(
  colBytes: Uint8Array,
  offsets: Uint32Array,
  totalWords: number,
  nulSeparated: boolean,
  requireNonBlank: boolean,
): void {
  if (totalWords === 0) return
  const byteLength = colBytes.byteLength

  if (nulSeparated) {
    let prev = 0
    for (let i = 1; i < totalWords; i += 1) {
      const next = offsets[i]!
      if (next <= prev || next > byteLength || colBytes[next - 1] !== 0) {
        throw new WordsetError("validation")
      }
      prev = next
    }
    if (offsets[totalWords]! < prev) {
      throw new WordsetError("validation")
    }
    if (countNulBytes(colBytes) !== totalWords - 1) {
      throw new WordsetError("validation")
    }
    const decoded = decodeUtf8(colBytes)
    if (requireNonBlank && BLANK_NUL_SEGMENT_RE.test(decoded)) {
      throw new WordsetError("validation")
    }
    return
  }

  let start = 0
  for (let i = 0; i < totalWords; i += 1) {
    const sliceEnd = offsets[i + 1]!
    if (sliceEnd < start || sliceEnd > byteLength) {
      throw new WordsetError("validation")
    }
    const value = decodeUtf8(colBytes.subarray(start, sliceEnd))
    if (requireNonBlank && (!value || /^\s+$/.test(value))) {
      throw new WordsetError("validation")
    }
    start = sliceEnd
  }
}

function validateSparseOverrides(views: ParsedBinaryWordsetViews): void {
  const {
    flags,
    kanaBytes,
    kanaOffsets,
    kanaNulSeparated,
    totalWords,
    romajiOverrideCount,
    groupsOverrideTotalItems,
    romajiWordIndices,
    romajiStringOffsets,
    groupsWordIndices,
    groupsItemCounts,
    groupsStringOffsets,
    overrideStringBytes,
  } = views

  for (let i = 0; i < groupsOverrideTotalItems; i += 1) {
    decodeUtf8(overrideStringBytes.subarray(groupsStringOffsets[i]!, groupsStringOffsets[i + 1]!))
  }
  for (let i = 0; i < romajiOverrideCount; i += 1) {
    const idx = romajiWordIndices[i]!
    const romajiValue = decodeUtf8(
      overrideStringBytes.subarray(romajiStringOffsets[i]!, romajiStringOffsets[i + 1]!),
    )
    if (!/\S/.test(romajiValue)) {
      const kana = readColumnString(kanaBytes, kanaOffsets, idx, totalWords, kanaNulSeparated)
      const hasGroups = (flags[idx]! & WORD_FLAG_HAS_GROUPS_OVERRIDE) !== 0
      let groupCount: number
      if (hasGroups) {
        const groupPos = binarySearchUint32(groupsWordIndices, idx)
        if (groupPos === -1) throw new WordsetError("validation")
        groupCount = groupsItemCounts[groupPos]!
      } else {
        groupCount = deriveWordGroups(kana).length
      }
      const validEmpty = romajiValue === "" && EMPTY_ROMAJI_KANA_RE.test(kana) && groupCount === 0
      if (!validEmpty) throw new WordsetError("validation")
    }
  }
}

const BULK_KANA_SEQUENTIAL_THRESHOLD = 32
const BINARY_WORD_INDEX = Symbol("binaryWordIndex")

interface BinaryLazyWord extends JapaneseWord {
  [BINARY_WORD_INDEX]?: number
}

type LazyColumnAccessors = {
  meaningDescriptor: PropertyDescriptor
  kanjiDescriptor: PropertyDescriptor
}

function setLazyMeaning(this: JapaneseWord, value: string): void {
  Object.defineProperty(this, "meaning", {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

function setLazyKanji(this: JapaneseWord, value: string): void {
  Object.defineProperty(this, "kanji", {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

const binaryWordIndexDescriptor: PropertyDescriptor = {
  value: 0,
  writable: false,
  enumerable: false,
  configurable: false,
}

function createLazyColumnAccessors(views: ParsedBinaryWordsetViews): LazyColumnAccessors {
  const {
    meaningBytes,
    meaningOffsets,
    meaningNulSeparated,
    kanjiBytes,
    kanjiOffsets,
    kanjiNulSeparated,
    totalWords,
  } = views

  const meaningDescriptor: PropertyDescriptor = {
    configurable: true,
    enumerable: true,
    get(this: BinaryLazyWord) {
      const idx = this[BINARY_WORD_INDEX]
      if (idx === undefined) {
        throw new WordsetError("validation")
      }
      const value = readColumnString(meaningBytes, meaningOffsets, idx, totalWords, meaningNulSeparated)
      Object.defineProperty(this, "meaning", {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      })
      return value
    },
    set: setLazyMeaning,
  }

  const kanjiDescriptor: PropertyDescriptor = {
    configurable: true,
    enumerable: true,
    get(this: BinaryLazyWord) {
      const idx = this[BINARY_WORD_INDEX]
      if (idx === undefined) {
        throw new WordsetError("validation")
      }
      const value = readColumnString(kanjiBytes, kanjiOffsets, idx, totalWords, kanjiNulSeparated)
      Object.defineProperty(this, "kanji", {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      })
      return value
    },
    set: setLazyKanji,
  }

  return { meaningDescriptor, kanjiDescriptor }
}

function materializeBinaryWord(
  views: ParsedBinaryWordsetViews,
  accessors: LazyColumnAccessors,
  idx: number,
  predecodedKana?: string,
): JapaneseWord {
  const flag = views.flags[idx]!
  if ((flag & WORD_FLAG_RESERVED_MASK) !== 0) {
    throw new WordsetError("validation")
  }
  const kana = predecodedKana !== undefined
    ? predecodedKana
    : readColumnString(
      views.kanaBytes,
      views.kanaOffsets,
      idx,
      views.totalWords,
      views.kanaNulSeparated,
    )
  if (!kana || /^\s+$/.test(kana)) {
    throw new WordsetError("validation")
  }
  const type: JapaneseWord["type"] = (flag & WORD_FLAG_TYPE_KATAKANA) !== 0 ? "katakana" : "hiragana"
  const hasRomaji = (flag & WORD_FLAG_HAS_ROMAJI_OVERRIDE) !== 0
  const hasGroups = (flag & WORD_FLAG_HAS_GROUPS_OVERRIDE) !== 0

  let word: JapaneseWord
  if (!hasRomaji && !hasGroups) {
    word = Object.create(compactWordPrototype) as JapaneseWord
    word.kana = kana
    word.type = type
  } else {
    let romajiValue: string | undefined
    if (hasRomaji) {
      const pos = binarySearchUint32(views.romajiWordIndices, idx)
      if (pos === -1) {
        throw new WordsetError("validation")
      }
      romajiValue = decodeUtf8(
        views.overrideStringBytes.subarray(
          views.romajiStringOffsets[pos]!,
          views.romajiStringOffsets[pos + 1]!,
        ),
      )
    }
    let groupsValue: string[] | undefined
    if (hasGroups) {
      const pos = binarySearchUint32(views.groupsWordIndices, idx)
      if (pos === -1) {
        throw new WordsetError("validation")
      }
      const groupCount = views.groupsItemCounts[pos]!
      const flatStart = views.groupsFlatStarts[pos]!
      groupsValue = new Array<string>(groupCount)
      for (let g = 0; g < groupCount; g += 1) {
        groupsValue[g] = decodeUtf8(
          views.overrideStringBytes.subarray(
            views.groupsStringOffsets[flatStart + g]!,
            views.groupsStringOffsets[flatStart + g + 1]!,
          ),
        )
      }
    }

    if (romajiValue !== undefined && !/\S/.test(romajiValue)) {
      const validEmpty = romajiValue === "" && EMPTY_ROMAJI_KANA_RE.test(kana)
        && (groupsValue ?? deriveWordGroups(kana)).length === 0
      if (!validEmpty) throw new WordsetError("validation")
    }

    if (hasRomaji && hasGroups) {
      word = { kana, romaji: romajiValue!, type, groups: groupsValue! }
    } else {
      const partial: TransferWord = { kana, type }
      if (hasRomaji) partial.romaji = romajiValue!
      if (hasGroups) partial.groups = groupsValue!
      Object.setPrototypeOf(partial, compactWordPrototype)
      word = partial as JapaneseWord
    }
    if (hasGroups && !arraysEqual(groupsValue!, deriveWordGroups(kana))) {
      markOverriddenGroupWord(word)
    }
  }

  const hasMeaning = (flag & WORD_FLAG_HAS_MEANING) !== 0
  const hasKanji = (flag & WORD_FLAG_HAS_KANJI) !== 0
  if (hasMeaning || hasKanji) {
    binaryWordIndexDescriptor.value = idx
    Object.defineProperty(word, BINARY_WORD_INDEX, binaryWordIndexDescriptor)
    if (hasMeaning) {
      Object.defineProperty(word, "meaning", accessors.meaningDescriptor)
    }
    if (hasKanji) {
      Object.defineProperty(word, "kanji", accessors.kanjiDescriptor)
    }
  }
  if ((flag & WORD_FLAG_HAS_LENGTH_OVERRIDE) !== 0) {
    const pos = binarySearchUint32(views.lengthWordIndices, idx)
    if (pos === -1) {
      throw new WordsetError("validation")
    }
    word.length = views.lengthValues[pos]!
  }
  return word
}

function parseLazyArrayIndex(prop: string | symbol, length: number): number {
  if (typeof prop !== "string") return -1
  const len = prop.length
  if (len === 0) return -1
  const first = prop.charCodeAt(0)
  if (first === 48) return len === 1 && length > 0 ? 0 : -1
  if (first < 49 || first > 57) return -1
  let n = first - 48
  for (let i = 1; i < len; i += 1) {
    const c = prop.charCodeAt(i)
    if (c < 48 || c > 57) return -1
    n = n * 10 + (c - 48)
  }
  return n < length ? n : -1
}

const LAZY_WORD_LIST_MUTATORS = new Set<string | symbol>([
  "copyWithin",
  "fill",
  "pop",
  "push",
  "reverse",
  "shift",
  "sort",
  "splice",
  "unshift",
])

function throwLazyWordListReadOnly(): never {
  throw new TypeError("Lazy binary wordset lists are read-only")
}

function hasIndexInRange(sorted: Uint32Array, start: number, endExclusive: number): boolean {
  const len = sorted.length
  if (len === 0 || start >= endExclusive) return false
  let lo = 0
  let hi = len
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sorted[mid]! < start) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo < len && sorted[lo]! < endExclusive
}

function createReadOnlyWordListProxy(
  count: number,
  getAt?: (localIndex: number) => JapaneseWord,
): JapaneseWord[] {
  const target: JapaneseWord[] = []
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (prop === "length") return count
      if (prop === Symbol.iterator) {
        return function* () {
          for (let i = 0; i < count; i += 1) {
            yield getAt!(i)
          }
        }
      }
      const idx = parseLazyArrayIndex(prop, count)
      if (idx !== -1) return getAt!(idx)
      if (LAZY_WORD_LIST_MUTATORS.has(prop)) {
        return throwLazyWordListReadOnly
      }
      return Reflect.get(t, prop, receiver)
    },
    has(t, prop) {
      if (prop === "length") return true
      if (parseLazyArrayIndex(prop, count) !== -1) return true
      return Reflect.has(t, prop)
    },
    getOwnPropertyDescriptor(t, prop) {
      if (prop === "length") {
        return { value: count, writable: true, enumerable: false, configurable: false }
      }
      const idx = parseLazyArrayIndex(prop, count)
      if (idx !== -1) {
        return { value: getAt!(idx), writable: false, enumerable: true, configurable: true }
      }
      return Reflect.getOwnPropertyDescriptor(t, prop)
    },
    ownKeys(t) {
      const keys: (string | symbol)[] = new Array(count + 1)
      for (let i = 0; i < count; i += 1) {
        keys[i] = String(i)
      }
      keys[count] = "length"
      const symbols = Object.getOwnPropertySymbols(t)
      for (let i = 0; i < symbols.length; i += 1) {
        keys.push(symbols[i]!)
      }
      return keys
    },
    set() {
      throwLazyWordListReadOnly()
    },
    defineProperty() {
      throwLazyWordListReadOnly()
    },
    deleteProperty() {
      throwLazyWordListReadOnly()
    },
    setPrototypeOf() {
      throwLazyWordListReadOnly()
    },
    preventExtensions() {
      throwLazyWordListReadOnly()
    },
  })
}

function createLazyWordList(
  views: ParsedBinaryWordsetViews,
  accessors: LazyColumnAccessors,
  baseIndex: number,
  count: number,
): JapaneseWord[] {
  if (count === 0) {
    const emptyList = createReadOnlyWordListProxy(0)
    lazyBinaryWordLists.add(emptyList)
    lazyDerivedGroupPools.add(emptyList)
    return emptyList
  }
  let sparseCache: Map<number, JapaneseWord> | null = new Map()
  let denseCache: (JapaneseWord | undefined)[] | null = null
  let bulkKana: string[] | null = null
  let lastLocalIndex = -2
  let sequentialHits = 0

  const promoteToBulk = (): void => {
    bulkKana = decodeStringColumn(
      views.kanaBytes,
      views.kanaOffsets,
      baseIndex,
      count,
      views.totalWords,
      views.kanaNulSeparated,
    )
    const dense = new Array<JapaneseWord | undefined>(count)
    if (sparseCache !== null) {
      for (const [idx, existing] of sparseCache) {
        dense[idx] = existing
      }
      sparseCache = null
    }
    denseCache = dense
  }

  const getAt = (localIndex: number): JapaneseWord => {
    if (denseCache !== null) {
      let word = denseCache[localIndex]
      if (word === undefined) {
        word = materializeBinaryWord(views, accessors, baseIndex + localIndex, bulkKana![localIndex]!)
        denseCache[localIndex] = word
      }
      return word
    }

    if (localIndex === lastLocalIndex + 1) {
      sequentialHits += 1
    } else {
      sequentialHits = 0
    }
    lastLocalIndex = localIndex

    let word = sparseCache!.get(localIndex)
    if (word === undefined) {
      if (sequentialHits >= BULK_KANA_SEQUENTIAL_THRESHOLD && count >= BULK_KANA_SEQUENTIAL_THRESHOLD) {
        promoteToBulk()
        word = materializeBinaryWord(views, accessors, baseIndex + localIndex, bulkKana![localIndex]!)
        denseCache![localIndex] = word
        return word
      }
      word = materializeBinaryWord(views, accessors, baseIndex + localIndex)
      sparseCache!.set(localIndex, word)
    }
    return word
  }
  const list = createReadOnlyWordListProxy(count, getAt)
  lazyBinaryWordLists.add(list)
  if (!hasIndexInRange(views.groupsWordIndices, baseIndex, baseIndex + count)) {
    lazyDerivedGroupPools.add(list)
  }
  return list
}

export function decodeBinaryWordsetLazy(
  inputBytes: Uint8Array,
  expected?: { version?: number; assetChecksum?: string },
): WordSets {
  // Isolate a private copy before validation so post-open mutations to the caller's buffer
  // cannot alter unread words or bypass upfront integrity checks.
  const views = parseBinaryWordsetViews(copyBytes(inputBytes), expected)
  validateFlagsAndOverrides(views)
  validateStringColumn(views.kanaBytes, views.kanaOffsets, views.totalWords, views.kanaNulSeparated, true)
  validateStringColumn(views.meaningBytes, views.meaningOffsets, views.totalWords, views.meaningNulSeparated, false)
  validateStringColumn(views.kanjiBytes, views.kanjiOffsets, views.totalWords, views.kanjiNulSeparated, false)
  validateSparseOverrides(views)

  const accessors = createLazyColumnAccessors(views)
  const hiraganaWords = createLazyWordList(views, accessors, 0, views.hiraganaCount)
  const katakanaWords = createLazyWordList(views, accessors, views.hiraganaCount, views.katakanaCount)
  const decoded: WordSets = {
    version: views.version,
    hiraganaWords,
    katakanaWords,
  }
  if (views.assetChecksum !== undefined) {
    decoded.assetChecksum = views.assetChecksum
  }
  if (views.hasExplicitBothForms) {
    decoded.bothForms = createLazyWordList(
      views,
      accessors,
      views.hiraganaCount + views.katakanaCount,
      views.bothFormsCount,
    )
  } else if (views.shouldDeriveBothForms) {
    installLazyBothForms(decoded)
  }

  return decoded
}

export function decodeBinaryWordset(
  inputBytes: Uint8Array,
  expected?: { version?: number; assetChecksum?: string },
): WordSets {
  const views = parseBinaryWordsetViews(inputBytes, expected)
  const {
    version,
    assetChecksum,
    hiraganaCount,
    katakanaCount,
    bothFormsCount,
    totalWords,
    hasExplicitBothForms,
    shouldDeriveBothForms,
    flags,
    kanaOffsets,
    meaningOffsets,
    kanjiOffsets,
    kanaBytes,
    meaningBytes,
    kanjiBytes,
    kanaNulSeparated,
    meaningNulSeparated,
    kanjiNulSeparated,
    romajiOverrideCount,
    groupsOverrideCount,
    groupsOverrideTotalItems,
    lengthOverrideCount,
    romajiWordIndices,
    romajiStringOffsets,
    groupsWordIndices,
    groupsItemCounts,
    groupsStringOffsets,
    lengthWordIndices,
    lengthValues,
    overrideStringBytes,
  } = views

  const kanaStrings = decodeStringColumn(kanaBytes, kanaOffsets, 0, totalWords, totalWords, kanaNulSeparated)
  const meaningStrings = decodeStringColumn(meaningBytes, meaningOffsets, 0, totalWords, totalWords, meaningNulSeparated)
  const kanjiStrings = decodeStringColumn(kanjiBytes, kanjiOffsets, 0, totalWords, totalWords, kanjiNulSeparated)

  let romajiCursor = 0
  let groupsCursor = 0
  let groupsFlatCursor = 0
  let lengthCursor = 0
  let globalIndex = 0

  const hydrateList = (count: number): JapaneseWord[] => {
    const list = new Array<JapaneseWord>(count)
    for (let i = 0; i < count; i += 1) {
      const idx = globalIndex
      globalIndex += 1
      const flag = flags[idx]!
      if ((flag & WORD_FLAG_RESERVED_MASK) !== 0) {
        throw new WordsetError("validation")
      }
      const kana = kanaStrings[idx]!
      if (!kana || /^\s+$/.test(kana)) throw new WordsetError("validation")
      const type: JapaneseWord["type"] = (flag & WORD_FLAG_TYPE_KATAKANA) !== 0 ? "katakana" : "hiragana"
      const hasRomaji = (flag & WORD_FLAG_HAS_ROMAJI_OVERRIDE) !== 0
      const hasGroups = (flag & WORD_FLAG_HAS_GROUPS_OVERRIDE) !== 0

      let word: JapaneseWord
      if (!hasRomaji && !hasGroups) {
        word = Object.create(compactWordPrototype) as JapaneseWord
        word.kana = kana
        word.type = type
      } else {
        let romajiValue: string | undefined
        if (hasRomaji) {
          if (romajiCursor >= romajiOverrideCount || romajiWordIndices[romajiCursor] !== idx) {
            throw new WordsetError("validation")
          }
          romajiValue = decodeUtf8(
            overrideStringBytes.subarray(romajiStringOffsets[romajiCursor]!, romajiStringOffsets[romajiCursor + 1]!),
          )
          romajiCursor += 1
        }
        let groupsValue: string[] | undefined
        if (hasGroups) {
          if (groupsCursor >= groupsOverrideCount || groupsWordIndices[groupsCursor] !== idx) {
            throw new WordsetError("validation")
          }
          const groupCount = groupsItemCounts[groupsCursor]!
          groupsValue = new Array<string>(groupCount)
          for (let g = 0; g < groupCount; g += 1) {
            groupsValue[g] = decodeUtf8(
              overrideStringBytes.subarray(
                groupsStringOffsets[groupsFlatCursor]!,
                groupsStringOffsets[groupsFlatCursor + 1]!,
              ),
            )
            groupsFlatCursor += 1
          }
          groupsCursor += 1
        }

        if (romajiValue !== undefined && !/\S/.test(romajiValue)) {
          const validEmpty = romajiValue === "" && EMPTY_ROMAJI_KANA_RE.test(kana)
            && (groupsValue ?? deriveWordGroups(kana)).length === 0
          if (!validEmpty) throw new WordsetError("validation")
        }

        if (hasRomaji && hasGroups) {
          word = { kana, romaji: romajiValue!, type, groups: groupsValue! }
        } else {
          const partial: TransferWord = { kana, type }
          if (hasRomaji) partial.romaji = romajiValue!
          if (hasGroups) partial.groups = groupsValue!
          Object.setPrototypeOf(partial, compactWordPrototype)
          word = partial as JapaneseWord
        }
        if (hasGroups && !arraysEqual(groupsValue!, deriveWordGroups(kana))) {
          markOverriddenGroupWord(word)
        }
      }

      if ((flag & WORD_FLAG_HAS_MEANING) !== 0) {
        word.meaning = meaningStrings[idx]!
      }
      if ((flag & WORD_FLAG_HAS_KANJI) !== 0) {
        word.kanji = kanjiStrings[idx]!
      }
      if ((flag & WORD_FLAG_HAS_LENGTH_OVERRIDE) !== 0) {
        if (lengthCursor >= lengthOverrideCount || lengthWordIndices[lengthCursor] !== idx) {
          throw new WordsetError("validation")
        }
        word.length = lengthValues[lengthCursor]!
        lengthCursor += 1
      }
      list[i] = word
    }
    lazyDerivedGroupPools.add(list)
    return list
  }

  const hiraganaWords = hydrateList(hiraganaCount)
  const katakanaWords = hydrateList(katakanaCount)
  const decoded: WordSets = {
    version,
    hiraganaWords,
    katakanaWords,
  }
  if (assetChecksum !== undefined) {
    decoded.assetChecksum = assetChecksum
  }
  if (hasExplicitBothForms) {
    decoded.bothForms = hydrateList(bothFormsCount)
  } else if (shouldDeriveBothForms) {
    installLazyBothForms(decoded)
  }

  if (
    romajiCursor !== romajiOverrideCount ||
    groupsCursor !== groupsOverrideCount ||
    groupsFlatCursor !== groupsOverrideTotalItems ||
    lengthCursor !== lengthOverrideCount
  ) {
    throw new WordsetError("validation")
  }

  return decoded
}
