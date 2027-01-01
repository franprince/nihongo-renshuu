import * as fflate from 'fflate'
import type { IpadicFeatures, Tokenizer as KuromojiTokenizer } from 'kuromoji'
import Tokenizer from 'kuromoji/src/Tokenizer'
import DictionaryLoader from 'kuromoji/src/loader/DictionaryLoader'
import { isValidLexiconIndexBuffer, isValidLexiconIndexHeader } from './lexicon'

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

const KUROMOJI_DICT_FILES = [
  'base.dat.gz',
  'cc.dat.gz',
  'check.dat.gz',
  'tid.dat.gz',
  'tid_map.dat.gz',
  'tid_pos.dat.gz',
  'unk.dat.gz',
  'unk_char.dat.gz',
  'unk_compat.dat.gz',
  'unk_invoke.dat.gz',
  'unk_map.dat.gz',
  'unk_pos.dat.gz',
] as const

const KUROMOJI_DICT_FILES_WITH_LEXICON = [...KUROMOJI_DICT_FILES, LEXICON_INDEX_CACHE_FILENAME] as const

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
  includeLexiconIndex?: boolean
}

export interface LexiconIndexCacheOptions {
  indexedDB?: IDBFactory | null
}

export interface BrowserTokenizerResult {
  tokenizer: KuromojiTokenizer<IpadicFeatures>
  dictHash: string | undefined
  lexiconIndex?: ArrayBuffer
}

interface DictionaryManifest {
  hash?: unknown
  basePath?: unknown
}

interface ResolvedDictionaryTarget {
  assetDicPath: string
  hash: string | undefined
  manifestRootPath?: string
}

class DictionaryFetchError extends Error {
  readonly status: number

  constructor(filename: string, status: number, statusText: string) {
    super(`Failed to fetch dictionary ${filename}: HTTP ${status} ${statusText}`.trim())
    this.name = 'DictionaryFetchError'
    this.status = status
  }
}

interface PreloadedDictionaryCache {
  activeHash: string | undefined
  buffers: Map<string, ArrayBuffer>
  invalidKeys: string[]
}

interface DictionaryBufferCache {
  getMany(hash: string, filenames: readonly string[]): Promise<PreloadedDictionaryCache>
  commitHashBuffers(
    hash: string,
    buffers: Map<string, ArrayBuffer>,
    options: { pruneAndSetActiveHash: boolean; deleteKeys?: readonly string[] },
  ): Promise<void>
  getActiveHash(): Promise<string | undefined>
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
  if (filename === LEXICON_INDEX_CACHE_FILENAME) return isValidLexiconIndexHeader(value)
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

  const getActiveHash = async (): Promise<string | undefined> => {
    const value = await readStoreValue(DICT_META_STORE, ACTIVE_HASH_META_KEY)
    return typeof value === 'string' && HASH_VALUE_RE.test(value) ? value : undefined
  }

