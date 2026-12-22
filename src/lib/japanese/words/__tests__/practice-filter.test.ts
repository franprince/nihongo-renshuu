import { describe, expect, test } from "bun:test"
import { BASIC_HIRAGANA_GROUP_IDS, isBasicHiraganaSelection, resolvePracticeFilter } from "../filtering"
import { getCharacterGroups } from "../../shared/kana-dictionary-loader"
import { beginnerSettings } from "@/lib/practice-preferences"
import type { CharacterGroup } from "@/types/japanese"

const groups: CharacterGroup[] = [
    { id: "h1", type: "hiragana", characters: ["あ"], label: "a", labelJp: "あ" },
    { id: "k1", type: "katakana", characters: ["ア"], label: "a", labelJp: "ア" },
]
const customFilter = { selectedGroups: ["h1"], minLength: 10, maxLength: 10 }

describe("active Words practice filters", () => {
    test.each([
        ["hiragana", ["h1"]], ["katakana", ["k1"]], ["both", ["h1", "k1"]],
    ] as const)("%s ignores hidden Custom groups and length", (mode, selectedGroups) => {
        const original = structuredClone({ groups, customFilter })
        expect(resolvePracticeFilter(mode, customFilter, groups)).toEqual({ selectedGroups: [...selectedGroups], minLength: 3, maxLength: 6 })
        expect({ groups, customFilter }).toEqual(original)
    })
    test("Custom restores its saved filter without changing the editing draft", () => {
        resolvePracticeFilter("katakana", customFilter, groups)
        expect(resolvePracticeFilter("custom", customFilter, groups)).toBe(customFilter)
    })
    test("beginnerSettings preserves h1-h10 via resolvePracticeFilter while standard hiragana keeps all 26 groups", async () => {
        const allGroups = await getCharacterGroups()
        const beginnerFilter = resolvePracticeFilter(beginnerSettings.mode, beginnerSettings.filter!, allGroups)
        expect(beginnerFilter).toBe(beginnerSettings.filter!)
        expect(beginnerFilter.selectedGroups).toEqual([...BASIC_HIRAGANA_GROUP_IDS])

        const standardHiragana = resolvePracticeFilter("hiragana", beginnerSettings.filter!, allGroups)
        expect(standardHiragana.selectedGroups).toHaveLength(26)
        expect(standardHiragana.selectedGroups).toContain("h11_a")
        expect(standardHiragana.selectedGroups).toContain("h26_a")
    })
    test("isBasicHiraganaSelection matches only the exact 10 gojūon hiragana rows", () => {
        expect(isBasicHiraganaSelection(BASIC_HIRAGANA_GROUP_IDS)).toBe(true)
        expect(isBasicHiraganaSelection([...BASIC_HIRAGANA_GROUP_IDS].reverse())).toBe(true)
        expect(isBasicHiraganaSelection(BASIC_HIRAGANA_GROUP_IDS.slice(0, 9))).toBe(false)
        expect(isBasicHiraganaSelection([...BASIC_HIRAGANA_GROUP_IDS, "h11_a"])).toBe(false)
        expect(isBasicHiraganaSelection([...BASIC_HIRAGANA_GROUP_IDS.slice(0, 9), "h11_a"])).toBe(false)
        expect(isBasicHiraganaSelection(["h1", "h1", "h2", "h3", "h4", "h5", "h6", "h7", "h8", "h9"])).toBe(false)
    })
})
