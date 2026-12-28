import { describe, expect, it } from 'bun:test'
import { alignSpans, alignTranslation } from '../lib/translationAlignment'
import { development, heldOut } from './fixtures/passageAlignment'
import robot from './fixtures/matching-robot-2026-10-24.json'
import liveDevelopment from './fixtures/matching-development-2026-10-24.json'
import liveHeldOut from './fixtures/matching-held-out-2026-10-24.json'
import gandhara from './fixtures/matching-gandhara-plain-2026-10-24.json'

describe('passage alignment development cases', () => {
  for (const example of development) {
    it(example.name, () => {
      const result = alignTranslation(example.source, example.text)
      expect(result.text).toBe(example.text)
      expect(result.groups.map(({ start, end, text }) => [start, end, text])).toEqual(example.spans)
    })
  }
})

describe('passage alignment held-out cases', () => {
  for (const example of heldOut) {
    it(example.name, () => {
      const result = alignTranslation(example.source, example.text)
      expect(result.groups.map(({ start, end, text }) => [start, end, text])).toEqual(example.spans)
    })
  }
})

describe('passage coverage and uncertainty', () => {
  for (const example of [...development, ...heldOut]) {
    it(`preserves every source row and target character: ${example.name}`, () => {
      const { groups } = alignTranslation(example.source, example.text)
      expect(groups.flatMap(group => Array.from({ length: group.end - group.start + 1 }, (_, i) => i + group.start)))
        .toEqual(example.source.map((_, i) => i))
      expect(alignSpans(example.source, example.text).map(span => example.text.slice(span.from, span.to)).join(''))
        .toBe(example.text)
    })
  }

  it('preserves CRLF, whitespace, blank edges and paragraph spacing in copied text', () => {
    const text = '  First.\r\n\r\nSecond.  \r\n'
    const result = alignTranslation(['', '最初。', '', '次。', ''], text)
    expect(result.text).toBe(text)
    expect(alignSpans(['', '最初。', '', '次。', ''], text).map(span => text.slice(span.from, span.to)).join('')).toBe(text)
    expect(result.groups.map(({ start, end }) => [start, end])).toEqual([[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]])
  })

  it('groups a punctuation fragment with its neighbors instead of inventing a lexical pairing', () => {
    const result = alignTranslation(['猫', '犬', '鳥'], 'Cat\n.\nDog and bird')
    expect(result.groups).toEqual([{ start: 0, end: 2, text: 'Cat\n.\nDog and bird' }])
  })

  it('does not treat a repeated name as a unique anchor', () => {
    const result = alignTranslation(['ASTERと', 'ASTERへ', '帰る'], 'with ASTER\nto\nASTER\nreturn')
    expect(result.groups).toHaveLength(1)
  })

  it('keeps extra unowned target lines inside adjacent anchor groups', () => {
    const text = 'ALPHA\nan extra connecting phrase\nBETA'
    expect(alignTranslation(['ALPHAへ', 'BETAへ'], text).groups)
      .toEqual([{ start: 0, end: 1, text }])
  })

  it('uses the same policy when identifiers and numbers change', () => {
    for (const [a, b] of [['NOVA', 'SOL'], ['ROOM73', 'GATE96'], ['482', '719']]) {
      const text = `${b} second\n${a} first`
      expect(alignTranslation([`${a}が先`, `${b}が後`], text).groups).toEqual([{ start: 0, end: 1, text }])
    }
  })

  it('does not let a name anchor split the sentence containing its translation', () => {
    const text = 'The thought\nof ALPHA crossed my mind.\nI went home.'
    const result = alignTranslation(['ALPHAのことを', '考えた。', '帰った。'], text)
    expect(result.groups).toEqual([{ start: 0, end: 2, text }])
  })

  it('accounts for every character and source line under varied conflicting evidence', () => {
    let seed = 7231
    const random = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n }
    const pieces = ['', '猫', '猫。', 'ALPHA', 'BETA', '42', '次', '…', '鳥！', 'Voice.', '🌸', 'مرحبا؟']
    for (let i = 0; i < 300; i++) {
      const source = Array.from({ length: random(12) + 1 }, () => pieces[random(pieces.length)]!)
      const text = Array.from({ length: random(12) + 1 }, () => pieces[random(pieces.length)]!)
        .join(i % 2 ? '\r\n' : '\n')
      const spans = alignSpans(source, text)
      expect(spans.flatMap(span => Array.from({ length: span.end - span.start + 1 }, (_, j) => span.start + j)))
        .toEqual(source.map((_, j) => j))
      expect(spans.map(span => text.slice(span.from, span.to)).join('')).toBe(text)
      expect(spans.every((span, j) => span.from <= span.to && span.from === (j ? spans[j - 1]!.to : 0))).toBe(true)
    }
  })

  it('preserves original punctuation as standalone source text', () => {
    expect(alignTranslation(['声', '…', '静けさ'], 'A voice\n…\nSilence').groups)
      .toHaveLength(3)
  })

  for (const [to, result] of Object.entries(robot.results)) {
    it(`keeps the captured plain regression readable in ${to}`, () => {
      const { groups, text } = alignTranslation(robot.source.split('\n'), result.plain.text)
      expect(text).toBe(result.plain.text)
      expect(groups).toHaveLength(26)
      expect(groups[2]!.text.trim()).not.toBe('.')
      expect(alignSpans(robot.source.split('\n'), text).map(span => text.slice(span.from, span.to)).join('')).toBe(text)
    })
  }
})

