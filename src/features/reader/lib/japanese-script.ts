const KANJI = /[\p{Script=Han}々〆ヶ]/u
const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々〆ー]/u

export const hasKanji = (s: string) => KANJI.test(s)
export const hasJapanese = (s: string) => JAPANESE.test(s)
export const isKanji = (ch: string) => KANJI.test(ch)

/** Katakana to hiragana by code point; unlike wanakana it keeps ー as written. */
export function kataToHira(s: string): string {
  let out = ''
  let last = 0
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code >= 0x30a1 && code <= 0x30f6) {
      if (i > last) out += s.slice(last, i)
      out += String.fromCharCode(code - 0x60)
      last = i + 1
    }
  }
  if (last === 0) return s
  return last < s.length ? out + s.slice(last) : out
}

export const MACRON_EXPANSIONS: Record<string, string> = {
  ā: 'aa',
  ī: 'ii',
  ū: 'uu',
  ē: 'ee',
  ō: 'ou',
  â: 'aa',
  î: 'ii',
  û: 'uu',
  ê: 'ee',
  ô: 'ou',
}

// One Hepburn/wāpuro syllable, a syllabic n, or the first half of a double consonant.
const SYLLABLE = "(?:(?:[kgsztdnhbpmr]y?|ch|sh|j|jy|ts|f|w|y)?[aeiou]|n'?|([kgsztdhbpmrfjc])(?=\\1)|-)"
const SYLLABLE_STEP = new RegExp(SYLLABLE, 'y')

function isRomajiWord(word: string): boolean {
  SYLLABLE_STEP.lastIndex = 0
  while (SYLLABLE_STEP.lastIndex < word.length) {
    if (!SYLLABLE_STEP.test(word)) return false
  }
  return word.length > 0
}

/** True when every word could be romaji (so "sushi o tabemasu" passes and "I love you" does not). */
export function looksLikeRomaji(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/[āīūēōâîûêô]/g, (c) => MACRON_EXPANSIONS[c]!)
    .replace(/[.,!?"'()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  return words.length > 0 && words.every(isRomajiWord)
}
