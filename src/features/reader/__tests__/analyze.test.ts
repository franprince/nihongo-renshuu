// Runs the real tokenizer and the generated dictionary (npm run data, which
// `npm test` does first) on sample sentences.
import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { analyze, readingLines, transcriptions, type Segment } from '../lib/analyze'
import { resolveReaderDataDir } from '../lib/data-manifest.server'
import { addWords, classesOf, lookup, rankEntries, resetDictionary, type RawWord, type Word } from '../lib/dictionary'
import { japaneseGlyphs } from '../lib/glyph-normalize'
import * as japaneseLib from '../lib/japanese'

let tokenizer: Tokenizer<IpadicFeatures>
const run = (text: string) => analyze(tokenizer.tokenize(text))
const words = (text: string) => run(text).filter((s) => s.type === 'word')

const READER_DATA_DIR = resolveReaderDataDir()

beforeAll(async () => {
  resetDictionary()
  addWords(JSON.parse(readFileSync(join(READER_DATA_DIR, 'words-common.json'), 'utf8')) as RawWord[])
  tokenizer = await new Promise((resolve, reject) =>
    kuromoji.builder({ dicPath: 'node_modules/kuromoji/dict' }).build((err, t) => (err ? reject(err) : resolve(t))),
  )
})

afterAll(() => {
  resetDictionary()
})

