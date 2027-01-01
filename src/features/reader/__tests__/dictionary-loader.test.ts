import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { TransformStream as WebTransformStream } from 'node:stream/web'
import { createGunzip, gunzipSync } from 'node:zlib'
import * as fflate from 'fflate'
import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji'
import {
  buildBrowserTokenizer,
  buildBrowserTokenizerWithHash,
  evictCachedLexiconIndex,
  flushPendingDictionaryCacheWrites,
  LEXICON_INDEX_CACHE_FILENAME,
  readCachedLexiconIndex,
  writeCachedLexiconIndex,
} from '../lib/dictionary-loader'
import { convert } from '../lib/convert'
import { isValidLexiconIndexBuffer, kuromojiLexiconFromIndex, kuromojiLexiconWithIndexAsync } from '../lib/lexicon'
import { resetTokenizerForTests, warmUp } from '../lib/tokenizer'
import { vi } from './vi'

interface FakeIdbOptions {
  failPutWith?: Error
  failGetAllKeysWith?: Error
  abortTransactions?: boolean
  abortOnGetKey?: unknown
  hangGetKeys?: ReadonlySet<unknown>
  throwOnTransaction?: Error
  blockOpen?: boolean
  throwOnOpen?: Error
}

function createFakeIndexedDB(options: FakeIdbOptions = {}) {
  const stores = new Map<string, Map<unknown, unknown>>()
  const transactions: Array<{ storeNames: string[]; mode: IDBTransactionMode; getKeys: unknown[] }> = []
  const putKeys: unknown[] = []
  const deletedKeys: unknown[] = []

  const makeFactory = (override: FakeIdbOptions = {}): IDBFactory => {
    const cfg = { ...options, ...override }
    return {
      open: () => {
        if (cfg.throwOnOpen) {
          throw cfg.throwOnOpen
        }
        const req: Record<string, unknown> = {}
        const db = {
          objectStoreNames: {
            contains: (name: string) => stores.has(name),
          },
          createObjectStore: (name: string) => {
            if (!stores.has(name)) stores.set(name, new Map())
            return {}
          },
          close: () => undefined,
          transaction: (storeNames: string | string[], mode: IDBTransactionMode = 'readonly') => {
            if (cfg.throwOnTransaction) {
              throw cfg.throwOnTransaction
            }
            const txRecord = {
              storeNames: Array.isArray(storeNames) ? [...storeNames] : [storeNames],
              mode,
              getKeys: [] as unknown[],
            }
            transactions.push(txRecord)
            const tx: Record<string, unknown> = {}
            let errored = false
            let completed = false
            let pendingOps = 0
            const scheduleComplete = () => {
              if (errored || completed || pendingOps > 0) return
              queueMicrotask(() => {
                if (errored || completed || pendingOps > 0) return
                completed = true
                if (cfg.abortTransactions) {
                  ;(tx.onabort as (() => void) | undefined)?.()
                  return
                }
                ;(tx.oncomplete as (() => void) | undefined)?.()
              })
            }
            const failTx = (err: Error) => {
              if (errored) return
              errored = true
              tx.error = err
              queueMicrotask(() => {
                ;(tx.onerror as (() => void) | undefined)?.()
              })
            }
            tx.objectStore = (storeName: string) => {
              const map = stores.get(storeName)
              if (!map) throw new Error(`Unknown store: ${storeName}`)
              return {
                get: (key: unknown) => {
                  const r: Record<string, unknown> = {}
                  if (storeName === 'buffers') txRecord.getKeys.push(key)
                  pendingOps++
                  if (cfg.hangGetKeys?.has(key)) {
                    return r
                  }
                  queueMicrotask(() => {
                    if (completed) {
                      pendingOps--
                      return
                    }
                    if (cfg.abortTransactions || (cfg.abortOnGetKey !== undefined && key === cfg.abortOnGetKey)) {
                      pendingOps--
                      if (!completed) {
                        completed = true
                        ;(tx.onabort as (() => void) | undefined)?.()
                      }
                      return
                    }
                    r.result = map.get(key)
                    ;(r.onsuccess as (() => void) | undefined)?.()
                    pendingOps--
                    scheduleComplete()
                  })
                  return r
                },
                put: (value: unknown, key: unknown) => {
                  const r: Record<string, unknown> = {}
                  pendingOps++
                  queueMicrotask(() => {
                    if (cfg.failPutWith) {
                      pendingOps--
                      r.error = cfg.failPutWith
                      ;(r.onerror as (() => void) | undefined)?.()
                      failTx(cfg.failPutWith)
                      return
                    }
                    map.set(key, value)
                    putKeys.push(key)
                    r.result = key
                    ;(r.onsuccess as (() => void) | undefined)?.()
                    pendingOps--
                    scheduleComplete()
                  })
                  return r
                },
                delete: (key: unknown) => {
                  const r: Record<string, unknown> = {}
                  pendingOps++
                  queueMicrotask(() => {
                    map.delete(key)
                    deletedKeys.push(key)
                    ;(r.onsuccess as (() => void) | undefined)?.()
                    pendingOps--
                    scheduleComplete()
                  })
                  return r
                },
                getAllKeys: () => {
                  const r: Record<string, unknown> = {}
                  pendingOps++
                  queueMicrotask(() => {
                    if (cfg.failGetAllKeysWith) {
                      pendingOps--
                      r.error = cfg.failGetAllKeysWith
                      ;(r.onerror as (() => void) | undefined)?.()
                      failTx(cfg.failGetAllKeysWith)
                      return
                    }
                    r.result = [...map.keys()]
                    ;(r.onsuccess as (() => void) | undefined)?.()
                    pendingOps--
                    scheduleComplete()
                  })
                  return r
                },
              }
            }
            return tx
          },
        }
        queueMicrotask(() => {
          if (cfg.blockOpen) {
            ;(req.onblocked as (() => void) | undefined)?.()
            return
          }
          req.result = db
          if (stores.size === 0) {
            ;(req.onupgradeneeded as (() => void) | undefined)?.()
          }
          ;(req.onsuccess as (() => void) | undefined)?.()
        })
        return req as unknown as IDBOpenDBRequest
      },
    } as unknown as IDBFactory
  }

  return {
    stores,
    transactions,
    putKeys,
    deletedKeys,
    getTransactionCounts: () => ({
      total: transactions.length,
      readonly: transactions.filter((t) => t.mode === 'readonly').length,
      readwrite: transactions.filter((t) => t.mode === 'readwrite').length,
    }),
    resetTransactions: () => {
      transactions.length = 0
      putKeys.length = 0
      deletedKeys.length = 0
    },
    factory: makeFactory(),
    makeFactory,
  }
}

