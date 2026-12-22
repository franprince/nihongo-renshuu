import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import type {
  DictionaryDecodeWorkerRequest,
  DictionaryDecodeWorkerResponse,
  RawWord,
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

class StreamingFakeWorker {
  static instances: StreamingFakeWorker[] = []
  onmessage: ((event: MessageEvent<DictionaryDecodeWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: ((event: MessageEvent) => void) | null = null
  terminated = false
  sent: DictionaryDecodeWorkerRequest[] = []
  private streams = new Map<number, { words: RawWord[]; offset: number; batchSize: number }>()

  constructor(
    private readonly payloads: Record<string, RawWord[]> = {},
    private readonly options: {
      autoReady?: boolean
      autoStream?: boolean
      onLoad?: (worker: StreamingFakeWorker, req: Extract<DictionaryDecodeWorkerRequest, { type: 'load' }>) => void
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
      this.streams.set(message.id, { words, offset: 0, batchSize })
      queueMicrotask(() => this.sendNextBatch(message.id))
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
    if (stream.offset >= stream.words.length) {
      this.streams.delete(id)
      this.emitMessage({ type: 'done', id, total: stream.words.length })
      return
    }
    const batch = stream.words.slice(stream.offset, stream.offset + stream.batchSize)
    stream.offset += batch.length
    this.emitMessage({ type: 'batch', id, words: batch })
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
  const commonRaw = JSON.parse(readFileSync('public/reader/data/words-common.json', 'utf8')) as RawWord[]
  const glossCommonJson = readFileSync('public/reader/data/gloss-common.json', 'utf8')

  afterEach(() => {
    StreamingFakeWorker.instances = []
  })

  it('streams words-common.json in batches with exact Word.id, byForm, IME, kanji, and gloss-common.json SHA-256 parity', async () => {
    const workerDict = await loadFreshDictionary('worker-parity')
    const refDict = await loadFreshDictionary('worker-parity-ref')
    const prevFetch = globalThis.fetch
    const fetchedUrls: string[] = []

    const { glossDigests } = JSON.parse(readFileSync('public/reader/data/meta.json', 'utf8'))
    expect(JSON.parse(glossCommonJson).source).toBe(glossDigests.common)
    const glossUrl = 'gloss-common.json?v=' + glossDigests.common
    refDict.addWords(commonRaw)

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      fetchedUrls.push(url)
      if (url.endsWith('kanji.json')) return Response.json([])
      if (url.endsWith('meta.json')) return Response.json({ words: 'test', kanji: 'test', restCount: 0, glossDigests })
      if (url.endsWith(glossUrl)) {
        return new Response(glossCommonJson, { headers: { 'content-type': 'application/json' } })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      workerDict.setDictionaryDecoderForTests({
        batchSize: 1500,
        idleTimeoutMs: 0,
        createWorker: () =>
          new StreamingFakeWorker({ 'words-common.json': commonRaw }) as unknown as Worker,
      })

      const meta = await workerDict.loadCore()
      expect(meta).toEqual({ words: 'test', kanji: 'test', restCount: 0, glossDigests })
      expect(workerDict.wordCount()).toBe(commonRaw.length)

      // words-common.json must NOT be fetched on the main thread.
      expect(fetchedUrls.some((u) => u.endsWith('words-common.json'))).toBe(false)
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
        expect(workerDict.wordsWithKanji(ch).map((w) => w.id)).toEqual(
          refDict.wordsWithKanji(ch).map((w) => w.id),
        )
      }

      // The decoder validates five boundary words before accepting pre-normalized glosses.
      const count = commonRaw.length
      const sampledGlosses = [0, Math.floor(count / 4), Math.floor(count / 2), Math.floor(count * 3 / 4), count - 1]
        .flatMap((index) => commonRaw[index]![2]).flatMap((sense) => sense[1]).length
      const replaceSpy = spyOn(String.prototype, 'replace')
      try {
        replaceSpy.mockClear()
        const results = await workerDict.searchEnglishAsync('remember')
        expect(fetchedUrls.filter((u) => u.endsWith(glossUrl))).toHaveLength(1)
        // Three replacements per boundary gloss and the search query, never the full dictionary.
        expect(replaceSpy.mock.calls.length).toBe(3 * (sampledGlosses + 1))
        expect(results.map((w) => w.id)).toEqual((await refDict.searchEnglishAsync('remember')).map((w) => w.id))
      } finally {
        replaceSpy.mockRestore()
      }

      // Verify getImeCommonWords() works and returns non-empty tuples derived from coreWordCount.
      const imeTuples = await workerDict.getImeCommonWords()
      expect(imeTuples.length).toBeGreaterThan(1000)
    } finally {
      globalThis.fetch = prevFetch
      workerDict.resetDictionary()
      workerDict.setDictionaryDecoderForTests()
      refDict.resetDictionary()
    }
  }, 15_000)

  it('streams loadRest via the worker, isolates getImeCommonWords, and verifies gloss-rest.json SHA-256', async () => {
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
      if (url.endsWith('meta.json')) return Response.json({ words: 'test', kanji: 'test', restCount: restWords.length, glossDigests: { common: hashOf(coreWords), rest: hashOf(restWords) } })
      if (url.endsWith('gloss-common.json?v=' + hashOf(coreWords))) {
        return Response.json({
          source: hashOf(coreWords),
          glosses: [[['memory', 'recollection']], [['record']]],
        })
      }
      if (url.endsWith('gloss-rest.json?v=' + hashOf(restWords))) {
        return Response.json({
          source: hashOf(restWords),
          glosses: [[['recollection', 'reminiscence']], [['retrospection']]],
        })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      dict.setDictionaryDecoderForTests({
        batchSize: 1,
        idleTimeoutMs: 0,
        createWorker: () =>
          new StreamingFakeWorker({
            'words-common.json': coreWords,
            'words-rest.json': restWords,
          }) as unknown as Worker,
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

      // getImeCommonWords excludes rest words.
      const imeTuples = await dict.getImeCommonWords()
      expect(imeTuples.some((t) => t[0] === '記憶')).toBe(true)
      expect(imeTuples.some((t) => t[0] === '回想')).toBe(false)

      // Both gloss-common.json and gloss-rest.json verify and index cleanly.
      const results = await dict.searchEnglishAsync('recollection')
      expect(results.map((w) => w.kanji[0])).toEqual(['記憶', '回想'])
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

  it('real dictionary-decode.worker.ts fetches, parses, and streams words-common.json in batches and surfaces HTTP/JSON errors', async () => {
    const wordsCommonBytes = readFileSync('public/reader/data/words-common.json')
    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      if (pathname === '/reader/data/words-common.json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(wordsCommonBytes)
        return
      }
      if (pathname === '/reader/data/bad-json.json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{invalid-json')
        return
      }
      if (pathname === '/reader/data/not-array.json') {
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
    } finally {
      decoder.terminate()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      win.happyDOM?.setURL(prevHref)
    }
  }, 15_000)
})