describe('captured independent translations', () => {
  // Reviewed source/target ownership, not expectations generated by the candidate implementation.
  const ranges = [
    [[0, 0], [1, 1]], [[0, 0], [1, 1], [2, 2]], [[0, 0], [1, 1]], [[0, 0], [1, 1]],
    [[0, 0], [1, 1], [2, 2]], [[0, 0], [1, 1], [2, 2]],
    [[0, 0], [1, 1], [2, 2]], [[0, 0], [1, 1], [2, 2]], [[0, 0], [1, 1]],
    [[0, 0], [1, 1]], [[0, 0], [1, 1], [2, 2], [3, 3]], [[0, 0], [1, 1], [2, 2]],
  ]
  for (const [i, example] of [...liveDevelopment, ...liveHeldOut].entries()) {
    it(`${example.target}: ${example.name}`, () => {
      const result = alignTranslation(example.source, example.plain.body.text)
      expect(result.text).toBe(example.plain.body.text)
      expect(result.groups.map(({ start, end }) => [start, end])).toEqual(ranges[i]!)
      const spans = alignSpans(example.source, result.text)
      expect(spans.map(span => result.text.slice(span.from, span.to)).join('')).toBe(result.text)
    })
  }

  for (const [to, text] of Object.entries(gandhara.targets)) {
    it(`keeps the larger stanza regression useful and complete in ${to}`, () => {
      const source = gandhara.source.split('\n')
      const { groups } = alignTranslation(source, text)
      expect(groups.filter(group => group.text).length).toBeGreaterThan(30)
      expect(groups.flatMap(group => Array.from({ length: group.end - group.start + 1 }, (_, i) => i + group.start)))
        .toEqual(source.map((_, i) => i))
      expect(alignSpans(source, text).map(span => text.slice(span.from, span.to)).join('')).toBe(text)
    })
  }

  it('does not let a stray shared word merge a whole page of lyrics into one row', () => {
    // MyMemory leaves "the" in "Lock of the Squeaky Ones", which matched THE in the band name three paragraphs later.
    const source = [
      '金髪 阿婆擦れの ソープランドごっこ', 'うずくまるそいつらの腹黒ロック', 'テーブル押す 満員', '',
      'グラップラー クラッシャー', '酸素漏れにクラクション', '現実 都会のお前が 誰と何を犯した?',
      'TVの前のダディーとマミーが泣き過ごすがった', 'ダーリン血まみれのバレンタイン', 'フローリングにバターナイフ', '',
      'You might also like', 'Patrol Car Moyasu', 'マキシマム ザ ホルモン (MAXIMUM THE HORMONE)', 'Creep',
    ]
    const text = [
      'Póker Soapland con fricción rubia', 'Squeaky Sneaky Lock of the Squeaky Ones', 'Table Press Full', '',
      'Trituradora Grappler', 'Fuga de oxígeno en la bocina', '¿Quién y qué hizo en la ciudad real?',
      'Papá y mamá querían llorar frente al televisor', 'Darling Bloody Valentine', 'Suelo con cuchillo de mantequilla', '',
      'También te puede interesar', 'Coche patrulla Moyasu', 'Máxima la hormona', 'Creep',
    ].join('\n')
    expect(alignTranslation(source, text).groups.map(({ start, end }) => [start, end]))
      .toEqual(source.map((_, i) => [i, i]))
  })

  it('aligns a 4-line 331-token swapped stanza quickly with full span coverage', () => {
    const makeTokens = (count: number, startIdx: number) => Array.from({ length: count }, (_, i) => {
      const n = startIdx + i
      return `あ${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n % 26))}`
    }).join('')
    const lines = [makeTokens(105, 0), makeTokens(105, 105), makeTokens(60, 210), makeTokens(61, 270)]
    const swapped = [lines[1], lines[0], lines[3], lines[2]].join('\n')
    expect(lines.join('\n').length).toBeLessThanOrEqual(1000)

    const start = performance.now()
    const result = alignTranslation(lines, swapped)
    const elapsedMs = performance.now() - start

    expect(elapsedMs).toBeLessThan(100)
    expect(result.text).toBe(swapped)
    // (0,1)/(1,0) tie at weight 105 and merge; (2,3) weight 60 loses to (3,2) weight 61, collapsing cuts into one group.
    expect(result.groups).toEqual([{ start: 0, end: 3, text: swapped }])
    const spans = alignSpans(lines, swapped)
    expect(spans).toEqual([{ start: 0, end: 3, from: 0, to: swapped.length }])
  })

  it('aligns a multi-line swapped stanza quickly with full span coverage', () => {
    const lines = Array.from({ length: 120 }, (_, i) => {
      const a = String.fromCharCode(97 + Math.floor(i / 26))
      const b = String.fromCharCode(97 + (i % 26))
      return `あ${a}${b} 1${i}`
    })
    const swappedLines = lines.map((_, i) => lines[i % 2 === 0 ? i + 1 : i - 1]!)
    const swapped = swappedLines.join('\n')

    const start = performance.now()
    const result = alignTranslation(lines, swapped)
    const elapsedMs = performance.now() - start

    expect(elapsedMs).toBeLessThan(100)
    expect(result.text).toBe(swapped)
    // Each adjacent swapped pair ties at weight 2 and distance 1, so every pair merges into its own 2-line group.
    expect(result.groups).toEqual(Array.from({ length: 60 }, (_, k) => ({
      start: k * 2,
      end: k * 2 + 1,
      text: `${swappedLines[k * 2]}\n${swappedLines[k * 2 + 1]}`,
    })))
    const spans = alignSpans(lines, swapped)
    let offset = 0
    const expectedSpans = Array.from({ length: 60 }, (_, k) => {
      const from = offset
      const pairLen = swappedLines[k * 2]!.length + 1 + swappedLines[k * 2 + 1]!.length + (k < 59 ? 1 : 0)
      offset += pairLen
      return { start: k * 2, end: k * 2 + 1, from, to: offset }
    })
    expect(spans).toEqual(expectedSpans)
    expect(spans.map(span => swapped.slice(span.from, span.to)).join('')).toBe(swapped)
  })

  it('preserves weighted crossing votes and distance tie-breaking with exact span boundaries', () => {
    // Heavier off-diagonal anchor (0,2) with weight 3 outvotes lighter diagonal anchor (1,1) with weight 1.
    const weightedSource = ['一 ALPHA BRAVO CHARLIE', '二 STRAY', '三 DELTA', '四 ECHO']
    const weightedText = ['Intro', 'Two STRAY', 'Three ALPHA BRAVO CHARLIE', 'Four DELTA', 'Five ECHO'].join('\n')
    const weightedResult = alignTranslation(weightedSource, weightedText)
    expect(weightedResult.groups).toEqual([
      { start: 0, end: 2, text: 'Intro\nTwo STRAY\nThree ALPHA BRAVO CHARLIE\nFour DELTA' },
      { start: 3, end: 3, text: 'Five ECHO' },
    ])
    const weightedCut = weightedText.indexOf('Five ECHO')
    expect(alignSpans(weightedSource, weightedText)).toEqual([
      { start: 0, end: 2, from: 0, to: weightedCut },
      { start: 3, end: 3, from: weightedCut, to: weightedText.length },
    ])

    // Equal-weight crossing anchors (0,2) and (1,1) (weight 2 each) break ties by Math.abs(source - target),
    // pruning (0,2) (distance 2) and preserving (1,1) (distance 0).
    const tiedSource = ['一 ALPHA BRAVO', '二 CHARLIE DELTA', '三 ECHO', '四 FOXTROT']
    const tiedText = ['Intro', 'Two CHARLIE DELTA', 'Three ALPHA BRAVO', 'Four ECHO', 'Five FOXTROT'].join('\n')
    const tiedResult = alignTranslation(tiedSource, tiedText)
    expect(tiedResult.groups).toEqual([
      { start: 0, end: 0, text: 'Intro' },
      { start: 1, end: 2, text: 'Two CHARLIE DELTA\nThree ALPHA BRAVO\nFour ECHO' },
      { start: 3, end: 3, text: 'Five FOXTROT' },
    ])
    const firstCut = tiedText.indexOf('Two CHARLIE DELTA')
    const secondCut = tiedText.indexOf('Five FOXTROT')
    expect(alignSpans(tiedSource, tiedText)).toEqual([
      { start: 0, end: 0, from: 0, to: firstCut },
      { start: 1, end: 2, from: firstCut, to: secondCut },
      { start: 3, end: 3, from: secondCut, to: tiedText.length },
    ])
  })

  it('prunes anchor copies safely to preserve the exact original discard order and boundaries', () => {
    // Anchors: (1,2) w=2, (2,1) w=3, (2,6) w=4, (4,3) w=3, (6,2) w=2, (7,2) w=1.
    // After 1 copy of (4,3) is removed, (2,6) drops from 6 to 5 crossings, so (2,1) (6 crossings,
    // crossing (2,6) asymmetrically) is pruned before the remaining copies of (4,3), lowering (1,2)
    // from 6 to 3 and preserving both (1,2) and (2,6). Bulk-discarding all 3 copies of (4,3) at once
    // drops (7,2) to 4 while (1,2) is still 6, discarding (1,2) and merging rows 0..1 into one span.
    const source = [
      '一',
      '二 AAA AAB',
      '三 BBA BBB BBC CCA CCB CCC CCD',
      '四',
      '五 DDA DDB DDC',
      '六',
      '七 EEA EEB',
      '八 FFA',
    ]
    const text = [
      'あ',
      'い BBA BBB BBC',
      'う AAA AAB EEA EEB FFA',
      'え DDA DDB DDC',
      'お',
      'か',
      'き CCA CCB CCC CCD',
      'く',
    ].join('\n')

    const firstCut = text.indexOf('う AAA AAB')
    const secondCut = text.indexOf('く')
    expect(alignSpans(source, text)).toEqual([
      { start: 0, end: 0, from: 0, to: firstCut },
      { start: 1, end: 2, from: firstCut, to: secondCut },
      { start: 3, end: 7, from: secondCut, to: text.length },
    ])
    expect(alignTranslation(source, text).groups).toEqual([
      { start: 0, end: 0, text: 'あ\nい BBA BBB BBC' },
      { start: 1, end: 2, text: 'う AAA AAB EEA EEB FFA\nえ DDA DDB DDC\nお\nか\nき CCA CCB CCC CCD' },
      { start: 3, end: 7, text: 'く' },
    ])

    // Anchors: (1,2) w=1, (2,1) w=2, (2,6) w=4, (4,3) w=3, (6,2) w=1, (7,2) w=2.
    // Exercises an intermediate safe batch step (step=2 of weight 3 on (4,3)) before pivoting to (2,1);
    // bulk discard removes all 3 copies of (4,3) at once, dropping (1,2) and merging rows 0..1.
    const batchedSource = [
      '一',
      '二 AAA',
      '三 BBA BBB CCA CCB CCC CCD',
      '四',
      '五 DDA DDB DDC',
      '六',
      '七 EEA',
      '八 FFA FFB',
    ]
    const batchedText = [
      'あ',
      'い BBA BBB',
      'う AAA EEA FFA FFB',
      'え DDA DDB DDC',
      'お',
      'か',
      'き CCA CCB CCC CCD',
      'く',
    ].join('\n')

    const batchedFirstCut = batchedText.indexOf('う AAA EEA')
    const batchedSecondCut = batchedText.indexOf('く')
    expect(alignSpans(batchedSource, batchedText)).toEqual([
      { start: 0, end: 0, from: 0, to: batchedFirstCut },
      { start: 1, end: 2, from: batchedFirstCut, to: batchedSecondCut },
      { start: 3, end: 7, from: batchedSecondCut, to: batchedText.length },
    ])
    expect(alignTranslation(batchedSource, batchedText).groups).toEqual([
      { start: 0, end: 0, text: 'あ\nい BBA BBB' },
      { start: 1, end: 2, text: 'う AAA EEA FFA FFB\nえ DDA DDB DDC\nお\nか\nき CCA CCB CCC CCD' },
      { start: 3, end: 7, text: 'く' },
    ])
  })

  it('avoids O(P * U^2) slowdown when a high-weight outlier follows many tied crossing pairs', () => {
    const numPairs = 250
    const tailWeight = 300
    const lines: string[] = []
    const swappedLines: string[] = []
    let tokenId = 0
    const nextToken = () => `a${tokenId++}`
    for (let k = 0; k < numPairs; k++) {
      const first = nextToken()
      const second = nextToken()
      lines.push(first, second)
      swappedLines.push(second, first)
    }
    const tailA = Array.from({ length: tailWeight }, () => nextToken()).join(' ')
    const tailB = Array.from({ length: tailWeight + 1 }, () => nextToken()).join(' ')
    lines.push(tailA, tailB)
    swappedLines.push(tailB, tailA)
    const swapped = swappedLines.join('\n')

    const start = performance.now()
    const result = alignTranslation(lines, swapped)
    const elapsedMs = performance.now() - start

    expect(elapsedMs).toBeLessThan(100)
    expect(result.text).toBe(swapped)
    const expectedGroups = [
      ...Array.from({ length: numPairs - 1 }, (_, k) => ({
        start: k * 2,
        end: k * 2 + 1,
        text: `${swappedLines[k * 2]}\n${swappedLines[k * 2 + 1]}`,
      })),
      {
        start: (numPairs - 1) * 2,
        end: numPairs * 2 + 1,
        text: swappedLines.slice((numPairs - 1) * 2).join('\n'),
      },
    ]
    expect(result.groups).toEqual(expectedGroups)
    expect(alignSpans(lines, swapped).map(span => swapped.slice(span.from, span.to)).join('')).toBe(swapped)
  })

  it('preserves asymmetric pruning and cut checks when anchors share a source or target row', () => {
    const sharedSource = alignTranslation(
      ['猫 ALPHA', '犬 BETA GAMMA', '鳥 DELTA', '魚 EPSILON'],
      'cat ALPHA\ndog BETA\nbird DELTA\nfish GAMMA EPSILON',
    )
    expect(sharedSource.groups.map(({ start, end, text }) => [start, end, text])).toEqual([
      [0, 0, 'cat ALPHA'],
      [1, 1, 'dog BETA'],
      [2, 2, 'bird DELTA'],
      [3, 3, 'fish GAMMA EPSILON'],
    ])

    const sharedTarget = alignTranslation(
      ['猫 ALPHA', '犬 BETA', '鳥 GAMMA', '魚 DELTA'],
      'cat ALPHA\ndog BETA GAMMA\nfish DELTA',
    )
    expect(sharedTarget.groups.map(({ start, end, text }) => [start, end, text])).toEqual([
      [0, 2, 'cat ALPHA\ndog BETA GAMMA'],
      [3, 3, 'fish DELTA'],
    ])
  })

  it('breaks equal crossing-count ties by row distance and preserves equal-distance reorders', () => {
    const distanceTie = alignTranslation(
      ['猫 ALPHA', '犬 BETA', '鳥 GAMMA', '魚 DELTA'],
      'other\ndog BETA\ncat ALPHA\nbird GAMMA\nfish DELTA',
    )
    expect(distanceTie.groups.map(({ start, end, text }) => [start, end, text])).toEqual([
      [0, 0, 'other'],
      [1, 2, 'dog BETA\ncat ALPHA\nbird GAMMA'],
      [3, 3, 'fish DELTA'],
    ])

    const equalDistance = alignTranslation(
      ['猫 ALPHA', '犬 BETA', '鳥 GAMMA'],
      'dog BETA\ncat ALPHA\nbird GAMMA',
    )
    expect(equalDistance.groups.map(({ start, end, text }) => [start, end, text])).toEqual([
      [0, 1, 'dog BETA\ncat ALPHA'],
      [2, 2, 'bird GAMMA'],
    ])
  })

  it('prunes a 180-anchor API-legal crossing input accurately and quickly', () => {
    const total = 180
    const crossing = 60
    const source = Array.from({ length: total }, (_, i) => `あ${i}`)
    const targetLines = [
      ...Array.from({ length: crossing }, (_, i) => `${total - 1 - i}`),
      ...Array.from({ length: total - crossing }, (_, i) => `${i}`),
    ]
    const text = targetLines.join('\n')
    expect(source.join('\n').length).toBeLessThanOrEqual(1000)

    const startTime = performance.now()
    const spans = alignSpans(source, text)
    const elapsedMs = performance.now() - startTime

    expect(elapsedMs).toBeLessThan(200)
    expect(spans.map(span => text.slice(span.from, span.to)).join('')).toBe(text)
    expect(spans.map(({ start, end }) => [start, end])).toEqual([
      ...Array.from({ length: total - crossing - 1 }, (_, i) => [i, i]),
      [total - crossing - 1, total - 1],
    ])
  })
})
