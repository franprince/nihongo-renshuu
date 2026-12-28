import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { resolveReaderDataDir } from '../lib/data-manifest.server'
import { resetReaderDataHashForTests, setReaderDataHash } from '../lib/data-url'
import {
  getGlossBoundaryIndices,
  type DictionaryDecodeWorkerRequest,
  type DictionaryDecodeWorkerResponse,
  type PreNormalizedWordGlosses,
  type RawWord,
} from '../lib/dictionary-protocol'
import {
  createDictionaryWorkerDecoder,
  DEFAULT_DICTIONARY_BATCH_SIZE,
} from '../lib/dictionary-worker-client'

const loadFreshDictionary = (tag: string): Promise<typeof import('../lib/dictionary')> =>
  import(`../lib/dictionary.ts?${tag}`)

const makeWord = (
  kanji: string,
  kana: string,
  glosses: string[],
  { common = true, jlpt = 'N5' } = {},
): RawWord => [[kanji], [kana], [[['noun'], glosses, []]], common ? 1 : 0, jlpt]

type FakeStreamState =
  | { kind: 'words'; words: RawWord[]; offset: number; batchSize: number }
  | { kind: 'glosses'; glosses: PreNormalizedWordGlosses[]; offset: number; batchSize: number }

class StreamingFakeWorker {
  static instances: StreamingFakeWorker[] = []
  onmessage: ((event: MessageEvent<DictionaryDecodeWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: ((event: MessageEvent) => void) | null = null
  terminated = false
  sent: DictionaryDecodeWorkerRequest[] = []
  private streams = new Map<number, FakeStreamState>()

  constructor(
    private readonly payloads: Record<string, RawWord[]> = {},
    private readonly options: {
      autoReady?: boolean
      autoStream?: boolean
      glossPayloads?: Record<string, { source?: unknown; glosses?: unknown }>
      onLoad?: (worker: StreamingFakeWorker, req: Extract<DictionaryDecodeWorkerRequest, { type: 'load' }>) => void
      onLoadGlosses?: (
        worker: StreamingFakeWorker,
        req: Extract<DictionaryDecodeWorkerRequest, { type: 'loadGlosses' }>,
      ) => void
    } = {},
  ) {
    StreamingFakeWorker.instances.push(this)
    if (options.autoReady !== false) {
      queueMicrotask(() => {
        if (!this.terminated) {
          this.emitMessage({ type: 'ready' })
        }
      })
    }
  }

  postMessage(message: DictionaryDecodeWorkerRequest) {
    this.sent.push(message)
    if (message.type === 'load') {
      if (this.options.onLoad) {
        this.options.onLoad(this, message)
        return
      }
      if (this.options.autoStream === false) return
      const filename = message.url.split('/').pop() ?? message.url
      const words = this.payloads[filename]
      if (!words) {
        queueMicrotask(() => {
          if (!this.terminated) {
            this.emitMessage({ type: 'error', id: message.id, message: `Could not load ${filename} (404)` })
          }
        })
        return
      }
      const batchSize = message.batchSize ?? DEFAULT_DICTIONARY_BATCH_SIZE
      this.streams.set(message.id, { kind: 'words', words, offset: 0, batchSize })
      queueMicrotask(() => this.sendNextBatch(message.id))
      return
    }

    if (message.type === 'loadGlosses') {
      if (this.options.onLoadGlosses) {
        this.options.onLoadGlosses(this, message)
        return
      }
      if (this.options.autoStream === false) return
      const filename = (message.url.split('?')[0] ?? message.url).split('/').pop() ?? message.url
      const payload = this.options.glossPayloads?.[filename]
      if (!payload) {
        queueMicrotask(() => {
          if (!this.terminated) {
            this.emitMessage({ type: 'error', id: message.id, message: `Could not load ${filename} (404)` })
          }
        })
        return
      }
      if (typeof payload.source !== 'string' || payload.source !== message.expectedSource) {
        queueMicrotask(() => {
          if (!this.terminated) {
            this.emitMessage({
              type: 'error',
              id: message.id,
              message: 'Invalid gloss payload: source digest mismatch',
            })
          }
        })
        return
      }
      if (!Array.isArray(payload.glosses) || payload.glosses.length !== message.expectedCount) {
        queueMicrotask(() => {
          if (!this.terminated) {
            this.emitMessage({
              type: 'error',
              id: message.id,
              message: 'Invalid gloss payload: gloss count mismatch',
            })
          }
        })
        return
      }
      const glosses = payload.glosses as PreNormalizedWordGlosses[]
      const batchSize = message.batchSize ?? DEFAULT_DICTIONARY_BATCH_SIZE
      this.streams.set(message.id, { kind: 'glosses', glosses, offset: 0, batchSize })
      const samples = getGlossBoundaryIndices(glosses.length).map((index) => ({
        index,
        entry: glosses[index],
      }))
      queueMicrotask(() => {
        if (!this.terminated && this.streams.has(message.id)) {
          this.emitMessage({ type: 'glossMeta', id: message.id, total: glosses.length, samples })
        }
      })
      return
    }

    if (message.type === 'ack') {
      queueMicrotask(() => this.sendNextBatch(message.id))
      return
    }

    if (message.type === 'cancel') {
      this.streams.delete(message.id)
    }
  }

  private sendNextBatch(id: number) {
    if (this.terminated) return
    const stream = this.streams.get(id)
    if (!stream) return
    if (stream.kind === 'words') {
      if (stream.offset >= stream.words.length) {
        this.streams.delete(id)
        this.emitMessage({ type: 'done', id, total: stream.words.length })
        return
      }
      const batch = stream.words.slice(stream.offset, stream.offset + stream.batchSize)
      stream.offset += batch.length
      this.emitMessage({ type: 'batch', id, words: batch })
      return
    }
    if (stream.offset >= stream.glosses.length) {
      this.streams.delete(id)
      this.emitMessage({ type: 'done', id, total: stream.glosses.length })
      return
    }
    const offset = stream.offset
    const batch = stream.glosses.slice(offset, offset + stream.batchSize)
    stream.offset += batch.length
    this.emitMessage({ type: 'glossBatch', id, offset, glosses: batch })
  }

  terminate() {
    this.terminated = true
    this.streams.clear()
  }

  emitMessage(data: DictionaryDecodeWorkerResponse) {
    if (this.terminated) return
    this.onmessage?.({ data } as MessageEvent<DictionaryDecodeWorkerResponse>)
  }

  emitError(message = 'worker failed') {
    this.onerror?.({ message, preventDefault() {} } as unknown as ErrorEvent)
  }

  emitMessageError() {
    this.onmessageerror?.({} as MessageEvent)
  }
}

describe('dictionary worker batched streaming', () => {
  const readerDataDir = resolveReaderDataDir()
  const commonRaw = JSON.parse(readFileSync(join(readerDataDir, 'words-common.json'), 'utf8')) as RawWord[]
  const glossCommonJson = readFileSync(join(readerDataDir, 'gloss-common.json'), 'utf8')
  const glossCommonParsed = JSON.parse(glossCommonJson) as { source: string; glosses: PreNormalizedWordGlosses[] }

  afterEach(() => {
    StreamingFakeWorker.instances = []
    resetReaderDataHashForTests()
  })

  it('streams words-common.json and gloss-common.json in batches with exact Word.id, byForm, IME, kanji, and English search parity', async () => {
    const workerDict = await loadFreshDictionary('worker-parity')
    const refDict = await loadFreshDictionary('worker-parity-ref')
    const prevFetch = globalThis.fetch
    const fetchedUrls: string[] = []

    const { glossDigests } = JSON.parse(readFileSync(join(readerDataDir, 'meta.json'), 'utf8'))
    expect(glossCommonParsed.source).toBe(glossDigests.common)
    refDict.addWords(commonRaw)

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      fetchedUrls.push(url)
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) return Response.json({ words: 'test', kanji: 'test', restCount: 0, glossDigests })
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      workerDict.setDictionaryDecoderForTests({
        batchSize: 1500,
        idleTimeoutMs: 0,
        createWorker: () =>
          new StreamingFakeWorker(
            { 'words-common.json': commonRaw },
            { glossPayloads: { 'gloss-common.json': glossCommonParsed } },
          ) as unknown as Worker,
      })

      const meta = await workerDict.loadCore()
      expect(meta).toEqual({ words: 'test', kanji: 'test', restCount: 0, glossDigests })
      expect(workerDict.wordCount()).toBe(commonRaw.length)

      // words-common.json and gloss-common.json must NOT be fetched on the main thread.
      expect(fetchedUrls.some((u) => u.endsWith('words-common.json'))).toBe(false)
      expect(fetchedUrls.some((u) => u.includes('gloss-common.json'))).toBe(false)
      expect(fetchedUrls.some((u) => u.endsWith('kanji.json'))).toBe(true)
      expect(fetchedUrls.some((u) => u.endsWith('meta.json'))).toBe(true)

      // Verify pull-based batched streaming: 23,111 entries at 1,500 per batch = 16 batches + 16 acks.
      expect(StreamingFakeWorker.instances).toHaveLength(1)
      const worker = StreamingFakeWorker.instances[0]!
      const expectedBatches = Math.ceil(commonRaw.length / 1500)
      expect(worker.sent.filter((m) => m.type === 'load')).toHaveLength(1)
      expect(worker.sent.filter((m) => m.type === 'ack')).toHaveLength(expectedBatches)

      // Verify exact Word.id and byForm insertion order parity across representative forms.
      for (const form of ['日', '日本', '食べる', '行く', 'こと', 'する', '見る', '猫']) {
        const actual = workerDict.lookup(form)
        const expected = refDict.lookup(form)
        expect(actual.map((w) => w.id)).toEqual(expected.map((w) => w.id))
        expect(actual.map((w) => [w.kanji, w.kana, w.common, w.jlpt])).toEqual(
          expected.map((w) => [w.kanji, w.kana, w.common, w.jlpt]),
        )
      }

      // Verify kanji index parity.
      for (const ch of ['日', '本', '食', '行']) {
        expect((await workerDict.wordsWithKanjiAsync(ch)).map((w) => w.id)).toEqual(
          (await refDict.wordsWithKanjiAsync(ch)).map((w) => w.id),
        )
      }

      // The decoder validates five boundary words from glossMeta before accepting streamed pre-normalized glosses.
      const count = commonRaw.length
      const sampledGlosses = getGlossBoundaryIndices(count)
        .flatMap((index) => commonRaw[index]![2])
        .flatMap((sense) => sense[1]).length
      const replaceSpy = spyOn(String.prototype, 'replace')
      try {
        replaceSpy.mockClear()
        const results = await workerDict.searchEnglishAsync('remember')
        // gloss-common.json must be streamed via the worker, never fetched on the main thread.
        expect(fetchedUrls.some((u) => u.includes('gloss-common.json'))).toBe(false)
        expect(worker.sent.filter((m) => m.type === 'loadGlosses')).toHaveLength(1)
        // 16 word batch acks + 1 glossMeta ack + 16 glossBatch acks
        expect(worker.sent.filter((m) => m.type === 'ack')).toHaveLength(expectedBatches + 1 + expectedBatches)
        // Three replacements per boundary gloss and the search query, never the full dictionary.
        expect(replaceSpy.mock.calls.length).toBe(3 * (sampledGlosses + 1))
        expect(results.map((w) => w.id)).toEqual((await refDict.searchEnglishAsync('remember')).map((w) => w.id))
      } finally {
        replaceSpy.mockRestore()
      }
    } finally {
      globalThis.fetch = prevFetch
      workerDict.resetDictionary()
      workerDict.setDictionaryDecoderForTests()
      refDict.resetDictionary()
    }
  }, 15_000)

  it('streams loadRest and gloss-rest.json via the worker without main-thread gloss fetches', async () => {
    const dict = await loadFreshDictionary('worker-load-rest')
    const prevFetch = globalThis.fetch
    const coreWords: RawWord[] = [
      makeWord('記憶', 'きおく', ['memory', 'recollection']),
      makeWord('記録', 'きろく', ['record']),
    ]
    const restWords: RawWord[] = [
      makeWord('回想', 'かいそう', ['recollection', 'reminiscence'], { common: false, jlpt: 'N1' }),
      makeWord('追憶', 'ついおく', ['retrospection'], { common: false, jlpt: '' }),
    ]
    const hashOf = (raw: RawWord[]) =>
      createHash('sha256')
        .update(JSON.stringify(raw.map((w) => w[2].map((s) => s[1]))))
        .digest('hex')
    const fetchedUrls: string[] = []

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      fetchedUrls.push(url)
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) {
        return Response.json({
          words: 'test',
          kanji: 'test',
          restCount: restWords.length,
          glossDigests: { common: hashOf(coreWords), rest: hashOf(restWords) },
        })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      dict.setDictionaryDecoderForTests({
        batchSize: 1,
        idleTimeoutMs: 0,
        createWorker: () =>
          new StreamingFakeWorker(
            {
              'words-common.json': coreWords,
              'words-rest.json': restWords,
            },
            {
              glossPayloads: {
                'gloss-common.json': {
                  source: hashOf(coreWords),
                  glosses: [[['memory', 'recollection']], [['record']]],
                },
                'gloss-rest.json': {
                  source: hashOf(restWords),
                  glosses: [[['recollection', 'reminiscence']], [['retrospection']]],
                },
              },
            },
          ) as unknown as Worker,
      })

      await dict.loadCore()
      const restLoaded = await dict.loadRest()
      expect(restLoaded).toBe(2)
      expect(dict.wordCount()).toBe(4)
      expect(fetchedUrls.some((u) => u.endsWith('words-common.json') || u.endsWith('words-rest.json'))).toBe(false)

      // Word IDs are strictly sequential across core and rest batches.
      expect(dict.lookup('記憶')[0]?.id).toBe(0)
      expect(dict.lookup('記録')[0]?.id).toBe(1)
      expect(dict.lookup('回想')[0]?.id).toBe(2)
      expect(dict.lookup('追憶')[0]?.id).toBe(3)

      // Both gloss-common.json and gloss-rest.json stream via worker and index cleanly.
      const results = await dict.searchEnglishAsync('recollection')
      expect(results.map((w) => w.kanji[0])).toEqual(['記憶', '回想'])
      expect(fetchedUrls.some((u) => u.includes('gloss-common.json') || u.includes('gloss-rest.json'))).toBe(false)
      expect(StreamingFakeWorker.instances[0]?.sent.filter((m) => m.type === 'loadGlosses')).toHaveLength(2)
    } finally {
      globalThis.fetch = prevFetch
      dict.resetDictionary()
      dict.setDictionaryDecoderForTests()
    }
  })

