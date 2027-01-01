import { hasKanji, kataToHira } from './japanese-script'

export { hasJapanese, hasKanji, isKanji, kataToHira, looksLikeRomaji } from './japanese-script'
export { clearRomajiCache, hepburn, romajiToKana, toRomaji } from './romaji'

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