describe('analyze', () => {
  it('reads lyrics written with Chinese glyphs once they are swapped for Japanese ones', () => {
    // NetEase lyrics write 步 (U+6B65), which the tokenizer does not know, for 歩 (U+6B69).
    const verb = words(japaneseGlyphs('步いてたら夜風が'))[0]
    expect(verb!.surface).toBe('歩いてたら')
    expect(verb!.base).toBe('歩く')
    expect(verb!.reading).toBe('あるいてたら')
  })

  it('joins an inflected verb into one word traced to its dictionary form', () => {
    const verb = words('本を読んでいました')[2]
    expect(verb!.surface).toBe('読んでいました')
    expect(verb!.base).toBe('読む')
    expect(verb!.parts.map((p) => p.surface)).toEqual(['読ん', 'で', 'い', 'まし', 'た'])
    expect(verb!.parts.map((p) => p.note)).toEqual([undefined, 'te-form (and / then)', 'ongoing / state', 'polite', 'past'])
    expect(verb!.entries[0]!.kanji).toContain('読む')
  })

  it('romanizes particles the way they are pronounced', () => {
    expect(words('私は学校へ本を').map((s) => s.romaji)).toEqual(['watashi', 'wa', 'gakkō', 'e', 'hon', 'o'])
  })

  it('romanizes loanwords written with small vowels', () => {
    expect(words('ファンタジーのパーティー').map((s) => s.romaji)).toEqual(['fantajī', 'no', 'pātī'])
  })

  it('uses Hepburn long vowels only where the word is pronounced long', () => {
    const romaji = (text: string) => words(text).map((s) => s.romaji)
    expect(romaji('東京')).toEqual(['tōkyō'])
    expect(romaji('お母さん')).toEqual(['okāsan'])
    expect(romaji('大きい')).toEqual(['ōkii'])
    expect(romaji('思う')).toEqual(['omou'])
    expect(romaji('場合')).toEqual(['baai'])
    expect(romaji('小売')).toEqual(['kouri'])
    expect(romaji('先生')).toEqual(['sensei'])
    expect(romaji('綺麗')).toEqual(['kirei'])
    expect(romaji('ありがとう')).toEqual(['arigatō'])
    expect(romaji('今夜')).toEqual(["kon'ya"])
  })

  it('ranks the dictionary entry that matches the part of speech first', () => {
    const [, ga] = words('猫が好き')
    expect(ga!.entries[0]!.senses[0]!.pos).toContain('particle')
  })

  it('adds furigana from the reading', () => {
    expect(words('図書館')[0]!.furigana).toEqual([{ text: '図書館', rt: 'としょかん' }])
  })

  it('builds the kana and romaji transcriptions with punctuation', () => {
    expect(transcriptions(run('猫が好きですか？'))).toEqual({
      hiragana: 'ねこがすきですか？',
      romaji: 'neko ga suki desu ka?',
    })
  })

  it('keeps lyric lines, stanza whitespace and repeated words with their original indices', () => {
    const segments = run('今 貴方と奏でよう\r\n \r\n此処に貴方と居るコト\n今 貴方と奏でよう')
    const lines = readingLines(segments)
    expect(lines.map((line) => line.text)).toEqual([
      '今 貴方と奏でよう', ' ', '此処に貴方と居るコト', '今 貴方と奏でよう',
    ])
    const indices = lines.flatMap((line) => line.segments.filter((s) => s.type === 'word').map((s) => s.index))
    expect(indices).toEqual(segments.filter((s) => s.type === 'word').map((s) => s.index))
    expect(new Set(indices).size).toBe(indices.length)
  })

  it('preserves line and stanza breaks in copied kana and romaji', () => {
    expect(transcriptions(run('猫が好きです。\r\n\r\n東京へ行く'))).toEqual({
      hiragana: 'ねこがすきです。\n\nとうきょうへいく',
      romaji: 'neko ga suki desu.\n\ntōkyō e iku',
    })
    expect(readingLines(run('猫が好きです。')).map((line) => line.text)).toEqual(['猫が好きです。'])
  })

  it('merges verb-stem + noun JMdict compounds and preserves rendaku readings', () => {
    addWords([[['生き様'], ['いきざま'], [[['noun'], ['way of life'], []]], 0, '']])
    const [compound] = words('生き様を見せろ')
    expect(compound!.surface).toBe('生き様')
    expect(compound!.base).toBe('生き様')
    expect(compound!.reading).toBe('いきざま')
    expect(compound!.romaji).toBe('ikizama')
    expect(compound!.entries[0]!.kanji).toContain('生き様')
  })

  it('defers toRomaji until segment.romaji is accessed and memoizes per segment', () => {
    const toRomajiSpy = spyOn(japaneseLib, 'toRomaji')
    try {
      const segments = run('東京の図書館で本を読む')
      expect(toRomajiSpy).toHaveBeenCalledTimes(0)

      const firstWord = segments.find((s) => s.type === 'word')!
      expect(firstWord.romaji).toBe('tōkyō')
      expect(toRomajiSpy).toHaveBeenCalledTimes(1)

      // Subsequent reads on the same segment reuse the memoized property without calling toRomaji again.
      expect(firstWord.romaji).toBe('tōkyō')
      expect(toRomajiSpy).toHaveBeenCalledTimes(1)
    } finally {
      toRomajiSpy.mockRestore()
    }
  })

  it('handles quotes, parentheses, punctuation spacing, and scales linearly in transcriptions()', () => {
    expect(transcriptions(run('「東京」（日本）は、美しい！'))).toEqual({
      hiragana: '「とうきょう」（にっぽん）は、うつくしい！',
      romaji: '"tōkyō"(nippon) wa, utsukushii!',
    })

    const makeWordSegments = (count: number): Segment[] =>
      Array.from({ length: count }, (_, i) => ({
        index: i,
        type: 'word',
        surface: '東京',
        reading: 'とうきょう',
        romaji: 'tōkyō',
        base: '東京',
        posLabel: 'noun',
        furigana: [{ text: '東京', rt: 'とうきょう' }],
        entries: [],
        parts: [],
      }))

    const small = makeWordSegments(400)
    const large = makeWordSegments(3200)

    // Warm up JIT
    for (let i = 0; i < 5; i++) {
      transcriptions(small)
      transcriptions(large)
    }

    const measureMedian = (segs: Segment[]) => {
      const times: number[] = []
      for (let i = 0; i < 9; i++) {
        const t0 = performance.now()
        const out = transcriptions(segs)
        times.push(performance.now() - t0)
        expect(out.romaji.length).toBeGreaterThan(0)
      }
      times.sort((a, b) => a - b)
      return times[Math.floor(times.length / 2)]!
    }

    const smallMs = measureMedian(small)
    const largeMs = measureMedian(large)

    // 8x input should scale linearly (~8x, far below quadratic ~64x) and stay well under 50ms.
    expect(largeMs).toBeLessThan(50)
    expect(largeMs / Math.max(smallMs, 0.5)).toBeLessThan(16)
  })

  it('caches classesOf per Word across rankEntries calls and clears cleanly on resetDictionary', () => {
    const candidates = lookup('が')
    expect(candidates.length).toBeGreaterThan(0)
    const targetWord = candidates[0]!

    const firstSet = classesOf(targetWord)
    const secondSet = classesOf(targetWord)
    expect(secondSet).toBe(firstSet)

    // Repeated rankEntries calls reuse the cached Set without traversing senses again.
    let senseReads = 0
    const trackedWord: Word = {
      id: 999999,
      kanji: ['試験'],
      kana: ['しけん'],
      get senses() {
        senseReads++
        return [{ pos: ['noun'], glosses: ['test'], notes: [] }]
      },
      common: true,
      jlpt: 'N4',
    }
    const otherWord: Word = {
      id: 999998,
      kanji: ['試験'],
      kana: ['しけん'],
      senses: [{ pos: ['godan verb'], glosses: ['test verb'], notes: [] }],
      common: false,
      jlpt: '',
    }

    rankEntries([otherWord, trackedWord], { form: '試験', reading: 'しけん', cls: 'noun' })
    const readsAfterFirst = senseReads
    rankEntries([otherWord, trackedWord], { form: '試験', reading: 'しけん', cls: 'noun' })
    expect(senseReads).toBe(readsAfterFirst)

    // resetDictionary releases the WeakMap cache cleanly.
    const beforeReset = classesOf(trackedWord)
    resetDictionary()
    const afterReset = classesOf(trackedWord)
    expect(afterReset).not.toBe(beforeReset)
    expect([...afterReset]).toEqual([...beforeReset])

    // Restore dictionary for any subsequent tests.
    addWords(JSON.parse(readFileSync(join(READER_DATA_DIR, 'words-common.json'), 'utf8')) as RawWord[])
  })
})
