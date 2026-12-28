import type { IpadicFeatures } from 'kuromoji'
import { lookup, rankEntries, type Word, type WordClass } from './dictionary'
import { describePos, grammarNote } from './grammar'
import { baseReading, furigana, hasKanji, kataToHira, romanizePunctuation, toRomaji, type FuriganaPart } from './japanese'

type Tok = {
  surface: string
  base: string
  reading: string
  /** In hiragana, with long vowels as ー: 東京 → とーきょー, 思う → おもう. */
  pronunciation: string
  pos: string
  detail: string
  conjugatedForm: string
}

export type Part = { surface: string; base: string; note?: string }

export type Segment = {
  index: number
  type: 'word' | 'punct' | 'space'
  surface: string
  reading: string
  romaji: string
  /** Dictionary form of the head word (食べました → 食べる). */
  base: string
  posLabel: string
  furigana: FuriganaPart[]
  entries: Word[]
  /** The head word and the inflections or helpers joined to it, when there are any. */
  parts: Part[]
}

const known = (s: string | undefined) => (s && s !== '*' ? s : '')

function toTok(t: IpadicFeatures): Tok {
  const surface = t.surface_form
  let reading = kataToHira(known(t.reading))
  if (!reading && !hasKanji(surface)) reading = kataToHira(surface)
  return {
    surface,
    base: known(t.basic_form) || surface,
    reading,
    pronunciation: kataToHira(known(t.pronunciation)),
    pos: t.pos,
    detail: t.pos_detail_1,
    conjugatedForm: known(t.conjugated_form),
  }
}

function isNounOrPrefix(t: Tok): boolean {
  return (t.pos === '名詞' || t.pos === '接頭詞') && t.detail !== '数'
}

function joinTokField(toks: Tok[], start: number, len: number, key: 'reading' | 'pronunciation'): string {
  let out = ''
  for (let k = 0; k < len; k++) {
    const val = toks[start + k]![key]
    if (!val) return ''
    out += val
  }
  return out
}

/** Joins runs of tokens that JMdict lists as one compound word (e.g. 日本+料理, 生き+様). */
function mergeCompounds(toks: Tok[]): Tok[] {
  const out: Tok[] = []
  for (let i = 0; i < toks.length; i++) {
    const first = toks[i]!
    let maxLen = 0
    if (isNounOrPrefix(first)) {
      const limit = Math.min(4, toks.length - i)
      let k = 1
      while (k < limit && isNounOrPrefix(toks[i + k]!)) k++
      if (k >= 2) maxLen = k
    } else if (
      first.detail !== '数' &&
      first.pos === '動詞' &&
      first.conjugatedForm === '連用形' &&
      i + 1 < toks.length &&
      toks[i + 1]!.pos === '名詞' &&
      toks[i + 1]!.detail !== '数'
    ) {
      // Verb continuative stem + noun/suffix compounds (e.g. 生き+様 → 生き様, 話し+方 → 話し方).
      maxLen = 2
    }

    let merged: Tok | undefined
    for (let len = maxLen; len >= 2; len--) {
      let surface = ''
      for (let k = 0; k < len; k++) surface += toks[i + k]!.surface
      if (!hasKanji(surface)) continue
      const matched = lookup(surface).find((w) => w.kanji.includes(surface))
      if (!matched) continue
      const joinedReading = joinTokField(toks, i, len, 'reading')
      const dictReading = matched.kana[0] ?? ''
      const useDictReading = Boolean(dictReading) && dictReading !== joinedReading
      merged = {
        ...toks[i + len - 1]!,
        surface,
        base: surface,
        reading: useDictReading ? dictReading : joinedReading || dictReading,
        pronunciation: useDictReading ? '' : joinTokField(toks, i, len, 'pronunciation'),
        pos: '名詞',
        detail: '一般',
      }
      i += len - 1
      break
    }
    out.push(merged ?? first)
  }
  return out
}

