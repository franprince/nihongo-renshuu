/** Dedicated module Web Worker for off-thread reader dictionary fetch, JSON.parse, and batched streaming. */

/** [kanji, kana, senses, flags, jlpt, search-only spellings]; see scripts/reader/build-data.mjs. */
export type RawWord = [string[], string[], [string[], string[], string[]][], number, string, string[]?]

export const DEFAULT_DICTIONARY_BATCH_SIZE = 1500

export type DictionaryDecodeWorkerRequest =
  | { type: 'load'; id: number; url: string; batchSize?: number }
  | { type: 'ack'; id: number }
  | { type: 'cancel'; id: number }

export type DictionaryDecodeWorkerResponse =
  | { type: 'ready' }
  | { type: 'batch'; id: number; words: RawWord[] }
  | { type: 'done'; id: number; total: number }
  | { type: 'error'; id: number; message: string }

type WorkerScope = {
  onmessage: ((event: MessageEvent<DictionaryDecodeWorkerRequest>) => void) | null
  postMessage: (message: DictionaryDecodeWorkerResponse) => void
}

type ActiveStream = {
  controller: AbortController
  cancelled: boolean
  resolveAck?: () => void
}

const workerScope = self as unknown as WorkerScope
const activeStreams = new Map<number, ActiveStream>()

function normalizeBatchSize(batchSize?: number): number {
  if (typeof batchSize === 'number' && Number.isFinite(batchSize) && batchSize >= 1) {
    return Math.floor(batchSize)
  }
  return DEFAULT_DICTIONARY_BATCH_SIZE
}

function waitForAck(stream: ActiveStream): Promise<void> {
  if (stream.cancelled) return Promise.resolve()
  return new Promise<void>((resolve) => {
    stream.resolveAck = resolve
  })
}

async function handleLoad(request: Extract<DictionaryDecodeWorkerRequest, { type: 'load' }>): Promise<void> {
  const stream: ActiveStream = {
    controller: new AbortController(),
    cancelled: false,
  }
  activeStreams.set(request.id, stream)

  try {
    const response = await fetch(request.url, { signal: stream.controller.signal })
    if (stream.cancelled) return
    if (!response.ok) {
      const filename = request.url.split('/').pop() || request.url
      throw new Error(`Could not load ${filename} (${response.status})`)
    }

    const parsed: unknown = await response.json()
    if (stream.cancelled) return
    if (!Array.isArray(parsed)) {
      throw new Error('Invalid dictionary payload: expected JSON array')
    }

    const words = parsed as RawWord[]
    const batchSize = normalizeBatchSize(request.batchSize)
    for (let offset = 0; offset < words.length; offset += batchSize) {
      if (stream.cancelled) return
      const batch = words.slice(offset, offset + batchSize)
      workerScope.postMessage({ type: 'batch', id: request.id, words: batch })
      await waitForAck(stream)
      if (stream.cancelled) return
    }

    workerScope.postMessage({ type: 'done', id: request.id, total: words.length })
  } catch (err) {
    if (stream.cancelled) return
    const message = err instanceof Error ? err.message : String(err)
    workerScope.postMessage({ type: 'error', id: request.id, message })
  } finally {
    stream.resolveAck = undefined
    if (activeStreams.get(request.id) === stream) {
      activeStreams.delete(request.id)
    }
  }
}

workerScope.onmessage = (event: MessageEvent<DictionaryDecodeWorkerRequest>) => {
  const message = event.data
  if (!message) return

  if (message.type === 'load') {
    void handleLoad(message)
    return
  }

  const stream = activeStreams.get(message.id)
  if (!stream) return

  if (message.type === 'ack') {
    const resume = stream.resolveAck
    stream.resolveAck = undefined
    resume?.()
    return
  }

  if (message.type === 'cancel') {
    stream.cancelled = true
    activeStreams.delete(message.id)
    try {
      stream.controller.abort()
    } catch {
      /* ignore abort errors */
    }
    const resume = stream.resolveAck
    stream.resolveAck = undefined
    resume?.()
  }
}

workerScope.postMessage({ type: 'ready' })
