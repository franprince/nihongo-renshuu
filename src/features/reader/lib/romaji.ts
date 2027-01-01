import { toHiragana as wkToHiragana, toRomaji as wkToRomaji } from 'wanakana'
import { kataToHira, MACRON_EXPANSIONS } from './japanese-script'

// Sounds written with a small vowel, mostly in loanwords. wanakana reads the
// small vowel as its own syllable (ファ → "fua"), so these are spelled here.
const EXTENDED: Record<string, string> = {
  ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo', ふゅ: 'fyu',
  てぃ: 'ti', でぃ: 'di', とぅ: 'tu', どぅ: 'du', てゅ: 'tyu', でゅ: 'dyu',
  うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
  ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo', ゔゅ: 'vyu',
  つぁ: 'tsa', つぃ: 'tsi', つぇ: 'tse', つぉ: 'tso',
  くぁ: 'kwa', くぃ: 'kwi', くぇ: 'kwe', くぉ: 'kwo', ぐぁ: 'gwa',
  すぃ: 'si', ずぃ: 'zi', いぇ: 'ye',
}
// A small っ before one of them doubles its consonant (ベッティング → betting).
const EXTENDED_SOUND = new RegExp(`(っ?)(${Object.keys(EXTENDED).join('|')})`, 'g')

const MACRON: Record<string, string> = { a: 'ā', i: 'ī', u: 'ū', e: 'ē', o: 'ō' }
const ROMAJI_CACHE_LIMIT = 4096
const ROMAJI_CACHE_MAX_KEY_LENGTH = 64
const romajiCache = new Map<string, string>()

/** Clears the bounded in-memory romaji cache. */
export function clearRomajiCache(): void {
  romajiCache.clear()
}

/**
 * Modified Hepburn romaji. A ー is a long vowel and gets a macron (ラーメン →
 * rāmen, ファンタジー → fantajī); everything else is spelled as written
 * (とう → tou). Pass text whose long vowels are already marked with ー: the
 * analyzer uses the tokenizer's pronunciation, other callers use hepburn().
 */
export function toRomaji(kana: string): string {
  if (!kana) return ''
  const cacheable = kana.length <= ROMAJI_CACHE_MAX_KEY_LENGTH
  if (cacheable) {
    const cached = romajiCache.get(kana)
    if (cached !== undefined) return cached
  }
  const spelled = kataToHira(kana).replace(EXTENDED_SOUND, (_, tsu: string, sound: string) => {
    const r = EXTENDED[sound]!
    return (tsu ? r[0] : '') + r
  })
  // Latin letters pass through wanakana untouched; a ー after them still becomes "-".
  const result = wkToRomaji(spelled).replace(/([aeiou])-/g, (_, v: string) => MACRON[v]!)
  if (cacheable) {
    if (romajiCache.size >= ROMAJI_CACHE_LIMIT) {
      const oldest = romajiCache.keys().next().value
      if (oldest !== undefined) romajiCache.delete(oldest)
    }
    romajiCache.set(kana, result)
  }
  return result
}

const O_SOUND = /[おこごそぞとどのほぼぽもよょろをぉ]/
const U_SOUND = /[うくぐすずつづぬふぶぷむゆゅるぅ]/

/**
 * Marks the long vowels Hepburn joins, in words without a pronunciation from
 * the tokenizer: おう / おお → ō and うう → ū (とうきょう → tōkyō). ああ, いい,
 * ええ and えい stay as written, since they so often span two parts of a word
 * (場合 baai, 先生 sensei). A verb's final う is its ending (思う → omou).
 */
function longVowels(kana: string, verb = false): string {
  const chars = [...kataToHira(kana)]
  return chars
    .map((c, i) => {
      const prev = chars[i - 1] ?? ''
      if (verb && i === chars.length - 1) return c
      if (c === 'う' && (O_SOUND.test(prev) || U_SOUND.test(prev))) return 'ー'
      if (c === 'お' && O_SOUND.test(prev)) return 'ー'
      return c
    })
    .join('')
}

export const hepburn = (kana: string, verb = false) => toRomaji(longVowels(kana, verb))

const PARTICLES: Record<string, string> = { wa: 'は', wo: 'を', o: 'を', e: 'へ' }

/** Romaji text to hiragana; words typed alone as "wa", "wo"/"o" and "e" become the particles は, を and へ. */
export function romajiToKana(text: string): string {
  return text
    .toLowerCase()
    .replace(/\r\n?/g, '\n')
    .replace(/[āīūēōâîûêô]/g, (c) => MACRON_EXPANSIONS[c]!)
    .split(/(\s+)/)
    .map((w, i, all) => {
      if (/^\s+$/.test(w)) return w.replace(/[^\n]/g, '')
      const particle = PARTICLES[w]
      // Treat it as a particle only between other words.
      if (particle && i > 0 && i < all.length - 1) return particle
      return wkToHiragana(w)
    })
    .join('')
}