  it('cancels gloss stream cleanly on digest mismatch or boundary skew without transferring batches', async () => {
    const prevFetch = globalThis.fetch
    const wordsA: RawWord[] = [
      makeWord('記憶', 'きおく', ['memory', 'recollection']),
      makeWord('図書館', 'としょかん', ['library']),
    ]
    const digestA = createHash('sha256')
      .update(JSON.stringify(wordsA.map((w) => w[2].map((s) => s[1]))))
      .digest('hex')
    const wrongDigest = '0'.repeat(64)

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) {
        return Response.json({ words: 'test', kanji: 'test', restCount: 0, glossDigests: { common: digestA } })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      // Case 1: Worker rejects mismatched source digest -> falls back to runtime normalization.
      const dict1 = await loadFreshDictionary('worker-gloss-digest-mismatch')
      dict1.setDictionaryDecoderForTests({
        batchSize: 1,
        idleTimeoutMs: 0,
        createWorker: () =>
          new StreamingFakeWorker(
            { 'words-common.json': wordsA },
            {
              glossPayloads: {
                'gloss-common.json': { source: wrongDigest, glosses: [[['dog']], [['cat']]] },
              },
            },
          ) as unknown as Worker,
      })
      await dict1.loadCore()
      expect((await dict1.searchEnglishAsync('recollection')).map((w) => w.kanji[0])).toEqual(['記憶'])
      expect(await dict1.searchEnglishAsync('dog')).toEqual([])
      dict1.resetDictionary()
      dict1.setDictionaryDecoderForTests()

      // Case 2: Cross-deployment cache skew (digest matches meta, boundary samples mismatch words) ->
      // onMeta rejects and sends cancel before any glossBatch is transferred.
      const dict2 = await loadFreshDictionary('worker-gloss-boundary-skew')
      let glossBatchesSent = 0
      dict2.setDictionaryDecoderForTests({
        batchSize: 1,
        idleTimeoutMs: 0,
        createWorker: () =>
          new StreamingFakeWorker(
            { 'words-common.json': wordsA },
            {
              onLoadGlosses: (w, req) => {
                queueMicrotask(() => {
                  w.emitMessage({
                    type: 'glossMeta',
                    id: req.id,
                    total: 2,
                    samples: [
                      { index: 0, entry: [['dog', 'hound']] },
                      { index: 1, entry: [['cat']] },
                    ],
                  })
                })
                const origPost = w.postMessage.bind(w)
                w.postMessage = (msg) => {
                  if (msg.type === 'ack' && msg.id === req.id) {
                    glossBatchesSent++
                  }
                  origPost(msg)
                }
              },
            },
          ) as unknown as Worker,
      })
      await dict2.loadCore()
      expect((await dict2.searchEnglishAsync('recollection')).map((w) => w.kanji[0])).toEqual(['記憶'])
      expect((await dict2.searchEnglishAsync('library')).map((w) => w.kanji[0])).toEqual(['図書館'])
      expect(await dict2.searchEnglishAsync('dog')).toEqual([])
      expect(glossBatchesSent).toBe(0)
      const worker2 = StreamingFakeWorker.instances[StreamingFakeWorker.instances.length - 1]!
      expect(worker2.sent.some((m) => m.type === 'cancel')).toBe(true)
      dict2.resetDictionary()
      dict2.setDictionaryDecoderForTests()
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it('falls back to main-thread getJSON for glosses when Worker is unavailable', async () => {
    const dict = await loadFreshDictionary('worker-gloss-fallback')
    const prevFetch = globalThis.fetch
    const sample: RawWord[] = [makeWord('フォールバック', 'ふぉーるばっく', ['(note) fallback'])]
    const digest = createHash('sha256')
      .update(JSON.stringify(sample.map((w) => w[2].map((s) => s[1]))))
      .digest('hex')
    const fetchedUrls: string[] = []

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      fetchedUrls.push(url)
      if (url.endsWith('words-common.json')) return Response.json(sample)
      if (url.endsWith(`gloss-common.json?v=${digest}`)) {
        return Response.json({ source: digest, glosses: [[['fallback']]] })
      }
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) {
        return Response.json({ words: 'test', kanji: 'test', restCount: 0, glossDigests: { common: digest } })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      dict.setDictionaryDecoderForTests({
        createWorker: () => {
          throw new Error('Workers unavailable')
        },
      })
      await dict.loadCore()
      const results = await dict.searchEnglishAsync('fallback')
      expect(results.map((w) => w.kanji[0])).toEqual(['フォールバック'])
      expect(fetchedUrls.some((u) => u.endsWith(`gloss-common.json?v=${digest}`))).toBe(true)
    } finally {
      globalThis.fetch = prevFetch
      dict.resetDictionary()
      dict.setDictionaryDecoderForTests()
    }
  })

  it('cancels mid-gloss-stream cleanly on resetDictionary() and ignores stale gloss batches', async () => {
    const dict = await loadFreshDictionary('worker-reset-mid-gloss-stream')
    const prevFetch = globalThis.fetch
    const oldWords: RawWord[] = [makeWord('古い', 'ふるい', ['ancient']), makeWord('旧い', 'ふるい', ['aged'])]
    const freshWords: RawWord[] = [makeWord('新しい', 'あたらしい', ['fresh'])]
    const hashOf = (raw: RawWord[]) =>
      createHash('sha256')
        .update(JSON.stringify(raw.map((w) => w[2].map((s) => s[1]))))
        .digest('hex')

    let phase = 1
    let firstWorker: StreamingFakeWorker | undefined

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) {
        const words = phase === 1 ? oldWords : freshWords
        return Response.json({ words: 'test', kanji: 'test', restCount: 0, glossDigests: { common: hashOf(words) } })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      dict.setDictionaryDecoderForTests({
        batchSize: 1,
        idleTimeoutMs: 0,
        createWorker: () => {
          if (phase === 1) {
            firstWorker = new StreamingFakeWorker(
              { 'words-common.json': oldWords },
              {
                onLoadGlosses: (w, req) => {
                  queueMicrotask(() => {
                    w.emitMessage({
                      type: 'glossMeta',
                      id: req.id,
                      total: 2,
                      samples: [
                        { index: 0, entry: [['ancient']] },
                        { index: 1, entry: [['aged']] },
                      ],
                    })
                  })
                },
              },
            )
            return firstWorker as unknown as Worker
          }
          return new StreamingFakeWorker(
            { 'words-common.json': freshWords },
            {
              glossPayloads: {
                'gloss-common.json': { source: hashOf(freshWords), glosses: [[['fresh']]] },
              },
            },
          ) as unknown as Worker
        },
      })

      await dict.loadCore()
      const pendingSearch = dict.searchEnglishAsync('ancient')
      // Wait for glossMeta to be accepted and acked while worker pauses before sending glossBatch.
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(firstWorker?.sent.some((m) => m.type === 'loadGlosses')).toBe(true)

      // Reset dictionary mid-gloss-stream.
      dict.resetDictionary()
      expect(firstWorker?.sent.some((m) => m.type === 'cancel')).toBe(true)
      expect(firstWorker?.terminated).toBe(true)

      // Stale glossBatch emitted after reset has no effect; pending search settles cleanly.
      firstWorker?.emitMessage({ type: 'glossBatch', id: 2, offset: 0, glosses: [[['ancient']]] })
      await pendingSearch

      // Subsequent loadCore + searchEnglishAsync uses a fresh worker cleanly.
      phase = 2
      await dict.loadCore()
      const freshResults = await dict.searchEnglishAsync('fresh')
      expect(freshResults.map((w) => w.kanji[0])).toEqual(['新しい'])
      expect(await dict.searchEnglishAsync('ancient')).toEqual([])
    } finally {
      globalThis.fetch = prevFetch
      dict.resetDictionary()
      dict.setDictionaryDecoderForTests()
    }
  })

