import type { IpadicFeatures } from 'kuromoji'
import type { Phrase } from './convert'
import {
  buildReaderDataPath,
  getConfiguredReaderDataHash,
  resetReaderDataHashForTests,
  resolveReaderDataHash,
} from './data-url'

// kuromoji runs in a worker: building its dictionary takes a moment and
// would otherwise block typing. The worker also converts kana to kanji for the input method.
type Reply = { id: number; tokens?: IpadicFeatures[]; phrases?: Phrase[]; error?: string }
type PendingRequest = {
  resolve: (reply: Reply) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const DEFAULT_TIMEOUT_MS = 30_000
let requestTimeoutMs = DEFAULT_TIMEOUT_MS
let worker: Worker | undefined
let nextId = 0
const pending = new Map<number, PendingRequest>()

function failWorker(reason: Error) {
  const broken = worker
  worker = undefined
  try {
    broken?.terminate()
  } catch {
    /* worker already terminated */
  }
  const entries = [...pending.values()]
  pending.clear()
  for (const entry of entries) {
    clearTimeout(entry.timer)
    entry.reject(reason)
  }
}

/** Overrides the worker request timeout (for tests). Pass undefined to restore default. */
export function setTokenizerTimeoutForTests(ms?: number) {
  requestTimeoutMs = ms ?? DEFAULT_TIMEOUT_MS
}

/** Terminates and clears the cached worker (for tests). */
export function resetTokenizerForTests() {
  configuredDictHash = undefined
  resetReaderDataHashForTests()
  failWorker(new Error('Text analyzer worker reset'))
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./tokenizer.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const p = pending.get(e.data.id)
      if (!p) return
      pending.delete(e.data.id)
      clearTimeout(p.timer)
      if (e.data.error) p.reject(new Error(e.data.error))
      else p.resolve(e.data)
    }
    worker.onerror = (e: ErrorEvent) => {
      e.preventDefault?.()
      failWorker(new Error(e.message || 'Text analyzer worker failed'))
    }
    worker.onmessageerror = () => {
      failWorker(new Error('Text analyzer worker returned an unreadable response'))
    }
  }
  return worker
}

const DICT_HASH_RE = /^[a-f0-9]{8,64}$/i
let configuredDictHash: string | undefined

/** Configures the pre-resolved Kuromoji dictionary hash for the worker. */
export function setReaderDictHash(hash?: string) {
  configuredDictHash = typeof hash === 'string' && DICT_HASH_RE.test(hash) ? hash : undefined
}

function getReaderDictHash(): string | undefined {
  if (configuredDictHash) return configuredDictHash
  const hash = process.env.NEXT_PUBLIC_READER_DICT_HASH
  return typeof hash === 'string' && DICT_HASH_RE.test(hash) ? hash : undefined
}

function send(
  message: { text?: string; convert?: string; lexicon?: boolean; imeCommonUrl?: string },
  target?: Worker,
): Promise<Reply> {
  const id = nextId++
  const dictHash = getReaderDictHash()
  const dicPath = new URL(dictHash ? `/reader/dict/${dictHash}/` : '/reader/dict/', location.href).href
  return new Promise((resolve, reject) => {
    let instance: Worker
    try {
      instance = target ?? getWorker()
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }
    const timer = setTimeout(() => {
      failWorker(new Error('Text analyzer timed out'))
    }, requestTimeoutMs)
    pending.set(id, { resolve, reject, timer })
    try {
      instance.postMessage({ id, dicPath, ...(dictHash ? { dictHash } : {}), ...message })
    } catch (err) {
      failWorker(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

function sendLexicon(convert?: string): Promise<Reply> {
  const dispatch = (hash?: string) => {
    const imeCommonUrl = new URL(buildReaderDataPath('ime-common.json', hash), location.href).href
    return send({ lexicon: true, imeCommonUrl, ...(convert !== undefined ? { convert } : {}) })
  }
  const configuredHash = getConfiguredReaderDataHash()
  if (configuredHash) return dispatch(configuredHash)
  return resolveReaderDataHash().then(dispatch)
}

/** Starts loading the tokenizer dictionary ahead of the first request. */
export const warmUp = () => send({}).then(() => undefined)
export const tokenize = (text: string) => send({ text }).then((r) => r.tokens ?? [])
/** Starts building the kana-to-kanji index ahead of the first conversion. */
export const prepareConversion = () => sendLexicon().then(() => undefined)
/** Converts kana into phrases with their candidate spellings. */
export const convertKana = (kana: string) => sendLexicon(kana).then((r) => r.phrases ?? [])
