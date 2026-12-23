import * as fflate from 'fflate'
import type { IpadicFeatures, Tokenizer as KuromojiTokenizer } from 'kuromoji'
import Tokenizer from 'kuromoji/src/Tokenizer'
import DictionaryLoader from 'kuromoji/src/loader/DictionaryLoader'
import { isValidLexiconIndexBuffer } from './lexicon'

const GZIP_MAGIC_0 = 0x1f
const GZIP_MAGIC_1 = 0x8b

const DICT_IDB_NAME = 'nihongo-renshuu-kuromoji-dict'
const DICT_IDB_VERSION = 1
const DICT_BUFFERS_STORE = 'buffers'
const DICT_META_STORE = 'meta'
const ACTIVE_HASH_META_KEY = 'activeHash'
const IDB_OP_TIMEOUT_MS = 2_000

export const LEXICON_INDEX_CACHE_FILENAME = 'ime-lexicon-index-v1.bin'

const HASH_SEGMENT_RE = /\/([a-f0-9]{8,64})\/?$/i
const HASH_VALUE_RE = /^[a-f0-9]{8,64}$/i

const RECORD_ALIGN_FILES = new Set(['tid.dat.gz', 'unk.dat.gz'])
const NULL_TERM_FILES = new Set(['tid_pos.dat.gz', 'unk_pos.dat.gz', 'unk_invoke.dat.gz'])
const UINT32_ALIGN_FILES = new Set(['base.dat.gz', 'check.dat.gz', 'tid_map.dat.gz', 'unk_map.dat.gz', 'unk_compat.dat.gz'])
const INT16_ALIGN_FILES = new Set(['cc.dat.gz'])

const pendingCacheOps = new Set<Promise<void>>()

function trackCacheOp(op: Promise<void>): void {
  const tracked = op.catch(() => undefined).finally(() => {
    pendingCacheOps.delete(tracked)
  })
  pendingCacheOps.add(tracked)
}

/** Waits for any in-flight asynchronous IndexedDB cache writes or pruning operations to settle (for tests). */
export async function flushPendingDictionaryCacheWrites(): Promise<void> {
  while (pendingCacheOps.size > 0) {
    await Promise.all([...pendingCacheOps])
  }
}

export interface DictionaryLoaderOptions {
  fetchImpl?: typeof fetch
  decompressionStreamCtor?: typeof DecompressionStream | undefined
  gunzipFallback?: (data: Uint8Array) => Uint8Array
  indexedDB?: IDBFactory | null
  dictHash?: string
}

export interface LexiconIndexCacheOptions {
  indexedDB?: IDBFactory | null
}

export interface BrowserTokenizerResult {
  tokenizer: KuromojiTokenizer<IpadicFeatures>
  dictHash: string | undefined
}

interface DictionaryManifest {
  hash?: unknown
  basePath?: unknown
}

interface DictionaryBufferCache {
  get(hash: string, filename: string): Promise<ArrayBuffer | undefined>
  set(hash: string, filename: string, buffer: ArrayBuffer): Promise<void>
  getActiveHash(): Promise<string | undefined>
  syncActiveHashAndPrune(activeHash: string): Promise<void>
  clearHash(hash: string): Promise<void>
}

