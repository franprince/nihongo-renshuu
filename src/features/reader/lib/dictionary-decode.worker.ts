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

async function handleLoadGlosses(
  request: Extract<DictionaryDecodeWorkerRequest, { type: 'loadGlosses' }>,
): Promise<void> {
  const stream: ActiveStream = {
    controller: new AbortController(),
    cancelled: false,
  }
  activeStreams.set(request.id, stream)

  try {
    const response = await fetch(request.url, { signal: stream.controller.signal })
    if (stream.cancelled) return
    if (!response.ok) {
      const filename = request.url.split('?')[0]?.split('/').pop() || request.url
      throw new Error(`Could not load ${filename} (${response.status})`)
    }

    const parsed: unknown = await response.json()
    if (stream.cancelled) return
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
    if (stream.cancelled) return

    const typedGlosses = glosses as PreNormalizedWordGlosses[]
    const batchSize = normalizeBatchSize(request.batchSize)
    for (let offset = 0; offset < typedGlosses.length; offset += batchSize) {
      if (stream.cancelled) return
      const batch = typedGlosses.slice(offset, offset + batchSize)
      workerScope.postMessage({
        type: 'glossBatch',
        id: request.id,
        offset,
        glosses: batch,
      })
      await waitForAck(stream)
      if (stream.cancelled) return
    }

    workerScope.postMessage({ type: 'done', id: request.id, total: typedGlosses.length })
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