  return {
    async getMany(hash: string, filenames: readonly string[]): Promise<PreloadedDictionaryCache> {
      const empty = (): PreloadedDictionaryCache => ({
        activeHash: undefined,
        buffers: new Map(),
        invalidKeys: [],
      })
      const db = await openDb()
      if (!db) return empty()
      return new Promise<PreloadedDictionaryCache>((resolve) => {
        const buffers = new Map<string, ArrayBuffer>()
        const invalidKeys: string[] = []
        let activeHash: string | undefined
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined

        const snapshot = (): PreloadedDictionaryCache => ({
          activeHash,
          buffers: new Map(buffers),
          invalidKeys: [...invalidKeys],
        })

        const finish = (result: PreloadedDictionaryCache) => {
          if (settled) return
          settled = true
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          resolve(result)
        }

        const resetTimer = () => {
          if (settled) return
          if (timer !== undefined) clearTimeout(timer)
          timer = setTimeout(() => finish(snapshot()), IDB_OP_TIMEOUT_MS)
        }

        try {
          const tx = db.transaction([DICT_BUFFERS_STORE, DICT_META_STORE], 'readonly')
          const buffersStore = tx.objectStore(DICT_BUFFERS_STORE)
          const metaStore = tx.objectStore(DICT_META_STORE)
          let remaining = filenames.length + 1
          const onRequestDone = () => {
            if (settled) return
            remaining--
            if (remaining === 0) {
              finish(snapshot())
              return
            }
            resetTimer()
          }

          tx.onabort = () => finish(snapshot())
          tx.onerror = () => finish(snapshot())

          resetTimer()

          const metaReq = metaStore.get(ACTIVE_HASH_META_KEY)
          metaReq.onsuccess = () => {
            if (settled) return
            const value = metaReq.result
            if (typeof value === 'string' && HASH_VALUE_RE.test(value)) {
              activeHash = value
            }
            onRequestDone()
          }
          metaReq.onerror = onRequestDone

          for (const filename of filenames) {
            const key = `${hash}/${filename}`
            const req = buffersStore.get(key)
            req.onsuccess = () => {
              if (settled) return
              const raw = req.result
              if (raw !== undefined) {
                if (isValidDictionaryBuffer(filename, raw)) {
                  buffers.set(filename, raw)
                } else {
                  invalidKeys.push(key)
                }
              }
              onRequestDone()
            }
            req.onerror = onRequestDone
          }
        } catch {
          finish(snapshot())
        }
      })
    },

    commitHashBuffers(
      hash: string,
      buffers: Map<string, ArrayBuffer>,
      options: { pruneAndSetActiveHash: boolean; deleteKeys?: readonly string[] },
    ): Promise<void> {
      const { pruneAndSetActiveHash, deleteKeys = [] } = options
      if (!pruneAndSetActiveHash && buffers.size === 0 && deleteKeys.length === 0) {
        return Promise.resolve()
      }
      const prefix = `${hash}/`
      const storeNames = pruneAndSetActiveHash ? [DICT_BUFFERS_STORE, DICT_META_STORE] : DICT_BUFFERS_STORE

      return runWriteTx(storeNames, (tx, settle) => {
        const buffersStore = tx.objectStore(DICT_BUFFERS_STORE)
        const deleteUnusedInvalidKeys = () => {
          for (const key of deleteKeys) {
            const filename = key.startsWith(prefix) ? key.slice(prefix.length) : undefined
            if (!filename || !buffers.has(filename)) {
              buffersStore.delete(key)
            }
          }
        }
        const writeFetchedBuffers = () => {
          for (const [filename, buffer] of buffers) {
            const req = buffersStore.put(buffer, `${prefix}${filename}`)
            req.onerror = settle
          }
        }

        if (pruneAndSetActiveHash) {
          const metaStore = tx.objectStore(DICT_META_STORE)
          const keysReq = buffersStore.getAllKeys()
          keysReq.onsuccess = () => {
            const keys = Array.isArray(keysReq.result) ? keysReq.result : []
            for (const key of keys) {
              if (typeof key !== 'string' || !key.startsWith(prefix)) {
                buffersStore.delete(key)
              }
            }
            deleteUnusedInvalidKeys()
            writeFetchedBuffers()
            metaStore.put(hash, ACTIVE_HASH_META_KEY)
          }
          keysReq.onerror = settle
          return
        }

        deleteUnusedInvalidKeys()
        writeFetchedBuffers()
      })
    },

    getActiveHash,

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

function getManifestRootPath(normalizedDicPath: string, hash: string): string {
  const hashSuffix = `/${hash}/`
  if (normalizedDicPath.toLowerCase().endsWith(hashSuffix.toLowerCase())) {
    return normalizedDicPath.slice(0, normalizedDicPath.length - hash.length - 1)
  }
  return normalizedDicPath
}

async function fetchManifestTarget(
  rootDicPath: string,
  fetchImpl: typeof fetch,
): Promise<{ assetDicPath: string; hash: string } | undefined> {
  const normalizedRoot = ensureTrailingSlash(normalizeUrl(rootDicPath))
  const manifestUrl = `${normalizedRoot}manifest.json`
  const response = await fetchImpl(manifestUrl)
  if (!response.ok) return undefined
  const manifest = (await response.json()) as DictionaryManifest
  if (typeof manifest?.hash === 'string' && HASH_VALUE_RE.test(manifest.hash)) {
    const assetDicPath =
      typeof manifest.basePath === 'string' && manifest.basePath.length > 0
        ? ensureTrailingSlash(new URL(manifest.basePath, normalizedRoot).href)
        : `${normalizedRoot}${manifest.hash}/`
    return { assetDicPath, hash: manifest.hash }
  }
  return undefined
}

async function resolveDictionaryTarget(
  dicPath: string,
  fetchImpl: typeof fetch,
  cache: DictionaryBufferCache | undefined,
  explicitHash?: string,
): Promise<ResolvedDictionaryTarget> {
  const normalizedDicPath = ensureTrailingSlash(normalizeUrl(dicPath))

  if (explicitHash && HASH_VALUE_RE.test(explicitHash)) {
    return {
      assetDicPath: normalizedDicPath,
      hash: explicitHash,
      manifestRootPath: getManifestRootPath(normalizedDicPath, explicitHash),
    }
  }

  const hashMatch = HASH_SEGMENT_RE.exec(normalizedDicPath)
  if (hashMatch?.[1]) {
    return {
      assetDicPath: normalizedDicPath,
      hash: hashMatch[1],
      manifestRootPath: getManifestRootPath(normalizedDicPath, hashMatch[1]),
    }
  }

  try {
    const manifestTarget = await fetchManifestTarget(normalizedDicPath, fetchImpl)
    if (manifestTarget) {
      return manifestTarget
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
  preloadedBuffers?: ReadonlyMap<string, ArrayBuffer>,
  fetchedBuffers?: Map<string, ArrayBuffer>,
  onCacheHit?: () => void,
): Promise<ArrayBuffer> {
  const url = normalizeUrl(rawUrl)
  const filename = filenameFromUrl(url)

  const cached = preloadedBuffers?.get(filename)
  if (cached) {
    onCacheHit?.()
    return cached
  }

  const response = await fetchImpl(url)
  if (!response.ok) {
    throw new DictionaryFetchError(filename, response.status, response.statusText)
  }
  const buffer = await decompressResponse(response, decompressionStreamCtor, gunzipFallback)

  fetchedBuffers?.set(filename, buffer)

  return buffer
}

function loadTokenizerFromPath(
  assetDicPath: string,
  fetchImpl: typeof fetch,
  decompressionStreamCtor: typeof DecompressionStream | undefined,
  gunzipFallback: (data: Uint8Array) => Uint8Array,
  preloadedBuffers?: ReadonlyMap<string, ArrayBuffer>,
  fetchedBuffers?: Map<string, ArrayBuffer>,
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
        preloadedBuffers,
        fetchedBuffers,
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
  const cache = getIndexedDbCache(idbFactory)
  const preloaded = await cache.getMany(dictHash, [LEXICON_INDEX_CACHE_FILENAME])
  if (preloaded.invalidKeys.length > 0) {
    trackCacheOp(
      cache.commitHashBuffers(dictHash, new Map(), {
        pruneAndSetActiveHash: false,
        deleteKeys: preloaded.invalidKeys,
      }),
    )
  }
  return preloaded.buffers.get(LEXICON_INDEX_CACHE_FILENAME)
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
  const op = getIndexedDbCache(idbFactory).commitHashBuffers(
    dictHash,
    new Map([[LEXICON_INDEX_CACHE_FILENAME, buffer]]),
    { pruneAndSetActiveHash: false },
  )
  trackCacheOp(op)
  return op.catch(() => undefined)
}

/** Evicts a cached compact IPADIC reading index from IndexedDB under the given dictionary hash. */
export function evictCachedLexiconIndex(
  dictHash: string,
  options: LexiconIndexCacheOptions = {},
): Promise<void> {
  if (!dictHash || !HASH_VALUE_RE.test(dictHash)) {
    return Promise.resolve()
  }
  const idbFactory = resolveIndexedDbFactory(options)
  if (!idbFactory) return Promise.resolve()
  const op = getIndexedDbCache(idbFactory).commitHashBuffers(dictHash, new Map(), {
    pruneAndSetActiveHash: false,
    deleteKeys: [`${dictHash}/${LEXICON_INDEX_CACHE_FILENAME}`],
  })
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

  const initialTarget = await resolveDictionaryTarget(dicPath, fetchImpl, cache, options.dictHash)

  const filenamesToPreload = options.includeLexiconIndex
    ? KUROMOJI_DICT_FILES_WITH_LEXICON
    : KUROMOJI_DICT_FILES

  const loadTarget = async (
    target: ResolvedDictionaryTarget,
    allowManifestFallback: boolean,
  ): Promise<BrowserTokenizerResult> => {
    const preloaded = cache && target.hash ? await cache.getMany(target.hash, filenamesToPreload) : undefined
    const fetchedBuffers = cache && target.hash ? new Map<string, ArrayBuffer>() : undefined

    try {
      const { tokenizer } = await loadTokenizerFromPath(
        target.assetDicPath,
        fetchImpl,
        decompressionStreamCtor,
        gunzipFallback,
        preloaded?.buffers,
        fetchedBuffers,
      )
      if (cache && target.hash && preloaded && fetchedBuffers) {
        const pruneAndSetActiveHash = preloaded.activeHash !== target.hash
        if (pruneAndSetActiveHash || fetchedBuffers.size > 0 || preloaded.invalidKeys.length > 0) {
          trackCacheOp(
            cache.commitHashBuffers(target.hash, fetchedBuffers, {
              pruneAndSetActiveHash,
              deleteKeys: preloaded.invalidKeys,
            }),
          )
        }
      }
      const lexiconIndex = options.includeLexiconIndex
        ? preloaded?.buffers.get(LEXICON_INDEX_CACHE_FILENAME)
        : undefined
      return {
        tokenizer,
        dictHash: target.hash,
        ...(lexiconIndex ? { lexiconIndex } : {}),
      }
    } catch (failure) {
      const { err, usedCache } = failure as { err: unknown; usedCache: boolean }

      if (
        allowManifestFallback &&
        target.manifestRootPath &&
        err instanceof DictionaryFetchError &&
        err.status === 404
      ) {
        let manifestTarget: { assetDicPath: string; hash: string } | undefined
        try {
          manifestTarget = await fetchManifestTarget(target.manifestRootPath, fetchImpl)
        } catch {
          manifestTarget = undefined
        }
        if (
          manifestTarget &&
          (manifestTarget.hash !== target.hash || manifestTarget.assetDicPath !== target.assetDicPath)
        ) {
          return loadTarget(manifestTarget, false)
        }
      }

      if (usedCache && cache && target.hash) {
        // Cached payload failed to parse inside kuromoji; evict corrupt entries and retry from network once.
        trackCacheOp(cache.clearHash(target.hash))
        try {
          const { tokenizer } = await loadTokenizerFromPath(
            target.assetDicPath,
            fetchImpl,
            decompressionStreamCtor,
            gunzipFallback,
            undefined,
            undefined,
          )
          return { tokenizer, dictHash: target.hash }
        } catch (retryFailure) {
          throw (retryFailure as { err: unknown }).err
        }
      }
      throw err
    }
  }

  return loadTarget(initialTarget, true)
}

export async function buildBrowserTokenizer(
  dicPath: string,
  options: DictionaryLoaderOptions = {},
): Promise<KuromojiTokenizer<IpadicFeatures>> {
  const { tokenizer } = await buildBrowserTokenizerWithHash(dicPath, options)
  return tokenizer
}
