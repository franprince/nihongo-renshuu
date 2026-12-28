import { toHiragana as wkToHiragana, toRomaji as wkToRomaji } from 'wanakana'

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

export function hiraToKata(s: string): string {
  return s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
}

/** Reading of the dictionary form, from the surface reading: 食べ/たべ + る → たべる. */
export function baseReading(surface: string, base: string, reading: string): string {
  if (!reading || surface === base) return reading
  let common = 0
  while (common < surface.length && surface[common] === base[common]) common++
  const kanaTail = surface.slice(common)
  const stem = kataToHira(reading).slice(0, reading.length - kataToHira(kanaTail).length)
  return stem + kataToHira(base.slice(common))
}

const PUNCTUATION: Record<string, string> = {
  '。': '.', '、': ',', '！': '!', '？': '?', '「': '"', '」': '"', '『': '"', '』': '"',
  '（': '(', '）': ')', '・': ' ', '…': '...', '～': '~', '：': ':', '；': ';', '　': ' ',
}

export function romanizePunctuation(s: string): string {
  return s.replace(/[。、！？「」『』（）・…～：；　]/g, (c) => PUNCTUATION[c]!)
}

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

const MACRONS: Record<string, string> = { ā: 'aa', ī: 'ii', ū: 'uu', ē: 'ee', ō: 'ou', â: 'aa', î: 'ii', û: 'uu', ê: 'ee', ô: 'ou' }
const PARTICLES: Record<string, string> = { wa: 'は', wo: 'を', o: 'を', e: 'へ' }

/** Romaji text to hiragana; words typed alone as "wa", "wo"/"o" and "e" become the particles は, を and へ. */
export function romajiToKana(text: string): string {
  return text
    .toLowerCase()
    .replace(/\r\n?/g, '\n')
    .replace(/[āīūēōâîûêô]/g, (c) => MACRONS[c]!)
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
    .replace(/[āīūēōâîûêô]/g, (c) => MACRONS[c]!)
    .replace(/[.,!?"'()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  return words.length > 0 && words.every(isRomajiWord)
}

export type FuriganaPart = { text: string; rt?: string }

const FURIGANA_RUNS = /[\p{Script=Han}々〆ヶ]+|[^\p{Script=Han}々〆ヶ]+/gu

function matchFuriganaRuns(
  runIsKanji: boolean[],
  hiraRuns: string[],
  reading: string,
  runIdx: number,
  pos: number,
  captures: (string | undefined)[],
): boolean {
  if (runIdx === runIsKanji.length) return pos === reading.length
  if (!runIsKanji[runIdx]) {
    const lit = hiraRuns[runIdx]!
    if (!reading.startsWith(lit, pos)) return false
    return matchFuriganaRuns(runIsKanji, hiraRuns, reading, runIdx + 1, pos + lit.length, captures)
  }
  // Kanji run corresponds to lazy (.+?): consumes at least 1 char, shortest match first.
  if (runIdx === runIsKanji.length - 1) {
    if (pos >= reading.length) return false
    captures[runIdx] = reading.slice(pos)
    return true
  }
  // Runs strictly alternate between kanji and non-kanji, so runIdx + 1 is a literal.
  const nextLit = hiraRuns[runIdx + 1]!
  let nextPos = reading.indexOf(nextLit, pos + 1)
  while (nextPos !== -1) {
    captures[runIdx] = reading.slice(pos, nextPos)
    if (matchFuriganaRuns(runIsKanji, hiraRuns, reading, runIdx + 2, nextPos + nextLit.length, captures)) {
      return true
    }
    nextPos = reading.indexOf(nextLit, nextPos + 1)
  }
  return false
}

/** Splits a word into kanji runs with their readings, keeping okurigana bare: 食べる/たべる → 食(た)べる. */
export function furigana(surface: string, reading: string): FuriganaPart[] {
  if (!reading || !hasKanji(surface)) return [{ text: surface }]
  const hiraReading = kataToHira(reading)
  const runs = surface.match(FURIGANA_RUNS) ?? [surface]
  if (runs.length === 1) {
    return [{ text: surface, rt: hiraReading }]
  }
  if (runs.length === 2) {
    const first = runs[0]!
    const second = runs[1]!
    if (hasKanji(first)) {
      const okuri = kataToHira(second)
      if (hiraReading.length > okuri.length && hiraReading.endsWith(okuri)) {
        return [{ text: first, rt: hiraReading.slice(0, hiraReading.length - okuri.length) }, { text: second }]
      }
      return [{ text: surface, rt: hiraReading }]
    }
    const prefix = kataToHira(first)
    if (hiraReading.length > prefix.length && hiraReading.startsWith(prefix)) {
      return [{ text: first }, { text: second, rt: hiraReading.slice(prefix.length) }]
    }
    return [{ text: surface, rt: hiraReading }]
  }
  const runIsKanji: boolean[] = new Array(runs.length)
  const hiraRuns: string[] = new Array(runs.length)
  for (let i = 0; i < runs.length; i++) {
    const isK = hasKanji(runs[i]!)
    runIsKanji[i] = isK
    hiraRuns[i] = isK ? '' : kataToHira(runs[i]!)
  }
  const captures: (string | undefined)[] = new Array(runs.length)
  if (!matchFuriganaRuns(runIsKanji, hiraRuns, hiraReading, 0, 0, captures)) {
    return [{ text: surface, rt: hiraReading }]
  }
  const out: FuriganaPart[] = new Array(runs.length)
  for (let i = 0; i < runs.length; i++) {
    out[i] = runIsKanji[i] ? { text: runs[i]!, rt: captures[i] } : { text: runs[i]! }
  }
  return out
}
