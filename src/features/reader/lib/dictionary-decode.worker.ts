/** Dedicated module Web Worker for off-thread reader dictionary fetch, JSON.parse, and batched streaming. */

import {
  DEFAULT_DICTIONARY_BATCH_SIZE,
  getGlossBoundaryIndices,
  type DictionaryDecodeWorkerRequest,
  type DictionaryDecodeWorkerResponse,
  type PreNormalizedWordGlosses,
  type RawWord,
} from './dictionary-protocol'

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

async function streamBatches<T>(
  stream: ActiveStream,
  items: T[],
  batchSize: number | undefined,
  buildMessage: (batch: T[], offset: number) => DictionaryDecodeWorkerResponse,
): Promise<boolean> {
  const size = normalizeBatchSize(batchSize)
  for (let offset = 0; offset < items.length; offset += size) {
    if (stream.cancelled) return false
    const batch = items.slice(offset, offset + size)
    workerScope.postMessage(buildMessage(batch, offset))
    await waitForAck(stream)
    if (stream.cancelled) return false
  }
  return !stream.cancelled
}

async function runJsonStream(
  id: number,
  url: string,
  stripQuery: boolean,
  onParsed: (parsed: unknown, stream: ActiveStream) => Promise<number | undefined>,
): Promise<void> {
  const stream: ActiveStream = {
    controller: new AbortController(),
    cancelled: false,
  }
  activeStreams.set(id, stream)

  try {
    const response = await fetch(url, { signal: stream.controller.signal })
    if (stream.cancelled) return
    if (!response.ok) {
      const pathPart = stripQuery ? url.split('?')[0] : url
      const filename = pathPart?.split('/').pop() || url
      throw new Error(`Could not load ${filename} (${response.status})`)
    }

    const parsed: unknown = await response.json()
    if (stream.cancelled) return

    const total = await onParsed(parsed, stream)
    if (stream.cancelled || total === undefined) return

    workerScope.postMessage({ type: 'done', id, total })
  } catch (err) {
    if (stream.cancelled) return
    const message = err instanceof Error ? err.message : String(err)
    workerScope.postMessage({ type: 'error', id, message })
  } finally {
    stream.resolveAck = undefined
    if (activeStreams.get(id) === stream) {
      activeStreams.delete(id)
    }
  }
}

async function handleLoad(request: Extract<DictionaryDecodeWorkerRequest, { type: 'load' }>): Promise<void> {
  await runJsonStream(request.id, request.url, false, async (parsed, stream) => {
    if (!Array.isArray(parsed)) {
      throw new Error('Invalid dictionary payload: expected JSON array')
    }

    const words = parsed as RawWord[]
    const completed = await streamBatches(stream, words, request.batchSize, (batch) => ({
      type: 'batch',
      id: request.id,
      words: batch,
    }))
    return completed ? words.length : undefined
  })
}

async function handleLoadGlosses(
  request: Extract<DictionaryDecodeWorkerRequest, { type: 'loadGlosses' }>,
): Promise<void> {
  await runJsonStream(request.id, request.url, true, async (parsed, stream) => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid gloss payload: expected JSON object')
    }

    const { source, glosses } = parsed as { source?: unknown; glosses?: unknown }
    if (typeof source !== 'string' || source !== request.expectedSource) {
      throw new Error('Invalid gloss payload: source digest mismatch')
    }
    if (!Array.isArray(glosses) || glosses.length !== request.expectedCount) {
      throw new Error('Invalid gloss payload: gloss count mismatch')
    }

    const samples = getGlossBoundaryIndices(glosses.length).map((index) => ({
      index,
      entry: glosses[index],
    }))
    workerScope.postMessage({
      type: 'glossMeta',
      id: request.id,
      total: glosses.length,
      samples,
    })
    await waitForAck(stream)
    if (stream.cancelled) return undefined

    const typedGlosses = glosses as PreNormalizedWordGlosses[]
    const completed = await streamBatches(stream, typedGlosses, request.batchSize, (batch, offset) => ({
      type: 'glossBatch',
      id: request.id,
      offset,
      glosses: batch,
    }))
    return completed ? typedGlosses.length : undefined
  })
}

workerScope.onmessage = (event: MessageEvent<DictionaryDecodeWorkerRequest>) => {
  const message = event.data
  if (!message) return

  if (message.type === 'load') {
    void handleLoad(message)
    return
  }

  if (message.type === 'loadGlosses') {
    void handleLoadGlosses(message)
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