/** Whether a token continues the verb/adjective group before it (食べ+まし+た, 読ん+で+い+ます). */
function continues(t: Tok): boolean {
  if (t.pos === '助動詞') return true
  if (t.pos === '助詞' && t.detail === '接続助詞') return /^(て|で|ば|ちゃ|じゃ)$/.test(t.surface)
  if (t.pos === '動詞' || t.pos === '形容詞') return t.detail === '非自立' || t.detail === '接尾'
  return false
}

function groupTokens(toks: Tok[]): Tok[][] {
  const groups: Tok[][] = []
  let verbal = false
  for (const t of toks) {
    const current = groups[groups.length - 1]
    const suruAfterNoun =
      current?.length === 1 && current[0]!.detail === 'サ変接続' && t.pos === '動詞' && t.base === 'する'
    if (current && ((verbal && continues(t)) || suruAfterNoun)) {
      current.push(t)
      verbal = true
      continue
    }
    groups.push([t])
    verbal = t.pos === '動詞' || t.pos === '形容詞' || t.pos === '助動詞'
  }
  return groups
}

function hasSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdfff) return true
  }
  return false
}

/**
 * A token as Hepburn spells it, in kana: the pronunciation's long vowels
 * (東京 → とーきょー → tōkyō) and particles as said (は → わ, を → お), except
 * that ii and ei stay as written (兄さん niisan, 先生 sensei).
 */
function spoken(t: Tok, reading: string): string {
  const said = t.pronunciation
  if (!said || !reading) return reading
  if (hasSurrogate(said) || hasSurrogate(reading)) {
    const saidChars = [...said]
    const writtenChars = [...reading]
    if (saidChars.length !== writtenChars.length) return reading
    let out = ''
    for (let i = 0; i < saidChars.length; i++) {
      const c = saidChars[i]!
      out += c === 'ー' && writtenChars[i] === 'い' ? 'い' : c === 'を' ? 'お' : c
    }
    return out
  }
  if (said.length !== reading.length) return reading
  let out = ''
  let last = 0
  for (let i = 0; i < said.length; i++) {
    const c = said[i]!
    let replacement: string | undefined
    if (c === 'ー' && reading[i] === 'い') replacement = 'い'
    else if (c === 'を') replacement = 'お'
    if (replacement !== undefined) {
      if (i > last) out += said.slice(last, i)
      out += replacement
      last = i + 1
    }
  }
  if (last === 0) return said
  return last < said.length ? out + said.slice(last) : out
}

function toSegment(group: Tok[], index: number): Segment {
  // Groups are never empty.
  const head = group[0]!
  if (head.pos === '記号' || (!head.surface.trim() && head.surface)) {
    const space = !head.surface.trim()
    return {
      index,
      type: space ? 'space' : 'punct',
      surface: head.surface,
      reading: head.surface,
      romaji: space ? ' ' : romanizePunctuation(head.surface),
      base: head.surface,
      posLabel: 'symbol',
      furigana: [{ text: head.surface }],
      entries: [],
      parts: [],
    }
  }

  const { label, cls } = describePos(head.pos, head.detail)
  const single = group.length === 1
  const surface = single ? head.surface : group.map((t) => t.surface).join('')

  let entries = lookup(head.base)
  if (!entries.length && head.surface !== head.base) entries = lookup(head.surface)
  entries = rankEntries(entries, { form: head.base, reading: baseReading(head.surface, head.base, head.reading), cls: cls as WordClass | undefined })

  let reading: string
  let spokenKana: string | undefined
  let furiganaParts: FuriganaPart[]

  if (single) {
    let headReading = head.reading || (hasKanji(head.surface) ? '' : head.surface)
    // Words outside the tokenizer's dictionary come back without a reading; borrow JMdict's.
    if (!headReading && entries[0]) headReading = entries[0].kana[0]!
    reading = headReading
    if (reading) spokenKana = spoken(head, reading)
    furiganaParts = furigana(head.surface, reading)
  } else {
    const readings = group.map((t) => t.reading || (hasKanji(t.surface) ? '' : t.surface))
    // Words outside the tokenizer's dictionary come back without a reading; borrow JMdict's.
    if (!readings[0] && entries[0]) readings[0] = entries[0].kana[0]!
    reading = readings.every(Boolean) ? readings.join('') : ''
    if (reading) {
      let s = ''
      for (let i = 0; i < group.length; i++) s += spoken(group[i]!, readings[i]!)
      spokenKana = s
    }
    furiganaParts = group.flatMap((t, i) => furigana(t.surface, readings[i]!))
  }

  const verbal = head.pos === '動詞' || head.pos === '形容詞'
  let romajiValue: string | undefined = reading ? undefined : surface

  return {
    index,
    type: 'word',
    surface,
    reading,
    get romaji(): string {
      if (romajiValue === undefined) {
        romajiValue = toRomaji(spokenKana!)
      }
      return romajiValue
    },
    base: head.base,
    posLabel: label,
    furigana: furiganaParts,
    entries,
    parts:
      single
        ? []
        : group.map((t, i) => ({ surface: t.surface, base: t.base, note: i ? grammarNote(t, verbal) : undefined })),
  }
}

