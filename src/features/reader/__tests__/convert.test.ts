import { beforeAll, describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import kuromoji from 'kuromoji'
import { convert, type Entry, type Lexicon } from '../lib/convert'
import type { RawWord } from '../lib/dictionary'
import {
  commonWords,
  commonWordsFromTuples,
  commonWordTuples,
  isValidLexiconIndexBuffer,
  isValidLexiconIndexHeader,
  kuromojiLexicon,
  kuromojiLexiconAsync,
  kuromojiLexiconFromIndex,
  kuromojiLexiconWithIndexAsync,
} from '../lib/lexicon'

// A tiny hand-made lexicon: costs decide the path, connection ids model grammar.
const NOUN = 1, PARTICLE = 2
const word = (surface: string, cost: number, id = NOUN, pos = '名詞', sub = '一般'): Entry => ({ surface, left: id, right: id, cost, pos, sub, base: surface })
const WORDS: Record<string, Entry[]> = {
  はし: [word('箸', 100), word('橋', 200), word('端', 300)],
  は: [word('は', 50, PARTICLE, '助詞', '係助詞'), word('歯', 400)],
  し: [word('死', 900)],
  を: [word('を', 50, PARTICLE, '助詞', '格助詞')],
  かんじ: [word('幹事', 100), word('漢字', 200)],
  ご: [word('五', 10, NOUN, '名詞', '数'), word('語', 500)],
}
const fake = (bonus: Record<string, number> = {}): Lexicon => ({
  lookup: (reading) => WORDS[reading] ?? [],
  connect: (right, left) => (right === NOUN && left === NOUN ? 1000 : 0),
  bonus: (entry) => bonus[entry.surface] ?? 0,
})

describe('convert', () => {
  it('splits kana into phrases, attaching particles to the word before them', () => {
    expect(convert('はしを', fake()).map((p) => p.reading)).toEqual(['はしを'])
    expect(convert('はしを', fake())[0]!.candidates.slice(0, 3)).toEqual(['箸を', '橋を', 'はしを'])
  })

  it('offers the hiragana near the top and the katakana last', () => {
    const { candidates } = convert('はし', fake())[0]!
    expect(candidates.indexOf('はし')).toBe(2)
    expect(candidates.at(-1)).toBe('ハシ')
  })

  it('favours common vocabulary through the bonus', () => {
    expect(convert('かんじ', fake())[0]!.candidates[0]).toBe('幹事')
    expect(convert('かんじ', fake({ 漢字: 300 }))[0]!.candidates[0]).toBe('漢字')
  })

  it('does not read kana as numerals', () => {
    expect(convert('ご', fake())[0]!.candidates[0]).toBe('語')
  })

  it('keeps characters no word starts with as typed', () => {
    expect(convert('はしx', fake()).map((p) => p.candidates[0]).join('')).toBe('箸x')
  })

  it('returns nothing for empty input', () => {
    expect(convert('', fake())).toEqual([])
  })

  it('evaluates connect(right, entry.left) once per (position, entry.left) in bestPath', () => {
    const LEFT_HEAD = 10
    const RIGHT_A = 11
    const RIGHT_B = 12
    const LEFT_PART = 20
    const entriesByReading: Record<string, Entry[]> = {
      あ: [
        { surface: '亜', left: LEFT_HEAD, right: RIGHT_A, cost: 100, pos: '名詞', sub: '一般', base: '亜' },
        { surface: '阿', left: LEFT_HEAD, right: RIGHT_B, cost: 150, pos: '名詞', sub: '一般', base: '阿' },
      ],
      い: [
        { surface: 'い1', left: LEFT_PART, right: 21, cost: 100, pos: '助詞', sub: '格助詞', base: 'い1' },
        { surface: 'い2', left: LEFT_PART, right: 21, cost: 90, pos: '助詞', sub: '格助詞', base: 'い2' },
        { surface: 'い3', left: LEFT_PART, right: 21, cost: 110, pos: '助詞', sub: '格助詞', base: 'い3' },
        { surface: 'い4', left: LEFT_PART, right: 21, cost: 120, pos: '助詞', sub: '格助詞', base: 'い4' },
      ],
      いう: [
        { surface: 'いう1', left: LEFT_PART, right: 22, cost: 80, pos: '助詞', sub: '格助詞', base: 'いう1' },
        { surface: 'いう2', left: LEFT_PART, right: 22, cost: 70, pos: '助詞', sub: '格助詞', base: 'いう2' },
        { surface: 'いう3', left: LEFT_PART, right: 22, cost: 95, pos: '助詞', sub: '格助詞', base: 'いう3' },
      ],
    }
    const pairCounts = new Map<string, number>()
    const spyLex: Lexicon = {
      lookup: (r) => entriesByReading[r] ?? [],
      connect: (right, left) => {
        const k = `${right}->${left}`
        pairCounts.set(k, (pairCounts.get(k) ?? 0) + 1)
        return right === RIGHT_B && left === LEFT_PART ? 50 : 0
      },
    }

    const phrases = convert('あいう', spyLex)
    expect(phrases).toHaveLength(1)
    expect(phrases[0]!.candidates[0]).toBe('亜いう2')

    // At i=1, best[1] has {RIGHT_A, RIGHT_B} and 7 entries across 'い' and 'いう' share LEFT_PART.
    // Caching by (i, entry.left) evaluates each (RIGHT_*, LEFT_PART) once in bestPath, plus once
    // during head candidate scoring for 'あ' (2 total, instead of 7 + 1 = 8 without caching).
    expect(pairCounts.get(`${RIGHT_A}->${LEFT_PART}`)).toBe(2)
    expect(pairCounts.get(`${RIGHT_B}->${LEFT_PART}`)).toBe(2)
    // At i=0, both 'あ' entries share LEFT_HEAD: 1 call in bestPath + 2 in candidate scoring = 3.
    expect(pairCounts.get(`0->${LEFT_HEAD}`)).toBe(3)
  })

  it('treats single-character astral kanji as one code point for bonus halving', () => {
    const entriesByReading: Record<string, Entry[]> = {
      しか: [
        word('𠮟', 500),
        word('鹿', 250),
      ],
      しかる: [
        word('𠮟る', 500),
        word('叱る', 250),
      ],
    }
    const lex: Lexicon = {
      lookup: (r) => entriesByReading[r] ?? [],
      connect: () => 0,
      bonus: (entry) => (entry.surface === '𠮟' || entry.surface === '𠮟る' ? 400 : 0),
    }

    // '𠮟' is a single astral code point (UTF-16 length 2): gets half bonus (500 - 200 = 300 > 250).
    expect(convert('しか', lex)[0]!.candidates[0]).toBe('鹿')
    // '𠮟る' is two code points (UTF-16 length 3): gets full bonus (500 - 400 = 100 < 250).
    expect(convert('しかる', lex)[0]!.candidates[0]).toBe('𠮟る')
  })

  it('passes original kanji spelling to bonus and verbBonus for USUALLY_KANA kana copies', () => {
    const seenBonusSurfaces: string[] = []
    const seenVerbBonusSurfaces: string[] = []
    const entriesByReading: Record<string, Entry[]> = {
      りんご: [
        { surface: '林檎', left: NOUN, right: NOUN, cost: 500, pos: '名詞', sub: '一般', base: '林檎' },
      ],
      でき: [
        { surface: '出来', left: 3, right: 3, cost: 500, pos: '動詞', sub: '自立', base: '出来る' },
        { surface: '出木', left: 3, right: 3, cost: 500, pos: '動詞', sub: '自立', base: '出木る' },
      ],
    }
    const lex: Lexicon = {
      lookup: (r) => entriesByReading[r] ?? [],
      connect: () => 0,
      bonus: (entry) => {
        seenBonusSurfaces.push(entry.surface)
        return entry.surface === '林檎' ? 400 : 0
      },
      verbBonus: (entry) => {
        seenVerbBonusSurfaces.push(entry.surface)
        return entry.surface === '出来' ? 300 : 0
      },
    }

    const nounPhrase = convert('りんご', lex)[0]!
    expect(nounPhrase.candidates[0]).toBe('りんご')
    expect(nounPhrase.candidates).toContain('林檎')
    // Both the original kanji entry and its kana copy must query bonus with surface '林檎'.
    expect(seenBonusSurfaces.filter((s) => s === '林檎').length).toBeGreaterThanOrEqual(2)
    expect(seenBonusSurfaces).not.toContain('りんご')

    const verbPhrase = convert('でき', lex)[0]!
    expect(verbPhrase.candidates[0]).toBe('でき')
    expect(verbPhrase.candidates).toContain('出来')
    // Both the kanji verb and its USUALLY_KANA kana copy must query verbBonus with surface '出来'.
    expect(seenVerbBonusSurfaces.filter((s) => s === '出来').length).toBeGreaterThanOrEqual(2)
    expect(seenVerbBonusSurfaces).not.toContain('でき')
  })
})

function mockTokenizer(
  records: Array<{ left: number; right: number; cost: number; offset: number }>,
  posBytes: Uint8Array,
  trailingZeroSlots = 0,
): kuromoji.Tokenizer<kuromoji.IpadicFeatures> {
  const buf = new Uint8Array((records.length + trailingZeroSlots) * 10)
  const view = new DataView(buf.buffer)
  records.forEach((r, i) => {
    const base = i * 10
    view.setInt16(base, r.left, false)
    view.setInt16(base + 2, r.right, false)
    view.setInt16(base + 4, r.cost, false)
    view.setInt32(base + 6, r.offset, false)
  })
  const makeBuffer = (buffer: Uint8Array) => {
    const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    return {
      buffer,
      getShort: (i: number) => dv.getInt16(i, false),
      getInt: (i: number) => dv.getInt32(i, false),
    }
  }
  return {
    token_info_dictionary: {
      dictionary: makeBuffer(buf),
      pos_buffer: makeBuffer(posBytes),
    },
    viterbi_searcher: {
      connection_costs: { get: () => 0 },
    },
  } as unknown as kuromoji.Tokenizer<kuromoji.IpadicFeatures>
}

function encodePos(features: string[]): { bytes: Uint8Array; offsets: number[] } {
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []
  const offsets: number[] = []
  let offset = 0
  for (const feature of features) {
    offsets.push(offset)
    const encoded = encoder.encode(feature)
    chunks.push(encoded, new Uint8Array([0]))
    offset += encoded.length + 1
  }
  const bytes = new Uint8Array(offset)
  let cursor = 0
  for (const chunk of chunks) {
    bytes.set(chunk, cursor)
    cursor += chunk.length
  }
  return { bytes, offsets }
}

describe('kuromojiLexicon', () => {
  it('stops indexing at trailing zero-padded dictionary slots', () => {
    const { bytes, offsets } = encodePos([
      'やぼったい,形容詞,自立,*,*,形容詞・アウオ段,基本形,やぼったい,ヤボッタイ,ヤボッタイ',
      '猫,名詞,一般,*,*,*,*,猫,ネコ,ネコ',
    ])
    const tokenizer = mockTokenizer(
      [
        { left: 19, right: 19, cost: 6956, offset: offsets[0]! },
        { left: 1285, right: 1285, cost: 5000, offset: offsets[1]! },
      ],
      bytes,
      100,
    )
    const lex = kuromojiLexicon(tokenizer)
    expect(lex.lookup('やぼったい')).toEqual([
      { surface: 'やぼったい', left: 19, right: 19, cost: 6956, pos: '形容詞', sub: '自立', base: 'やぼったい' },
    ])
    expect(lex.lookup('ねこ')).toEqual([
      { surface: '猫', left: 1285, right: 1285, cost: 5000, pos: '名詞', sub: '一般', base: '猫' },
    ])
  })

  it('handles empty and non-contiguous buffers cleanly', () => {
    const emptyLex = kuromojiLexicon(mockTokenizer([], new Uint8Array(0)))
    expect(emptyLex.lookup('ねこ')).toEqual([])

    const { bytes, offsets } = encodePos([
      '鳥,名詞,一般,*,*,*,*,鳥,トリ,トリ',
      '猫,名詞,一般,*,*,*,*,猫,ネコ,ネコ',
      '犬,名詞,一般,*,*,*,*,犬,イヌ,イヌ',
    ])
    // Swap offsets 1 and 2 so pos_buffer is non-contiguous and forces the fallback path.
    const nonContiguous = mockTokenizer(
      [
        { left: 5, right: 5, cost: 3000, offset: offsets[0]! },
        { left: 10, right: 10, cost: 4000, offset: offsets[2]! },
        { left: 20, right: 20, cost: 5000, offset: offsets[1]! },
      ],
      bytes,
    )
    const lex = kuromojiLexicon(nonContiguous)
    expect(lex.lookup('とり').map((e) => e.surface)).toEqual(['鳥'])
    expect(lex.lookup('いぬ').map((e) => e.surface)).toEqual(['犬'])
    expect(lex.lookup('ねこ').map((e) => e.surface)).toEqual(['猫'])
  })

  it('matches synchronous results for kuromojiLexiconAsync on zero-padded, empty, and non-contiguous buffers', async () => {
    const emptyAsync = await kuromojiLexiconAsync(mockTokenizer([], new Uint8Array(0)), new Map(), { chunkSize: 1 })
    expect(emptyAsync.lookup('ねこ')).toEqual([])

    const { bytes, offsets } = encodePos([
      'やぼったい,形容詞,自立,*,*,形容詞・アウオ段,基本形,やぼったい,ヤボッタイ,ヤボッタイ',
      '鳥,名詞,一般,*,*,*,*,鳥,トリ,トリ',
      '猫,名詞,一般,*,*,*,*,猫,ネコ,ネコ',
      '犬,名詞,一般,*,*,*,*,犬,イヌ,イヌ',
    ])
    const padded = mockTokenizer(
      [
        { left: 19, right: 19, cost: 6956, offset: offsets[0]! },
        { left: 5, right: 5, cost: 3000, offset: offsets[1]! },
        { left: 20, right: 20, cost: 5000, offset: offsets[3]! },
        { left: 10, right: 10, cost: 4000, offset: offsets[2]! },
      ],
      bytes,
      50,
    )
    const syncLex = kuromojiLexicon(padded)
    let yields = 0
    const asyncLex = await kuromojiLexiconAsync(padded, new Map(), {
      chunkSize: 2,
      yieldToEventLoop: async () => {
        yields++
        await Promise.resolve()
      },
    })
    expect(yields).toBeGreaterThanOrEqual(1)
    for (const reading of ['やぼったい', 'とり', 'いぬ', 'ねこ', 'なし']) {
      expect(asyncLex.lookup(reading)).toEqual(syncLex.lookup(reading))
    }
  })

  it('returns identical Entry lists for single-record and multi-record readings including added common nouns', async () => {
    const { bytes, offsets } = encodePos([
      '猫,名詞,一般,*,*,*,*,猫,ネコ,ネコ',
      '箸,名詞,一般,*,*,*,*,箸,ハシ,ハシ',
      '橋,名詞,一般,*,*,*,*,橋,ハシ,ハシ',
      '日本,名詞,固有名詞,地域,一般,*,*,日本,ニホン,ニホン',
      '記号,記号,一般,*,*,*,*,記号,*,*',
    ])
    const tokenizer = mockTokenizer(
      [
        { left: 1285, right: 1285, cost: 5000, offset: offsets[0]! },
        { left: 1285, right: 1285, cost: 4000, offset: offsets[1]! },
        { left: 1285, right: 1285, cost: 4500, offset: offsets[2]! },
        { left: 1293, right: 1293, cost: 3000, offset: offsets[3]! },
        { left: 4, right: 4, cost: 1000, offset: offsets[4]! },
      ],
      bytes,
    )
    const common = new Map([
      ['猫\tねこ', { bonus: 4000, noun: true }],
      ['日本\tにほん', { bonus: 4000, noun: true }],
      ['新語\tしんご', { bonus: 1200, noun: true }],
    ])
    const syncLex = kuromojiLexicon(tokenizer, common)
    const asyncLex = await kuromojiLexiconAsync(tokenizer, common, { chunkSize: 2 })

    // Single-record reading (stored without wrapper array)
    expect(syncLex.lookup('ねこ')).toEqual([
      { surface: '猫', left: 1285, right: 1285, cost: 5000, pos: '名詞', sub: '一般', base: '猫' },
    ])
    // Multi-record reading (upgraded to array)
    expect(syncLex.lookup('はし')).toEqual([
      { surface: '箸', left: 1285, right: 1285, cost: 4000, pos: '名詞', sub: '一般', base: '箸' },
      { surface: '橋', left: 1285, right: 1285, cost: 4500, pos: '名詞', sub: '一般', base: '橋' },
    ])
    // Single-record proper noun still gets an added common noun entry
    expect(syncLex.lookup('にほん')).toEqual([
      { surface: '日本', left: 1293, right: 1293, cost: 3000, pos: '名詞', sub: '固有名詞', base: '日本' },
      { surface: '日本', left: 1285, right: 1285, cost: 6000, pos: '名詞', sub: '一般', base: '日本' },
    ])
    // Reading present only in common nouns
    expect(syncLex.lookup('しんご')).toEqual([
      { surface: '新語', left: 1285, right: 1285, cost: 6000, pos: '名詞', sub: '一般', base: '新語' },
    ])
    // Exact parity between sync and async builders
    for (const reading of ['ねこ', 'はし', 'にほん', 'しんご', '*']) {
      expect(asyncLex.lookup(reading)).toEqual(syncLex.lookup(reading))
    }
  })

  it('serializes and hydrates compact binary reading index with exact parity and validates corrupt buffers', async () => {
    const emptyTokenizer = mockTokenizer([], new Uint8Array(0))
    const { serializeIndex: serializeEmpty } = await kuromojiLexiconWithIndexAsync(emptyTokenizer, new Map(), { chunkSize: 1 })
    const emptyBuf = serializeEmpty()
    expect(isValidLexiconIndexBuffer(emptyBuf)).toBe(true)
    const emptyFromIndex = kuromojiLexiconFromIndex(emptyTokenizer, emptyBuf)
    expect(emptyFromIndex.lookup('ねこ')).toEqual([])

    const { bytes, offsets } = encodePos([
      '猫,名詞,一般,*,*,*,*,猫,ネコ,ネコ',
      '箸,名詞,一般,*,*,*,*,箸,ハシ,ハシ',
      '橋,名詞,一般,*,*,*,*,橋,ハシ,ハシ',
      '日本,名詞,固有名詞,地域,一般,*,*,日本,ニホン,ニホン',
      '記号,記号,一般,*,*,*,*,記号,*,*',
    ])
    const tokenizer = mockTokenizer(
      [
        { left: 1285, right: 1285, cost: 5000, offset: offsets[0]! },
        { left: 1285, right: 1285, cost: 4000, offset: offsets[1]! },
        { left: 1285, right: 1285, cost: 4500, offset: offsets[2]! },
        { left: 1293, right: 1293, cost: 3000, offset: offsets[3]! },
        { left: 4, right: 4, cost: 1000, offset: offsets[4]! },
      ],
      bytes,
    )
    const common = new Map([
      ['猫\tねこ', { bonus: 4000, noun: true }],
      ['日本\tにほん', { bonus: 4000, noun: true }],
      ['新語\tしんご', { bonus: 1200, noun: true }],
    ])

    // Build index without common words, then hydrate with common words to prove index is common-independent.
    const { serializeIndex } = await kuromojiLexiconWithIndexAsync(tokenizer, new Map(), { chunkSize: 2 })
    const indexBuffer = serializeIndex()
    expect(isValidLexiconIndexBuffer(indexBuffer)).toBe(true)

    const asyncLex = await kuromojiLexiconAsync(tokenizer, common, { chunkSize: 2 })
    const indexedLex = kuromojiLexiconFromIndex(tokenizer, indexBuffer, common)
    for (const reading of ['ねこ', 'はし', 'にほん', 'しんご', 'なし', '*']) {
      expect(indexedLex.lookup(reading)).toEqual(asyncLex.lookup(reading))
    }

    // Corrupt buffer validation
    expect(isValidLexiconIndexBuffer(null)).toBe(false)
    expect(isValidLexiconIndexBuffer(new ArrayBuffer(16))).toBe(false)

    const badMagic = indexBuffer.slice(0)
    new Uint8Array(badMagic)[0] = 0x00
    expect(isValidLexiconIndexBuffer(badMagic)).toBe(false)

    const badVersion = indexBuffer.slice(0)
    new DataView(badVersion).setUint32(4, 99, true)
    expect(isValidLexiconIndexHeader(badVersion)).toBe(false)
    expect(isValidLexiconIndexBuffer(badVersion)).toBe(false)

    // Legacy NRLX v1 buffer is cleanly rejected as a version mismatch
    const legacyV1 = indexBuffer.slice(0)
    const legacyView = new DataView(legacyV1)
    legacyView.setUint32(4, 1, true)
    legacyView.setUint32(24, 0, true)
    legacyView.setUint32(28, 0, true)
    expect(isValidLexiconIndexHeader(legacyV1)).toBe(false)
    expect(isValidLexiconIndexBuffer(legacyV1)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, legacyV1, common)).toThrow('Invalid lexicon index buffer')

    // NRLX v2 header fields are populated
    const v2View = new DataView(indexBuffer)
    expect(v2View.getUint32(4, true)).toBe(2)

    // Dictionary fingerprint mismatch (e.g. different tid.dat or tid_pos.dat length) is rejected before hydration
    const differentDictTokenizer = mockTokenizer(
      [
        { left: 1285, right: 1285, cost: 5000, offset: offsets[0]! },
      ],
      bytes,
    )
    expect(() => kuromojiLexiconFromIndex(differentDictTokenizer, indexBuffer, common)).toThrow(
      'Lexicon index dictionary fingerprint mismatch',
    )

    const badFingerprint = indexBuffer.slice(0)
    new DataView(badFingerprint).setUint32(28, v2View.getUint32(28, true) ^ 1, true)
    expect(() => kuromojiLexiconFromIndex(tokenizer, badFingerprint, common)).toThrow(
      'Lexicon index dictionary fingerprint mismatch',
    )

    const truncated = indexBuffer.slice(0, indexBuffer.byteLength - 1)
    expect(isValidLexiconIndexBuffer(truncated)).toBe(false)

    const badNounAlignment = indexBuffer.slice(0)
    new DataView(badNounAlignment).setUint32(16, 3, true)
    expect(isValidLexiconIndexBuffer(badNounAlignment)).toBe(false)

    expect(() => kuromojiLexiconFromIndex(tokenizer, badMagic, common)).toThrow('Invalid lexicon index buffer')
  })

  it('rejects corrupt internal offset tables, unsorted readings, and invalid posting references before hydrating', async () => {
    const { bytes, offsets } = encodePos([
      '犬,名詞,一般,*,*,*,*,犬,イヌ,イヌ',
      '猫,名詞,一般,*,*,*,*,猫,ネコ,ネコ',
      '箸,名詞,一般,*,*,*,*,箸,ハシ,ハシ',
      '橋,名詞,一般,*,*,*,*,橋,ハシ,ハシ',
      '日本,名詞,固有名詞,地域,一般,*,*,日本,ニホン,ニホン',
    ])
    // Include trailing zero-padded slots so we can test references into zero-padded records.
    const tokenizer = mockTokenizer(
      [
        { left: 1285, right: 1285, cost: 4000, offset: offsets[0]! },
        { left: 1285, right: 1285, cost: 5000, offset: offsets[1]! },
        { left: 1285, right: 1285, cost: 4000, offset: offsets[2]! },
        { left: 1285, right: 1285, cost: 4500, offset: offsets[3]! },
        { left: 1293, right: 1293, cost: 3000, offset: offsets[4]! },
      ],
      bytes,
      10,
    )
    const common = new Map([
      ['猫\tねこ', { bonus: 4000, noun: true }],
      ['日本\tにほん', { bonus: 4000, noun: true }],
    ])

    const baselineLex = await kuromojiLexiconAsync(tokenizer, common, { chunkSize: 2 })
    const { serializeIndex } = await kuromojiLexiconWithIndexAsync(tokenizer, common, { chunkSize: 2 })
    const validBuf = serializeIndex()
    expect(isValidLexiconIndexBuffer(validBuf)).toBe(true)

    const header = new DataView(validBuf, 0, 32)
    const readingCount = header.getUint32(8, true)
    const postingCount = header.getUint32(12, true)
    const readingsByteLength = header.getUint32(20, true)
    expect(readingCount).toBe(4)
    expect(postingCount).toBe(5)

    const readingOffsetsStart = 32
    const postingOffsetsStart = readingOffsetsStart + (readingCount + 1) * 4
    const postingsStart = postingOffsetsStart + (readingCount + 1) * 4
    const readingsStart = postingsStart + postingCount * 4

    const cloneAndMutate = (mutate: (buf: ArrayBuffer) => void) => {
      const copy = validBuf.slice(0)
      mutate(copy)
      return copy
    }

    // 1. Internal readingOffsets out of order (endpoints 0 and B intact)
    const unorderedReadingOffsets = cloneAndMutate((buf) => {
      const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
      const tmp = ro[1]!
      ro[1] = ro[2]!
      ro[2] = tmp
    })
    expect(isValidLexiconIndexBuffer(unorderedReadingOffsets)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, unorderedReadingOffsets, common)).toThrow()

    // 2. Internal readingOffsets out of bounds (endpoints 0 and B intact)
    const oobReadingOffsets = cloneAndMutate((buf) => {
      const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
      ro[1] = readingsByteLength + 10
    })
    expect(isValidLexiconIndexBuffer(oobReadingOffsets)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, oobReadingOffsets, common)).toThrow()

    // 3. Internal readingOffsets empty slice (readingOffsets[1] === readingOffsets[2])
    const emptyReadingSlice = cloneAndMutate((buf) => {
      const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
      ro[1] = ro[2]!
    })
    expect(isValidLexiconIndexBuffer(emptyReadingSlice)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, emptyReadingSlice, common)).toThrow()

    // 4. Readings bytes out of UTF-8 sorted order (all readingOffsets remain strictly increasing)
    const unsortedReadings = cloneAndMutate((buf) => {
      const rb = new Uint8Array(buf, readingsStart, readingsByteLength)
      // Raise the first byte of reading 0 so reading 0 > reading 1 in UTF-8 order.
      rb[0] = 0xff
    })
    expect(isValidLexiconIndexBuffer(unsortedReadings)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, unsortedReadings, common)).toThrow()

    // 5. Internal postingOffsets out of order (endpoints 0 and P intact)
    const unorderedPostingOffsets = cloneAndMutate((buf) => {
      const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
      const tmp = po[1]!
      po[1] = po[2]!
      po[2] = tmp
    })
    expect(isValidLexiconIndexBuffer(unorderedPostingOffsets)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, unorderedPostingOffsets, common)).toThrow()

    // 6. Internal postingOffsets out of bounds (endpoints 0 and P intact)
    const oobPostingOffsets = cloneAndMutate((buf) => {
      const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
      po[2] = postingCount + 5
    })
    expect(isValidLexiconIndexBuffer(oobPostingOffsets)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, oobPostingOffsets, common)).toThrow()

    // 7. Internal postingOffsets empty slice (drops all postings for a reading)
    const emptyPostingSlice = cloneAndMutate((buf) => {
      const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
      po[1] = po[2]!
    })
    expect(isValidLexiconIndexBuffer(emptyPostingSlice)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, emptyPostingSlice, common)).toThrow()

    // 8. Misaligned posting record reference (not a multiple of RECORD = 10)
    const misalignedPosting = cloneAndMutate((buf) => {
      const p = new Uint32Array(buf, postingsStart, postingCount)
      p[0] = 3
    })
    expect(isValidLexiconIndexBuffer(misalignedPosting)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, misalignedPosting, common)).toThrow()

    // 9. Aligned posting record reference out of range of dictionary buffer
    const oobPosting = cloneAndMutate((buf) => {
      const p = new Uint32Array(buf, postingsStart, postingCount)
      p[0] = (5 + 10) * 10 // === dictLen (out of bounds)
    })
    expect(() => kuromojiLexiconFromIndex(tokenizer, oobPosting, common)).toThrow()

    // 10. Aligned posting pointing to a trailing zero-padded dictionary slot (id > 0, featureOffset === 0)
    const zeroPaddedPosting = cloneAndMutate((buf) => {
      const p = new Uint32Array(buf, postingsStart, postingCount)
      p[1] = 5 * 10 // first trailing zero-padded slot
    })
    expect(() => kuromojiLexiconFromIndex(tokenizer, zeroPaddedPosting, common)).toThrow()

    // 11. Aligned noun offset pointing to a trailing zero-padded dictionary slot
    const zeroPaddedNoun = cloneAndMutate((buf) => {
      new DataView(buf).setUint32(16, 5 * 10, true)
    })
    expect(() => kuromojiLexiconFromIndex(tokenizer, zeroPaddedNoun, common)).toThrow()

    // 12. Mutating the final byte of readingsBytes (covering tail bytes in checksum)
    const mutatedTailByte = cloneAndMutate((buf) => {
      const rb = new Uint8Array(buf, readingsStart, readingsByteLength)
      rb[readingsByteLength - 1] = rb[readingsByteLength - 1]! ^ 0x01
    })
    expect(isValidLexiconIndexHeader(mutatedTailByte)).toBe(true)
    expect(isValidLexiconIndexBuffer(mutatedTailByte)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, mutatedTailByte, common)).toThrow(
      'Lexicon index payload checksum mismatch',
    )

    // Rebuilding after any rejected index yields identical lookup results.
    const rebuilt = await kuromojiLexiconWithIndexAsync(tokenizer, common, { chunkSize: 2 })
    const hydrated = kuromojiLexiconFromIndex(tokenizer, rebuilt.serializeIndex(), common)
    for (const reading of ['いぬ', 'ねこ', 'はし', 'にほん', 'なし']) {
      expect(hydrated.lookup(reading)).toEqual(baselineLex.lookup(reading))
      expect(rebuilt.lexicon.lookup(reading)).toEqual(baselineLex.lookup(reading))
    }
  })

  it('rejects malformed NRLX v2 indexes even when the payload checksum is recalculated', async () => {
    const { bytes, offsets } = encodePos([
      '犬,名詞,一般,*,*,*,*,犬,イヌ,イヌ',
      '猫,名詞,一般,*,*,*,*,猫,ネコ,ネコ',
      '箸,名詞,一般,*,*,*,*,箸,ハシ,ハシ',
      '橋,名詞,一般,*,*,*,*,橋,ハシ,ハシ',
      '日本,名詞,固有名詞,地域,一般,*,*,日本,ニホン,ニホン',
    ])
    const tokenizer = mockTokenizer(
      [
        { left: 1285, right: 1285, cost: 4000, offset: offsets[0]! },
        { left: 1285, right: 1285, cost: 5000, offset: offsets[1]! },
        { left: 1285, right: 1285, cost: 4000, offset: offsets[2]! },
        { left: 1285, right: 1285, cost: 4500, offset: offsets[3]! },
        { left: 1293, right: 1293, cost: 3000, offset: offsets[4]! },
      ],
      bytes,
      10,
    )
    const common = new Map([
      ['猫\tねこ', { bonus: 4000, noun: true }],
      ['日本\tにほん', { bonus: 4000, noun: true }],
    ])

    const { serializeIndex } = await kuromojiLexiconWithIndexAsync(tokenizer, common, { chunkSize: 2 })
    const validBuf = serializeIndex()
    const header = new DataView(validBuf, 0, 32)
    const readingCount = header.getUint32(8, true)
    const postingCount = header.getUint32(12, true)
    const readingsByteLength = header.getUint32(20, true)

    const readingOffsetsStart = 32
    const postingOffsetsStart = readingOffsetsStart + (readingCount + 1) * 4
    const postingsStart = postingOffsetsStart + (readingCount + 1) * 4
    const readingsStart = postingsStart + postingCount * 4

    const recomputeChecksum = (buffer: ArrayBuffer): number => {
      const payloadLength = buffer.byteLength - 32
      const wordCount = payloadLength >>> 2
      const words = new Uint32Array(buffer, 32, wordCount)
      let h = 0x9e3779b1
      for (let i = 0; i < wordCount; i++) {
        let k = Math.imul(words[i]!, 0xcc9e2d51)
        k = (k << 15) | (k >>> 17)
        k = Math.imul(k, 0x1b873593)
        h ^= k
        h = (h << 13) | (h >>> 19)
        h = (Math.imul(h, 5) + 0xe6546b64) | 0
      }
      const tailLen = payloadLength & 3
      if (tailLen > 0) {
        const tail = new Uint8Array(buffer, 32 + wordCount * 4, tailLen)
        let k = 0
        if (tailLen === 3) k ^= tail[2]! << 16
        if (tailLen >= 2) k ^= tail[1]! << 8
        k ^= tail[0]!
        k = Math.imul(k, 0xcc9e2d51)
        k = (k << 15) | (k >>> 17)
        k = Math.imul(k, 0x1b873593)
        h ^= k
      }
      h ^= payloadLength
      h ^= h >>> 16
      h = Math.imul(h, 0x85ebca6b)
      h ^= h >>> 13
      h = Math.imul(h, 0xc2b2ae35)
      h ^= h >>> 16
      return h >>> 0
    }

    // Confirm test helper matches the exact NRLX v2 checksum written by serializeIndex.
    expect(recomputeChecksum(validBuf)).toBe(header.getUint32(24, true))

    const cloneMutateAndReseal = (mutate: (buf: ArrayBuffer) => void) => {
      const copy = validBuf.slice(0)
      mutate(copy)
      new DataView(copy, 0, 32).setUint32(24, recomputeChecksum(copy), true)
      return copy
    }

    // Structural defects with recalculated checksum must be rejected by isValidLexiconIndexBuffer.
    const unorderedReadingOffsets = cloneMutateAndReseal((buf) => {
      const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
      const tmp = ro[1]!
      ro[1] = ro[2]!
      ro[2] = tmp
    })
    expect(isValidLexiconIndexBuffer(unorderedReadingOffsets)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, unorderedReadingOffsets, common)).toThrow()

    const oobReadingOffsets = cloneMutateAndReseal((buf) => {
      const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
      ro[1] = readingsByteLength + 10
    })
    expect(isValidLexiconIndexBuffer(oobReadingOffsets)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, oobReadingOffsets, common)).toThrow()

    const emptyReadingSlice = cloneMutateAndReseal((buf) => {
      const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
      ro[1] = ro[2]!
    })
    expect(isValidLexiconIndexBuffer(emptyReadingSlice)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, emptyReadingSlice, common)).toThrow()

    const unsortedReadings = cloneMutateAndReseal((buf) => {
      const rb = new Uint8Array(buf, readingsStart, readingsByteLength)
      rb[0] = 0xff
    })
    expect(isValidLexiconIndexBuffer(unsortedReadings)).toBe(false)

    const unorderedPostingOffsets = cloneMutateAndReseal((buf) => {
      const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
      const tmp = po[1]!
      po[1] = po[2]!
      po[2] = tmp
    })
    expect(isValidLexiconIndexBuffer(unorderedPostingOffsets)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, unorderedPostingOffsets, common)).toThrow()

    const oobPostingOffsets = cloneMutateAndReseal((buf) => {
      const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
      po[2] = postingCount + 5
    })
    expect(isValidLexiconIndexBuffer(oobPostingOffsets)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, oobPostingOffsets, common)).toThrow()

    const emptyPostingSlice = cloneMutateAndReseal((buf) => {
      const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
      po[1] = po[2]!
    })
    expect(isValidLexiconIndexBuffer(emptyPostingSlice)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, emptyPostingSlice, common)).toThrow()

    // Invalid posting references with recalculated checksum must throw on hydration (never silently omitted).
    const misalignedPosting = cloneMutateAndReseal((buf) => {
      const p = new Uint32Array(buf, postingsStart, postingCount)
      p[0] = 3
    })
    expect(isValidLexiconIndexBuffer(misalignedPosting)).toBe(false)
    expect(() => kuromojiLexiconFromIndex(tokenizer, misalignedPosting, common)).toThrow(
      'Lexicon index posting record offset is out of range',
    )

    const oobPosting = cloneMutateAndReseal((buf) => {
      const p = new Uint32Array(buf, postingsStart, postingCount)
      p[0] = (5 + 10) * 10
    })
    expect(() => kuromojiLexiconFromIndex(tokenizer, oobPosting, common)).toThrow(
      'Lexicon index posting record offset is out of range',
    )

    const zeroPaddedPosting = cloneMutateAndReseal((buf) => {
      const p = new Uint32Array(buf, postingsStart, postingCount)
      p[1] = 5 * 10
    })
    expect(() => kuromojiLexiconFromIndex(tokenizer, zeroPaddedPosting, common)).toThrow(
      'Lexicon index posting record offset is out of range',
    )
  })
})