  it('cancels mid-stream cleanly on resetDictionary() and ignores stale generation batches', async () => {
    const dict = await loadFreshDictionary('worker-reset-mid-stream')
    const prevFetch = globalThis.fetch
    const batch1: RawWord[] = [makeWord('古い一', 'ふるいいち', ['old one'])]
    const batch2: RawWord[] = [makeWord('古い二', 'ふるいに', ['old two'])]
    const freshBatch: RawWord[] = [makeWord('新しい', 'あたらしい', ['fresh'])]

    let firstWorker: StreamingFakeWorker | undefined
    let loadCount = 0

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) return Response.json({ words: 'test', kanji: 'test', restCount: 0 })
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      dict.setDictionaryDecoderForTests({
        batchSize: 1,
        idleTimeoutMs: 0,
        createWorker: () => {
          loadCount++
          if (loadCount === 1) {
            firstWorker = new StreamingFakeWorker({}, {
              onLoad: (w, req) => {
                queueMicrotask(() => {
                  w.emitMessage({ type: 'batch', id: req.id, words: batch1 })
                })
              },
            })
            return firstWorker as unknown as Worker
          }
          return new StreamingFakeWorker({ 'words-common.json': freshBatch }) as unknown as Worker
        },
      })

      const firstLoad = dict.loadCore()
      // Wait for batch 1 to be indexed and acked.
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(dict.wordCount()).toBe(1)
      expect(firstWorker?.sent.some((m) => m.type === 'ack')).toBe(true)

      // Reset dictionary mid-stream before batch 2 arrives.
      dict.resetDictionary()
      expect(firstWorker?.sent.some((m) => m.type === 'cancel')).toBe(true)
      expect(firstWorker?.terminated).toBe(true)

      // Stale batch emitted after reset has no effect; stale promise resolves cleanly.
      firstWorker?.emitMessage({ type: 'batch', id: 1, words: batch2 })
      await firstLoad
      expect(dict.wordCount()).toBe(0)
      expect(dict.lookup('古い一')).toEqual([])
      expect(dict.lookup('古い二')).toEqual([])

      // Subsequent loadCore starts fresh at Word.id = 0.
      await dict.loadCore()
      expect(dict.wordCount()).toBe(1)
      expect(dict.lookup('新しい')[0]?.id).toBe(0)
    } finally {
      globalThis.fetch = prevFetch
      dict.resetDictionary()
      dict.setDictionaryDecoderForTests()
    }
  })

  it('falls back to main-thread getJSON when worker constructor throws, errors before ready, or times out', async () => {
    const sample: RawWord[] = [makeWord('フォールバック', 'ふぉーるばっく', ['fallback'])]
    const prevFetch = globalThis.fetch
    let mainThreadWordsFetches = 0

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('words-common.json')) {
        mainThreadWordsFetches++
        return Response.json(sample)
      }
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) return Response.json({ words: 'test', kanji: 'test', restCount: 0 })
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      // Case 1: Worker constructor throws
      const dict1 = await loadFreshDictionary('worker-fallback-throw')
      dict1.setDictionaryDecoderForTests({
        createWorker: () => {
          throw new Error('Workers blocked by CSP')
        },
      })
      await dict1.loadCore()
      expect(dict1.lookup('フォールバック')).toHaveLength(1)
      expect(mainThreadWordsFetches).toBe(1)
      dict1.resetDictionary()
      dict1.setDictionaryDecoderForTests()

      // Case 2: Worker emits error before ready
      const dict2 = await loadFreshDictionary('worker-fallback-startup-error')
      dict2.setDictionaryDecoderForTests({
        createWorker: () => {
          const w = new StreamingFakeWorker({}, { autoReady: false })
          queueMicrotask(() => w.emitError('Script failed to load'))
          return w as unknown as Worker
        },
      })
      await dict2.loadCore()
      expect(dict2.lookup('フォールバック')).toHaveLength(1)
      expect(mainThreadWordsFetches).toBe(2)
      dict2.resetDictionary()
      dict2.setDictionaryDecoderForTests()

      // Case 3: Worker never sends ready (startup timeout)
      const dict3 = await loadFreshDictionary('worker-fallback-timeout')
      dict3.setDictionaryDecoderForTests({
        startupTimeoutMs: 25,
        createWorker: () => new StreamingFakeWorker({}, { autoReady: false }) as unknown as Worker,
      })
      await dict3.loadCore()
      expect(dict3.lookup('フォールバック')).toHaveLength(1)
      expect(mainThreadWordsFetches).toBe(3)
      dict3.resetDictionary()
      dict3.setDictionaryDecoderForTests()
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it('resets cached loadCore promise and recovers with a fresh worker after post-ready crash or HTTP error', async () => {
    const dict = await loadFreshDictionary('worker-crash-recovery')
    const prevFetch = globalThis.fetch
    const sample: RawWord[] = [makeWord('回復', 'かいふく', ['recovery'])]
    let attempt = 0

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) return Response.json({ words: 'test', kanji: 'test', restCount: 0 })
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      dict.setDictionaryDecoderForTests({
        idleTimeoutMs: 0,
        createWorker: () => {
          attempt++
          if (attempt === 1) {
            return new StreamingFakeWorker({}, {
              onLoad: (w) => {
                queueMicrotask(() => w.emitError('Out of memory'))
              },
            }) as unknown as Worker
          }
          return new StreamingFakeWorker({ 'words-common.json': sample }) as unknown as Worker
        },
      })

      await expect(dict.loadCore()).rejects.toThrow('Out of memory')
      expect(StreamingFakeWorker.instances[0]?.terminated).toBe(true)

      // Retry spawns a fresh worker and succeeds.
      await dict.loadCore()
      expect(StreamingFakeWorker.instances).toHaveLength(2)
      expect(dict.lookup('回復')).toHaveLength(1)
    } finally {
      globalThis.fetch = prevFetch
      dict.resetDictionary()
      dict.setDictionaryDecoderForTests()
    }
  })

  it('regression: uses the default browser Web Worker in loadCore when Worker is available and not Happy DOM', async () => {
    const dict = await loadFreshDictionary('worker-regression-browser-default')
    const prevFetch = globalThis.fetch
    const prevWorker = globalThis.Worker
    const win = window as unknown as Record<string, unknown>
    const hadHappyDom = 'happyDOM' in win
    const prevHappyDom = win.happyDOM

    const sample: RawWord[] = [makeWord('回帰', 'かいき', ['regression'])]
    const fetchedUrls: string[] = []
    const constructedUrls: string[] = []

    class BrowserMockWorker extends StreamingFakeWorker {
      constructor(url: string | URL) {
        super({ 'words-common.json': sample })
        constructedUrls.push(String(url))
      }
    }

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      fetchedUrls.push(url)
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) return Response.json({ words: 'test', kanji: 'test', restCount: 0 })
      if (url.endsWith('words-common.json')) return Response.json(sample)
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      delete win.happyDOM
      globalThis.Worker = BrowserMockWorker as unknown as typeof Worker
      // Restore default decoder (no custom factory) so canUseDefaultBrowserWorker() is exercised.
      dict.setDictionaryDecoderForTests()

      await dict.loadCore()

      // Must instantiate the dedicated dictionary-decode.worker.ts and never fetch words-common.json on main thread.
      expect(constructedUrls.length).toBe(1)
      expect(constructedUrls[0]).toContain('dictionary-decode.worker')
      expect(fetchedUrls.some((u) => u.endsWith('words-common.json'))).toBe(false)
      // Kanji and meta remain on the lightweight main-thread getJSON path.
      expect(fetchedUrls.some((u) => u.endsWith('kanji.json'))).toBe(true)
      expect(fetchedUrls.some((u) => u.endsWith('meta.json'))).toBe(true)
      expect(dict.lookup('回帰')).toHaveLength(1)
    } finally {
      if (hadHappyDom) {
        win.happyDOM = prevHappyDom
      }
      globalThis.Worker = prevWorker
      globalThis.fetch = prevFetch
      dict.resetDictionary()
      dict.setDictionaryDecoderForTests()
    }
  })

  it('real dictionary-decode.worker.ts fetches, parses, and streams words-common.json and gloss-common.json in batches and surfaces HTTP/JSON/digest errors', async () => {
    const sampleHash = 'd5c9ddf26297121a'
    setReaderDataHash(sampleHash)
    const wordsCommonBytes = readFileSync(join(readerDataDir, 'words-common.json'))
    const glossCommonBytes = readFileSync(join(readerDataDir, 'gloss-common.json'))
    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      if (pathname === `/reader/data/${sampleHash}/words-common.json`) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(wordsCommonBytes)
        return
      }
      if (pathname === `/reader/data/${sampleHash}/gloss-common.json`) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(glossCommonBytes)
        return
      }
      if (pathname === `/reader/data/${sampleHash}/bad-json.json`) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{invalid-json')
        return
      }
      if (pathname === `/reader/data/${sampleHash}/not-array.json`) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ not: 'an array' }))
        return
      }
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end('server error')
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const { port } = server.address() as AddressInfo

    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    const prevHref = location.href
    win.happyDOM?.setURL(`http://127.0.0.1:${port}/analyzer`)

    const decoder = createDictionaryWorkerDecoder({
      batchSize: 2000,
      idleTimeoutMs: 0,
      createWorker: () =>
        new Worker(new URL('../lib/dictionary-decode.worker.ts', import.meta.url), { type: 'module' }),
    })

    try {
      const batchSizes: number[] = []
      let totalReceived = 0
      const result = await decoder.streamWords('words-common.json', {
        onBatch: async (batch) => {
          batchSizes.push(batch.length)
          totalReceived += batch.length
          return true
        },
      })

      expect(result).toEqual({ usedWorker: true, count: commonRaw.length, cancelled: false })
      expect(totalReceived).toBe(commonRaw.length)
      expect(batchSizes.length).toBe(Math.ceil(commonRaw.length / 2000))
      expect(Math.max(...batchSizes)).toBeLessThanOrEqual(2000)

      // Stream gloss-common.json via the real worker and verify meta samples and batch contents.
      const glossBatchSizes: number[] = []
      const reconstructed: PreNormalizedWordGlosses[] = new Array(glossCommonParsed.glosses.length)
      let metaSampleCount = 0
      const glossResult = await decoder.streamGlosses(
        `gloss-common.json?v=${encodeURIComponent(glossCommonParsed.source)}`,
        {
          expectedSource: glossCommonParsed.source,
          expectedCount: glossCommonParsed.glosses.length,
          onMeta: ({ total, samples }) => {
            expect(total).toBe(glossCommonParsed.glosses.length)
            metaSampleCount = samples.length
            return true
          },
          onBatch: (batch, offset) => {
            glossBatchSizes.push(batch.length)
            for (let i = 0; i < batch.length; i++) {
              reconstructed[offset + i] = batch[i]!
            }
            return true
          },
        },
      )

      expect(glossResult).toEqual({
        usedWorker: true,
        count: glossCommonParsed.glosses.length,
        cancelled: false,
      })
      expect(metaSampleCount).toBe(5)
      expect(glossBatchSizes.length).toBe(Math.ceil(glossCommonParsed.glosses.length / 2000))
      expect(reconstructed[0]).toEqual(glossCommonParsed.glosses[0])
      expect(reconstructed[reconstructed.length - 1]).toEqual(
        glossCommonParsed.glosses[glossCommonParsed.glosses.length - 1],
      )

      // Returning false from onMeta cancels before any glossBatch is sent.
      let cancelledBatches = 0
      const cancelResult = await decoder.streamGlosses('gloss-common.json', {
        expectedSource: glossCommonParsed.source,
        expectedCount: glossCommonParsed.glosses.length,
        onMeta: () => false,
        onBatch: () => {
          cancelledBatches++
          return true
        },
      })
      expect(cancelResult).toEqual({ usedWorker: true, count: 0, cancelled: true })
      expect(cancelledBatches).toBe(0)

      // Await worker I/O before invoking the matcher so the test server can reply.
      const failure = async (file: string) => {
        const error: unknown = await decoder.streamWords(file, { onBatch: async () => true })
          .then(() => undefined, (reason: unknown) => reason)
        expect(error).toBeInstanceOf(Error)
        return (error as Error).message
      }
      expect(await failure('missing.json')).toContain('Could not load missing.json (500)')
      expect(await failure('bad-json.json')).toBeTruthy()
      expect(await failure('not-array.json')).toContain('Invalid dictionary payload')

      const glossFailure = async (file: string, expectedSource: string, expectedCount: number) => {
        const error: unknown = await decoder
          .streamGlosses(file, { expectedSource, expectedCount, onBatch: () => true })
          .then(() => undefined, (reason: unknown) => reason)
        expect(error).toBeInstanceOf(Error)
        return (error as Error).message
      }
      expect(await glossFailure('gloss-common.json', 'wrong-digest', glossCommonParsed.glosses.length)).toContain(
        'source digest mismatch',
      )
      expect(await glossFailure('gloss-common.json', glossCommonParsed.source, 1)).toContain('gloss count mismatch')
      expect(await glossFailure('missing.json', glossCommonParsed.source, 1)).toContain(
        'Could not load missing.json (500)',
      )
      expect(await glossFailure('bad-json.json', glossCommonParsed.source, 1)).toBeTruthy()
    } finally {
      decoder.terminate()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      win.happyDOM?.setURL(prevHref)
    }
  }, 15_000)

  it('resolves hashed /reader/data/<hash>/* URLs when hydrated and falls back to /reader/data/manifest.json when unhydrated', async () => {
    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    const prevHref = location.href
    const prevFetch = globalThis.fetch
    const seenUrls: string[] = []
    const fetchedManifestUrls: string[] = []
    win.happyDOM?.setURL('http://localhost/analyzer')

    const makeCaptureWorker = () => {
      const worker = {
        onmessage: null as ((e: MessageEvent<DictionaryDecodeWorkerResponse>) => void) | null,
        onerror: null,
        onmessageerror: null,
        postMessage(msg: DictionaryDecodeWorkerRequest) {
          if (msg.type === 'load' || msg.type === 'loadGlosses') {
            seenUrls.push(msg.url)
            queueMicrotask(() => {
              worker.onmessage?.({ data: { type: 'done', id: msg.id, total: 0 } } as MessageEvent<DictionaryDecodeWorkerResponse>)
            })
          }
        },
        terminate() {},
      }
      return worker as unknown as Worker
    }

    const createReadyWorker = () => {
      const worker = makeCaptureWorker()
      queueMicrotask(() => {
        worker.onmessage?.({ data: { type: 'ready' } } as MessageEvent<DictionaryDecodeWorkerResponse>)
      })
      return worker
    }

    const decoder = createDictionaryWorkerDecoder({ createWorker: createReadyWorker, idleTimeoutMs: 0 })

    try {
      // Hydrated path: zero manifest fetch, hashed URLs for both words and glosses.
      setReaderDataHash('1122334455667788')
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        fetchedManifestUrls.push(url)
        return new Response('unexpected', { status: 500 })
      }) as typeof fetch

      await decoder.streamWords('words-common.json', { onBatch: async () => true })
      await decoder.streamGlosses('gloss-common.json?v=abc', {
        expectedSource: 'abc',
        expectedCount: 0,
        onBatch: () => true,
      })

      expect(fetchedManifestUrls).toHaveLength(0)
      expect(seenUrls).toEqual([
        'http://localhost/reader/data/1122334455667788/words-common.json',
        'http://localhost/reader/data/1122334455667788/gloss-common.json?v=abc',
      ])

      // Unhydrated path: fetches /reader/data/manifest.json once and reuses resolved hash.
      seenUrls.length = 0
      resetReaderDataHashForTests()
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        fetchedManifestUrls.push(url)
        return Response.json({ schemaVersion: 1, hash: '99aabbccddeeff00', basePath: '/reader/data/99aabbccddeeff00/' })
      }) as typeof fetch

      await decoder.streamWords('words-rest.json', { onBatch: async () => true })
      await decoder.streamGlosses('gloss-rest.json', {
        expectedSource: 'def',
        expectedCount: 0,
        onBatch: () => true,
      })

      expect(fetchedManifestUrls).toEqual(['http://localhost/reader/data/manifest.json'])
      expect(seenUrls).toEqual([
        'http://localhost/reader/data/99aabbccddeeff00/words-rest.json',
        'http://localhost/reader/data/99aabbccddeeff00/gloss-rest.json',
      ])
    } finally {
      decoder.terminate()
      globalThis.fetch = prevFetch
      resetReaderDataHashForTests()
      win.happyDOM?.setURL(prevHref)
    }
  })

  it('cancels stream, removes abort listener, and rejects once when onBatch or onMeta throws', async () => {
    setReaderDataHash('1122334455667788')
    const sampleWords: RawWord[] = [makeWord('記憶', 'きおく', ['memory'])]
    const digest = createHash('sha256')
      .update(JSON.stringify(sampleWords.map((w) => w[2].map((s) => s[1]))))
      .digest('hex')

    let fakeWorker: StreamingFakeWorker | undefined
    const decoder = createDictionaryWorkerDecoder({
      batchSize: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        fakeWorker = new StreamingFakeWorker(
          { 'words-common.json': sampleWords },
          {
            glossPayloads: {
              'gloss-common.json': { source: digest, glosses: [[['memory']]] },
            },
          },
        )
        return fakeWorker as unknown as Worker
      },
    })

    try {
      const wordsController = new AbortController()
      const removeWordsAbortSpy = spyOn(wordsController.signal, 'removeEventListener')
      let wordsRejections = 0

      await decoder
        .streamWords('words-common.json', {
          signal: wordsController.signal,
          onBatch: async () => {
            throw new Error('onBatch exploded')
          },
        })
        .catch((err: unknown) => {
          wordsRejections++
          expect(err).toBeInstanceOf(Error)
          expect((err as Error).message).toBe('onBatch exploded')
        })

      expect(wordsRejections).toBe(1)
      expect(removeWordsAbortSpy).toHaveBeenCalledTimes(1)
      expect(fakeWorker?.sent.filter((m) => m.type === 'cancel')).toHaveLength(1)
      expect(fakeWorker?.sent.filter((m) => m.type === 'ack')).toHaveLength(0)

      const glossController = new AbortController()
      const removeGlossAbortSpy = spyOn(glossController.signal, 'removeEventListener')
      let glossRejections = 0

      await decoder
        .streamGlosses('gloss-common.json', {
          expectedSource: digest,
          expectedCount: 1,
          signal: glossController.signal,
          onMeta: async () => {
            throw new Error('onMeta exploded')
          },
          onBatch: () => true,
        })
        .catch((err: unknown) => {
          glossRejections++
          expect(err).toBeInstanceOf(Error)
          expect((err as Error).message).toBe('onMeta exploded')
        })

      expect(glossRejections).toBe(1)
      expect(removeGlossAbortSpy).toHaveBeenCalledTimes(1)
      expect(fakeWorker?.sent.filter((m) => m.type === 'cancel')).toHaveLength(2)
      expect(fakeWorker?.sent.filter((m) => m.type === 'ack')).toHaveLength(0)
    } finally {
      decoder.terminate()
    }
  })
})
