/** Worker client for off-thread reader dictionary JSON parsing with pull-based batched streaming and fallback. */
import {
  DEFAULT_DICTIONARY_BATCH_SIZE,
  type DictionaryDecodeWorkerRequest,
  type DictionaryDecodeWorkerResponse,
  type RawWord,
} from './dictionary-decode.worker'

export { DEFAULT_DICTIONARY_BATCH_SIZE, type RawWord }

const DEFAULT_STARTUP_TIMEOUT_MS = 10_000
const DEFAULT_IDLE_TIMEOUT_MS = 15_000

export const canUseDefaultBrowserWorker = (): boolean =>
  typeof globalThis.Worker === 'function' &&
  typeof window !== 'undefined' &&
  !('happyDOM' in window)

function resolveDictionaryUrl(file: string): string {
  const path = `/reader/data/${file}`
  if (typeof location !== 'undefined' && location.href) {
    try {
      return new URL(path, location.href).href
    } catch {
      // Fall back to relative path when location.href cannot serve as a URL base (e.g. about:blank).
    }
  }
  return path
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const maybeUnref = (timer as { unref?: () => void }).unref
    if (typeof maybeUnref === 'function') maybeUnref.call(timer)
  }
}

export interface DictionaryWorkerDecoderOptions {
  /** Custom worker factory (primarily for tests). When omitted, uses the default browser module worker. */
  createWorker?: () => Worker
  /** Number of RawWord entries streamed per postMessage batch (default: 1500). */
  batchSize?: number
  /** Startup handshake timeout in milliseconds before falling back to main-thread fetch (default: 10000). */
  startupTimeoutMs?: number
  /** Idle termination timeout in milliseconds after all active streams finish (default: 15000). Set to 0 to disable. */
  idleTimeoutMs?: number
}

export interface DictionaryStreamHandlers {
  /** Indexes a streamed batch; return false to stop and cancel the stream (e.g. stale generation). */
  onBatch: (batch: RawWord[]) => Promise<boolean>
  /** Optional AbortSignal to cancel the in-flight stream cleanly. */
  signal?: AbortSignal
}

export interface DictionaryStreamResult {
  usedWorker: boolean
  count: number
  cancelled: boolean
}

export interface DictionaryWordDecoder {
  streamWords(file: string, handlers: DictionaryStreamHandlers): Promise<DictionaryStreamResult>
  cancelAll(): void
  terminate(): void
}

type PendingStream = {
  id: number
  onBatch: (batch: RawWord[]) => Promise<boolean>
  resolve: (result: DictionaryStreamResult) => void
  reject: (reason: Error) => void
  cleanup: () => void
  queue: Promise<void>
  settled: boolean
  count: number
}