// The real dictionary is generated by `bun run reader:data`, which CI runs before the unit tests.
function resolveDictDir(): string {
  const manifestPath = 'public/reader/dict/manifest.json'
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { hash?: string }
    if (manifest.hash) return `public/reader/dict/${manifest.hash}/`
  }
  return 'public/reader/dict/'
}
const DICT = resolveDictDir()
const COMMON = 'public/reader/data/words-common.json'
describe.skipIf(!existsSync(`${DICT}base.dat.gz`) || !existsSync(COMMON))('convert with IPADIC', () => {
  let lexicon: Lexicon
  let asyncLexicon: Lexicon
  let indexedLexicon: Lexicon
  beforeAll(async () => {
    const tokenizer = await new Promise<kuromoji.Tokenizer<kuromoji.IpadicFeatures>>((resolve, reject) =>
      kuromoji.builder({ dicPath: DICT }).build((err, t) => (err ? reject(err) : resolve(t))),
    )
    const common = commonWords(JSON.parse(readFileSync(COMMON, 'utf8')))
    lexicon = kuromojiLexicon(tokenizer, common)
    const built = await kuromojiLexiconWithIndexAsync(tokenizer, common)
    asyncLexicon = built.lexicon
    indexedLexicon = kuromojiLexiconFromIndex(tokenizer, built.serializeIndex(), common)
  }, 60_000)

  const best = (kana: string, lex = lexicon) => convert(kana, lex).map((p) => p.candidates[0]).join('|')

  it.each([
    ['わたしはにほんごがすきです', '私は|日本語が|好きです'],
    ['きのうとしょかんでほんをよみました', '昨日|図書館で|本を|読みました'],
    ['あしたはあめです', '明日は|雨です'],
    ['すしがたべたい', '寿司が|食べたい'],
    ['かんじをべんきょうしています', '漢字を|勉強しています'],
    ['にほんにいきたいです', '日本に|行きたいです'],
    ['でんしゃでがっこうにいきます', '電車で|学校に|行きます'],
    ['あたらしいくつをかいました', '新しい|靴を|買いました'],
    ['りんごをみっつください', 'りんごを|三つ|ください'],
    ['くつをはいてください', '靴を|履いてください'],
    ['らーめん', 'ラーメン'],
  ])('%s → %s', (kana, expected) => {
    expect(best(kana)).toBe(expected)
    expect(best(kana, asyncLexicon)).toBe(expected)
    expect(best(kana, indexedLexicon)).toBe(expected)
    expect(convert(kana, indexedLexicon)).toEqual(convert(kana, asyncLexicon))
  })

  it('produces identical convert() and lookup() output between kuromojiLexiconFromIndex and kuromojiLexiconAsync', () => {
    for (const kana of ['かんじを', 'にほん', 'とうきょう', 'ひきます', 'ひけます', 'たべました', 'よみました']) {
      expect(convert(kana, indexedLexicon)).toEqual(convert(kana, asyncLexicon))
    }
    for (const reading of ['かんじ', 'にほん', 'ひき', 'ひけ', 'やぼったい', 'そんざいしないよみ']) {
      expect(indexedLexicon.lookup(reading)).toEqual(asyncLexicon.lookup(reading))
    }
  })

  it('lists the other spellings of a phrase', () => {
    const [phrase] = convert('かんじを', lexicon)
    expect(phrase!.candidates).toEqual(expect.arrayContaining(['漢字を', '感じを', '幹事を', 'かんじを', 'カンジを']))
  })

  it('gives conjugated verbs the bonus of their dictionary form', () => {
    const verb = (surface: string, base: string): Entry => ({ surface, base, left: 0, right: 0, cost: 0, pos: '動詞', sub: '自立' })
    expect(lexicon.verbBonus!(verb('弾き', '弾く'), 'ひき')).toBeGreaterThan(0)
    // A potential verb (弾ける, can play) takes the bonus of the verb it is made from (弾く).
    expect(lexicon.verbBonus!(verb('弾け', '弾ける'), 'ひけ')).toBeGreaterThan(0)
    expect(lexicon.verbBonus!(verb('曳け', '曳ける'), 'ひけ')).toBe(0)
  })

  it.each(['ひきます', 'ひけます'])('offers common verbs before rare spellings for %s', (kana) => {
    const [phrase] = convert(kana, lexicon)
    expect(phrase!.candidates.slice(0, 2).map((c) => c[0]).sort()).toEqual(['弾', '引'].sort())
  })

  it('does not duplicate record 0 across trailing zero-padded dictionary slots', () => {
    const entries = lexicon.lookup('やぼったい')
    expect(entries).toHaveLength(2)
    expect(entries.map((e) => e.surface).sort()).toEqual(['やぼったい', '野暮ったい'].sort())
  })

  it('caches Viterbi connect() lookups on IPADIC phrases without changing candidates', () => {
    let connectCalls = 0
    const counted: Lexicon = {
      lookup: (reading) => lexicon.lookup(reading),
      connect: (right, left) => {
        connectCalls++
        return lexicon.connect(right, left)
      },
      bonus: lexicon.bonus,
      verbBonus: lexicon.verbBonus,
    }
    const phrases = convert('わたしはにほんごがすきです', counted)
    expect(phrases.map((p) => p.candidates[0]).join('|')).toBe('私は|日本語が|好きです')
    // Uncached Viterbi makes >3,000 connect() calls on this phrase; per-(position, left) caching halves it.
    expect(connectCalls).toBeLessThan(2000)
  })

  it('fetches ime-common.json in the worker without blocking tokenize, retries on fetch failure, and falls back to words-common.json on 404', async () => {
    const rawCommonText = readFileSync(COMMON, 'utf8')
    const rawCommon = JSON.parse(rawCommonText) as RawWord[]
    const imeCommonText = readFileSync('public/reader/data/ime-common.json', 'utf8')
    const tuples = commonWordTuples(rawCommon)
    expect(commonWordsFromTuples(tuples)).toEqual(commonWords(rawCommon))

    let imeMode: 'ok' | '500' | '404' = '500'
    let imeHits = 0
    let fallbackHits = 0
    const server: Server = createServer((req, res) => {
      if (req.url === '/reader/data/ime-common.json') {
        imeHits++
        if (imeMode === '500') {
          res.writeHead(500, { 'content-type': 'text/plain' })
          res.end('server error')
          return
        }
        if (imeMode === '404') {
          res.writeHead(404, { 'content-type': 'text/plain' })
          res.end('not found')
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(imeCommonText)
        return
      }
      if (req.url === '/reader/data/words-common.json') {
        fallbackHits++
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(rawCommonText)
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const imeCommonUrl = `http://127.0.0.1:${port}/reader/data/ime-common.json`

    type WorkerReply = { id: number; tokens?: unknown[]; phrases?: Array<{ candidates: string[] }>; error?: string }
    const makeSender = (worker: Worker) => {
      const replies = new Map<number, (reply: WorkerReply) => void>()
      const completionOrder: number[] = []
      worker.onmessage = (e: MessageEvent<WorkerReply>) => {
        completionOrder.push(e.data.id)
        replies.get(e.data.id)?.(e.data)
      }
      const send = (id: number, msg: { text?: string; convert?: string; lexicon?: boolean; imeCommonUrl?: string }) =>
        new Promise<WorkerReply>((resolve) => {
          replies.set(id, resolve)
          worker.postMessage({ id, dicPath: DICT, ...msg })
        })
      return { send, completionOrder }
    }

    const worker = new Worker(new URL('../lib/tokenizer.worker.ts', import.meta.url), { type: 'module' })
    const fallbackWorker = new Worker(new URL('../lib/tokenizer.worker.ts', import.meta.url), { type: 'module' })
    try {
      const { send, completionOrder } = makeSender(worker)

      // Warm up tokenizer so kuromoji.build is cached before testing buildLexicon interleaving.
      const warm = await send(1, {})
      expect(warm.error).toBeUndefined()

      // Missing imeCommonUrl fails and resets the cached lexicon promise.
      const missingUrl = await send(2, { lexicon: true })
      expect(missingUrl.error).toBeDefined()

      // HTTP 500 on ime-common.json fails and resets the cached lexicon promise so later requests retry cleanly.
      const failedFetch = await send(3, { lexicon: true, imeCommonUrl })
      expect(failedFetch.error).toContain('500')
      expect(imeHits).toBe(1)
      expect(fallbackHits).toBe(0)

      // Now serve 200 ime-common.json; dispatch tokenize while lexicon indexing is in progress.
      imeMode = 'ok'
      const lexPromise = send(4, { lexicon: true, convert: 'かんじ', imeCommonUrl })
      const tokPromise = send(5, { text: '日本語を勉強しています' })

      const [tokReply, lexReply] = await Promise.all([tokPromise, lexPromise])
      expect(tokReply.error).toBeUndefined()
      expect(tokReply.tokens?.length).toBeGreaterThan(0)
      expect(lexReply.error).toBeUndefined()
      expect(lexReply.phrases?.[0]?.candidates[0]).toBe('漢字')
      expect(completionOrder.indexOf(5)).toBeLessThan(completionOrder.indexOf(4))
      expect(imeHits).toBe(2)
      expect(fallbackHits).toBe(0)

      // Subsequent conversion reuses the cached lexicon without refetching ime-common.json.
      const secondLexReply = await send(6, { lexicon: true, convert: 'かんじ', imeCommonUrl })
      expect(secondLexReply.error).toBeUndefined()
      expect(secondLexReply.phrases?.[0]?.candidates[0]).toBe('漢字')
      expect(imeHits).toBe(2)

      // Fresh worker receiving HTTP 404 on ime-common.json falls back to words-common.json.
      imeMode = '404'
      const { send: sendFallback } = makeSender(fallbackWorker)
      const fallbackReply = await sendFallback(1, { lexicon: true, convert: 'かんじ', imeCommonUrl })
      expect(fallbackReply.error).toBeUndefined()
      expect(fallbackReply.phrases?.[0]?.candidates[0]).toBe('漢字')
      expect(imeHits).toBe(3)
      expect(fallbackHits).toBe(1)
    } finally {
      worker.terminate()
      fallbackWorker.terminate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)
})