function normalizeUrl(url: string): string {
  // Node/Bun's built-in path.join collapses "http://" into "http:/" inside DictionaryLoader.
  return url.replace(/^(https?:)\/(?!\/)/i, '$1//')
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`
}

function filenameFromUrl(url: string): string {
  const clean = url.split(/[?#]/, 1)[0] ?? url
  return clean.split('/').pop() || clean
}

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer ||
    (typeof value === 'object' && value !== null && Object.prototype.toString.call(value) === '[object ArrayBuffer]')
  )
}

function isValidDictionaryBuffer(filename: string, value: unknown): value is ArrayBuffer {
  if (filename === LEXICON_INDEX_CACHE_FILENAME) return isValidLexiconIndexBuffer(value)
  if (!isArrayBuffer(value) || value.byteLength === 0) return false
  if (UINT32_ALIGN_FILES.has(filename)) return value.byteLength % 4 === 0
  if (INT16_ALIGN_FILES.has(filename)) return value.byteLength % 2 === 0
  if (RECORD_ALIGN_FILES.has(filename)) return value.byteLength % 10 === 0
  if (NULL_TERM_FILES.has(filename)) return new Uint8Array(value)[value.byteLength - 1] === 0
  return true
}

const indexedDbCacheByFactory = new WeakMap<IDBFactory, DictionaryBufferCache>()

function resolveIndexedDbFactory(options: { indexedDB?: IDBFactory | null }): IDBFactory | undefined {
  return 'indexedDB' in options
    ? (options.indexedDB ?? undefined)
    : typeof indexedDB !== 'undefined'
      ? indexedDB
      : undefined
}

function getIndexedDbCache(idb: IDBFactory): DictionaryBufferCache {
  let cache = indexedDbCacheByFactory.get(idb)
  if (!cache) {
    cache = createIndexedDbCache(idb)
    indexedDbCacheByFactory.set(idb, cache)
  }
  return cache
}

function withTimeout<T>(promise: Promise<T>, fallback: T, ms = IDB_OP_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(fallback)
    }, ms)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(fallback)
      },
    )
  })
}

function createIndexedDbCache(idb: IDBFactory): DictionaryBufferCache {
  let dbPromise: Promise<IDBDatabase | undefined> | undefined

  const openDb = (): Promise<IDBDatabase | undefined> => {
    if (dbPromise) return dbPromise
    const opening = withTimeout<IDBDatabase | undefined>(
      new Promise<IDBDatabase | undefined>((resolve) => {
        let settled = false
        const finish = (db: IDBDatabase | undefined) => {
          if (settled) return
          settled = true
          if (!db && dbPromise === opening) dbPromise = undefined
          resolve(db)
        }
        let req: IDBOpenDBRequest
        try {
          req = idb.open(DICT_IDB_NAME, DICT_IDB_VERSION)
        } catch {
          finish(undefined)
          return
        }
        req.onupgradeneeded = () => {
          try {
            const db = req.result
            if (!db.objectStoreNames.contains(DICT_BUFFERS_STORE)) {
              db.createObjectStore(DICT_BUFFERS_STORE)
            }
            if (!db.objectStoreNames.contains(DICT_META_STORE)) {
              db.createObjectStore(DICT_META_STORE)
            }
          } catch {
            // Transaction error handler will settle the open request.
          }
        }
        req.onblocked = () => finish(undefined)
        req.onerror = () => finish(undefined)
        req.onsuccess = () => {
          const db = req.result
          db.onversionchange = () => {
            try {
              db.close()
            } catch {
              /* ignore */
            }
            if (dbPromise === opening) dbPromise = undefined
          }
          db.onclose = () => {
            if (dbPromise === opening) dbPromise = undefined
          }
          finish(db)
        }
      }),
      undefined,
    ).then((db) => {
      if (!db && dbPromise === opening) dbPromise = undefined
      return db
    })
    dbPromise = opening
    return opening
  }

  const readStoreValue = async (storeName: string, key: string): Promise<unknown> => {
    const db = await openDb()
    if (!db) return undefined
    return withTimeout<unknown>(
      new Promise<unknown>((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readonly')
          const req = tx.objectStore(storeName).get(key)
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => resolve(undefined)
          tx.onabort = () => resolve(undefined)
        } catch {
          resolve(undefined)
        }
      }),
      undefined,
    )
  }

  const runWriteTx = async (
    storeNames: string | string[],
    run: (tx: IDBTransaction, settle: () => void) => void,
  ): Promise<void> => {
    const db = await openDb()
    if (!db) return
    await withTimeout<void>(
      new Promise<void>((resolve) => {
        const settle = () => resolve()
        try {
          const tx = db.transaction(storeNames, 'readwrite')
          tx.oncomplete = settle
          tx.onerror = settle
          tx.onabort = settle
          run(tx, settle)
        } catch {
          settle()
        }
      }),
      undefined,
    )
  }

  const pruneBuffersAndUpdateMeta = (
    shouldDeleteKey: (key: IDBValidKey) => boolean,
    updateMeta: (metaStore: IDBObjectStore) => void,
  ): Promise<void> =>
    runWriteTx([DICT_BUFFERS_STORE, DICT_META_STORE], (tx, settle) => {
      const buffersStore = tx.objectStore(DICT_BUFFERS_STORE)
      const metaStore = tx.objectStore(DICT_META_STORE)
      const keysReq = buffersStore.getAllKeys()
      keysReq.onsuccess = () => {
        const keys = Array.isArray(keysReq.result) ? keysReq.result : []
        for (const key of keys) {
          if (shouldDeleteKey(key)) {
            buffersStore.delete(key)
          }
        }
        updateMeta(metaStore)
      }
      keysReq.onerror = settle
    })

  const deleteKey = (key: string): Promise<void> =>
    runWriteTx(DICT_BUFFERS_STORE, (tx) => {
      tx.objectStore(DICT_BUFFERS_STORE).delete(key)
    })

  const getActiveHash = async (): Promise<string | undefined> => {
    const value = await readStoreValue(DICT_META_STORE, ACTIVE_HASH_META_KEY)
    return typeof value === 'string' && HASH_VALUE_RE.test(value) ? value : undefined
  }

  return {
    async get(hash: string, filename: string): Promise<ArrayBuffer | undefined> {
      const key = `${hash}/${filename}`
      const raw = await readStoreValue(DICT_BUFFERS_STORE, key)
      if (raw === undefined) return undefined
      if (!isValidDictionaryBuffer(filename, raw)) {
        trackCacheOp(deleteKey(key))
        return undefined
      }
      return raw
    },

    set(hash: string, filename: string, buffer: ArrayBuffer): Promise<void> {
      const key = `${hash}/${filename}`
      return runWriteTx(DICT_BUFFERS_STORE, (tx, settle) => {
        const req = tx.objectStore(DICT_BUFFERS_STORE).put(buffer, key)
        req.onerror = settle
      })
    },

    getActiveHash,

    async syncActiveHashAndPrune(activeHash: string): Promise<void> {
      const current = await getActiveHash()
      if (current === activeHash) return
      const prefix = `${activeHash}/`
      await pruneBuffersAndUpdateMeta(
        (key) => typeof key !== 'string' || !key.startsWith(prefix),
        (metaStore) => {
          metaStore.put(activeHash, ACTIVE_HASH_META_KEY)
        },
      )
    },

    clearHash(hash: string): Promise<void> {
      const prefix = `${hash}/`
      return pruneBuffersAndUpdateMeta(
        (key) => typeof key === 'string' && key.startsWith(prefix),
        (metaStore) => {
          metaStore.delete(ACTIVE_HASH_META_KEY)
        },
      )
    },
  }
}

async function resolveDictionaryTarget(
  dicPath: string,
  fetchImpl: typeof fetch,
  cache: DictionaryBufferCache | undefined,
  explicitHash?: string,
): Promise<{ assetDicPath: string; hash: string | undefined }> {
  const normalizedDicPath = ensureTrailingSlash(normalizeUrl(dicPath))

  if (explicitHash && HASH_VALUE_RE.test(explicitHash)) {
    return { assetDicPath: normalizedDicPath, hash: explicitHash }
  }

  const hashMatch = HASH_SEGMENT_RE.exec(normalizedDicPath)
  if (hashMatch?.[1]) {
    return { assetDicPath: normalizedDicPath, hash: hashMatch[1] }
  }

  const manifestUrl = `${normalizedDicPath}manifest.json`
  try {
    const response = await fetchImpl(manifestUrl)
    if (response.ok) {
      const manifest = (await response.json()) as DictionaryManifest
      if (typeof manifest?.hash === 'string' && HASH_VALUE_RE.test(manifest.hash)) {
        const assetDicPath =
          typeof manifest.basePath === 'string' && manifest.basePath.length > 0
            ? ensureTrailingSlash(new URL(manifest.basePath, normalizedDicPath).href)
            : `${normalizedDicPath}${manifest.hash}/`
        return { assetDicPath, hash: manifest.hash }
      }
    }
  } catch {
    // Offline or network failure while fetching manifest: reuse the last cached hash if available.
    const cachedHash = await cache?.getActiveHash()
    if (cachedHash) {
      return { assetDicPath: `${normalizedDicPath}${cachedHash}/`, hash: cachedHash }
    }
  }

  return { assetDicPath: normalizedDicPath, hash: undefined }
}

function toExactArrayBuffer(view: Uint8Array): ArrayBuffer {
  if (
    view.buffer instanceof ArrayBuffer &&
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength
  ) {
    return view.buffer
  }
  const copy = new Uint8Array(view.byteLength)
  copy.set(view)
  return copy.buffer
}

function concatChunks(chunks: Uint8Array[], totalLength: number): ArrayBuffer {
  if (chunks.length === 1) {
    return toExactArrayBuffer(chunks[0]!)
  }
  const out = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out.buffer
}

function hasGzipMagic(chunks: Uint8Array[]): boolean {
  let byte0: number | undefined
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.byteLength; i++) {
      if (byte0 === undefined) {
        byte0 = chunk[i]
      } else {
        return byte0 === GZIP_MAGIC_0 && chunk[i] === GZIP_MAGIC_1
      }
    }
  }
  return false
}

async function decompressResponse(
  response: Response,
  decompressionStreamCtor: typeof DecompressionStream | undefined,
  gunzipFallback: (data: Uint8Array) => Uint8Array,
): Promise<ArrayBuffer> {
  if (response.body && typeof decompressionStreamCtor === 'function') {
    const reader = response.body.getReader()
    const prefixChunks: Uint8Array[] = []
    let prefixBytes = 0
    let done = false

    while (prefixBytes < 2) {
      const next = await reader.read()
      if (next.done) {
        done = true
        break
      }
      if (next.value && next.value.byteLength > 0) {
        prefixChunks.push(next.value)
        prefixBytes += next.value.byteLength
      }
    }

    if (!hasGzipMagic(prefixChunks)) {
      const allChunks = [...prefixChunks]
      let totalBytes = prefixBytes
      while (!done) {
        const next = await reader.read()
        if (next.done) break
        if (next.value && next.value.byteLength > 0) {
          allChunks.push(next.value)
          totalBytes += next.value.byteLength
        }
      }
      return concatChunks(allChunks, totalBytes)
    }

    let prefixIndex = 0
    const rawStream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(controller) {
        if (prefixIndex < prefixChunks.length) {
          const chunk = prefixChunks[prefixIndex++]!
          controller.enqueue(chunk as Uint8Array<ArrayBuffer>)
          return
        }
        if (done) {
          controller.close()
          return
        }
        const next = await reader.read()
        if (next.done) {
          done = true
          controller.close()
          return
        }
        if (next.value && next.value.byteLength > 0) {
          controller.enqueue(next.value as Uint8Array<ArrayBuffer>)
        }
      },
      cancel(reason) {
        return reader.cancel(reason)
      },
    })

    const decompressedStream = rawStream.pipeThrough(new decompressionStreamCtor('gzip'))
    return new Response(decompressedStream).arrayBuffer()
  }

  const rawBuffer = await response.arrayBuffer()
  const bytes = new Uint8Array(rawBuffer)
  if (bytes.byteLength < 2 || bytes[0] !== GZIP_MAGIC_0 || bytes[1] !== GZIP_MAGIC_1) {
    return rawBuffer
  }

  if (typeof decompressionStreamCtor === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new decompressionStreamCtor('gzip'))
    return new Response(stream).arrayBuffer()
  }

  return toExactArrayBuffer(gunzipFallback(bytes))
}

async function fetchDictionaryFile(
  rawUrl: string,
  fetchImpl: typeof fetch,
  decompressionStreamCtor: typeof DecompressionStream | undefined,
  gunzipFallback: (data: Uint8Array) => Uint8Array,
  cache?: DictionaryBufferCache,
  dictHash?: string,
  onCacheHit?: () => void,
): Promise<ArrayBuffer> {
  const url = normalizeUrl(rawUrl)
  const filename = filenameFromUrl(url)

  if (cache && dictHash) {
    const cached = await cache.get(dictHash, filename)
    if (cached) {
      onCacheHit?.()
      return cached
    }
  }

  const response = await fetchImpl(url)
  if (!response.ok) {
    throw new Error(`Failed to fetch dictionary ${filename}: HTTP ${response.status} ${response.statusText}`.trim())
  }
  const buffer = await decompressResponse(response, decompressionStreamCtor, gunzipFallback)

  if (cache && dictHash) {
    trackCacheOp(cache.set(dictHash, filename, buffer))
  }

  return buffer
}

function loadTokenizerFromPath(
  assetDicPath: string,
  fetchImpl: typeof fetch,
  decompressionStreamCtor: typeof DecompressionStream | undefined,
  gunzipFallback: (data: Uint8Array) => Uint8Array,
  cache?: DictionaryBufferCache,
  dictHash?: string,
): Promise<{ tokenizer: KuromojiTokenizer<IpadicFeatures>; usedCache: boolean }> {
  return new Promise((resolve, reject) => {
    let finished = false
    let usedCache = false
    const finish = (err: unknown, build?: () => KuromojiTokenizer<IpadicFeatures>) => {
      if (finished) return
      finished = true
      if (err || !build) {
        reject({ err, usedCache })
        return
      }
      try {
        resolve({ tokenizer: build(), usedCache })
      } catch (buildErr) {
        reject({ err: buildErr, usedCache })
      }
    }
    const loader = new DictionaryLoader(assetDicPath)
    // DictionaryLoader.prototype.load detaches this.loadArrayBuffer, so avoid relying on `this`.
    loader.loadArrayBuffer = (url, callback) => {
      // kuromoji parses the buffer inside the callback; a throw there (e.g. a misaligned typed array)
      // would otherwise become an unhandled rejection and leave the build pending forever.
      fetchDictionaryFile(
        url,
        fetchImpl,
        decompressionStreamCtor,
        gunzipFallback,
        cache,
        dictHash,
        () => {
          usedCache = true
        },
      )
        .then(
          (buffer) => callback(null, buffer),
          (err) => callback(err),
        )
        .catch((err) => finish(err))
    }
    loader.load((err, dic) => finish(err, () => new Tokenizer(dic)))
  })
}

/** Reads and validates the cached compact IPADIC reading index for the active dictionary hash. */
export async function readCachedLexiconIndex(
  dictHash: string,
  options: LexiconIndexCacheOptions = {},
): Promise<ArrayBuffer | undefined> {
  if (!dictHash || !HASH_VALUE_RE.test(dictHash)) return undefined
  const idbFactory = resolveIndexedDbFactory(options)
  if (!idbFactory) return undefined
  return getIndexedDbCache(idbFactory).get(dictHash, LEXICON_INDEX_CACHE_FILENAME)
}

/** Persists a validated compact IPADIC reading index in IndexedDB under the active dictionary hash. */
export function writeCachedLexiconIndex(
  dictHash: string,
  buffer: ArrayBuffer,
  options: LexiconIndexCacheOptions = {},
): Promise<void> {
  if (!dictHash || !HASH_VALUE_RE.test(dictHash) || !isValidLexiconIndexBuffer(buffer)) {
    return Promise.resolve()
  }
  const idbFactory = resolveIndexedDbFactory(options)
  if (!idbFactory) return Promise.resolve()
  const op = getIndexedDbCache(idbFactory).set(dictHash, LEXICON_INDEX_CACHE_FILENAME, buffer)
  trackCacheOp(op)
  return op.catch(() => undefined)
}

export async function buildBrowserTokenizerWithHash(
  dicPath: string,
  options: DictionaryLoaderOptions = {},
): Promise<BrowserTokenizerResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const decompressionStreamCtor =
    'decompressionStreamCtor' in options
      ? options.decompressionStreamCtor
      : typeof DecompressionStream === 'function'
        ? DecompressionStream
        : undefined
  const gunzipFallback = options.gunzipFallback ?? fflate.gunzipSync
  const idbFactory = resolveIndexedDbFactory(options)
  const cache = idbFactory ? getIndexedDbCache(idbFactory) : undefined

  const { assetDicPath, hash } = await resolveDictionaryTarget(dicPath, fetchImpl, cache, options.dictHash)

  if (cache && hash) {
    trackCacheOp(cache.syncActiveHashAndPrune(hash))
  }

  try {
    const { tokenizer } = await loadTokenizerFromPath(
      assetDicPath,
      fetchImpl,
      decompressionStreamCtor,
      gunzipFallback,
      cache,
      hash,
    )
    return { tokenizer, dictHash: hash }
  } catch (failure) {
    const { err, usedCache } = failure as { err: unknown; usedCache: boolean }
    if (usedCache && cache && hash) {
      // Cached payload failed to parse inside kuromoji; evict corrupt entries and retry from network once.
      trackCacheOp(cache.clearHash(hash))
      try {
        const { tokenizer } = await loadTokenizerFromPath(
          assetDicPath,
          fetchImpl,
          decompressionStreamCtor,
          gunzipFallback,
          undefined,
          undefined,
        )
        return { tokenizer, dictHash: hash }
      } catch (retryFailure) {
        throw (retryFailure as { err: unknown }).err
      }
    }
    throw err
  }
}

export async function buildBrowserTokenizer(
  dicPath: string,
  options: DictionaryLoaderOptions = {},
): Promise<KuromojiTokenizer<IpadicFeatures>> {
  const { tokenizer } = await buildBrowserTokenizerWithHash(dicPath, options)
  return tokenizer
}