export function createDictionaryWorkerDecoder(
  options: DictionaryWorkerDecoderOptions = {},
): DictionaryWordDecoder {
  const batchSize = options.batchSize ?? DEFAULT_DICTIONARY_BATCH_SIZE
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS

  let worker: Worker | undefined
  let ready = false
  let readyPromise: Promise<boolean> | undefined
  let resolveReady: ((ok: boolean) => void) | undefined
  let disabled = false
  let nextId = 1
  let startupTimer: ReturnType<typeof setTimeout> | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const activeStreams = new Map<number, PendingStream>()

  const clearTimers = () => {
    if (startupTimer !== undefined) {
      clearTimeout(startupTimer)
      startupTimer = undefined
    }
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
  }

  const scheduleIdleTermination = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
    if (!worker || activeStreams.size > 0 || idleTimeoutMs <= 0) return
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      if (activeStreams.size === 0) {
        terminateWorker()
      }
    }, idleTimeoutMs)
    unrefTimer(idleTimer)
  }

  const postToWorker = (instance: Worker | undefined, message: DictionaryDecodeWorkerRequest): boolean => {
    if (!instance || instance !== worker) return false
    try {
      instance.postMessage(message)
      return true
    } catch {
      return false
    }
  }

  const settleCancel = (entry: PendingStream, notifyWorker: boolean) => {
    if (entry.settled) return
    entry.settled = true
    activeStreams.delete(entry.id)
    entry.cleanup()
    if (notifyWorker) {
      postToWorker(worker, { type: 'cancel', id: entry.id })
    }
    entry.resolve({ usedWorker: true, count: entry.count, cancelled: true })
    scheduleIdleTermination()
  }

  const terminateWorker = (crashError?: Error) => {
    clearTimers()
    const current = worker
    worker = undefined
    ready = false
    readyPromise = undefined
    const pendingReady = resolveReady
    resolveReady = undefined
    pendingReady?.(false)

    if (current) {
      current.onmessage = null
      current.onerror = null
      current.onmessageerror = null
      try {
        current.terminate()
      } catch {
        /* worker already terminated */
      }
    }

    if (activeStreams.size > 0) {
      const error = crashError ?? new Error('Dictionary decode worker terminated')
      const entries = [...activeStreams.values()]
      activeStreams.clear()
      for (const entry of entries) {
        if (entry.settled) continue
        entry.settled = true
        entry.cleanup()
        entry.reject(error)
      }
    }
  }

  const ensureWorkerReady = (): Promise<boolean> => {
    if (disabled) return Promise.resolve(false)
    if (!options.createWorker && !canUseDefaultBrowserWorker()) {
      return Promise.resolve(false)
    }
    if (worker && ready) {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer)
        idleTimer = undefined
      }
      return Promise.resolve(true)
    }

    if (!worker) {
      try {
        worker = options.createWorker
          ? options.createWorker()
          : new Worker(new URL('./dictionary-decode.worker.ts', import.meta.url), { type: 'module' })
      } catch {
        disabled = true
        return Promise.resolve(false)
      }

      readyPromise = new Promise<boolean>((resolve) => {
        resolveReady = resolve
      })

      const current = worker
      if (startupTimeoutMs > 0) {
        startupTimer = setTimeout(() => {
          if (current !== worker || ready) return
          disabled = true
          terminateWorker()
        }, startupTimeoutMs)
        unrefTimer(startupTimer)
      }

      worker.onmessage = (event: MessageEvent<DictionaryDecodeWorkerResponse>) => {
        if (current !== worker) return
        const message = event.data
        if (!message) return

        if (message.type === 'ready') {
          if (startupTimer !== undefined) {
            clearTimeout(startupTimer)
            startupTimer = undefined
          }
          ready = true
          const done = resolveReady
          resolveReady = undefined
          done?.(true)
          return
        }

        const entry = activeStreams.get(message.id)
        if (!entry || entry.settled) return

        if (message.type === 'batch') {
          const batch = message.words
          entry.queue = entry.queue
            .then(async () => {
              if (entry.settled || current !== worker) return
              const keepGoing = await entry.onBatch(batch)
              if (entry.settled) return
              if (!keepGoing) {
                settleCancel(entry, true)
                return
              }
              entry.count += batch.length
              if (!postToWorker(current, { type: 'ack', id: entry.id })) {
                terminateWorker(new Error('Dictionary decode worker failed to acknowledge batch'))
              }
            })
            .catch((err) => {
              if (entry.settled) return
              entry.settled = true
              activeStreams.delete(entry.id)
              entry.cleanup()
              postToWorker(current, { type: 'cancel', id: entry.id })
              entry.reject(err instanceof Error ? err : new Error(String(err)))
              scheduleIdleTermination()
            })
          return
        }

        if (message.type === 'done') {
          const total = message.total
          entry.queue = entry.queue.then(() => {
            if (entry.settled) return
            entry.settled = true
            activeStreams.delete(entry.id)
            entry.cleanup()
            entry.resolve({ usedWorker: true, count: total, cancelled: false })
            scheduleIdleTermination()
          })
          return
        }

        if (message.type === 'error') {
          const error = new Error(message.message || 'Dictionary decode worker failed')
          entry.queue = entry.queue.then(() => {
            if (entry.settled) return
            entry.settled = true
            activeStreams.delete(entry.id)
            entry.cleanup()
            entry.reject(error)
            scheduleIdleTermination()
          })
        }
      }

      worker.onerror = (event: ErrorEvent) => {
        event.preventDefault?.()
        if (current !== worker) return
        if (!ready) {
          disabled = true
          terminateWorker()
          return
        }
        terminateWorker(new Error(event.message || 'Dictionary decode worker failed'))
      }

      worker.onmessageerror = () => {
        if (current !== worker) return
        if (!ready) {
          disabled = true
          terminateWorker()
          return
        }
        terminateWorker(new Error('Dictionary decode worker returned an unreadable response'))
      }
    }

    return readyPromise ?? Promise.resolve(false)
  }

  return {
    async streamWords(file: string, handlers: DictionaryStreamHandlers): Promise<DictionaryStreamResult> {
      if (handlers.signal?.aborted) {
        return { usedWorker: true, count: 0, cancelled: true }
      }

      const useWorker = await ensureWorkerReady()
      if (handlers.signal?.aborted) {
        return { usedWorker: true, count: 0, cancelled: true }
      }
      if (!useWorker) {
        return { usedWorker: false, count: 0, cancelled: false }
      }

      const instance = worker
      if (!instance) {
        return { usedWorker: false, count: 0, cancelled: false }
      }

      const id = nextId++
      const url = resolveDictionaryUrl(file)

      return new Promise<DictionaryStreamResult>((resolve, reject) => {
        const onAbort = () => {
          const entry = activeStreams.get(id)
          if (entry) settleCancel(entry, true)
        }
        const cleanup = () => {
          handlers.signal?.removeEventListener('abort', onAbort)
        }

        const entry: PendingStream = {
          id,
          onBatch: handlers.onBatch,
          resolve,
          reject,
          cleanup,
          queue: Promise.resolve(),
          settled: false,
          count: 0,
        }
        activeStreams.set(id, entry)
        handlers.signal?.addEventListener('abort', onAbort, { once: true })

        if (idleTimer !== undefined) {
          clearTimeout(idleTimer)
          idleTimer = undefined
        }

        try {
          instance.postMessage({ type: 'load', id, url, batchSize } satisfies DictionaryDecodeWorkerRequest)
        } catch (err) {
          if (!entry.settled) {
            entry.settled = true
            activeStreams.delete(id)
            cleanup()
          }
          const error = err instanceof Error ? err : new Error(String(err))
          terminateWorker(error)
          reject(error)
        }
      })
    },

    cancelAll() {
      const entries = [...activeStreams.values()]
      for (const entry of entries) {
        settleCancel(entry, true)
      }
    },

    terminate() {
      terminateWorker()
    },
  }
}