function createTrackedDecompressionStream() {
  let calls = 0
  const NativeCtor = typeof DecompressionStream === 'function' ? DecompressionStream : undefined

  class TrackedDecompressionStream {
    readonly readable: ReadableStream<Uint8Array>
    readonly writable: WritableStream<BufferSource>

    constructor(format: CompressionFormat) {
      calls++
      if (NativeCtor) {
        const inner = new NativeCtor(format)
        this.readable = inner.readable
        this.writable = inner.writable
        return
      }
      if (format !== 'gzip') {
        throw new Error(`Unsupported compression format: ${format}`)
      }
      const gunzip = createGunzip()
      const transform = new WebTransformStream<BufferSource, Uint8Array>({
        start(controller) {
          gunzip.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)))
          gunzip.on('error', (err) => controller.error(err))
        },
        transform(chunk) {
          return new Promise<void>((resolve, reject) => {
            const view = ArrayBuffer.isView(chunk)
              ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
              : new Uint8Array(chunk)
            gunzip.write(view, (err) => (err ? reject(err) : resolve()))
          })
        },
        flush() {
          return new Promise<void>((resolve, reject) => {
            gunzip.once('end', () => resolve())
            gunzip.once('error', reject)
            gunzip.end()
          })
        },
      })
      this.readable = transform.readable as unknown as ReadableStream<Uint8Array>
      this.writable = transform.writable as unknown as WritableStream<BufferSource>
    }
  }

  return {
    Ctor: TrackedDecompressionStream as unknown as typeof DecompressionStream,
    getCalls: () => calls,
    reset: () => {
      calls = 0
    },
  }
}

function makeChunkedResponse(chunks: Uint8Array[]): Response {
  let index = 0
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index++]!)
      } else {
        controller.close()
      }
    },
  })
  return new Response(stream, { status: 200 })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const require = createRequire(import.meta.url)
const UPSTREAM_DICT_DIR = join(dirname(require.resolve('kuromoji/package.json')), 'dict')
const MANIFEST_PATH = 'public/reader/dict/manifest.json'
const MANIFEST = existsSync(MANIFEST_PATH)
  ? (JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as { hash: string; basePath: string; files: string[] })
  : undefined
const DICT_HASH = MANIFEST?.hash ?? '0123456789abcdef'
const DICT_DIR = MANIFEST ? `public/reader/dict/${MANIFEST.hash}/` : 'public/reader/dict/'
const DICT_ROOT_URL = 'http://localhost/reader/dict/'
const DICT_URL = `http://localhost/reader/dict/${DICT_HASH}/`
const SAMPLES = [
  '私は昨日、図書館で日本語の本を読んでいました。',
  '明日は雨が降るでしょう。',
  'ファンタジーのパーティーに行く。',
  '東京スカイツリーで写真を撮って、美味しいラーメンを食べた。',
  '2026年12月20日にAIと日本語を勉強する！',
]

const fileOf = (input: string | URL | Request) => String(input).split('/').pop()!

let baseline: Promise<Tokenizer<IpadicFeatures>> | undefined
const getBaseline = () =>
  (baseline ??= new Promise<Tokenizer<IpadicFeatures>>((resolve, reject) =>
    kuromoji.builder({ dicPath: UPSTREAM_DICT_DIR }).build((err, t) => (err ? reject(err) : resolve(t))),
  ))

async function expectSameTokens(tokenizer: Tokenizer<IpadicFeatures>) {
  const expected = await getBaseline()
  for (const sentence of SAMPLES) {
    expect(tokenizer.tokenize(sentence)).toEqual(expected.tokenize(sentence))
  }
}

