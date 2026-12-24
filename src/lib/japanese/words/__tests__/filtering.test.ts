import { describe, expect, spyOn, test } from "bun:test"
import {
    buildFilterKey,
    clampWordsetForMobile,
    filterWordPool,
    filterWordPools,
    getLengthBucketedPools,
    isMeaningBlacklisted,
    MOBILE_WORDSET_MAX,
    sanitizeWordSets,
    selectWordPool,
    selectWordPools,
} from "../filtering"
import { blacklist } from "../../shared/blacklist"
import {
    COMPACT_WORDSET_V2_FORMAT,
    decodeBinaryWordset,
    decodeCompactWordset,
    encodeBinaryWordset,
} from "../../wordsets/build"
import {
    buildPoolGroupBitmasks,
    createWordGroupMatcher,
    getOverriddenGroupWordCount,
    hasPoolOverriddenGroups,
    isPoolGroupBitmasksCurrent,
} from "../../wordsets"
import kanaDictionary from "../../shared/kanaDictionary.json"
import { createSeededRandom } from "@/lib/core/random"
import type { JapaneseWord } from "@/types/japanese"

const word = (kana: string, groups = ["a"]): JapaneseWord => ({ kana, groups, type: "hiragana", romaji: "a" })
describe("candidate filtering boundaries", () => {
    test("mobile sampling caps large pools, keeps unique members, and preserves the source", () => {
        const source = Array.from({ length: 1600 }, (_, i) => word(`あ${i}`))
        const original = [...source]
        const sample = clampWordsetForMobile(source, true, createSeededRandom(3))
        expect(sample).toHaveLength(1500)
        expect(new Set(sample).size).toBe(1500)
        expect(sample.every(item => source.includes(item))).toBe(true)
        expect(source).toEqual(original)
        expect(clampWordsetForMobile(source, false)).toBe(source)
        expect(clampWordsetForMobile(sample, true)).toBe(sample)
    })
    test("mobile sampling matches Fisher-Yates deterministically without copying the full source array", () => {
        const source = Array.from({ length: 5000 }, (_, i) => word(`い${i}`))
        const reference = [...source]
        const refRandom = createSeededRandom(42)
        for (let i = 0; i < 1500; i += 1) {
            const j = i + Math.floor(refRandom() * (reference.length - i))
            const current = reference[i]!
            reference[i] = reference[j]!
            reference[j] = current
        }
        const expected = reference.slice(0, 1500)

        let indexedReads = 0
        let iteratorCalls = 0
        const trackedSource = new Proxy(source, {
            get(target, prop, receiver) {
                if (prop === Symbol.iterator) {
                    iteratorCalls += 1
                } else if (typeof prop === "string" && /^\d+$/.test(prop)) {
                    indexedReads += 1
                }
                return Reflect.get(target, prop, receiver)
            },
        })

        const sample = clampWordsetForMobile(trackedSource, true, createSeededRandom(42))
        expect(sample).toEqual(expected)
        expect(iteratorCalls).toBe(0)
        expect(indexedReads).toBe(1500)
    })
    test("cache keys preserve policy distinctions and normalize group order without mutating it", () => {
        const filter = { selectedGroups: ["b", "a"], minLength: 1, maxLength: 4 }
        const original = structuredClone(filter)
        const key = buildFilterKey("both", filter, "en", false)
        expect(buildFilterKey("both", { ...filter, selectedGroups: ["a", "b"] }, "en", false)).toBe(key)
        const keys = [key, buildFilterKey("both", filter, "en", true), buildFilterKey("both", filter, "es", false),
            buildFilterKey("hiragana", filter, "en", false), buildFilterKey("both", { ...filter, minLength: 2 }, "en", false),
            buildFilterKey("both", undefined, "en", false)]
        expect(new Set(keys).size).toBe(keys.length)
        expect(filter).toEqual(original)
    })
    test("blacklist and inclusive filters work independently without modifying datasets", () => {
        const first = word("あ")
        const second = word("あい", ["a", "b"])
        const forbidden = { ...word("あ"), meaning: "SEXUAL content" }
        const words = [first, second, word("あいう"), forbidden]
        const original = structuredClone(words)
        expect(filterWordPool(words)).toEqual([first, second, words[2]!])
        expect(filterWordPool(words, { selectedGroups: ["a", "b"], minLength: 1, maxLength: 2 })).toEqual([first, second])
        expect(filterWordPool(words, { selectedGroups: ["a"], minLength: 1, maxLength: 2 })).toEqual([first])
        expect(filterWordPool(words, { selectedGroups: [], minLength: 1, maxLength: 2 })).toEqual([])
        expect(words).toEqual(original)
    })
    test("compiled blacklist regex matches all terms case-insensitively including accented terms", () => {
        for (const term of blacklist) {
            expect(isMeaningBlacklisted(`prefix ${term} suffix`)).toBe(true)
            expect(isMeaningBlacklisted(`prefix ${term.toUpperCase()} suffix`)).toBe(true)
        }
        expect(isMeaningBlacklisted("disfunción ERÉCTIL")).toBe(true)
        expect(isMeaningBlacklisted("normal vocabulary meaning")).toBe(false)
        expect(isMeaningBlacklisted("")).toBe(false)
        expect(isMeaningBlacklisted(undefined)).toBe(false)
    })
    test("combines optional dual-form words only for mixed/custom pools", () => {
        const h = word("あ"), k = word("ア"), both = word("あア")
        const data = { version: 1, hiraganaWords: [h], katakanaWords: [k], bothForms: [both] }
        expect(selectWordPool(data, "hiragana")).toEqual([h])
        expect(selectWordPool(data, "katakana")).toEqual([k])
        expect(selectWordPool(data, "both")).toEqual([h, k, both])
        expect(selectWordPool({ ...data, bothForms: undefined }, "custom")).toEqual([h, k])
    })
    test("sanitizes wordsets without copying clean arrays and filters across source pools directly", () => {
        const cleanH = [word("あ")]
        const cleanK = [word("ア")]
        const cleanBoth = [word("あア")]
        const cleanData = { version: 1, hiraganaWords: cleanH, katakanaWords: cleanK, bothForms: cleanBoth }
        const sanitizedClean = sanitizeWordSets(cleanData)
        expect(sanitizedClean.hiraganaWords).toBe(cleanH)
        expect(sanitizedClean.katakanaWords).toBe(cleanK)
        expect(sanitizedClean.bothForms).toBe(cleanBoth)

        const dirtyH = [word("あ"), { ...word("い"), meaning: "contains SEMEN" }]
        const dirtyOriginal = structuredClone(dirtyH)
        const sanitizedDirty = sanitizeWordSets({ version: 1, hiraganaWords: dirtyH, katakanaWords: cleanK })
        expect(sanitizedDirty.hiraganaWords).toEqual([dirtyH[0]!])
        expect(dirtyH).toEqual(dirtyOriginal)

        const pools = selectWordPools(sanitizedClean, "both")
        expect(pools).toEqual([cleanH, cleanK, cleanBoth])
        expect(pools[0]).toBe(cleanH)
        expect(pools[1]).toBe(cleanK)
        expect(pools[2]).toBe(cleanBoth)
        expect(filterWordPools(pools, { selectedGroups: ["a"], minLength: 1, maxLength: 2 }, { skipBlacklist: true }))
            .toEqual([cleanH[0]!, cleanK[0]!, cleanBoth[0]!])
    })
    test("skips lazy derived bothForms in selectWordPools and filters compact-v2 words without materializing groups", () => {
        const decoded = decodeCompactWordset({
            format: COMPACT_WORDSET_V2_FORMAT,
            version: 1,
            deriveBothForms: true,
            hiraganaWords: [
                ["あい", "love"],
                ["かき", "persimmon"],
            ],
            katakanaWords: [
                ["アイ", "eye"],
                ["あイ", "mixed"],
                ["カスタム", "override", null, null, null, ["custom-override"]],
            ],
        })

        const bothPools = selectWordPools(decoded, "both")
        expect(bothPools).toEqual([decoded.hiraganaWords, decoded.katakanaWords])
        expect(Object.getOwnPropertyDescriptor(decoded, "bothForms")?.get).toBeDefined()

        const kataGroups = Object.keys(kanaDictionary.katakana)
        const pureKata = filterWordPools([decoded.katakanaWords], { selectedGroups: kataGroups, minLength: 2, maxLength: 4 })
        expect(pureKata.map(w => w.kana)).toEqual(["アイ"])
        expect(Object.getOwnPropertyDescriptor(decoded.katakanaWords[0]!, "groups")?.get).toBeDefined()
        expect(Object.getOwnPropertyDescriptor(decoded.katakanaWords[1]!, "groups")?.get).toBeDefined()

        const overrideMatch = filterWordPools([decoded.katakanaWords], { selectedGroups: ["custom-override"], minLength: 2, maxLength: 4 })
        expect(overrideMatch.map(w => w.kana)).toEqual(["カスタム"])
    })
    test("lazy group matcher agrees with materialized groups for random kana and group subsets", () => {
        const random = createSeededRandom(211)
        const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]!
        const scripts = kanaDictionary as Record<string, Record<string, { characters: Record<string, unknown> }>>
        const groupIds = Object.values(scripts).flatMap(groups => Object.keys(groups))
        const units = [...Object.values(scripts).flatMap(groups => Object.values(groups).flatMap(group => Object.keys(group.characters))), "ー", "っ", "ッ", "ゃ", "漢"]
        const kanaList = Array.from({ length: 400 }, () => Array.from({ length: 1 + Math.floor(random() * 4) }, () => pick(units)).join(""))
        const payload = {
            format: COMPACT_WORDSET_V2_FORMAT,
            version: 1,
            hiraganaWords: kanaList.map(kana => [kana, "m", null, "x"]),
            katakanaWords: [],
        }
        const decoded = decodeCompactWordset(payload)
        const materializedGroups = decodeCompactWordset(payload).hiraganaWords.map(materialized => materialized.groups)
        const subsets = [groupIds, ...Array.from({ length: 60 }, () => groupIds.filter(() => random() < 0.3 + random() * 0.6))]
        for (const selected of subsets) {
            const matches = createWordGroupMatcher(selected)
            const selectedSet = new Set(selected)
            decoded.hiraganaWords.forEach((lazyWord, index) => {
                expect(matches(lazyWord)).toBe(materializedGroups[index]!.every(group => selectedSet.has(group)))
            })
        }
        for (const lazyWord of decoded.hiraganaWords) {
            expect(Object.getOwnPropertyDescriptor(lazyWord, "groups")?.get).toBeDefined()
        }
    })
    test("lazy group matcher recognizes groups getters inherited from a shared prototype", () => {
        const decoded = decodeCompactWordset({ format: COMPACT_WORDSET_V2_FORMAT, version: 1, hiraganaWords: [["かき"]], katakanaWords: [] })
        const lazyGroups = Object.getOwnPropertyDescriptor(decoded.hiraganaWords[0]!, "groups")!
        const prototypeWord = Object.create(Object.defineProperty({}, "groups", lazyGroups)) as JapaneseWord
        prototypeWord.kana = "かき"
        const kGroup = decodeCompactWordset({ format: COMPACT_WORDSET_V2_FORMAT, version: 1, hiraganaWords: [["かき"]], katakanaWords: [] }).hiraganaWords[0]!.groups
        expect(createWordGroupMatcher(kGroup)(prototypeWord)).toBe(true)
        expect(createWordGroupMatcher(["h1"])(prototypeWord)).toBe(false)
        expect(Object.getOwnPropertyDescriptor(prototypeWord, "groups")).toBeUndefined()

        // Once materialized with a custom group list, the matcher respects the own property instead of the lazy prototype getter
        prototypeWord.groups = ["custom-only"]
        expect(createWordGroupMatcher(["custom-only"])(prototypeWord)).toBe(true)
        expect(createWordGroupMatcher(kGroup)(prototypeWord)).toBe(false)

        // Null-prototype words with explicit groups match via own groups without throwing
        const nullProtoWord = Object.assign(Object.create(null), { kana: "かき", romaji: "kaki", type: "hiragana", groups: ["h1"] }) as JapaneseWord
        expect(createWordGroupMatcher(["h1"])(nullProtoWord)).toBe(true)
        expect(createWordGroupMatcher(kGroup)(nullProtoWord)).toBe(false)
    })
    test("custom mode prunes non-matching script entries while preserving cross-script words that match the selected script", () => {
        const h = [word("あ", ["h1"])]
        const k = [word("ア", ["k1"])]
        const data = { version: 1, hiraganaWords: h, katakanaWords: k }

        expect(selectWordPools(data, "custom", { selectedGroups: ["h1", "h2"], minLength: 1, maxLength: 4 })).toEqual([h])
        expect(selectWordPools(data, "custom", { selectedGroups: ["k1", "k2"], minLength: 1, maxLength: 4 })).toEqual([k])
        expect(selectWordPools(data, "custom", { selectedGroups: ["h1", "k1"], minLength: 1, maxLength: 4 })).toEqual([h, k])
        expect(selectWordPools(data, "custom", { selectedGroups: ["custom-group"], minLength: 1, maxLength: 4 })).toEqual([h, k])

        // Compact-v2 katakanaWords containing hiragana+chōonpu words (only hiragana groups) are preserved without materializing groups.
        const decoded = decodeCompactWordset({
            format: COMPACT_WORDSET_V2_FORMAT,
            version: 1,
            deriveBothForms: true,
            hiraganaWords: [
                ["あい", "love"],
                ["アイウ", "kata-in-hira"],
            ],
            katakanaWords: [
                ["アイ", "eye"],
                ["しーん", "dead silence"],
                ["えいえいおー", "heave-ho"],
            ],
        })
        const allHiraGroups = Object.keys(kanaDictionary.hiragana)
        const hiraPools = selectWordPools(decoded, "custom", { selectedGroups: allHiraGroups, minLength: 1, maxLength: 6 })
        const hiraMatched = filterWordPools(hiraPools, { selectedGroups: allHiraGroups, minLength: 1, maxLength: 6 })
        expect(hiraMatched.map(w => w.kana)).toEqual(["あい", "しーん", "えいえいおー"])

        const allKataGroups = Object.keys(kanaDictionary.katakana)
        const kataPools = selectWordPools(decoded, "custom", { selectedGroups: allKataGroups, minLength: 1, maxLength: 6 })
        const kataMatched = filterWordPools(kataPools, { selectedGroups: allKataGroups, minLength: 1, maxLength: 6 })
        expect(kataMatched.map(w => w.kana)).toEqual(["アイ", "アイウ"])

        for (const w of [...decoded.hiraganaWords, ...decoded.katakanaWords]) {
            expect(Object.getOwnPropertyDescriptor(w, "groups")?.get).toBeDefined()
        }
        expect(Object.getOwnPropertyDescriptor(decoded, "bothForms")?.get).toBeDefined()
    })
    test("all-dictionary-groups shortcut respects explicit groups overrides in both unbounded and bounded modes", () => {
        const allDictionaryGroups = [
            ...Object.keys(kanaDictionary.hiragana),
            ...Object.keys(kanaDictionary.katakana),
        ]
        const decoded = decodeCompactWordset({
            format: COMPACT_WORDSET_V2_FORMAT,
            version: 1,
            hiraganaWords: [
                ["あい", "love"],
                ["かき", "persimmon"],
                ["さし", "override-excluded", null, null, null, ["custom-override"]],
                ["たち", "override-included", null, null, null, ["h1"]],
            ],
            katakanaWords: [],
        })
        const filter = { selectedGroups: allDictionaryGroups, minLength: 2, maxLength: 2 }

        // Unbounded path excludes decoded custom-override word.
        const unbounded = filterWordPools([decoded.hiraganaWords], filter, { skipBlacklist: true })
        expect(unbounded.map(w => w.kana)).toEqual(["あい", "かき", "たち"])

        // Bounded / mobile reservoir path also excludes decoded custom-override word.
        const bounded = filterWordPools([decoded.hiraganaWords], filter, {
            skipBlacklist: true,
            maxResults: 10,
            random: createSeededRandom(7),
        })
        expect(bounded.map(w => w.kana)).toEqual(["あい", "かき", "たち"])

        // Mutating groups on a lazy word invalidates the all-groups shortcut as well.
        decoded.hiraganaWords[1]!.groups = ["mutated-override"]
        const afterMutationUnbounded = filterWordPools([decoded.hiraganaWords], filter, { skipBlacklist: true })
        expect(afterMutationUnbounded.map(w => w.kana)).toEqual(["あい", "たち"])

        const afterMutationBounded = filterWordPools([decoded.hiraganaWords], filter, {
            skipBlacklist: true,
            maxResults: 10,
            random: createSeededRandom(7),
        })
        expect(afterMutationBounded.map(w => w.kana)).toEqual(["あい", "たち"])

        // Unmodified lazy word still retains its lazy groups getter.
        expect(Object.getOwnPropertyDescriptor(decoded.hiraganaWords[0]!, "groups")?.get).toBeDefined()
    })
    test("length-bucketed pools narrow candidates to [minLength, maxLength] without mutating source wordSets", () => {
        const decoded = decodeCompactWordset({
            format: COMPACT_WORDSET_V2_FORMAT,
            version: 1,
            deriveBothForms: true,
            hiraganaWords: [
                ["あ", "len-1"],
                ["あい", "len-2"],
                ["あいう", "len-3"],
                ["あいうえ", "len-4"],
                ["あいうえお", "len-5"],
            ],
            katakanaWords: [],
        })
        const snapshot = decoded.hiraganaWords.map(w => w.kana)
        const buckets = getLengthBucketedPools(decoded, [decoded.hiraganaWords], {
            selectedGroups: ["h1"],
            minLength: 2,
            maxLength: 4,
        })
        const bucketKana = buckets.flatMap(bucket => bucket.map(w => w.kana))
        expect(bucketKana).toEqual(["あい", "あいう", "あいうえ"])
        expect(decoded.hiraganaWords.map(w => w.kana)).toEqual(snapshot)
        for (const w of decoded.hiraganaWords) {
            expect(Object.getOwnPropertyDescriptor(w, "groups")?.get).toBeDefined()
            expect(Object.getOwnPropertyDescriptor(w, "romaji")?.get).toBeDefined()
        }
    })
    test("filterWordPools mobile reservoir sampling caps output at MOBILE_WORDSET_MAX with unique entries", () => {
        const source = Array.from({ length: 4000 }, (_, i) => word(`あ${i}`, ["h1"]))
        const original = [...source]
        const sample = filterWordPools([source], { selectedGroups: ["h1"], minLength: 1, maxLength: 10 }, {
            skipBlacklist: true,
            mobile: true,
            random: createSeededRandom(17),
        })
        expect(sample).toHaveLength(MOBILE_WORDSET_MAX)
        expect(new Set(sample).size).toBe(MOBILE_WORDSET_MAX)
        expect(sample.every(item => source.includes(item))).toBe(true)
        expect(source).toEqual(original)
    })
    test("compact pool group matching skips per-word Object.getPrototypeOf calls and respects explicit overrides", () => {
        const decoded = decodeCompactWordset({
            format: COMPACT_WORDSET_V2_FORMAT,
            version: 1,
            hiraganaWords: [
                ["あい", "love"],
                ["かき", "persimmon"],
                ["さし", "measure"],
            ],
            katakanaWords: [],
        })
        const protoSpy = spyOn(Object, "getPrototypeOf")
        try {
            const matched = filterWordPools([decoded.hiraganaWords], { selectedGroups: ["h1"], minLength: 2, maxLength: 2 }, {
                skipBlacklist: true,
            })
            expect(matched.map(w => w.kana)).toEqual(["あい"])
            expect(protoSpy).not.toHaveBeenCalled()
        } finally {
            protoSpy.mockRestore()
        }

        // Mutating groups on a compact word invalidates the bitmask fast path and respects the override.
        decoded.hiraganaWords[1]!.groups = ["h1"]
        const afterOverride = filterWordPools([decoded.hiraganaWords], { selectedGroups: ["h1"], minLength: 2, maxLength: 2 }, {
            skipBlacklist: true,
        })
        expect(afterOverride.map(w => w.kana)).toEqual(["あい", "かき"])
    })
    test("reading derived groups before reassigning them still invalidates group bitmasks with and without a result limit", () => {
        const allDictionaryGroups = [
            ...Object.keys(kanaDictionary.hiragana),
            ...Object.keys(kanaDictionary.katakana),
        ]
        const compactDecoded = decodeCompactWordset({
            format: COMPACT_WORDSET_V2_FORMAT,
            version: 1,
            hiraganaWords: [
                ["あい", "love"],
                ["かき", "persimmon"],
                ["さし", "measure"],
            ],
            katakanaWords: [
                ["アイ", "eye"],
            ],
        })
        const binaryDecoded = decodeBinaryWordset(encodeBinaryWordset({
            version: 1,
            hiraganaWords: [
                { kana: "あい", type: "hiragana", meaning: "love" },
                { kana: "かき", type: "hiragana", meaning: "persimmon" },
                { kana: "さし", type: "hiragana", meaning: "measure" },
            ],
            katakanaWords: [
                { kana: "アイ", type: "katakana", meaning: "eye" },
            ],
        }))

        const subsetFilter = { selectedGroups: ["h1"], minLength: 2, maxLength: 2 }
        const allDictFilter = { selectedGroups: allDictionaryGroups, minLength: 2, maxLength: 2 }

        for (const decoded of [compactDecoded, binaryDecoded]) {
            // Warm up pool bitmasks and cross-script spill cache before reading groups.
            expect(filterWordPools([decoded.hiraganaWords], subsetFilter, { skipBlacklist: true }).map(w => w.kana))
                .toEqual(["あい"])
            expect(filterWordPools([decoded.hiraganaWords], subsetFilter, {
                skipBlacklist: true,
                maxResults: 10,
                random: createSeededRandom(11),
            }).map(w => w.kana)).toEqual(["あい"])
            expect(selectWordPools(decoded, "custom", subsetFilter)).toEqual([decoded.hiraganaWords])

            // Reading derived groups materializes the property; subsequent reassignment must still be honored.
            const target = decoded.hiraganaWords[1]!
            expect(target.groups).toEqual(["h2"])
            target.groups = ["h1"]

            expect(filterWordPools([decoded.hiraganaWords], subsetFilter, { skipBlacklist: true }).map(w => w.kana))
                .toEqual(["あい", "かき"])
            expect(filterWordPools([decoded.hiraganaWords], subsetFilter, {
                skipBlacklist: true,
                maxResults: 10,
                random: createSeededRandom(11),
            }).map(w => w.kana)).toEqual(["あい", "かき"])

            // Reassigning again to a non-dictionary group must also be respected under all-dictionary-groups filtering.
            target.groups = ["custom-after-read"]
            expect(filterWordPools([decoded.hiraganaWords], allDictFilter, { skipBlacklist: true }).map(w => w.kana))
                .toEqual(["あい", "さし"])
            expect(filterWordPools([decoded.hiraganaWords], allDictFilter, {
                skipBlacklist: true,
                maxResults: 10,
                random: createSeededRandom(11),
            }).map(w => w.kana)).toEqual(["あい", "さし"])

            // Reading then reassigning a katakana word's groups to a hiragana group must surface in custom hiragana selection.
            const kataTarget = decoded.katakanaWords[0]!
            expect(kataTarget.groups).toEqual(["k1"])
            // Query custom hiragana pools after reading (before reassignment) to exercise spill cache invalidation.
            expect(selectWordPools(decoded, "custom", subsetFilter)).toEqual([decoded.hiraganaWords])
            kataTarget.groups = ["h1"]
            const customHiraPools = selectWordPools(decoded, "custom", subsetFilter)
            expect(filterWordPools(customHiraPools, subsetFilter, { skipBlacklist: true }).map(w => w.kana))
                .toEqual(["あい", "アイ"])
            expect(filterWordPools(customHiraPools, subsetFilter, {
                skipBlacklist: true,
                maxResults: 10,
                random: createSeededRandom(11),
            }).map(w => w.kana)).toEqual(["あい", "アイ"])

            // Unread words in the pool retain their lazy groups descriptor.
            expect(Object.hasOwn(decoded.hiraganaWords[0]!, "groups")
                ? Object.getOwnPropertyDescriptor(decoded.hiraganaWords[0]!, "groups")?.get
                : Object.getOwnPropertyDescriptor(Object.getPrototypeOf(decoded.hiraganaWords[0]!), "groups")?.get)
                .toBeDefined()
        }
    })
    test("reading derived groups without reassigning them reuses spill caches and group bitmasks", () => {
        const compactDecoded = decodeCompactWordset({
            format: COMPACT_WORDSET_V2_FORMAT,
            version: 1,
            hiraganaWords: [
                ["あい", "love"],
                ["かき", "persimmon"],
                ["さし", "measure"],
            ],
            katakanaWords: [
                ["アイ", "eye"],
                ["カキ", "oyster"],
            ],
        })
        const binaryDecoded = decodeBinaryWordset(encodeBinaryWordset({
            version: 1,
            hiraganaWords: [
                { kana: "あい", type: "hiragana", meaning: "love" },
                { kana: "かき", type: "hiragana", meaning: "persimmon" },
                { kana: "さし", type: "hiragana", meaning: "measure" },
            ],
            katakanaWords: [
                { kana: "アイ", type: "katakana", meaning: "eye" },
                { kana: "カキ", type: "katakana", meaning: "oyster" },
            ],
        }))

        const subsetFilter = { selectedGroups: ["h1"], minLength: 2, maxLength: 2 }

        for (const decoded of [compactDecoded, binaryDecoded]) {
            // Warm up spill cache and pool group bitmasks before reading groups.
            expect(selectWordPools(decoded, "custom", subsetFilter)).toEqual([decoded.hiraganaWords])
            expect(filterWordPools([decoded.hiraganaWords], subsetFilter, {
                skipBlacklist: true,
                skipLengthCheck: true,
            }).map(w => w.kana)).toEqual(["あい"])

            const countBefore = getOverriddenGroupWordCount()
            const masksBefore = buildPoolGroupBitmasks(decoded.hiraganaWords)
            expect(masksBefore).not.toBeNull()

            // Instrument kana reads on cached pools to detect unnecessary rescans or bitmask rebuilds.
            let katakanaKanaReads = 0
            Object.defineProperty(decoded.katakanaWords[1]!, "kana", {
                configurable: true,
                enumerable: true,
                get() {
                    katakanaKanaReads += 1
                    return "カキ"
                },
            })
            let hiraganaKanaReads = 0
            Object.defineProperty(decoded.hiraganaWords[1]!, "kana", {
                configurable: true,
                enumerable: true,
                get() {
                    hiraganaKanaReads += 1
                    return "かき"
                },
            })

            // Reading derived groups (as the game does on each round) must not count as an override.
            expect(decoded.hiraganaWords[0]!.groups).toEqual(["h1"])
            expect(decoded.katakanaWords[0]!.groups).toEqual(["k1"])

            expect(getOverriddenGroupWordCount()).toBe(countBefore)
            expect(hasPoolOverriddenGroups(decoded.hiraganaWords)).toBe(false)
            expect(hasPoolOverriddenGroups(decoded.katakanaWords)).toBe(false)
            expect(isPoolGroupBitmasksCurrent(masksBefore!)).toBe(true)

            const protoSpy = spyOn(Object, "getPrototypeOf")
            try {
                // Custom filter selection must reuse the cached cross-script spill pool without rescanning katakanaWords.
                expect(selectWordPools(decoded, "custom", subsetFilter)).toEqual([decoded.hiraganaWords])
                expect(katakanaKanaReads).toBe(0)

                // Filtering must reuse the cached group bitmasks without falling back to kana or prototype checks.
                expect(filterWordPools([decoded.hiraganaWords], subsetFilter, {
                    skipBlacklist: true,
                    skipLengthCheck: true,
                }).map(w => w.kana)).toEqual(["あい"])
                expect(filterWordPools([decoded.hiraganaWords], subsetFilter, {
                    skipBlacklist: true,
                    skipLengthCheck: true,
                    maxResults: 10,
                    random: createSeededRandom(11),
                }).map(w => w.kana)).toEqual(["あい"])
                expect(hiraganaKanaReads).toBe(0)
                expect(protoSpy).not.toHaveBeenCalled()
            } finally {
                protoSpy.mockRestore()
            }
        }
    })
})

test("excludes marks without a playable reading", () => {
    const mark = { ...word("ー", []), romaji: "" }
    const valid = word("あ")
    expect(sanitizeWordSets({ version: 1, hiraganaWords: [mark, valid], katakanaWords: [] }).hiraganaWords).toEqual([valid])
})
