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
  flushPendingDictionaryCacheWrites,
  LEXICON_INDEX_CACHE_FILENAME,
  readCachedLexiconIndex,
  writeCachedLexiconIndex,
} from '../lib/dictionary-loader'
import { convert } from '../lib/convert'
import { kuromojiLexiconFromIndex, kuromojiLexiconWithIndexAsync } from '../lib/lexicon'
import { vi } from './vi'

interface FakeIdbOptions {
  failPutWith?: Error
  failGetAllKeysWith?: Error
  abortTransactions?: boolean
  throwOnTransaction?: Error
  blockOpen?: boolean
  throwOnOpen?: Error
}

function createFakeIndexedDB(options: FakeIdbOptions = {}) {
  const stores = new Map<string, Map<unknown, unknown>>()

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
          transaction: (_storeNames: string | string[]) => {
            if (cfg.throwOnTransaction) {
              throw cfg.throwOnTransaction
            }
            const tx: Record<string, unknown> = {}
            let errored = false
            const scheduleComplete = () => {
              queueMicrotask(() => {
                if (errored) return
                if (cfg.abortTransactions) {
                  ;(tx.onabort as (() => void) | undefined)?.()
                  return
                }
                ;(tx.oncomplete as (() => void) | undefined)?.()
              })
            }
            const failTx = (err: Error) => {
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
                  queueMicrotask(() => {
                    if (cfg.abortTransactions) {
                      ;(tx.onabort as (() => void) | undefined)?.()
                      return
                    }
                    r.result = map.get(key)
                    ;(r.onsuccess as (() => void) | undefined)?.()
                    scheduleComplete()
                  })
                  return r
                },
                put: (value: unknown, key: unknown) => {
                  const r: Record<string, unknown> = {}
                  queueMicrotask(() => {
                    if (cfg.failPutWith) {
                      r.error = cfg.failPutWith
                      ;(r.onerror as (() => void) | undefined)?.()
                      failTx(cfg.failPutWith)
                      return
                    }
                    map.set(key, value)
                    r.result = key
                    ;(r.onsuccess as (() => void) | undefined)?.()
                    scheduleComplete()
                  })
                  return r
                },
                delete: (key: unknown) => {
                  const r: Record<string, unknown> = {}
                  queueMicrotask(() => {
                    map.delete(key)
                    ;(r.onsuccess as (() => void) | undefined)?.()
                    scheduleComplete()
                  })
                  return r
                },
                getAllKeys: () => {
                  const r: Record<string, unknown> = {}
                  queueMicrotask(() => {
                    if (cfg.failGetAllKeysWith) {
                      r.error = cfg.failGetAllKeysWith
                      ;(r.onerror as (() => void) | undefined)?.()
                      failTx(cfg.failGetAllKeysWith)
                      return
                    }
                    r.result = [...map.keys()]
                    ;(r.onsuccess as (() => void) | undefined)?.()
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
      await expectSameTokens(first)

      // Second call must hit IndexedDB for all 12 buffers with 0 fetches and 0 decompressions.
      tracked.reset()
      const secondFetch = serveFile()
      const second = await buildBrowserTokenizer(DICT_URL, {
        fetchImpl: secondFetch as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        gunzipFallback: gunzipSpy,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()

      expect(secondFetch).not.toHaveBeenCalled()
      expect(tracked.getCalls()).toBe(0)
      expect(gunzipSpy).not.toHaveBeenCalled()
      expect(fflateSpy).not.toHaveBeenCalled()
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

      // Reload with same manifest hash: only manifest.json is checked, 0 .dat.gz fetches, 0 decompressions.
      requestedUrls.length = 0
      tracked.reset()
      const second = await buildBrowserTokenizer(DICT_ROOT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(second)
      expect(requestedUrls).toEqual([`${DICT_ROOT_URL}manifest.json`])
      expect(tracked.getCalls()).toBe(0)

      // Rotate manifest hash: stale entries for old hash are deleted and new hash entries are cached.
      const nextHash = 'fedcba9876543210'
      activeHash = nextHash
      requestedUrls.length = 0
      tracked.reset()
      const third = await buildBrowserTokenizer(DICT_ROOT_URL, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        decompressionStreamCtor: tracked.Ctor,
        indexedDB: idb.factory,
      })
      await flushPendingDictionaryCacheWrites()
      await expectSameTokens(third)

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
      const readingOffsetsStart = 32
      const postingOffsetsStart = readingOffsetsStart + (readingCount + 1) * 4
      const postingsStart = postingOffsetsStart + (readingCount + 1) * 4
      const dictLen = (tokenizer as unknown as { token_info_dictionary: { dictionary: { buffer: Uint8Array } } })
        .token_info_dictionary.dictionary.buffer.length

      const indexKey = `${DICT_HASH}/${LEXICON_INDEX_CACHE_FILENAME}`
      const sampleReadings = ['かんじ', 'にほん', 'ひき', 'やぼったい']
      const sampleKana = ['わたしはにほんごがすきです', 'かんじをべんきょうしています']

      const mutateCases: Array<{
        name: string
        expectRejectedOnRead: boolean
        mutate: (buf: ArrayBuffer) => void
      }> = [
        {
          name: 'unordered internal readingOffsets',
          expectRejectedOnRead: true,
          mutate: (buf) => {
            const ro = new Uint32Array(buf, readingOffsetsStart, readingCount + 1)
            const tmp = ro[10]!
            ro[10] = ro[11]!
            ro[11] = tmp
          },
        },
        {
          name: 'unordered internal postingOffsets',
          expectRejectedOnRead: true,
          mutate: (buf) => {
            const po = new Uint32Array(buf, postingOffsetsStart, readingCount + 1)
            const tmp = po[10]!
            po[10] = po[11]!
            po[11] = tmp
          },
        },
        {
          name: 'misaligned posting record offset',
          expectRejectedOnRead: true,
          mutate: (buf) => {
            const postings = new Uint32Array(buf, postingsStart, postingCount)
            postings[0] = postings[0]! + 1
          },
        },
        {
          name: 'aligned out-of-range posting record offset',
          expectRejectedOnRead: false,
          mutate: (buf) => {
            const postings = new Uint32Array(buf, postingsStart, postingCount)
            postings[0] = Math.ceil(dictLen / 10) * 10
          },
        },
      ]

      for (const testCase of mutateCases) {
        const corrupt = validIndex.slice(0)
        testCase.mutate(corrupt)
        idb.stores.get('buffers')?.set(indexKey, corrupt)

        let rebuiltCount = 0
        const cached = await readCachedLexiconIndex(DICT_HASH, { indexedDB: idb.factory })
        await flushPendingDictionaryCacheWrites()

        if (testCase.expectRejectedOnRead) {
          expect(cached, `${testCase.name} should be rejected by readCachedLexiconIndex`).toBeUndefined()
          expect(idb.stores.get('buffers')?.has(indexKey), `${testCase.name} should be evicted`).toBe(false)
        }

        let lex
        if (cached) {
          try {
            lex = kuromojiLexiconFromIndex(tokenizer, cached)
          } catch {
            // Expected fallback to rebuild on out-of-range posting reference.
          }
        }
        if (!lex) {
          rebuiltCount++
          const rebuilt = await kuromojiLexiconWithIndexAsync(tokenizer)
          lex = rebuilt.lexicon
          await writeCachedLexiconIndex(DICT_HASH, rebuilt.serializeIndex(), { indexedDB: idb.factory })
          await flushPendingDictionaryCacheWrites()
        }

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
  })
})