describe('dictionary-loader', () => {
  it('rejects instead of hanging when kuromoji throws while parsing a fetched file', async () => {
    const fetchImpl = (async () => new Response(new Uint8Array([0x3c, 0x68, 0x74]), { status: 200 })) as unknown as typeof fetch
    const outcome = await Promise.race([
      buildBrowserTokenizer(DICT_URL, {
        fetchImpl,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: null,
      }).then(
        () => 'resolved',
        () => 'rejected',
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 1_000)),
    ])

    expect(outcome).toBe('rejected')
  })

  it('sends hashed dicPath and dictHash from tokenizer.ts when NEXT_PUBLIC_READER_DICT_HASH is valid, and falls back when absent', async () => {
    const prevHash = process.env.NEXT_PUBLIC_READER_DICT_HASH
    const prevWorker = globalThis.Worker
    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    const prevHref = location.href
    const posted: Array<Record<string, unknown>> = []

    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null
      onerror: ((e: ErrorEvent) => void) | null = null
      onmessageerror: (() => void) | null = null
      postMessage(msg: Record<string, unknown>) {
        posted.push(msg)
        queueMicrotask(() => {
          this.onmessage?.({ data: { id: msg.id, tokens: [] } } as MessageEvent)
        })
      }
      terminate() {}
    }

    win.happyDOM?.setURL('http://localhost/analyzer')
    globalThis.Worker = FakeWorker as unknown as typeof Worker
    try {
      resetTokenizerForTests()
      process.env.NEXT_PUBLIC_READER_DICT_HASH = '80af5953889e9bcc'
      await warmUp()
      expect(posted).toHaveLength(1)
      expect(posted[0]?.dicPath).toBe('http://localhost/reader/dict/80af5953889e9bcc/')
      expect(posted[0]?.dictHash).toBe('80af5953889e9bcc')

      posted.length = 0
      resetTokenizerForTests()
      delete process.env.NEXT_PUBLIC_READER_DICT_HASH
      await warmUp()
      expect(posted).toHaveLength(1)
      expect(posted[0]?.dicPath).toBe('http://localhost/reader/dict/')
      expect('dictHash' in (posted[0] ?? {})).toBe(false)

      posted.length = 0
      resetTokenizerForTests()
      process.env.NEXT_PUBLIC_READER_DICT_HASH = '../invalid-hash'
      await warmUp()
      expect(posted).toHaveLength(1)
      expect(posted[0]?.dicPath).toBe('http://localhost/reader/dict/')
      expect('dictHash' in (posted[0] ?? {})).toBe(false)
    } finally {
      resetTokenizerForTests()
      if (prevHash === undefined) delete process.env.NEXT_PUBLIC_READER_DICT_HASH
      else process.env.NEXT_PUBLIC_READER_DICT_HASH = prevHash
      globalThis.Worker = prevWorker
      win.happyDOM?.setURL(prevHref)
    }
  })

  describe.skipIf(!existsSync(`${DICT_DIR}base.dat.gz`))('with the IPADIC files', () => {
    const serveFile = (transform: (file: string, bytes: Uint8Array<ArrayBuffer>) => Response = (_, bytes) => new Response(bytes, { status: 200 })) =>
      vi.fn(async (input: string | URL | Request) => {
        const file = fileOf(input)
        return transform(file, new Uint8Array(readFileSync(`${DICT_DIR}${file}`)))
      })

    it('inflates every trimmed file with native DecompressionStream, never calls fflate, and matches upstream kuromoji.builder', async () => {
      const tracked = createTrackedDecompressionStream()
      const gunzipSpy = vi.fn((data: Uint8Array) => fflate.gunzipSync(data))
      const fflateSpy = vi.spyOn(fflate, 'gunzipSync')
      const fetchImpl = serveFile()

      const tokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        gunzipFallback: gunzipSpy,
        indexedDB: null,
      })

      expect(fetchImpl).toHaveBeenCalledTimes(12)
      expect(tracked.getCalls()).toBe(12)
      expect(gunzipSpy).not.toHaveBeenCalled()
      expect(fflateSpy).not.toHaveBeenCalled()
      await expectSameTokens(tokenizer)
    }, 30_000)

    it('reads cached inflated buffers from IndexedDB on a second load with zero fetch and zero decompression calls', async () => {
      const idb = createFakeIndexedDB()
      const tracked = createTrackedDecompressionStream()
      const gunzipSpy = vi.fn((data: Uint8Array) => fflate.gunzipSync(data))
      const fflateSpy = vi.spyOn(fflate, 'gunzipSync')
      const firstFetch = serveFile()

      const first = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: firstFetch as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        gunzipFallback: gunzipSpy,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()

      expect(firstFetch).toHaveBeenCalledTimes(12)
      expect(tracked.getCalls()).toBe(12)
      expect(idb.stores.get('buffers')?.size).toBe(12)
      expect(idb.getTransactionCounts()).toEqual({ total: 2, readonly: 1, readwrite: 1 })
      await expectSameTokens(first)

      // Second call must hit IndexedDB for all 12 buffers with 0 fetches, 0 decompressions, and 1 readonly tx.
      tracked.reset()
      idb.resetTransactions()
      const secondFetch = serveFile()
      const second = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: secondFetch as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        gunzipFallback: gunzipSpy,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      expect(secondFetch).not.toHaveBeenCalled()
      expect(tracked.getCalls()).toBe(0)
      expect(gunzipSpy).not.toHaveBeenCalled()
      expect(fflateSpy).not.toHaveBeenCalled()
      expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
      await expectSameTokens(second)
    }, 30_000)

    it('resolves manifest.json, caches by active hash, and prunes stale hash entries when manifest changes', async () => {
      const idb = createFakeIndexedDB()
      let activeHash = DICT_HASH
      const requestedUrls: string[] = []
      const fetchImpl = vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        requestedUrls.push(url)
        if (url.endsWith('/manifest.json')) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              hash: activeHash,
              basePath: `/reader/dict/${activeHash}/`,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        const file = fileOf(url)
        return new Response(new Uint8Array(readFileSync(`${DICT_DIR}${file}`)), { status: 200 })
      })

      const tracked = createTrackedDecompressionStream()
      const first = await buildBrowserTokenizer(DICT_ROOT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(first)
      expect(requestedUrls.filter((u) => u.endsWith('.dat.gz'))).toHaveLength(12)
      expect(idb.getTransactionCounts()).toEqual({ total: 2, readonly: 1, readwrite: 1 })

      // Reload with same manifest hash: only manifest.json is checked, 0 .dat.gz fetches, 0 decompressions, 1 readonly tx.
      requestedUrls.length = 0
      tracked.reset()
      idb.resetTransactions()
      const second = await buildBrowserTokenizer(DICT_ROOT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(second)
      expect(requestedUrls).toEqual([`${DICT_ROOT_URL}manifest.json`])
      expect(tracked.getCalls()).toBe(0)
      expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })

      // Rotate manifest hash: stale entries for old hash are deleted and new hash entries are cached in 2 transactions.
      const nextHash = 'fedcba9876543210'
      activeHash = nextHash
      requestedUrls.length = 0
      tracked.reset()
      idb.resetTransactions()
      const third = await buildBrowserTokenizer(DICT_ROOT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(third)
      expect(idb.getTransactionCounts()).toEqual({ total: 2, readonly: 1, readwrite: 1 })

      const cachedKeys = [...(idb.stores.get('buffers')?.keys() ?? [])]
      expect(cachedKeys).toHaveLength(12)
      expect(cachedKeys.every((k) => typeof k === 'string' && k.startsWith(`${nextHash}/`))).toBe(true)
      expect(cachedKeys.some((k) => typeof k === 'string' && k.startsWith(`${DICT_HASH}/`))).toBe(false)
    }, 30_000)

    it('falls back gracefully when IndexedDB throws, is blocked, hits QuotaExceededError, or holds corrupt entries', async () => {
      // 1. Synchronous throw on indexedDB.open (e.g. private browsing / SecurityError)
      const throwingIdb = createFakeIndexedDB({ throwOnOpen: new DOMException('Denied', 'SecurityError') })
      const t1 = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: throwingIdb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(t1)

      // 2. Blocked upgrade (onblocked) resolves without stalling
      const blockedIdb = createFakeIndexedDB({ blockOpen: true })
      const t2 = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: blockedIdb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(t2)

      // 3. QuotaExceededError on writes does not fail tokenizer build or cause unhandled rejections
      const quotaIdb = createFakeIndexedDB({ failPutWith: new DOMException('Quota exceeded', 'QuotaExceededError') })
      const t3 = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: quotaIdb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(t3)

      // 4. Corrupt cached entry (misaligned / non-ArrayBuffer) is ignored and refetched cleanly
      const corruptIdb = createFakeIndexedDB()
      corruptIdb.stores.set('buffers', new Map<unknown, unknown>([
        [`${DICT_HASH}/base.dat.gz`, new Uint8Array([1, 2, 3]).buffer], // invalid 4-byte alignment
        [`${DICT_HASH}/tid_pos.dat.gz`, 'not-an-array-buffer'],
      ]))
      corruptIdb.stores.set('meta', new Map<unknown, unknown>([['activeHash', DICT_HASH]]))
      const fetchForCorrupt = serveFile()
      const t4 = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: fetchForCorrupt as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: corruptIdb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      expect(fetchForCorrupt).toHaveBeenCalledTimes(12)
      await expectSameTokens(t4)
    }, 30_000)

    it('prunes non-string and stale keys on syncActiveHashAndPrune while keeping matching hash entries', async () => {
      const idb = createFakeIndexedDB()
      const staleHash = '1111111122222222'
      idb.stores.set(
        'buffers',
        new Map<unknown, unknown>([
          [42, new Uint8Array([1, 2, 3, 4]).buffer],
          [`${staleHash}/base.dat.gz`, new Uint8Array([1, 2, 3, 4]).buffer],
        ]),
      )
      idb.stores.set('meta', new Map<unknown, unknown>([['activeHash', staleHash]]))

      const tokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()

      const remainingKeys = [...(idb.stores.get('buffers')?.keys() ?? [])]
      expect(remainingKeys).toHaveLength(12)
      expect(remainingKeys.every((k) => typeof k === 'string' && k.startsWith(`${DICT_HASH}/`))).toBe(true)
      expect(idb.stores.get('meta')?.get('activeHash')).toBe(DICT_HASH)
      await expectSameTokens(tokenizer)
    }, 30_000)

    it('clears only the failing hash entries and activeHash meta when a cached load fails and retries', async () => {
      const idb = createFakeIndexedDB()
      const otherHash = 'aaaaaaaabbbbbbbb'

      // Populate a full valid cache first.
      await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()

      // Remove one entry so 11 files hit cache (usedCache = true) and fail the 12th on the first attempt,
      // triggering clearHash(DICT_HASH) followed by a clean network retry.
      const buffers = idb.stores.get('buffers')!
      buffers.delete(`${DICT_HASH}/cc.dat.gz`)
      buffers.set(`${otherHash}/base.dat.gz`, new Uint8Array([1, 2, 3, 4]).buffer)
      buffers.set(99, new Uint8Array([1, 2, 3, 4]).buffer)

      let failedOnce = false
      const retryFetch = serveFile((file, bytes) => {
        if (file === 'cc.dat.gz' && !failedOnce) {
          failedOnce = true
          return new Response('temporary error', { status: 500 })
        }
        return new Response(bytes, { status: 200 })
      })
      const tokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: retryFetch as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()

      expect(failedOnce).toBe(true)
      expect(retryFetch).toHaveBeenCalledTimes(13)
      const remainingKeys = [...buffers.keys()]
      expect(remainingKeys.some((k) => typeof k === 'string' && k.startsWith(`${DICT_HASH}/`))).toBe(false)
      expect(remainingKeys).toContain(`${otherHash}/base.dat.gz`)
      expect(remainingKeys).toContain(99)
      expect(idb.stores.get('meta')?.has('activeHash')).toBe(false)
      await expectSameTokens(tokenizer)
    }, 30_000)

    it('falls back gracefully on aborted transactions, getAllKeys errors, and synchronous transaction throws', async () => {
      const abortedIdb = createFakeIndexedDB({ abortTransactions: true })
      const t1 = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: abortedIdb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(t1)

      const keysErrIdb = createFakeIndexedDB({ failGetAllKeysWith: new DOMException('Failed', 'UnknownError') })
      const t2 = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: keysErrIdb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(t2)

      const txThrowIdb = createFakeIndexedDB({ throwOnTransaction: new DOMException('Invalid', 'InvalidStateError') })
      const t3 = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: txThrowIdb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(t3)
    }, 30_000)

    it('falls back to gunzipFallback only when DecompressionStream is unavailable', async () => {
      const gunzipSpy = vi.fn((data: Uint8Array) => fflate.gunzipSync(data))

      const tokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: undefined,
        gunzipFallback: gunzipSpy,
        indexedDB: null,
      })

      expect(gunzipSpy).toHaveBeenCalledTimes(12)
      await expectSameTokens(tokenizer)
    }, 30_000)

    it('passes already-inflated bodies through and handles gzip magic split across chunks', async () => {
      const tracked = createTrackedDecompressionStream()
      const gunzipSpy = vi.fn((data: Uint8Array) => fflate.gunzipSync(data))
      let gzipped = 0
      const fetchImpl = serveFile((file, bytes) => {
        // Alternate: some files arrive inflated (as with Content-Encoding: gzip), the rest as gzip.
        const inflate = file.startsWith('unk')
        if (!inflate) gzipped++
        const body = inflate ? new Uint8Array(gunzipSync(bytes)) : bytes
        return makeChunkedResponse([body.slice(0, 1), body.slice(1)])
      })

      const tokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        gunzipFallback: gunzipSpy,
        indexedDB: null,
      })

      expect(gzipped).toBe(6)
      expect(tracked.getCalls()).toBe(gzipped)
      expect(gunzipSpy).not.toHaveBeenCalled()
      await expectSameTokens(tokenizer)
    }, 30_000)

    it('keeps streaming when fetch yields an empty chunk mid-body', async () => {
      const tracked = createTrackedDecompressionStream()
      const fetchImpl = serveFile((_, bytes) => makeChunkedResponse([bytes.slice(0, 2), new Uint8Array(0), bytes.slice(2)]))

      const outcome = await Promise.race([
        buildBrowserTokenizer(DICT_URL, {
          fetchImpl: fetchImpl as unknown as typeof fetch,
          decompressionStreamCtor: tracked.Ctor,
          indexedDB: null,
        }),
        new Promise<'stalled'>((resolve) => setTimeout(() => resolve('stalled'), 10_000)),
      ])

      expect(outcome).not.toBe('stalled')
      expect(tracked.getCalls()).toBe(12)
      await expectSameTokens(outcome as Tokenizer<IpadicFeatures>)
    }, 30_000)

    it('preserves partial reads and activeHash when a single IndexedDB read hangs, downloading only the hung file', async () => {
      const idb = createFakeIndexedDB()
      await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      // Simulate a single hung read for cc.dat.gz; the other 11 files and activeHash still complete.
      idb.resetTransactions()
      const tracked = createTrackedDecompressionStream()
      const requestedFiles: string[] = []
      const partialFetch = vi.fn(async (input: string | URL | Request) => {
        const file = fileOf(input)
        requestedFiles.push(file)
        return new Response(new Uint8Array(readFileSync(`${DICT_DIR}${file}`)), { status: 200 })
      })

      const tokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: partialFetch as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        indexedDB: idb.makeFactory({ hangGetKeys: new Set([`${DICT_HASH}/cc.dat.gz`]) }),
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      expect(requestedFiles).toEqual(['cc.dat.gz'])
      expect(tracked.getCalls()).toBe(1)
      expect(idb.putKeys).toEqual([`${DICT_HASH}/cc.dat.gz`])
      expect(idb.getTransactionCounts()).toEqual({ total: 2, readonly: 1, readwrite: 1 })
      expect(idb.transactions.find((t) => t.mode === 'readwrite')?.storeNames).toEqual(['buffers'])
      expect(idb.stores.get('meta')?.get('activeHash')).toBe(DICT_HASH)
      await expectSameTokens(tokenizer)

      // Subsequent normal warm hit still uses 0 fetches and 1 readonly transaction.
      idb.resetTransactions()
      tracked.reset()
      const warmFetch = serveFile()
      const warmTokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: warmFetch as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      expect(warmFetch).not.toHaveBeenCalled()
      expect(tracked.getCalls()).toBe(0)
      expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
      await expectSameTokens(warmTokenizer)
    }, 30_000)

    it('preserves already-read buffers and activeHash when a readonly transaction aborts mid-read', async () => {
      const idb = createFakeIndexedDB()
      await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      // Abort when reading the 4th file (tid.dat.gz); activeHash + first 3 files already completed.
      idb.resetTransactions()
      const requestedFiles: string[] = []
      const partialFetch = vi.fn(async (input: string | URL | Request) => {
        const file = fileOf(input)
        requestedFiles.push(file)
        return new Response(new Uint8Array(readFileSync(`${DICT_DIR}${file}`)), { status: 200 })
      })

      const tokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: partialFetch as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.makeFactory({ abortOnGetKey: `${DICT_HASH}/tid.dat.gz` }),
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      expect(requestedFiles).not.toContain('base.dat.gz')
      expect(requestedFiles).not.toContain('cc.dat.gz')
      expect(requestedFiles).not.toContain('check.dat.gz')
      expect(requestedFiles).toHaveLength(9)
      expect(idb.transactions.find((t) => t.mode === 'readwrite')?.storeNames).toEqual(['buffers'])
      expect(idb.stores.get('meta')?.get('activeHash')).toBe(DICT_HASH)
      await expectSameTokens(tokenizer)
    }, 30_000)

    it('falls back to manifest.json when a stale injected dictHash returns 404 and caches the recovered hash', async () => {
      const idb = createFakeIndexedDB()
      const staleHash = '1111111122222222'
      const staleUrl = `${DICT_ROOT_URL}${staleHash}/`
      idb.stores.set('buffers', new Map<unknown, unknown>([[`${staleHash}/base.dat.gz`, new Uint8Array([1, 2, 3, 4]).buffer]]))
      idb.stores.set('meta', new Map<unknown, unknown>([['activeHash', staleHash]]))

      const requestedUrls: string[] = []
      const fetchImpl = vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        requestedUrls.push(url)
        if (url === `${DICT_ROOT_URL}manifest.json`) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              hash: DICT_HASH,
              basePath: `/reader/dict/${DICT_HASH}/`,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (url.startsWith(staleUrl)) {
          return new Response('Not Found', { status: 404, statusText: 'Not Found' })
        }
        if (url.startsWith(DICT_URL)) {
          const file = fileOf(url)
          return new Response(new Uint8Array(readFileSync(`${DICT_DIR}${file}`)), { status: 200 })
        }
        return new Response('Unexpected URL', { status: 404 })
      })

      const tokenizer = await buildBrowserTokenizer(staleUrl, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: staleHash,
      })
      await flushPendingDictionaryCacheWrites()

      expect(requestedUrls).toContain(`${DICT_ROOT_URL}manifest.json`)
      expect(requestedUrls.filter((u) => u.startsWith(DICT_URL) && u.endsWith('.dat.gz'))).toHaveLength(12)
      const cachedKeys = [...(idb.stores.get('buffers')?.keys() ?? [])]
      expect(cachedKeys).toHaveLength(12)
      expect(cachedKeys.every((k) => typeof k === 'string' && k.startsWith(`${DICT_HASH}/`))).toBe(true)
      expect(idb.stores.get('meta')?.get('activeHash')).toBe(DICT_HASH)
      await expectSameTokens(tokenizer)

      // Warm hit with the recovered hash uses 0 fetches and 1 readonly transaction.
      idb.resetTransactions()
      requestedUrls.length = 0
      const warmTokenizer = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      expect(requestedUrls).toHaveLength(0)
      expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
      await expectSameTokens(warmTokenizer)
    }, 30_000)

    it('rejects when a dictionary file cannot be fetched', async () => {
      const fetchImpl = serveFile((file, bytes) =>
        file === 'cc.dat.gz' ? new Response('missing', { status: 404 }) : new Response(bytes, { status: 200 }),
      )

      await expect(
        buildBrowserTokenizer(DICT_URL, {
          fetchImpl: fetchImpl as unknown as typeof fetch,
          decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
          indexedDB: null,
        }),
      ).rejects.toThrow('cc.dat.gz')
    }, 30_000)

    it('exposes dictHash and caches, validates, evicts, and prunes the compact lexicon reading index in IndexedDB', async () => {
      const idb = createFakeIndexedDB()
      let activeHash = DICT_HASH
      const fetchImpl = vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url.endsWith('/manifest.json')) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              hash: activeHash,
              basePath: `/reader/dict/${activeHash}/`,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        const file = fileOf(url)
        return new Response(new Uint8Array(readFileSync(`${DICT_DIR}${file}`)), { status: 200 })
      })

      const { tokenizer, dictHash } = await buildBrowserTokenizerWithHash(DICT_ROOT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      expect(dictHash).toBe(DICT_HASH)

      // 1. Cache miss initially
      const initialRead = await readCachedLexiconIndex(DICT_HASH, { indexedDB: idb.factory })
      expect(initialRead).toBeUndefined()

      // 2. Writeback on miss and subsequent cache hit
      const { serializeIndex } = await kuromojiLexiconWithIndexAsync(tokenizer)
      const indexBuffer = serializeIndex()
      await writeCachedLexiconIndex(DICT_HASH, indexBuffer, { indexedDB: idb.factory })
      await flushPendingDictionaryCacheWrites()

      const indexKey = `${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`
      expect(idb.stores.get('buffers')?.has(indexKey)).toBe(true)

      const cachedHit = await readCachedLexiconIndex(DICT_HASH, { indexedDB: idb.factory })
      expect(cachedHit).toBeInstanceOf(ArrayBuffer)
      expect(cachedHit?.byteLength).toBe(indexBuffer.byteLength)

      // 3. Corrupt header is rejected and evicted from IndexedDB
      const corruptBuffer = indexBuffer.slice(0)
      new Uint8Array(corruptBuffer)[0] = 0x00
      idb.stores.get('buffers')?.set(indexKey, corruptBuffer)

      const corruptRead = await readCachedLexiconIndex(DICT_HASH, { indexedDB: idb.factory })
      await flushPendingDictionaryCacheWrites()
      expect(corruptRead).toBeUndefined()
      expect(idb.stores.get('buffers')?.has(indexKey)).toBe(false)

      // 4. Re-write valid index, then rotate manifest hash and confirm stale index entry is pruned
      await writeCachedLexiconIndex(DICT_HASH, indexBuffer, { indexedDB: idb.factory })
      await flushPendingDictionaryCacheWrites()
      expect(idb.stores.get('buffers')?.has(indexKey)).toBe(true)

      const nextHash = 'fedcba9876543210'
      activeHash = nextHash
      const next = await buildBrowserTokenizerWithHash(DICT_ROOT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      expect(next.dictHash).toBe(nextHash)
      expect(idb.stores.get('buffers')?.has(indexKey)).toBe(false)

      // 5. Graceful fallback when IndexedDB is unavailable, throws, or hits quota errors
      const throwingIdb = createFakeIndexedDB({ throwOnOpen: new DOMException('Denied', 'SecurityError') })
      expect(await readCachedLexiconIndex(DICT_HASH, { indexedDB: throwingIdb.factory })).toBeUndefined()
      await expect(writeCachedLexiconIndex(DICT_HASH, indexBuffer, { indexedDB: throwingIdb.factory })).resolves.toBeUndefined()

      const quotaIdb = createFakeIndexedDB({ failPutWith: new DOMException('Quota exceeded', 'QuotaExceededError') })
      await expect(writeCachedLexiconIndex(DICT_HASH, indexBuffer, { indexedDB: quotaIdb.factory })).resolves.toBeUndefined()
      await flushPendingDictionaryCacheWrites()
    }, 30_000)

    it('rejects cached lexicon indexes with corrupt internal offsets or posting references and rebuilds with identical results', async () => {
      const idb = createFakeIndexedDB()
      const { tokenizer } = await buildBrowserTokenizerWithHash(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()

      const baseline = await kuromojiLexiconWithIndexAsync(tokenizer)
      const validIndex = baseline.serializeIndex()
      const header = new DataView(validIndex, 0, 32)
      const readingCount = header.getUint32(8, true)
      const postingCount = header.getUint32(12, true)
      const readingsByteLength = header.getUint32(20, true)
      const readingOffsetsStart = 32
      const postingOffsetsStart = readingOffsetsStart + (readingCount + 1) * 4
      const postingsStart = postingOffsetsStart + (readingCount + 1) * 4
      const readingsStart = postingsStart + postingCount * 4
      const dictLen = (tokenizer as unknown as { token_info_dictionary: { dictionary: { buffer: Uint8Array } } })
        .token_info_dictionary.dictionary.buffer.length

      const indexKey = `${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`
      const sampleReadings = ['かんじ', 'にほん', 'ひき', 'やぼったい']
      const sampleKana = ['わたしはにほんごがすきです', 'かんじをべんきょうしています']

      const mutateCases: Array<{
        name: string
        mutate: (buf: ArrayBuffer) => void
      }> = [
        {
          name: 'unordered internal readingOffsets',
          mutate: (buf) => {
            const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
            const tmp = ro[10]!
            ro[10] = ro[11]!
            ro[11] = tmp
          },
        },
        {
          name: 'unordered internal postingOffsets',
          mutate: (buf) => {
            const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
            const tmp = po[10]!
            po[10] = po[11]!
            po[11] = tmp
          },
        },
        {
          name: 'misaligned posting record offset',
          mutate: (buf) => {
            const postings = new Uint32Array(buf, postingsStart, postingCount)
            postings[0] = postings[0]! + 1
          },
        },
        {
          name: 'aligned out-of-range posting record offset',
          mutate: (buf) => {
            const postings = new Uint32Array(buf, postingsStart, postingCount)
            postings[0] = Math.ceil(dictLen / 10) * 10
          },
        },
        {
          name: 'mutated byte in readingsBytes',
          mutate: (buf) => {
            const rb = new Uint8Array(buf, readingsStart, readingsByteLength)
            rb[readingsByteLength - 1] = rb[readingsByteLength - 1]! ^ 0xff
          },
        },
      ]

      for (const testCase of mutateCases) {
        const corrupt = validIndex.slice(0)
        testCase.mutate(corrupt)
        idb.stores.get('buffers')?.set(indexKey, corrupt)

        let rebuiltCount = 0
        // O(1) header check passes during IndexedDB preload; single-pass checksum rejects in kuromojiLexiconFromIndex.
        const preloaded = await buildBrowserTokenizerWithHash(DICT_URL, {
          fetchImpl: serveFile() as unknown as typeof fetch,
          decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
          indexedDB: idb.factory,
          dictHash: DICT_HASH,
          includeLexiconIndex: true,
        })
        await flushPendingDictionaryCacheWrites()
        expect(preloaded.lexiconIndex, `${testCase.name} should pass O(1) header check on read`).toBeInstanceOf(ArrayBuffer)

        let lex
        try {
          lex = kuromojiLexiconFromIndex(preloaded.tokenizer, preloaded.lexiconIndex!)
        } catch {
          await evictCachedLexiconIndex(DICT_HASH, { indexedDB: idb.factory })
          await flushPendingDictionaryCacheWrites()
        }
        expect(lex, `${testCase.name} must throw before hydration`).toBeUndefined()
        expect(idb.stores.get('buffers')?.has(indexKey), `${testCase.name} should be evicted`).toBe(false)

        rebuiltCount++
        const rebuilt = await kuromojiLexiconWithIndexAsync(preloaded.tokenizer)
        lex = rebuilt.lexicon
        await writeCachedLexiconIndex(DICT_HASH, rebuilt.serializeIndex(), { indexedDB: idb.factory })
        await flushPendingDictionaryCacheWrites()

        expect(rebuiltCount, `${testCase.name} must trigger lexicon rebuild`).toBe(1)

        // Both the rebuilt lexicon and a fresh hydration from the repaired cache must match baseline identically.
        const repairedCached = await readCachedLexiconIndex(DICT_HASH, { indexedDB: idb.factory })
        expect(repairedCached).toBeInstanceOf(ArrayBuffer)
        const hydratedAfterRepair = kuromojiLexiconFromIndex(tokenizer, repairedCached!)

        for (const reading of sampleReadings) {
          expect(lex.lookup(reading)).toEqual(baseline.lexicon.lookup(reading))
          expect(hydratedAfterRepair.lookup(reading)).toEqual(baseline.lexicon.lookup(reading))
        }
        for (const kana of sampleKana) {
          expect(convert(kana, lex)).toEqual(convert(kana, baseline.lexicon))
          expect(convert(kana, hydratedAfterRepair)).toEqual(convert(kana, baseline.lexicon))
        }
      }
    }, 60_000)

    it('preloads Kuromoji buffers and lexicon index in a single readonly IndexedDB transaction when includeLexiconIndex is true, and excludes it otherwise', async () => {
      const idb = createFakeIndexedDB()
      const fetchImpl = vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url.endsWith('/manifest.json')) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              hash: DICT_HASH,
              basePath: `/reader/dict/${DICT_HASH}/`,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        const file = fileOf(url)
        return new Response(new Uint8Array(readFileSync(`${DICT_DIR}${file}`)), { status: 200 })
      })

      // Cold boot populates all 12 Kuromoji buffers + NRLX v2 lexicon index.
      const cold = await buildBrowserTokenizerWithHash(DICT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
        includeLexiconIndex: true,
      })
      await flushPendingDictionaryCacheWrites()
      expect(cold.lexiconIndex).toBeUndefined()

      const built = await kuromojiLexiconWithIndexAsync(cold.tokenizer)
      const v2Buffer = built.serializeIndex()
      await writeCachedLexiconIndex(DICT_HASH, v2Buffer, { indexedDB: idb.factory })
      await flushPendingDictionaryCacheWrites()

      // 1. Warm IME boot with explicit dictHash: 1 readonly transaction reads all 12 dict files + lexicon index, 0 fetches.
      idb.resetTransactions()
      fetchImpl.mockClear()
      const warmDirect = await buildBrowserTokenizerWithHash(DICT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
        includeLexiconIndex: true,
      })
      await flushPendingDictionaryCacheWrites()

      expect(fetchImpl).not.toHaveBeenCalled()
      expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
      expect(idb.transactions[0]?.getKeys).toHaveLength(13)
      expect(idb.transactions[0]?.getKeys).toContain(`${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`)
      expect(warmDirect.lexiconIndex).toBeInstanceOf(ArrayBuffer)
      const hydratedDirect = kuromojiLexiconFromIndex(warmDirect.tokenizer, warmDirect.lexiconIndex!)
      expect(convert('かんじをべんきょうしています', hydratedDirect)).toEqual(
        convert('かんじをべんきょうしています', built.lexicon),
      )

      // 2. Warm IME boot via manifest.json: still 1 readonly transaction covering all 13 keys.
      idb.resetTransactions()
      fetchImpl.mockClear()
      const warmManifest = await buildBrowserTokenizerWithHash(DICT_ROOT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        includeLexiconIndex: true,
      })
      await flushPendingDictionaryCacheWrites()

      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
      expect(idb.transactions[0]?.getKeys).toHaveLength(13)
      expect(idb.transactions[0]?.getKeys).toContain(`${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`)
      expect(warmManifest.lexiconIndex).toBeInstanceOf(ArrayBuffer)

      // 3. Non-IME warm boot (includeLexiconIndex omitted/false): reads only 12 Kuromoji files and skips the 6.24 MiB lexicon index.
      idb.resetTransactions()
      fetchImpl.mockClear()
      const warmReaderOnly = await buildBrowserTokenizerWithHash(DICT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      expect(fetchImpl).not.toHaveBeenCalled()
      expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
      expect(idb.transactions[0]?.getKeys).toHaveLength(12)
      expect(idb.transactions[0]?.getKeys).not.toContain(`${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`)
      expect(warmReaderOnly.lexiconIndex).toBeUndefined()
    }, 30_000)

    it('evicts legacy NRLX v1 cached entries and upgrades cleanly to NRLX v2', async () => {
      const idb = createFakeIndexedDB()
      const { tokenizer } = await buildBrowserTokenizerWithHash(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      const built = await kuromojiLexiconWithIndexAsync(tokenizer)
      const v2Buffer = built.serializeIndex()

      // Craft a legacy NRLX v1 buffer (version = 1, reserved bytes 24..31 = 0).
      const legacyV1 = v2Buffer.slice(0)
      const legacyView = new DataView(legacyV1)
      legacyView.setUint32(4, 1, true)
      legacyView.setUint32(24, 0, true)
      legacyView.setUint32(28, 0, true)

      const indexKey = `${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`
      idb.stores.get('buffers')?.set(indexKey, legacyV1)

      // Warm IME preload detects v1 header mismatch, returns lexiconIndex: undefined, and evicts the stale v1 entry.
      idb.resetTransactions()
      const preloadResult = await buildBrowserTokenizerWithHash(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
        includeLexiconIndex: true,
      })
      await flushPendingDictionaryCacheWrites()

      expect(preloadResult.lexiconIndex).toBeUndefined()
      expect(idb.stores.get('buffers')?.has(indexKey)).toBe(false)

      // Rebuild and persist NRLX v2; next warm preload hits cache in 1 readonly transaction.
      const upgraded = await kuromojiLexiconWithIndexAsync(preloadResult.tokenizer)
      const upgradedBuffer = upgraded.serializeIndex()
      expect(new DataView(upgradedBuffer).getUint32(4, true)).toBe(2)
      await writeCachedLexiconIndex(DICT_HASH, upgradedBuffer, { indexedDB: idb.factory })
      await flushPendingDictionaryCacheWrites()

      idb.resetTransactions()
      const warmAfterUpgrade = await buildBrowserTokenizerWithHash(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
        includeLexiconIndex: true,
      })
      await flushPendingDictionaryCacheWrites()

      expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
      expect(warmAfterUpgrade.lexiconIndex).toBeInstanceOf(ArrayBuffer)
      const hydrated = kuromojiLexiconFromIndex(warmAfterUpgrade.tokenizer, warmAfterUpgrade.lexiconIndex!)
      expect(convert('わたしはにほんごがすきです', hydrated)).toEqual(
        convert('わたしはにほんごがすきです', built.lexicon),
      )
    }, 30_000)

    it('refuses to persist structurally malformed NRLX v2 indexes even when their checksum is recalculated', async () => {
      const idb = createFakeIndexedDB()
      const { tokenizer } = await buildBrowserTokenizerWithHash(DICT_URL, {
        fetchImpl: serveFile() as unknown as typeof fetch,
        decompressionStreamCtor: createTrackedDecompressionStream().Ctor,
        indexedDB: idb.factory,
        dictHash: DICT_HASH,
      })
      await flushPendingDictionaryCacheWrites()

      const { serializeIndex } = await kuromojiLexiconWithIndexAsync(tokenizer)
      const validIndex = serializeIndex()
      const header = new DataView(validIndex, 0, 32)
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

      const indexKey = `${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`
      const cases: Array<{ name: string; mutate: (buf: ArrayBuffer) => void }> = [
        {
          name: 'unordered readingOffsets',
          mutate: (buf) => {
            const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
            const tmp = ro[10]!
            ro[10] = ro[11]!
            ro[11] = tmp
          },
        },
        {
          name: 'unsorted readingsBytes',
          mutate: (buf) => {
            const rb = new Uint8Array(buf, readingsStart, readingsByteLength)
            rb[0] = 0xff
          },
        },
        {
          name: 'unordered postingOffsets',
          mutate: (buf) => {
            const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
            const tmp = po[10]!
            po[10] = po[11]!
            po[11] = tmp
          },
        },
        {
          name: 'misaligned posting record offset',
          mutate: (buf) => {
            const postings = new Uint32Array(buf, postingsStart, postingCount)
            postings[0] = postings[0]! + 1
          },
        },
      ]

      for (const testCase of cases) {
        const malformed = validIndex.slice(0)
        testCase.mutate(malformed)
        new DataView(malformed, 0, 32).setUint32(24, recomputeChecksum(malformed), true)

        expect(isValidLexiconIndexBuffer(malformed), `${testCase.name} must fail full validation`).toBe(false)
        await writeCachedLexiconIndex(DICT_HASH, malformed, { indexedDB: idb.factory })
        await flushPendingDictionaryCacheWrites()
        expect(idb.stores.get('buffers')?.has(indexKey), `${testCase.name} must not be persisted`).toBe(false)
      }
    }, 30_000)

    it('exercises tokenizer.worker.ts with simulated IndexedDB cache for warm preload, corrupt eviction, and rebuild', async () => {
      const idb = createFakeIndexedDB()
      const imeCommonText = readFileSync('public/reader/data/ime-common.json', 'utf8')
      const imeCommonUrl = 'http://localhost/reader/data/ime-common.json'
      const indexKey = `${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`
      const fetchedDictFiles: string[] = []

      const workerFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url === imeCommonUrl) {
          return new Response(imeCommonText, { status: 200, headers: { 'content-type': 'application/json' } })
        }
        const file = fileOf(url)
        fetchedDictFiles.push(file)
        return new Response(new Uint8Array(readFileSync(`${DICT_DIR}${file}`)), { status: 200 })
      })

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

      type WorkerReply = { id: number; tokens?: unknown[]; phrases?: Array<{ candidates: string[] }>; error?: string }

      const prevFetch = globalThis.fetch
      const prevIndexedDB = globalThis.indexedDB
      const prevOnMessage = self.onmessage
      const prevPostMessage = self.postMessage

      const runFreshWorker = async (
        tag: string,
        msg: { id: number; dicPath: string; dictHash?: string; lexicon?: boolean; convert?: string; imeCommonUrl?: string },
      ): Promise<WorkerReply> => {
        const replies = new Map<number, (reply: WorkerReply) => void>()
        self.postMessage = ((data: WorkerReply) => {
          replies.get(data.id)?.(data)
        }) as unknown as typeof self.postMessage
        await import(`../lib/tokenizer.worker.ts?worker-cache-${tag}`)
        const handler = self.onmessage as ((e: MessageEvent) => Promise<void> | void) | null
        expect(handler).toBeFunction()
        const replyPromise = new Promise<WorkerReply>((resolve) => {
          replies.set(msg.id, resolve)
        })
        await handler!({ data: msg } as MessageEvent)
        return replyPromise
      }

      try {
        globalThis.fetch = workerFetch as unknown as typeof fetch
        Object.defineProperty(globalThis, 'indexedDB', { value: idb.factory, configurable: true, writable: true })

        // 1. Cold boot: fetches dict files, builds lexicon, and writes back valid NRLX v2 index.
        const coldReply = await runFreshWorker('cold', {
          id: 1,
          dicPath: DICT_URL,
          dictHash: DICT_HASH,
          lexicon: true,
          convert: 'かんじを',
          imeCommonUrl,
        })
        expect(coldReply.error).toBeUndefined()
        expect(coldReply.phrases?.[0]?.candidates[0]).toBe('漢字を')
        await new Promise((resolve) => setTimeout(resolve, 25))
        await flushPendingDictionaryCacheWrites()

        const cachedAfterCold = idb.stores.get('buffers')?.get(indexKey) as ArrayBuffer | undefined
        expect(cachedAfterCold).toBeInstanceOf(ArrayBuffer)
        expect(isValidLexiconIndexBuffer(cachedAfterCold)).toBe(true)

        // 2. Warm preload: single readonly IDB transaction covering 13 keys, 0 dict fetches, 0 writes.
        idb.resetTransactions()
        fetchedDictFiles.length = 0
        const warmReply = await runFreshWorker('warm', {
          id: 2,
          dicPath: DICT_URL,
          dictHash: DICT_HASH,
          lexicon: true,
          convert: 'かんじを',
          imeCommonUrl,
        })
        await new Promise((resolve) => setTimeout(resolve, 25))
        await flushPendingDictionaryCacheWrites()

        expect(warmReply.error).toBeUndefined()
        expect(warmReply.phrases?.[0]?.candidates[0]).toBe('漢字を')
        expect(fetchedDictFiles).toEqual([])
        expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
        expect(idb.transactions[0]?.getKeys).toHaveLength(13)
        expect(idb.transactions[0]?.getKeys).toContain(indexKey)

        // 3. Corrupt cached index (out-of-range posting with recalculated checksum): worker must reject, evict, rebuild, and repair cache.
        const corruptIndex = cachedAfterCold!.slice(0)
        const corruptHeader = new DataView(corruptIndex, 0, 32)
        const readingCount = corruptHeader.getUint32(8, true)
        const postingCount = corruptHeader.getUint32(12, true)
        const postingsStart = 32 + (readingCount + 1) * 8
        const postings = new Uint32Array(corruptIndex, postingsStart, postingCount)
        const originalPosting0 = postings[0]!
        // Write an aligned out-of-range record offset and recompute checksum so only posting validation catches it.
        const invalidPosting = 0x7fff_fff0 - ((0x7fff_fff0) % 10)
        postings[0] = invalidPosting
        corruptHeader.setUint32(24, recomputeChecksum(corruptIndex), true)
        idb.stores.get('buffers')?.set(indexKey, corruptIndex)

        idb.resetTransactions()
        fetchedDictFiles.length = 0
        const repairedReply = await runFreshWorker('evict-rebuild', {
          id: 3,
          dicPath: DICT_URL,
          dictHash: DICT_HASH,
          lexicon: true,
          convert: 'かんじを',
          imeCommonUrl,
        })
        await new Promise((resolve) => setTimeout(resolve, 25))
        await flushPendingDictionaryCacheWrites()

        expect(repairedReply.error).toBeUndefined()
        expect(repairedReply.phrases?.[0]?.candidates[0]).toBe('漢字を')
        expect(fetchedDictFiles).toEqual([])
        expect(idb.deletedKeys).toContain(indexKey)
        expect(idb.putKeys).toContain(indexKey)

        const cachedAfterRepair = idb.stores.get('buffers')?.get(indexKey) as ArrayBuffer | undefined
        expect(cachedAfterRepair).toBeInstanceOf(ArrayBuffer)
        expect(isValidLexiconIndexBuffer(cachedAfterRepair)).toBe(true)
        const repairedPostings = new Uint32Array(cachedAfterRepair!, postingsStart, postingCount)
        expect(repairedPostings[0]).toBe(originalPosting0)

        // 4. Subsequent warm preload after repair uses 1 readonly transaction and 0 writes.
        idb.resetTransactions()
        fetchedDictFiles.length = 0
        const postRepairWarm = await runFreshWorker('warm-after-repair', {
          id: 4,
          dicPath: DICT_URL,
          dictHash: DICT_HASH,
          lexicon: true,
          convert: 'かんじを',
          imeCommonUrl,
        })
        await new Promise((resolve) => setTimeout(resolve, 25))
        await flushPendingDictionaryCacheWrites()

        expect(postRepairWarm.error).toBeUndefined()
        expect(postRepairWarm.phrases?.[0]?.candidates[0]).toBe('漢字を')
        expect(fetchedDictFiles).toEqual([])
        expect(idb.getTransactionCounts()).toEqual({ total: 1, readonly: 1, readwrite: 0 })
      } finally {
        globalThis.fetch = prevFetch
        Object.defineProperty(globalThis, 'indexedDB', { value: prevIndexedDB, configurable: true, writable: true })
        self.onmessage = prevOnMessage
        self.postMessage = prevPostMessage
      }
    }, 60_000)
  })
})