export function analyze(tokens: IpadicFeatures[]): Segment[] {
  return groupTokens(mergeCompounds(tokens.map(toTok))).map(toSegment)
}

export type ReadingLine = { text: string; segments: Segment[] }

/** Keep stanza breaks without changing the indices used to select words. */
export function readingLines(segments: Segment[]): ReadingLine[] {
  const lines: Segment[][] = [[]]
  for (const s of segments) {
    if (s.type !== 'space' || !/[\r\n]/.test(s.surface)) {
      lines[lines.length - 1]!.push(s)
      continue
    }
    s.surface.split(/\r\n?|\n/).forEach((surface, i) => {
      if (i) lines.push([])
      if (surface) lines[lines.length - 1]!.push({ ...s, surface, reading: surface, romaji: surface })
    })
  }
  return lines.map((line) => ({ text: line.map((s) => s.surface).join(''), segments: line }))
}

const TRAILING_NO_SPACE = /[\s"(]/

function needsSpaceAfterPunct(romaji: string): boolean {
  if (!romaji) return false
  const last = romaji[romaji.length - 1]
  return last === '.' || last === ',' || last === '!' || last === '?' || last === ':' || last === ';'
}

export function transcriptions(segments: Segment[]) {
  const hiraganaParts: string[] = new Array(segments.length)
  const romajiParts: string[] = []
  let lastChar = ''

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]!
    hiraganaParts[i] = s.reading || s.surface
    if (s.type === 'word') {
      if (lastChar && !TRAILING_NO_SPACE.test(lastChar)) {
        romajiParts.push(' ')
        lastChar = ' '
      }
      const r = s.romaji
      if (r) {
        romajiParts.push(r)
        lastChar = r[r.length - 1]!
      }
    } else if (s.type === 'space') {
      const chunk = s.surface.includes('\r') ? s.surface.replace(/\r\n?/g, '\n') : s.surface
      if (chunk) {
        romajiParts.push(chunk)
        lastChar = chunk[chunk.length - 1]!
      }
    } else {
      const r = s.romaji
      if (r) {
        romajiParts.push(r)
        lastChar = r[r.length - 1]!
        if (needsSpaceAfterPunct(r)) {
          romajiParts.push(' ')
          lastChar = ' '
        }
      }
    }
  }

  const hiraganaJoined = hiraganaParts.join('')
  const hiragana = hiraganaJoined.includes('\r') ? hiraganaJoined.replace(/\r\n?/g, '\n') : hiraganaJoined
  const romajiJoined = romajiParts.join('')
  const romaji = romajiJoined.includes('\n')
    ? romajiJoined.split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).join('\n').trim()
    : romajiJoined.replace(/\s+/g, ' ').trim()
  return { hiragana, romaji }
}
