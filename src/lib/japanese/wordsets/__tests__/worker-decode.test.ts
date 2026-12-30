import { describe, expect, mock, spyOn, test } from "bun:test"
import { WordsetAcquisition } from "../acquisition"
import {
  compactWordPrototype,
  COMPACT_WORDSET_BINARY_FORMAT,
  COMPACT_WORDSET_V2_FORMAT,
  decodeBinaryWordset,
  decodeBinaryWordsetLazy,
  decodeCompactWordset,
  decodeCompactWordsetForTransfer,
  encodeBinaryWordset,
  encodeCompactWordset,
  hasLazyDerivedBothForms,
  hasLazyDerivedGroups,
  isLazyBinaryWordList,
  isLazyDerivedGroupPool,
} from "../compact"
import type { StoredWordsetEnvelope, WordsetEvent, WordsetFetch, WordsetStorage, WordSets } from "../contracts"
import type { WorkerRequest, WorkerResponse } from "../decode.worker"
import { WordsetError } from "../errors"
import {
  createWordsetEnvelope,
  decodeWordsetEnvelope,
  LEGACY_STORED_WORDSET_FORMAT,
} from "../storage"
import { createWorkerWordsetDecoder, decodeDownloadedBytesSync, type WordsetDecoder } from "../worker-client"
import { fixtureChecksum, fixtureManifest } from "@/test/wordset-fixture"
import { readReviewDeck, saveReviewItem } from "@/lib/review-deck"

const legacyEnvelope = (sample: WordSets): StoredWordsetEnvelope => ({
  format: LEGACY_STORED_WORDSET_FORMAT,
  version: sample.version,
  ...(sample.assetChecksum !== undefined ? { assetChecksum: sample.assetChecksum } : {}),
  bytes: new TextEncoder().encode(JSON.stringify(encodeCompactWordset(sample))),
})

const sampleWordset = (version = 1): WordSets => ({
  version,
  hiraganaWords: [
    { kana: "あ", romaji: "a", type: "hiragana", groups: ["h1"], meaning: "a" },
    { kana: "い", romaji: "i", type: "hiragana", groups: ["h1"], meaning: "i" },
  ],
  katakanaWords: [
    { kana: "ア", romaji: "a", type: "katakana", groups: ["k1"], meaning: "a" },
  ],
  bothForms: [
    { kana: "ア", romaji: "a", type: "katakana", groups: ["k1"], meaning: "a" },
  ],
})

class FakeWorker {
  static instances: FakeWorker[] = []
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: ((event: MessageEvent) => void) | null = null
  terminated = false
  sent: Array<{ message: WorkerRequest; transfer?: Transferable[] }> = []

  constructor(private autoReady = true) {
    FakeWorker.instances.push(this)
    if (autoReady) {
      queueMicrotask(() => {
        if (!this.terminated) {
          this.emitMessage({ type: "ready" })
        }
      })
    }
  }

  postMessage(message: WorkerRequest, transfer?: Transferable[]) {
    this.sent.push({ message, transfer })
  }

  terminate() {
    this.terminated = true
  }

  emitMessage(data: WorkerResponse) {
    this.onmessage?.({ data } as MessageEvent<WorkerResponse>)
  }

  emitError(message = "worker failed") {
    this.onerror?.({ message, preventDefault() {} } as unknown as ErrorEvent)
  }

  emitMessageError() {
    this.onmessageerror?.({} as MessageEvent)
  }
}

describe("createWorkerWordsetDecoder", () => {
  test("performs ready handshake, transfers full ArrayBuffer, and decodes legacy envelope and download responses", async () => {
    FakeWorker.instances = []
    const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
    const sample = { ...sampleWordset(2), assetChecksum: fixtureChecksum(sampleWordset(2)) }
    const envelope = legacyEnvelope(sample)

    const envelopePromise = decoder.decodeEnvelope(envelope)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(FakeWorker.instances).toHaveLength(1)
    const worker = FakeWorker.instances[0]!
    expect(worker.sent).toHaveLength(1)
    expect(worker.sent[0]?.message).toMatchObject({
      type: "decode-envelope",
      format: LEGACY_STORED_WORDSET_FORMAT,
      version: 2,
      assetChecksum: sample.assetChecksum,
    })
    expect(worker.sent[0]?.transfer).toEqual([envelope.bytes.buffer])

    worker.emitMessage({
      type: "result",
      id: worker.sent[0]!.message.id,
      ok: true,
      data: sample,
    })
    expect(await envelopePromise).toEqual(sample)

    // Download decode with subarray slice does NOT transfer the shared underlying ArrayBuffer.
    const compactBytes = new TextEncoder().encode(JSON.stringify(encodeCompactWordset(sampleWordset(3))))
    const padded = new Uint8Array(compactBytes.byteLength + 8)
    padded.set(compactBytes, 4)
    const slice = padded.subarray(4, 4 + compactBytes.byteLength)
    const checksum = fixtureChecksum(encodeCompactWordset(sampleWordset(3)))

    const downloadPromise = decoder.decodeDownloadedBytes(slice, { version: 3, checksum })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(worker.sent).toHaveLength(2)
    expect(worker.sent[1]?.message).toMatchObject({
      type: "decode-download",
      expectedVersion: 3,
      checksum,
    })
    expect(worker.sent[1]?.transfer).toEqual([])

    const expected = decodeDownloadedBytesSync(compactBytes, { version: 3, checksum })
    worker.emitMessage({
      type: "result",
      id: worker.sent[1]!.message.id,
      ok: true,
      data: expected.data,
      envelope: expected.envelope,
    })
    expect(await downloadPromise).toEqual(expected)
    decoder.terminate()
  })

  test("hydrates transferable binaryBuffer responses directly without chunked assembly", async () => {
    FakeWorker.instances = []
    const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
    const sample = { ...sampleWordset(4), assetChecksum: fixtureChecksum(sampleWordset(4)) }
    const envelope = legacyEnvelope(sample)

    const pending = decoder.decodeEnvelope(envelope)
    await new Promise(resolve => setTimeout(resolve, 0))
    const worker = FakeWorker.instances[0]!
    const id = worker.sent[0]!.message.id
    const binaryBytes = encodeBinaryWordset(sample)

    worker.emitMessage({
      type: "result",
      id,
      ok: true,
      binaryBuffer: binaryBytes.buffer as ArrayBuffer,
    })

    expect(await pending).toEqual(sample)
    decoder.terminate()
  })

  test("fast-paths compact-bin-v1 envelopes without spawning a worker", async () => {
    FakeWorker.instances = []
    const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
    const sample = { ...sampleWordset(6), assetChecksum: fixtureChecksum(sampleWordset(6)) }
    const envelope = createWordsetEnvelope(sample)
    expect(envelope.format).toBe(COMPACT_WORDSET_BINARY_FORMAT)

    const decoded = await decoder.decodeEnvelope(envelope)
    expect(decoded).toEqual(sample)
    expect(FakeWorker.instances).toHaveLength(0)
    decoder.terminate()
  })

  test("fast-paths compact-bin-v1 downloaded bytes without spawning a worker or calling JSON.parse", async () => {
    FakeWorker.instances = []
    const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
    const sample = sampleWordset(7)
    const checksum = fixtureChecksum(sample)
    const binBytes = encodeBinaryWordset(decodeCompactWordsetForTransfer(encodeCompactWordset(sample)))
    const jsonParseSpy = spyOn(JSON, "parse")
    try {
      const { data, envelope } = await decoder.decodeDownloadedBytes(binBytes, {
        version: 7,
        checksum,
        format: COMPACT_WORDSET_BINARY_FORMAT,
      })
      expect(jsonParseSpy).not.toHaveBeenCalled()
      expect(FakeWorker.instances).toHaveLength(0)
      expect(envelope.format).toBe(COMPACT_WORDSET_BINARY_FORMAT)
      expect(envelope.assetChecksum).toBe(checksum)
      expect(envelope.bytes).toBe(binBytes)
      expect(Object.getPrototypeOf(data.hiraganaWords[0])).toBe(compactWordPrototype)
      for (const word of [...data.hiraganaWords, ...data.katakanaWords]) {
        void word.romaji
        void word.groups
      }
      void data.bothForms
      expect(data).toEqual({ ...sample, assetChecksum: checksum })

      // Corrupt binary payload is rejected as validation without falling back to JSON.parse.
      const corrupted = new Uint8Array([0x7b, 0x7d])
      await expect(decoder.decodeDownloadedBytes(corrupted, {
        version: 7,
        checksum,
        format: COMPACT_WORDSET_BINARY_FORMAT,
      })).rejects.toMatchObject({ kind: "validation" })
      expect(jsonParseSpy).not.toHaveBeenCalled()
    } finally {
      jsonParseSpy.mockRestore()
      decoder.terminate()
    }
  })

  test("maps worker error responses to WordsetError with exact failure kind", async () => {
    FakeWorker.instances = []
    const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
    const bytes = new TextEncoder().encode("{")
    const pending = decoder.decodeDownloadedBytes(bytes, { version: 1, checksum: "a".repeat(64) })
    await new Promise(resolve => setTimeout(resolve, 0))
    const worker = FakeWorker.instances[0]!
    worker.emitMessage({
      type: "result",
      id: worker.sent[0]!.message.id,
      ok: false,
      errorKind: "parse",
      message: "Unexpected end of JSON input",
    })

    await expect(pending).rejects.toBeInstanceOf(WordsetError)
    await expect(pending).rejects.toMatchObject({ kind: "parse" })
    decoder.terminate()
  })

  test("falls back synchronously when worker fails to initialize before ready without detaching bytes", async () => {
    FakeWorker.instances = []
    const decoder = createWorkerWordsetDecoder({
      createWorker: () => {
        const w = new FakeWorker(false)
        queueMicrotask(() => w.emitError("CSP blocked worker"))
        return w as unknown as Worker
      },
    })
    const sample = { ...sampleWordset(5), assetChecksum: fixtureChecksum(sampleWordset(5)) }
    const envelope = legacyEnvelope(sample)

    const result = await decoder.decodeEnvelope(envelope)
    expect(result).toEqual(sample)
    expect(FakeWorker.instances[0]?.terminated).toBe(true)
    expect(FakeWorker.instances[0]?.sent).toHaveLength(0)

    // Subsequent calls bypass the disabled worker immediately.
    const second = await decoder.decodeEnvelope(envelope)
    expect(second).toEqual(sample)
    expect(FakeWorker.instances).toHaveLength(1)
  })

  test("falls back synchronously when Worker constructor throws", async () => {
    const decoder = createWorkerWordsetDecoder({
      createWorker: () => { throw new Error("Workers disabled") },
    })
    const sample = sampleWordset(1)
    const envelope = legacyEnvelope(sample)
    expect(await decoder.decodeEnvelope(envelope)).toEqual(sample)
  })

  test("recovers from mid-flight worker crashes by terminating and spawning a fresh worker on retry", async () => {
    FakeWorker.instances = []
    const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
    const sample = sampleWordset(1)
    const envelope = legacyEnvelope(sample)

    const first = decoder.decodeEnvelope(envelope)
    await new Promise(resolve => setTimeout(resolve, 0))
    const w1 = FakeWorker.instances[0]!
    w1.emitError("OOM crash")
    await expect(first).rejects.toMatchObject({ kind: "storage" })
    expect(w1.terminated).toBe(true)

    const second = decoder.decodeEnvelope(legacyEnvelope(sample))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(FakeWorker.instances).toHaveLength(2)
    const w2 = FakeWorker.instances[1]!
    w2.emitMessage({ type: "result", id: w2.sent[0]!.message.id, ok: true, data: sample })
    expect(await second).toEqual(sample)
    decoder.terminate()
  })

  test("supports AbortSignal cancellation without breaking concurrent requests", async () => {
    FakeWorker.instances = []
    const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
    const sample1 = sampleWordset(1)
    const sample2 = sampleWordset(2)
    const controller = new AbortController()

    const abortedPromise = decoder.decodeEnvelope(legacyEnvelope(sample1), controller.signal)
    const keptPromise = decoder.decodeEnvelope(legacyEnvelope(sample2))
    await new Promise(resolve => setTimeout(resolve, 0))
    const worker = FakeWorker.instances[0]!
    expect(worker.sent).toHaveLength(2)

    controller.abort()
    await expect(abortedPromise).rejects.toMatchObject({ name: "AbortError" })
    expect(worker.terminated).toBe(false)

    const keptSent = worker.sent.find(
      item => item.message.type === "decode-envelope" && item.message.version === 2,
    )
    expect(keptSent).toBeDefined()
    worker.emitMessage({ type: "result", id: keptSent!.message.id, ok: true, data: sample2 })
    expect(await keptPromise).toEqual(sample2)
    decoder.terminate()
  })
})

describe("WordsetAcquisition worker decoder delegation", () => {
  test("delegates readCache, cold acquire, revalidate, and update to the injected async decoder", async () => {
    const v1 = sampleWordset(1)
    const v2 = sampleWordset(2)
    const v3 = sampleWordset(3)
    const compactV1 = encodeCompactWordset(v1)
    const compactV2 = encodeCompactWordset(v2)
    const compactV3 = encodeCompactWordset(v3)
    let currentAsset: { version: number } = compactV1

    const entries = new Map<string, unknown>()
    const storage: WordsetStorage = {
      read: mock(async lang => entries.get(lang)),
      write: mock(async (lang, data) => { entries.set(lang, data) }),
      remove: mock(async lang => { entries.delete(lang) }),
    }
    const fetchMock: WordsetFetch = async input =>
      String(input).endsWith("manifest.json")
        ? new Response(JSON.stringify(fixtureManifest(currentAsset)))
        : new Response(JSON.stringify(currentAsset))

    const decodeEnvelope = mock(async (envelope: StoredWordsetEnvelope) => {
      await Promise.resolve()
      return { ...v1, assetChecksum: envelope.assetChecksum }
    })
    const decodeDownloadedBytes = mock(async (bytes: Uint8Array, meta: { version: number; checksum: string }) => {
      await Promise.resolve()
      return decodeDownloadedBytesSync(bytes, meta)
    })
    const decoder: WordsetDecoder = { decodeEnvelope, decodeDownloadedBytes }
    const events: WordsetEvent[] = []
    const service = new WordsetAcquisition({
      storage,
      fetch: fetchMock,
      mobile: () => false,
      confirmation: () => {},
      decoder,
    })
    service.subscribeUpdates(event => events.push(event))

    // 1. Cold acquire delegates download decoding to async decoder
    const durable = new Promise<void>(resolve => {
      const unsub = service.subscribe(state => {
        if (state.status === "ready" && state.persistence === "durable") {
          unsub()
          resolve()
        }
      })
    })
    const acquired = await service.acquire("en")
    expect(acquired.version).toBe(1)
    expect(decodeDownloadedBytes).toHaveBeenCalledTimes(1)
    expect(decodeEnvelope).toHaveBeenCalledTimes(0)
    await durable

    // 2. Cache read delegates envelope decoding to async decoder
    const cached = await service.readCache("en")
    expect(cached?.version).toBe(1)
    expect(decodeEnvelope).toHaveBeenCalledTimes(1)

    // 3. Desktop background revalidation delegates updated asset decoding to async decoder
    currentAsset = compactV2
    await service.revalidate("en", acquired)
    expect(decodeDownloadedBytes).toHaveBeenCalledTimes(2)
    expect(events).toContainEqual({ type: "updated", lang: "en" })

    // 4. Manual update delegates decoding to async decoder
    currentAsset = compactV3
    const updated = await service.update("en")
    expect(updated.version).toBe(3)
    expect(decodeDownloadedBytes).toHaveBeenCalledTimes(3)
  })

  test("aborting during async readCache does not evict a valid cached envelope", async () => {
    const sample = { ...sampleWordset(1), assetChecksum: fixtureChecksum(sampleWordset(1)) }
    const envelope = createWordsetEnvelope(sample)
    const entries = new Map<string, unknown>([["en", envelope]])
    const remove = mock(async (lang: string) => { entries.delete(lang) })
    const storage: WordsetStorage = {
      read: mock(async lang => entries.get(lang)),
      write: mock(async (lang, data) => { entries.set(lang, data) }),
      remove,
    }
    const decoder: WordsetDecoder = {
      decodeEnvelope: async (_env, signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
      }),
      decodeDownloadedBytes: async (bytes, meta) => decodeDownloadedBytesSync(bytes, meta),
    }
    const service = new WordsetAcquisition({
      storage,
      fetch: async () => new Response(null, { status: 500 }),
      mobile: () => false,
      confirmation: () => {},
      decoder,
    })

    const controller = new AbortController()
    const pending = service.acquire("en", { signal: controller.signal })
    await new Promise(resolve => setTimeout(resolve, 0))
    controller.abort()

    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
    expect(remove).not.toHaveBeenCalled()
    expect(entries.has("en")).toBe(true)
  })

  test("preserves WordsetError kinds from async decoder on download and background revalidation", async () => {
    const sample = { ...sampleWordset(1), assetChecksum: fixtureChecksum(sampleWordset(1)) }
    const v2 = sampleWordset(2)
    const entries = new Map<string, unknown>([["en", createWordsetEnvelope(sample)]])
    const storage: WordsetStorage = {
      read: mock(async lang => entries.get(lang)),
      write: mock(async (lang, data) => { entries.set(lang, data) }),
      remove: mock(async lang => { entries.delete(lang) }),
    }
    const decoder: WordsetDecoder = {
      decodeEnvelope: async () => sample,
      decodeDownloadedBytes: async () => { throw new WordsetError("parse") },
    }
    const events: WordsetEvent[] = []
    const service = new WordsetAcquisition({
      storage,
      fetch: async input =>
        String(input).endsWith("manifest.json")
          ? new Response(JSON.stringify(fixtureManifest(v2)))
          : new Response(JSON.stringify(v2)),
      mobile: () => false,
      confirmation: () => {},
      decoder,
    })
    service.subscribeUpdates(event => events.push(event))

    await service.revalidate("en", sample)
    expect(events).toContainEqual(expect.objectContaining({
      type: "revalidation-failed",
      lang: "en",
      error: expect.objectContaining({ kind: "parse" }),
    }))
    expect(storage.write).not.toHaveBeenCalled()
  })
})

test("the real worker preserves lazy compact fields via a shared prototype across download and cache transfer", async () => {
  const decoder = createWorkerWordsetDecoder({
    createWorker: () => new Worker(new URL("../decode.worker.ts", import.meta.url), { type: "module" }),
  })
  try {
    const sample = sampleWordset()
    const bytes = new TextEncoder().encode(JSON.stringify(encodeCompactWordset(sample)))
    const { data, envelope } = await decoder.decodeDownloadedBytes(bytes, {
      version: sample.version, checksum: fixtureChecksum(sample),
    })
    expect(bytes.byteLength).toBe(0)
    const cached = await decoder.decodeEnvelope(envelope)
    for (const result of [data, cached]) {
      const first = result.hiraganaWords[0]!
      const second = result.hiraganaWords[1]!
      // Lazy getters live on the shared prototype, not as per-word own properties
      expect(Object.getOwnPropertyDescriptor(first, "romaji")).toBeUndefined()
      expect(Object.getOwnPropertyDescriptor(first, "groups")).toBeUndefined()
      expect(Object.getPrototypeOf(first)).toBe(compactWordPrototype)
      expect(Object.getPrototypeOf(second)).toBe(compactWordPrototype)
      expect(Object.getOwnPropertyDescriptor(compactWordPrototype, "romaji")?.get).toBeTypeOf("function")
      expect(Object.getOwnPropertyDescriptor(compactWordPrototype, "groups")?.get).toBeTypeOf("function")
      expect(Object.getOwnPropertyDescriptor(result, "bothForms")?.get).toBeDefined()

      // First read derives and memoizes onto the word instance as own data properties
      expect(first.romaji).toBe("a")
      expect(Object.getOwnPropertyDescriptor(first, "romaji")?.value).toBe("a")
      expect(Object.getOwnPropertyDescriptor(first, "romaji")?.get).toBeUndefined()
      const firstGroups = first.groups
      expect(firstGroups).toEqual(["h1"])
      expect(first.groups).toBe(firstGroups)
      expect(Object.getOwnPropertyDescriptor(first, "groups")?.value).toBe(firstGroups)

      // Accessing remaining words materializes them to match the full WordSets contract
      for (const word of [...result.hiraganaWords, ...result.katakanaWords]) {
        void word.romaji
        void word.groups
      }
      expect(result.hiraganaWords).toEqual(sample.hiraganaWords)
      expect(result.bothForms).toEqual(sample.bothForms)
    }
  } finally {
    decoder.terminate()
  }
}, 15000)

test("regression: worker-side transfer decoding emits plain records without own-property getters and main-thread hydration avoids per-word Object.defineProperty", async () => {
  const payload = {
    format: COMPACT_WORDSET_V2_FORMAT,
    version: 2,
    deriveBothForms: true as const,
    hiraganaWords: [
      ["あ", "a"] as [string, string],
      ["い", "i", null, "custom-i"] as [string, string, null, string],
      ["う", "u", null, null, null, ["custom-g"]] as [string, string, null, null, null, string[]],
    ],
    katakanaWords: [
      ["ア", "a"] as [string, string],
    ],
  }

  const defineSpy = spyOn(Object, "defineProperty")
  try {
    // 1. Direct compact transfer decode installs at most 1 descriptor (bothForms on root), never per-word getters
    defineSpy.mockClear()
    const transferSet = decodeCompactWordsetForTransfer(payload)
    expect(defineSpy).toHaveBeenCalledTimes(1)
    expect(defineSpy.mock.calls[0]?.[1]).toBe("bothForms")

    const [t0, t1, t2] = transferSet.hiraganaWords
    expect(Object.getPrototypeOf(t0!)).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(t0!, "romaji")).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(t0!, "groups")).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(t1!, "romaji")?.value).toBe("custom-i")
    expect(Object.getOwnPropertyDescriptor(t1!, "groups")).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(t2!, "romaji")).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(t2!, "groups")?.value).toEqual(["custom-g"])
  } finally {
    defineSpy.mockRestore()
  }

  // 2. End-to-end worker-client binary hydration calls Object.defineProperty only for bothForms, never per word
  FakeWorker.instances = []
  const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
  const defineClientSpy = spyOn(Object, "defineProperty")
  try {
    const env = legacyEnvelope(sampleWordset(2))
    const pending = decoder.decodeEnvelope(env)
    await new Promise(resolve => setTimeout(resolve, 0))
    const worker = FakeWorker.instances[0]!
    const id = worker.sent[0]!.message.id
    const binaryBytes = encodeBinaryWordset(decodeCompactWordsetForTransfer(payload))

    defineClientSpy.mockClear()
    worker.emitMessage({
      type: "result",
      id,
      ok: true,
      binaryBuffer: binaryBytes.buffer as ArrayBuffer,
    })

    const assembled = await pending
    expect(defineClientSpy).toHaveBeenCalledTimes(1)
    expect(defineClientSpy.mock.calls[0]?.[1]).toBe("bothForms")
    expect(Object.getPrototypeOf(assembled.hiraganaWords[0]!)).toBe(compactWordPrototype)
    expect(assembled.hiraganaWords[0]!.romaji).toBe("a")
    expect(assembled.hiraganaWords[0]!.groups).toEqual(["h1"])
    expect(assembled.bothForms).toHaveLength(1)
    expect(assembled.bothForms![0]!.kana).toBe("ア")
  } finally {
    defineClientSpy.mockRestore()
    decoder.terminate()
  }
})

test("a review item saved from a never-read worker-hydrated word persists its derived romaji and groups", () => {
  const decoded = decodeBinaryWordset(encodeBinaryWordset({
    version: 1,
    hiraganaWords: [{ kana: "みず", type: "hiragana", meaning: "water" }],
    katakanaWords: [],
  }))
  const word = decoded.hiraganaWords[0]!
  expect(Object.hasOwn(word, "romaji")).toBe(false)
  expect(Object.hasOwn(word, "groups")).toBe(false)
  try {
    saveReviewItem("words", { word, options: null }, "missed", 100)
    const [item] = readReviewDeck("words")
    expect(item?.question.word).toMatchObject({ kana: "みず", romaji: "mizu", type: "hiragana", meaning: "water" })
    expect(item?.question.word?.groups.length).toBeGreaterThan(0)
  } finally {
    localStorage.clear()
  }
})

test("hasLazyDerivedGroups avoids descriptor allocations on compactWordPrototype and preserves behavior across word kinds", () => {
  const binaryDecoded = decodeBinaryWordset(encodeBinaryWordset({
    version: 1,
    hiraganaWords: [
      { kana: "かき", type: "hiragana", meaning: "persimmon" },
      { kana: "かき", type: "hiragana", romaji: "custom" },
      { kana: "かき", type: "hiragana", groups: ["custom"] },
    ],
    katakanaWords: [],
  }))
  const workerWord = binaryDecoded.hiraganaWords[0]!
  const workerRomajiOverride = binaryDecoded.hiraganaWords[1]!
  const workerGroupsOverride = binaryDecoded.hiraganaWords[2]!
  const syncDecoded = decodeCompactWordset({
    format: COMPACT_WORDSET_V2_FORMAT,
    version: 1,
    hiraganaWords: [["かき", "persimmon"]],
    katakanaWords: [],
  })
  const syncWord = syncDecoded.hiraganaWords[0]!
  const plainWord = { kana: "かき", romaji: "kaki", type: "hiragana" as const, groups: ["h2"] }
  const nullProtoWord = Object.assign(Object.create(null), plainWord)
  const customProto = Object.defineProperty({}, "groups", Object.getOwnPropertyDescriptor(compactWordPrototype, "groups")!)
  const customProtoWord = Object.create(customProto)
  customProtoWord.kana = "かき"
  customProtoWord.type = "hiragana"

  // Fast path on compactWordPrototype performs zero Object.getOwnPropertyDescriptor calls
  const getDescSpy = spyOn(Object, "getOwnPropertyDescriptor")
  try {
    expect(hasLazyDerivedGroups(workerWord)).toBe(true)
    expect(hasLazyDerivedGroups(workerRomajiOverride)).toBe(true)
    expect(hasLazyDerivedGroups(workerGroupsOverride)).toBe(false)
    expect(getDescSpy).not.toHaveBeenCalled()

    // Materializing workerWord transitions hasLazyDerivedGroups to false without descriptor allocations
    void workerWord.groups
    expect(hasLazyDerivedGroups(workerWord)).toBe(false)
    expect(getDescSpy).not.toHaveBeenCalled()
  } finally {
    getDescSpy.mockRestore()
  }

  // Sync-decoded (createCompactWord), materialized, plain, null-proto, and custom-proto words
  expect(hasLazyDerivedGroups(syncWord)).toBe(true)
  void syncWord.groups
  expect(hasLazyDerivedGroups(syncWord)).toBe(false)

  expect(hasLazyDerivedGroups(plainWord)).toBe(false)
  expect(hasLazyDerivedGroups(nullProtoWord)).toBe(false)

  expect(hasLazyDerivedGroups(customProtoWord)).toBe(true)
  void customProtoWord.groups
  expect(hasLazyDerivedGroups(customProtoWord)).toBe(false)
})

test("worker termination rejects pending legacy cache reads without deleting data or revoking consent", async () => {
  const decoder = createWorkerWordsetDecoder({ createWorker: () => new FakeWorker() as unknown as Worker })
  const remove = mock(async () => {})
  const confirmation = mock(() => {})
  const service = new WordsetAcquisition({
    storage: { read: async () => legacyEnvelope(sampleWordset()), write: async () => {}, remove },
    fetch, mobile: () => true, confirmation, decoder,
  })
  const pending = service.readCache("en")
  await new Promise(resolve => setTimeout(resolve, 0))
  decoder.terminate()
  await expect(pending).rejects.toMatchObject({ kind: "storage" })
  expect(remove).not.toHaveBeenCalled()
  expect(confirmation).not.toHaveBeenCalled()
})

describe("binary columnar wordset codec and worker transfer", () => {
  test("real worker posts a single transferable binary ArrayBuffer message without chunked structured cloning", async () => {
    const receivedMessages: WorkerResponse[] = []
    const realWorker = new Worker(new URL("../decode.worker.ts", import.meta.url), { type: "module" })
    try {
      await new Promise<void>(resolve => {
        realWorker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          receivedMessages.push(event.data)
          if (event.data.type === "ready") resolve()
        }
      })

      const sample = sampleWordset(3)
      const bytes = new TextEncoder().encode(JSON.stringify(encodeCompactWordset(sample)))
      const checksum = fixtureChecksum(sample)
      const result = await new Promise<WorkerResponse>(resolve => {
        realWorker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          receivedMessages.push(event.data)
          if (event.data.type === "result") resolve(event.data)
        }
        realWorker.postMessage(
          { type: "decode-download", id: 1, expectedVersion: 3, checksum, bytes },
          [bytes.buffer],
        )
      })

      // Only ready + 1 single result message (no chunked start/chunk messages)
      expect(receivedMessages).toHaveLength(2)
      expect(receivedMessages.map(m => m.type)).toEqual(["ready", "result"])
      expect(result.type).toBe("result")
      expect(result).toMatchObject({ type: "result", ok: true })
      const { envelope } = result as Extract<WorkerResponse, { envelope: StoredWordsetEnvelope }>
      expect(envelope.format).toBe(COMPACT_WORDSET_BINARY_FORMAT)
      expect(envelope.bytes).toBeInstanceOf(Uint8Array)
      expect(envelope.bytes.buffer).toBeInstanceOf(ArrayBuffer)
      expect(envelope.bytes.byteOffset).toBe(0)
      expect(envelope.bytes.byteLength).toBe(envelope.bytes.buffer.byteLength)
      const hydrated = decodeBinaryWordset(envelope.bytes, {
        version: envelope.version,
        assetChecksum: envelope.assetChecksum,
      })
      expect(hasLazyDerivedBothForms(hydrated)).toBe(true)
      expect(hasLazyDerivedGroups(hydrated.hiraganaWords[0]!)).toBe(true)
    } finally {
      realWorker.terminate()
    }
  }, 15000)

  test("preserves leading U+FEFF in fields and legitimate empty romaji", () => {
    const data: WordSets = {
      version: 1,
      hiraganaWords: [
        { kana: "ゝ", type: "hiragana", romaji: "", groups: [], meaning: "\uFEFFrepeat" },
        { kana: "か", type: "hiragana", romaji: "\uFEFFka", groups: ["\uFEFFk"] },
      ],
      katakanaWords: [],
    }
    const encoded = encodeBinaryWordset(data)
    expect(decodeBinaryWordset(encoded)).toEqual(data)
    expect(decodeBinaryWordsetLazy(encoded)).toEqual(data)
  })

  test("round-trips the full 189,392-word English dataset losslessly with all overrides and lazy bothForms", async () => {
    const source: WordSets = await Bun.file("data/wordset-en.json").json()
    const compactPayload = encodeCompactWordset(source)
    const transfer = decodeCompactWordsetForTransfer(compactPayload)
    transfer.assetChecksum = "3e7032df83efd3c3cdfc5178ad64aaa315e57055a0e58364541816e73bb72e8f"

    const binaryBytes = encodeBinaryWordset(transfer)
    expect(binaryBytes.byteOffset).toBe(0)
    expect(binaryBytes.byteLength).toBe(binaryBytes.buffer.byteLength)

    const decoded = decodeBinaryWordset(binaryBytes, {
      version: source.version,
      assetChecksum: transfer.assetChecksum,
    })

    expect(decoded.version).toBe(source.version)
    expect(decoded.assetChecksum).toBe(transfer.assetChecksum)
    expect(hasLazyDerivedBothForms(decoded)).toBe(true)
    expect(decoded.hiraganaWords.length).toBe(source.hiraganaWords.length)
    expect(decoded.katakanaWords.length).toBe(source.katakanaWords.length)
    expect(decoded.hiraganaWords.length + decoded.katakanaWords.length).toBe(189392)

    const checkList = (actual: WordSets["hiraganaWords"], expected: WordSets["hiraganaWords"]) => {
      for (let i = 0; i < expected.length; i += 1) {
        const a = actual[i]!
        const e = expected[i]!
        expect(a.kana).toBe(e.kana)
        expect(a.type).toBe(e.type)
        expect(a.meaning).toBe(e.meaning)
        expect(a.kanji).toBe(e.kanji)
        expect(a.length).toBe(e.length)
        expect(a.romaji).toBe(e.romaji)
        expect(a.groups).toEqual(e.groups)
      }
    }
    checkList(decoded.hiraganaWords, source.hiraganaWords)
    checkList(decoded.katakanaWords, source.katakanaWords)
    expect(decoded.bothForms?.length).toBe(source.bothForms?.length)
    checkList(decoded.bothForms!, source.bothForms!)
  }, 15000)

  test("handles empty wordsets, empty strings, NUL characters, explicit bothForms, unaligned subarrays, and overrides", () => {
    const empty: WordSets = { version: 1, hiraganaWords: [], katakanaWords: [] }
    expect(decodeBinaryWordset(encodeBinaryWordset(empty))).toEqual(empty)

    const edge: WordSets = {
      version: 9,
      assetChecksum: "a".repeat(64),
      hiraganaWords: [
        { kana: "あ\0い", romaji: "ai-custom", type: "hiragana", groups: ["g1", "g2"], meaning: "", kanji: "", length: 2 },
        { kana: "う", romaji: "u", type: "katakana", groups: ["h1"], meaning: "m\0x", kanji: "k\0y" },
      ],
      katakanaWords: [
        { kana: "ア", romaji: "a", type: "katakana", groups: ["k1"] },
      ],
      bothForms: [
        { kana: "ア", romaji: "a", type: "katakana", groups: ["k1"], length: 1 },
      ],
    }
    const encoded = encodeBinaryWordset(edge)
    // Test unaligned subarray (byteOffset = 1)
    const padded = new Uint8Array(encoded.byteLength + 5)
    padded.set(encoded, 1)
    const unaligned = padded.subarray(1, 1 + encoded.byteLength)
    expect(decodeBinaryWordset(unaligned)).toEqual(edge)
    expect(decodeBinaryWordsetLazy(unaligned)).toEqual(edge)
  })

  test("lazy columnar binary reader matches eager decodeBinaryWordset field-for-field across English and Spanish datasets", async () => {
    for (const lang of ["en", "es"] as const) {
      const source: WordSets = await Bun.file(`data/wordset-${lang}.json`).json()
      const transfer = decodeCompactWordsetForTransfer(encodeCompactWordset(source))
      transfer.assetChecksum = "3e7032df83efd3c3cdfc5178ad64aaa315e57055a0e58364541816e73bb72e8f"
      const binaryBytes = encodeBinaryWordset(transfer)

      const eager = decodeBinaryWordset(binaryBytes, {
        version: source.version,
        assetChecksum: transfer.assetChecksum,
      })
      const lazy = decodeBinaryWordsetLazy(binaryBytes, {
        version: source.version,
        assetChecksum: transfer.assetChecksum,
      })

      expect(lazy.version).toBe(eager.version)
      expect(lazy.assetChecksum).toBe(eager.assetChecksum)
      expect(hasLazyDerivedBothForms(lazy)).toBe(hasLazyDerivedBothForms(eager))
      expect(lazy.hiraganaWords.length).toBe(eager.hiraganaWords.length)
      expect(lazy.katakanaWords.length).toBe(eager.katakanaWords.length)

      const checkList = (actual: WordSets["hiraganaWords"], expected: WordSets["hiraganaWords"]) => {
        for (let i = 0; i < expected.length; i += 1) {
          const a = actual[i]!
          const e = expected[i]!
          expect(a.kana).toBe(e.kana)
          expect(a.type).toBe(e.type)
          expect(a.meaning).toBe(e.meaning)
          expect(a.kanji).toBe(e.kanji)
          expect(a.length).toBe(e.length)
          expect(a.romaji).toBe(e.romaji)
          expect(a.groups).toEqual(e.groups)
        }
      }
      checkList(lazy.hiraganaWords, eager.hiraganaWords)
      checkList(lazy.katakanaWords, eager.katakanaWords)
      expect(lazy.bothForms?.length).toBe(eager.bothForms?.length)
      checkList(lazy.bothForms!, eager.bothForms!)
    }
  }, 30000)

  test("regression: warm-cache decodeEnvelope validates columns via TextDecoder without materializing words upfront and preserves word identity", async () => {
    const wordCount = 4000
    const hiraganaWords = Array.from({ length: wordCount }, (_, i) => ({
      kana: `あいう${i}`,
      type: "hiragana" as const,
      meaning: `meaning-${i}`,
      kanji: `漢字${i}`,
    }))
    const transfer = {
      version: 4,
      assetChecksum: "b".repeat(64),
      hiraganaWords,
      katakanaWords: [{ kana: "アイウ", type: "katakana" as const, meaning: "kata" }],
    }
    const envelope = createWordsetEnvelope(transfer)
    const decoder = createWorkerWordsetDecoder()

    const originalDecode = TextDecoder.prototype.decode
    let decodeCallCount = 0
    const decodeSpy = spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, input, options) {
      decodeCallCount += 1
      return originalDecode.call(this, input, options)
    })
    const createSpy = spyOn(Object, "create")

    try {
      const opened = await decoder.decodeEnvelope(envelope)
      expect(opened.hiraganaWords.length).toBe(wordCount)
      expect(opened.katakanaWords.length).toBe(1)

      // O(1) upfront TextDecoder calls (1 checksum + 3 string columns) and zero upfront word allocations.
      expect(decodeCallCount).toBe(4)
      expect(createSpy).not.toHaveBeenCalled()

      // Accessing a single word decodes only that word's slices and memoizes identity for WeakMap caching.
      decodeCallCount = 0
      const firstRead = opened.hiraganaWords[1234]!
      expect(firstRead.kana).toBe("あいう1234")
      expect(firstRead.meaning).toBe("meaning-1234")
      expect(firstRead.kanji).toBe("漢字1234")
      expect(decodeCallCount).toBe(3) // kana + meaning + kanji
      expect(createSpy).toHaveBeenCalledTimes(1)

      decodeCallCount = 0
      const secondRead = opened.hiraganaWords[1234]!
      expect(secondRead).toBe(firstRead)
      expect(decodeCallCount).toBe(0)
    } finally {
      createSpy.mockRestore()
      decodeSpy.mockRestore()
      decoder.terminate()
    }
  })

  test("defers meaning and kanji until read, bulk-decodes kana on full scan, and preserves object identity and eager parity", () => {
    const hiraCount = 500
    const kataCount = 100
    const hiraganaWords = Array.from({ length: hiraCount }, (_, i) => ({
      kana: `あいう${i}`,
      type: "hiragana" as const,
      ...(i % 10 !== 0 ? { meaning: `hira-meaning-${i}` } : {}),
      ...(i % 7 !== 0 ? { kanji: `漢字${i}` } : {}),
      ...(i === 42 ? { romaji: "custom-romaji", groups: ["h1"], length: 5 } : {}),
    }))
    const katakanaWords = Array.from({ length: kataCount }, (_, i) => ({
      kana: `アイウ${i}`,
      type: "katakana" as const,
      meaning: `kata-meaning-${i}`,
      kanji: `片${i}`,
    }))
    const binaryBytes = encodeBinaryWordset({
      version: 5,
      assetChecksum: "e".repeat(64),
      hiraganaWords,
      katakanaWords,
    })

    const eager = decodeBinaryWordset(binaryBytes)
    const lazy = decodeBinaryWordsetLazy(binaryBytes)

    // Materialize one word before the scan to verify identity survives sparse -> dense cache promotion.
    const preScanWord = lazy.hiraganaWords[251]!
    expect(preScanWord.kana).toBe("あいう251")
    expect(Object.getOwnPropertyDescriptor(preScanWord, "meaning")?.get).toBeTypeOf("function")
    expect(Object.getOwnPropertyDescriptor(preScanWord, "kanji")?.get).toBeTypeOf("function")

    const originalDecode = TextDecoder.prototype.decode
    const decodedTexts: string[] = []
    const decodeSpy = spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, input, options) {
      const result = originalDecode.call(this, input, options)
      decodedTexts.push(result)
      return result
    })

    try {
      // Full sequential scan reading only kana and type (as filterWordPools does).
      for (let i = 0; i < lazy.hiraganaWords.length; i += 1) {
        const w = lazy.hiraganaWords[i]!
        expect(w.kana).toBe(eager.hiraganaWords[i]!.kana)
        expect(w.type).toBe(eager.hiraganaWords[i]!.type)
      }
      for (let i = 0; i < lazy.katakanaWords.length; i += 1) {
        const w = lazy.katakanaWords[i]!
        expect(w.kana).toBe(eager.katakanaWords[i]!.kana)
        expect(w.type).toBe(eager.katakanaWords[i]!.type)
      }

      // Kana should be bulk-decoded (far fewer calls than 600 words), and no meaning/kanji decoded.
      expect(decodedTexts.length).toBeLessThan(80)
      expect(decodedTexts.some(t => t.includes("hira-meaning-") || t.includes("kata-meaning-"))).toBe(false)
      expect(decodedTexts.some(t => t.includes("漢字") || t.includes("片"))).toBe(false)

      // Object identity is preserved before, during, and after bulk promotion.
      expect(lazy.hiraganaWords[251]).toBe(preScanWord)
      const scannedWord = lazy.hiraganaWords[123]!
      expect(lazy.hiraganaWords[123]).toBe(scannedWord)
      expect(Object.getOwnPropertyDescriptor(scannedWord, "meaning")?.get).toBeTypeOf("function")
      expect(Object.getOwnPropertyDescriptor(scannedWord, "kanji")?.get).toBeTypeOf("function")

      // First read of meaning/kanji decodes once and memoizes as own data properties.
      decodedTexts.length = 0
      expect(scannedWord.meaning).toBe("hira-meaning-123")
      expect(decodedTexts).toHaveLength(1)
      expect(Object.getOwnPropertyDescriptor(scannedWord, "meaning")?.get).toBeUndefined()
      expect(Object.getOwnPropertyDescriptor(scannedWord, "meaning")?.value).toBe("hira-meaning-123")
      expect(scannedWord.meaning).toBe("hira-meaning-123")
      expect(decodedTexts).toHaveLength(1)

      expect(scannedWord.kanji).toBe("漢字123")
      expect(decodedTexts).toHaveLength(2)
      expect(Object.getOwnPropertyDescriptor(scannedWord, "kanji")?.get).toBeUndefined()
      expect(scannedWord.kanji).toBe("漢字123")
      expect(decodedTexts).toHaveLength(2)

      // Writing before reading replaces the lazy accessor without decoding.
      const writableWord = lazy.hiraganaWords[124]!
      decodedTexts.length = 0
      writableWord.meaning = "overridden"
      expect(decodedTexts).toHaveLength(0)
      expect(writableWord.meaning).toBe("overridden")
      expect(Object.getOwnPropertyDescriptor(writableWord, "meaning")?.get).toBeUndefined()

      // Words without meaning/kanji flags do not define those own properties.
      const noMeaningWord = lazy.hiraganaWords[10]!
      expect(Object.hasOwn(noMeaningWord, "meaning")).toBe(false)
      expect(noMeaningWord.meaning).toBeUndefined()
      const noKanjiWord = lazy.hiraganaWords[7]!
      expect(Object.hasOwn(noKanjiWord, "kanji")).toBe(false)
      expect(noKanjiWord.kanji).toBeUndefined()
    } finally {
      decodeSpy.mockRestore()
    }

    // Restore overridden test field and verify full parity with eager decodeBinaryWordset.
    lazy.hiraganaWords[124]!.meaning = "hira-meaning-124"
    expect(lazy).toEqual(eager)
  })

  test("shares meaning and kanji accessor functions per wordset with a non-enumerable index and isolates separate wordsets", () => {
    const bytesA = encodeBinaryWordset({
      version: 1,
      hiraganaWords: [
        { kana: "あ", type: "hiragana", meaning: "a-meaning-0", kanji: "亜0" },
        { kana: "い", type: "hiragana", meaning: "a-meaning-1", kanji: "伊1" },
      ],
      katakanaWords: [
        { kana: "ア", type: "katakana", meaning: "a-kata-0", kanji: "阿0" },
      ],
    })
    const bytesB = encodeBinaryWordset({
      version: 2,
      hiraganaWords: [
        { kana: "あ", type: "hiragana", meaning: "b-meaning-0", kanji: "亜B" },
      ],
      katakanaWords: [],
    })

    const eagerA = decodeBinaryWordset(bytesA)
    const lazyA = decodeBinaryWordsetLazy(bytesA)
    const lazyB = decodeBinaryWordsetLazy(bytesB)

    const hira0 = lazyA.hiraganaWords[0]!
    const hira1 = lazyA.hiraganaWords[1]!
    const kata0 = lazyA.katakanaWords[0]!
    const other0 = lazyB.hiraganaWords[0]!

    const hira0Meaning = Object.getOwnPropertyDescriptor(hira0, "meaning")
    const hira1Meaning = Object.getOwnPropertyDescriptor(hira1, "meaning")
    const kata0Meaning = Object.getOwnPropertyDescriptor(kata0, "meaning")
    const other0Meaning = Object.getOwnPropertyDescriptor(other0, "meaning")
    expect(hira0Meaning?.get).toBeTypeOf("function")
    expect(hira0Meaning?.get).toBe(hira1Meaning?.get)
    expect(hira0Meaning?.get).toBe(kata0Meaning?.get)
    expect(hira0Meaning?.set).toBe(hira1Meaning?.set)
    expect(hira0Meaning?.get).not.toBe(other0Meaning?.get)

    const hira0Kanji = Object.getOwnPropertyDescriptor(hira0, "kanji")
    const hira1Kanji = Object.getOwnPropertyDescriptor(hira1, "kanji")
    const kata0Kanji = Object.getOwnPropertyDescriptor(kata0, "kanji")
    const other0Kanji = Object.getOwnPropertyDescriptor(other0, "kanji")
    expect(hira0Kanji?.get).toBeTypeOf("function")
    expect(hira0Kanji?.get).toBe(hira1Kanji?.get)
    expect(hira0Kanji?.get).toBe(kata0Kanji?.get)
    expect(hira0Kanji?.set).toBe(hira1Kanji?.set)
    expect(hira0Kanji?.get).not.toBe(other0Kanji?.get)

    // Non-enumerable index must not leak into keys, own property names, or JSON serialization.
    expect(Object.keys(hira0)).toEqual(Object.keys(eagerA.hiraganaWords[0]!))
    expect(Object.getOwnPropertyNames(hira0)).toEqual(Object.getOwnPropertyNames(eagerA.hiraganaWords[0]!))
    expect(JSON.stringify(hira1)).toBe(JSON.stringify(eagerA.hiraganaWords[1]!))

    // Detached getter without the internal index fails cleanly with validation error.
    expect(() => hira0Meaning!.get!.call({})).toThrow(WordsetError)
    expect(() => hira0Kanji!.get!.call({})).toThrow(WordsetError)

    // Reading one word decodes only that word while preserving distinct values across words and wordsets.
    expect(hira0.meaning).toBe("a-meaning-0")
    expect(Object.getOwnPropertyDescriptor(hira0, "meaning")?.get).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(kata0, "meaning")?.get).toBe(kata0Meaning?.get)
    expect(kata0.meaning).toBe("a-kata-0")
    expect(kata0.kanji).toBe("阿0")
    expect(other0.meaning).toBe("b-meaning-0")
    expect(other0.kanji).toBe("亜B")
    expect(lazyA).toEqual(eagerA)
  })

  test("validates all binary entries upfront on open: every cache corruption returns null and evicts the record, and corrupt downloads are never persisted", async () => {
    const { createHash } = await import("node:crypto")
    const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
    const align4 = (n: number) => Math.ceil(n / 4) * 4

    const sample = {
      version: 3,
      assetChecksum: "c".repeat(64),
      hiraganaWords: [
        { kana: "あ", type: "hiragana" as const, meaning: "a", kanji: "亜", romaji: "a-custom", groups: ["h1"], length: 1 },
        { kana: "い", type: "hiragana" as const, meaning: "i", kanji: "意" },
      ],
      katakanaWords: [
        { kana: "ア", type: "katakana" as const, meaning: "a-kata", kanji: "阿" },
      ],
    }
    const validEnvelope = createWordsetEnvelope(sample)

    // Helper to locate sections inside a compact-bin-v1 buffer.
    const layoutOf = (bytes: Uint8Array) => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const totalWords = view.getUint32(24, true) + view.getUint32(28, true) + view.getUint32(32, true)
      const kanaBytesLen = view.getUint32(36, true)
      const meaningBytesLen = view.getUint32(40, true)
      const kanjiBytesLen = view.getUint32(44, true)
      const romajiOverrideCount = view.getUint32(48, true)
      const groupsOverrideCount = view.getUint32(52, true)
      const lengthOverrideCount = view.getUint32(56, true)
      const groupsOverrideTotalItems = view.getUint32(64, true)
      const checksumLen = view.getUint32(68, true)
      const flagsOffset = 72 + checksumLen
      const kanaOffsetsPos = align4(flagsOffset + totalWords)
      const offsetBytes = (totalWords + 1) * 4
      const meaningOffsetsPos = kanaOffsetsPos + offsetBytes
      const kanjiOffsetsPos = meaningOffsetsPos + offsetBytes
      const kanaBytesPos = kanjiOffsetsPos + offsetBytes
      const meaningBytesPos = kanaBytesPos + kanaBytesLen
      const kanjiBytesPos = meaningBytesPos + meaningBytesLen
      const romajiIndicesPos = align4(kanjiBytesPos + kanjiBytesLen)
      const romajiOffsetsPos = romajiIndicesPos + romajiOverrideCount * 4
      const groupsIndicesPos = romajiOffsetsPos + (romajiOverrideCount + 1) * 4
      const groupsCountsPos = groupsIndicesPos + groupsOverrideCount * 4
      const groupsOffsetsPos = groupsCountsPos + groupsOverrideCount * 4
      const lengthIndicesPos = groupsOffsetsPos + (groupsOverrideTotalItems + 1) * 4
      const lengthValuesPos = lengthIndicesPos + lengthOverrideCount * 4
      const overrideBytesPos = lengthValuesPos + lengthOverrideCount * 4
      return {
        totalWords,
        flagsOffset,
        kanaOffsetsPos,
        meaningOffsetsPos,
        kanjiOffsetsPos,
        kanaBytesPos,
        meaningBytesPos,
        kanjiBytesPos,
        kanaBytesLen,
        meaningBytesLen,
        kanjiBytesLen,
        romajiOverrideCount,
        groupsOverrideTotalItems,
        romajiOffsetsPos,
        groupsOffsetsPos,
        overrideBytesPos,
      }
    }

    const mutateBytes = (base: Uint8Array, fn: (bytes: Uint8Array, info: ReturnType<typeof layoutOf>) => void): StoredWordsetEnvelope => {
      const mutated = base.slice()
      fn(mutated, layoutOf(mutated))
      return { ...validEnvelope, bytes: mutated }
    }

    // Build a non-NUL-separated buffer (embedded NUL in meaning) to test straddling UTF-8 boundaries.
    const nonNulBase = encodeBinaryWordset({
      version: 3,
      assetChecksum: "c".repeat(64),
      hiraganaWords: [
        { kana: "あ\0い", type: "hiragana", meaning: "a\0b", kanji: "亜\0意" },
        { kana: "う", type: "hiragana", meaning: "cd", kanji: "宇" },
      ],
      katakanaWords: [],
    })

    const cacheCorruptions: Array<{ name: string; envelope: StoredWordsetEnvelope }> = [
      { name: "mismatched version", envelope: { ...validEnvelope, version: 99 } },
      { name: "mismatched checksum", envelope: { ...validEnvelope, assetChecksum: "d".repeat(64) } },
      { name: "truncated payload", envelope: { ...validEnvelope, bytes: validEnvelope.bytes.slice(0, validEnvelope.bytes.byteLength - 8) } },
      {
        name: "invalid header flags",
        envelope: mutateBytes(validEnvelope.bytes, b => {
          new DataView(b.buffer).setUint32(8, 0xffffffff, true)
        }),
      },
      {
        name: "out-of-bounds kanaBytesLength",
        envelope: mutateBytes(validEnvelope.bytes, b => {
          new DataView(b.buffer).setUint32(36, 999999, true)
        }),
      },
      {
        name: "reserved word flag bit",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.flagsOffset + 1] = b[info.flagsOffset + 1]! | 0x80
        }),
      },
      {
        name: "romaji override flag set without override table entry",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.flagsOffset + 1] = b[info.flagsOffset + 1]! | (1 << 3)
        }),
      },
      {
        name: "groups override flag set without override table entry",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.flagsOffset + 1] = b[info.flagsOffset + 1]! | (1 << 4)
        }),
      },
      {
        name: "length override flag set without override table entry",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.flagsOffset + 1] = b[info.flagsOffset + 1]! | (1 << 5)
        }),
      },
      {
        name: "override table entry with cleared word flag bit",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.flagsOffset] = b[info.flagsOffset]! & ~(1 << 3)
        }),
      },
      {
        name: "non-monotonic kana column offsets",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          const offsets = new Uint32Array(b.buffer, info.kanaOffsetsPos, info.totalWords + 1)
          offsets[1] = offsets[2]!
        }),
      },
      {
        name: "out-of-bounds meaning column offset",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          const offsets = new Uint32Array(b.buffer, info.meaningOffsetsPos, info.totalWords + 1)
          offsets[1] = info.meaningBytesLen + 5
        }),
      },
      {
        name: "missing NUL separator in kana column",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          const offsets = new Uint32Array(b.buffer, info.kanaOffsetsPos, info.totalWords + 1)
          b[info.kanaBytesPos + offsets[1]! - 1] = 0x20
        }),
      },
      {
        name: "missing NUL separator in meaning column",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          const offsets = new Uint32Array(b.buffer, info.meaningOffsetsPos, info.totalWords + 1)
          b[info.meaningBytesPos + offsets[1]! - 1] = 0x20
        }),
      },
      {
        name: "embedded NUL inside NUL-separated meaning slice",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.meaningBytesPos] = 0x00
        }),
      },
      {
        name: "embedded NUL inside NUL-separated kanji slice",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.kanjiBytesPos] = 0x00
        }),
      },
      {
        name: "invalid UTF-8 in kana column (0xff)",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.kanaBytesPos] = 0xff
        }),
      },
      {
        name: "invalid UTF-8 surrogate in meaning column (0xed 0xa0 0x80)",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          const offsets = new Uint32Array(b.buffer, info.meaningOffsetsPos, info.totalWords + 1)
          // Third word meaning is "a-kata" (6 bytes), overwrite first 3 bytes with UTF-16 surrogate
          const start = info.meaningBytesPos + offsets[2]!
          b[start] = 0xed
          b[start + 1] = 0xa0
          b[start + 2] = 0x80
        }),
      },
      {
        name: "invalid UTF-8 in kanji column (overlong 0xc0 0xaf)",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          b[info.kanjiBytesPos] = 0xc0
          b[info.kanjiBytesPos + 1] = 0xaf
        }),
      },
      {
        name: "straddling multi-byte UTF-8 across non-NUL-separated kana slice boundary",
        envelope: mutateBytes(nonNulBase, (b, info) => {
          const offsets = new Uint32Array(b.buffer, info.kanaOffsetsPos, info.totalWords + 1)
          // Move boundary 1 byte into the 3-byte UTF-8 sequence of word 1 ("う": 0xe3 0x81 0x86)
          offsets[1] = offsets[1]! + 1
        }),
      },
      {
        name: "empty kana",
        envelope: {
          ...validEnvelope,
          version: 1,
          assetChecksum: undefined,
          bytes: encodeBinaryWordset({
            version: 1,
            hiraganaWords: [{ kana: "", type: "hiragana" }],
            katakanaWords: [],
          }),
        },
      },
      {
        name: "ASCII whitespace-only kana",
        envelope: {
          ...validEnvelope,
          version: 1,
          assetChecksum: undefined,
          bytes: encodeBinaryWordset({
            version: 1,
            hiraganaWords: [{ kana: " \t\n ", type: "hiragana" }],
            katakanaWords: [],
          }),
        },
      },
      {
        name: "Unicode ideographic whitespace-only kana (U+3000)",
        envelope: {
          ...validEnvelope,
          version: 1,
          assetChecksum: undefined,
          bytes: encodeBinaryWordset({
            version: 1,
            hiraganaWords: [{ kana: "\u3000", type: "hiragana" }],
            katakanaWords: [],
          }),
        },
      },
      {
        name: "Unicode BOM whitespace-only kana (U+FEFF)",
        envelope: {
          ...validEnvelope,
          version: 1,
          assetChecksum: undefined,
          bytes: encodeBinaryWordset({
            version: 1,
            hiraganaWords: [{ kana: "\uFEFF", type: "hiragana" }],
            katakanaWords: [],
          }),
        },
      },
      {
        name: "invalid UTF-8 in romaji override",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          const romajiOffsets = new Uint32Array(b.buffer, info.romajiOffsetsPos, info.romajiOverrideCount + 1)
          b[info.overrideBytesPos + romajiOffsets[0]!] = 0xff
        }),
      },
      {
        name: "invalid UTF-8 in groups override",
        envelope: mutateBytes(validEnvelope.bytes, (b, info) => {
          const groupsOffsets = new Uint32Array(b.buffer, info.groupsOffsetsPos, info.groupsOverrideTotalItems + 1)
          b[info.overrideBytesPos + groupsOffsets[0]!] = 0xff
        }),
      },
      {
        name: "disallowed empty romaji override on regular kana",
        envelope: {
          ...validEnvelope,
          version: 1,
          assetChecksum: undefined,
          bytes: encodeBinaryWordset({
            version: 1,
            hiraganaWords: [{ kana: "あ", type: "hiragana", romaji: "", groups: [] }],
            katakanaWords: [],
          }),
        },
      },
      {
        name: "disallowed whitespace-only romaji override",
        envelope: {
          ...validEnvelope,
          version: 1,
          assetChecksum: undefined,
          bytes: encodeBinaryWordset({
            version: 1,
            hiraganaWords: [{ kana: "ゝ", type: "hiragana", romaji: "   ", groups: [] }],
            katakanaWords: [],
          }),
        },
      },
      {
        name: "disallowed empty romaji override with non-empty groups",
        envelope: {
          ...validEnvelope,
          version: 1,
          assetChecksum: undefined,
          bytes: encodeBinaryWordset({
            version: 1,
            hiraganaWords: [{ kana: "ゝ", type: "hiragana", romaji: "", groups: ["h1"] }],
            katakanaWords: [],
          }),
        },
      },
    ]

    // 1. Every cache corruption must fail upfront on readCache -> return null and delete the record.
    for (const { name, envelope: badEnvelope } of cacheCorruptions) {
      const entries = new Map<string, unknown>([["en", badEnvelope]])
      const remove = mock(async (lang: string) => { entries.delete(lang) })
      const events: WordsetEvent[] = []
      const service = new WordsetAcquisition({
        storage: {
          read: async lang => entries.get(lang),
          write: async (lang, data) => { entries.set(lang, data) },
          remove,
        },
        fetch: async () => new Response(null, { status: 500 }),
        mobile: () => false,
        confirmation: () => {},
      })
      service.subscribeUpdates(e => events.push(e))

      expect(await service.readCache("en"), `readCache should return null for: ${name}`).toBeNull()
      expect(remove, `readCache should remove record for: ${name}`).toHaveBeenCalledWith("en")
      expect(entries.has("en"), `cache entry should be deleted for: ${name}`).toBe(false)
      expect(events, `diagnostic event should be emitted for: ${name}`).toContainEqual(
        expect.objectContaining({
          type: "diagnostic",
          lang: "en",
          error: expect.objectContaining({ kind: "validation" }),
        }),
      )
    }

    // 2. Corrupt downloaded binaries (matching manifest checksum & format) must be rejected and NEVER persisted.
    const downloadCorruptions: Array<{ name: string; bytes: Uint8Array; version: number }> = [
      {
        name: "reserved flag bit in downloaded binary",
        version: 3,
        bytes: (() => {
          const base = encodeBinaryWordset({
            version: 3,
            hiraganaWords: [
              { kana: "あ", type: "hiragana", meaning: "a" },
              { kana: "い", type: "hiragana", meaning: "i" },
            ],
            katakanaWords: [],
          })
          const info = layoutOf(base)
          base[info.flagsOffset + 1] = base[info.flagsOffset + 1]! | 0x80
          return base
        })(),
      },
      {
        name: "invalid UTF-8 in downloaded binary meaning",
        version: 3,
        bytes: (() => {
          const base = encodeBinaryWordset({
            version: 3,
            hiraganaWords: [{ kana: "あ", type: "hiragana", meaning: "hello" }],
            katakanaWords: [],
          })
          const info = layoutOf(base)
          base[info.meaningBytesPos] = 0xff
          return base
        })(),
      },
      {
        name: "blank kana in downloaded binary",
        version: 3,
        bytes: encodeBinaryWordset({
          version: 3,
          hiraganaWords: [{ kana: "   ", type: "hiragana" }],
          katakanaWords: [],
        }),
      },
      {
        name: "invalid UTF-8 in downloaded binary romaji override",
        version: 3,
        bytes: (() => {
          const base = encodeBinaryWordset({
            version: 3,
            hiraganaWords: [{ kana: "あ", type: "hiragana", romaji: "custom-a" }],
            katakanaWords: [],
          })
          const info = layoutOf(base)
          const romajiOffsets = new Uint32Array(base.buffer, info.romajiOffsetsPos, info.romajiOverrideCount + 1)
          base[info.overrideBytesPos + romajiOffsets[0]!] = 0xff
          return base
        })(),
      },
      {
        name: "invalid UTF-8 in downloaded binary groups override",
        version: 3,
        bytes: (() => {
          const base = encodeBinaryWordset({
            version: 3,
            hiraganaWords: [{ kana: "あ", type: "hiragana", groups: ["h1"] }],
            katakanaWords: [],
          })
          const info = layoutOf(base)
          const groupsOffsets = new Uint32Array(base.buffer, info.groupsOffsetsPos, info.groupsOverrideTotalItems + 1)
          base[info.overrideBytesPos + groupsOffsets[0]!] = 0xff
          return base
        })(),
      },
      {
        name: "disallowed blank romaji override in downloaded binary",
        version: 3,
        bytes: encodeBinaryWordset({
          version: 3,
          hiraganaWords: [{ kana: "あ", type: "hiragana", romaji: "  ", groups: [] }],
          katakanaWords: [],
        }),
      },
    ]

    for (const { name, bytes, version } of downloadCorruptions) {
      const checksum = sha256(bytes)
      const manifest = {
        schemaVersion: 1 as const,
        datasets: {
          en: {
            language: "en" as const,
            version,
            bytes: bytes.byteLength,
            checksum,
            url: `/wordsets/en-${checksum}.bin`,
            format: COMPACT_WORDSET_BINARY_FORMAT,
          },
          es: {
            language: "es" as const,
            version,
            bytes: bytes.byteLength,
            checksum,
            url: `/wordsets/es-${checksum}.bin`,
            format: COMPACT_WORDSET_BINARY_FORMAT,
          },
        },
      }
      const entries = new Map<string, unknown>()
      const write = mock(async (lang: string, data: unknown) => { entries.set(lang, data) })
      const service = new WordsetAcquisition({
        storage: {
          read: async lang => entries.get(lang),
          write,
          remove: async lang => { entries.delete(lang) },
        },
        fetch: async input =>
          String(input).endsWith("manifest.json")
            ? new Response(JSON.stringify(manifest))
            : new Response(bytes.slice()),
        mobile: () => false,
        confirmation: () => {},
      })

      await expect(service.acquire("en"), `acquire should reject for: ${name}`).rejects.toMatchObject({
        kind: "validation",
      })
      expect(write, `storage.write must not be called for: ${name}`).not.toHaveBeenCalled()
      expect(entries.has("en"), `storage must remain empty for: ${name}`).toBe(false)
    }

    // 3. Legitimate empty romaji overrides remain accepted across cache reads and downloads.
    const validEmptyRomajiBytes = encodeBinaryWordset({
      version: 3,
      hiraganaWords: [{ kana: "ゝ", type: "hiragana", romaji: "", groups: [], meaning: "repeat" }],
      katakanaWords: [{ kana: "ー", type: "katakana", romaji: "" }],
    })
    const validEmptyChecksum = sha256(validEmptyRomajiBytes)
    const validEmptyManifest = {
      schemaVersion: 1 as const,
      datasets: {
        en: {
          language: "en" as const,
          version: 3,
          bytes: validEmptyRomajiBytes.byteLength,
          checksum: validEmptyChecksum,
          url: `/wordsets/en-${validEmptyChecksum}.bin`,
          format: COMPACT_WORDSET_BINARY_FORMAT,
        },
        es: {
          language: "es" as const,
          version: 3,
          bytes: validEmptyRomajiBytes.byteLength,
          checksum: validEmptyChecksum,
          url: `/wordsets/es-${validEmptyChecksum}.bin`,
          format: COMPACT_WORDSET_BINARY_FORMAT,
        },
      },
    }
    const validEmptyEntries = new Map<string, unknown>()
    const validEmptyWrite = mock(async (lang: string, data: unknown) => { validEmptyEntries.set(lang, data) })
    const validEmptyRemove = mock(async (lang: string) => { validEmptyEntries.delete(lang) })
    const validEmptyService = new WordsetAcquisition({
      storage: {
        read: async lang => validEmptyEntries.get(lang),
        write: validEmptyWrite,
        remove: validEmptyRemove,
      },
      fetch: async input =>
        String(input).endsWith("manifest.json")
          ? new Response(JSON.stringify(validEmptyManifest))
          : new Response(validEmptyRomajiBytes.slice()),
      mobile: () => false,
      confirmation: () => {},
    })

    let resolveDurable!: () => void
    const durable = new Promise<void>(resolve => { resolveDurable = resolve })
    validEmptyService.subscribe(state => {
      if (state.status === "ready" && state.persistence === "durable") resolveDurable()
    })

    const acquiredEmpty = await validEmptyService.acquire("en")
    await durable
    expect(validEmptyWrite).toHaveBeenCalledTimes(1)
    expect(validEmptyEntries.has("en")).toBe(true)
    expect(acquiredEmpty.hiraganaWords[0]).toMatchObject({ kana: "ゝ", romaji: "", groups: [], meaning: "repeat" })
    expect(acquiredEmpty.katakanaWords[0]).toMatchObject({ kana: "ー", romaji: "", groups: [] })

    const cachedEmpty = await validEmptyService.readCache("en")
    expect(cachedEmpty).not.toBeNull()
    expect(validEmptyRemove).not.toHaveBeenCalled()
    expect(validEmptyEntries.has("en")).toBe(true)
    expect(cachedEmpty!.hiraganaWords[0]).toMatchObject({ kana: "ゝ", romaji: "", groups: [], meaning: "repeat" })
    expect(cachedEmpty!.katakanaWords[0]).toMatchObject({ kana: "ー", romaji: "", groups: [] })
  })

  test("rejects all mutations on lazy word lists without altering data while preserving copy, filter, and eager parity", () => {
    const sample: WordSets = {
      version: 4,
      assetChecksum: "f".repeat(64),
      hiraganaWords: [
        { kana: "う", romaji: "u", type: "hiragana", groups: ["h1"], meaning: "cormorant" },
        { kana: "あ", romaji: "a", type: "hiragana", groups: ["h1"], meaning: "a" },
        { kana: "い", romaji: "i", type: "hiragana", groups: ["h1"], meaning: "stomach" },
      ],
      katakanaWords: [
        { kana: "ア", romaji: "a", type: "katakana", groups: ["k1"], meaning: "a-kata" },
      ],
      bothForms: [
        { kana: "ア", romaji: "a", type: "katakana", groups: ["k1"], meaning: "a-kata" },
      ],
    }
    const binaryBytes = encodeBinaryWordset(sample)
    const eager = decodeBinaryWordset(binaryBytes)
    const lazy = decodeBinaryWordsetLazy(binaryBytes)
    const replacement = { kana: "え", romaji: "e", type: "hiragana" as const, groups: ["h1"], meaning: "picture" }

    const list = lazy.hiraganaWords
    const originalFirst = list[0]!
    const originalSecond = list[1]!
    const originalThird = list[2]!

    // Direct assignments, length changes, property definitions, deletions, and prototype/extensibility changes fail.
    expect(() => { list[0] = replacement }).toThrow(TypeError)
    expect(() => { list[list.length] = replacement }).toThrow(TypeError)
    expect(() => { (list as unknown as Record<string, unknown>).extra = 1 }).toThrow(TypeError)
    expect(() => { list.length = 0 }).toThrow(TypeError)
    expect(() => { list.length = 10 }).toThrow(TypeError)
    expect(() => Object.defineProperty(list, "0", { value: replacement })).toThrow(TypeError)
    expect(() => Object.defineProperty(list, "length", { value: 1 })).toThrow(TypeError)
    expect(() => Object.defineProperty(list, "extra", { value: 1 })).toThrow(TypeError)
    expect(() => { delete (list as unknown[])[0] }).toThrow(TypeError)
    expect(() => { delete (list as unknown as Record<string, unknown>).extra }).toThrow(TypeError)
    expect(() => Object.setPrototypeOf(list, {})).toThrow(TypeError)
    expect(() => Object.preventExtensions(list)).toThrow(TypeError)

    // Extracting, adding, and sorting/reordering methods fail (both direct calls and Array.prototype.call).
    expect(() => list.pop()).toThrow(TypeError)
    expect(() => list.shift()).toThrow(TypeError)
    expect(() => list.splice(0, 1)).toThrow(TypeError)
    expect(() => list.push(replacement)).toThrow(TypeError)
    expect(() => list.unshift(replacement)).toThrow(TypeError)
    expect(() => list.splice(0, 0, replacement)).toThrow(TypeError)
    expect(() => list.sort((a, b) => a.kana.localeCompare(b.kana))).toThrow(TypeError)
    expect(() => list.reverse()).toThrow(TypeError)
    expect(() => list.fill(replacement)).toThrow(TypeError)
    expect(() => list.copyWithin(0, 1)).toThrow(TypeError)

    expect(() => Array.prototype.pop.call(list)).toThrow(TypeError)
    expect(() => Array.prototype.shift.call(list)).toThrow(TypeError)
    expect(() => Array.prototype.push.call(list, replacement)).toThrow(TypeError)
    expect(() => Array.prototype.sort.call(list, (a, b) => a.kana.localeCompare(b.kana))).toThrow(TypeError)
    expect(() => Array.prototype.reverse.call(list)).toThrow(TypeError)

    // Single-element and empty lazy lists also reject mutations.
    expect(() => lazy.katakanaWords.sort()).toThrow(TypeError)
    expect(() => lazy.katakanaWords.pop()).toThrow(TypeError)
    expect(() => lazy.katakanaWords.push(replacement)).toThrow(TypeError)

    const emptySample: WordSets = {
      version: 1,
      hiraganaWords: [],
      katakanaWords: [],
    }
    const emptyBytes = encodeBinaryWordset(emptySample)
    const emptyEager = decodeBinaryWordset(emptyBytes)
    const emptyLazy = decodeBinaryWordsetLazy(emptyBytes)
    const explicitEmptyBothFormsLazy = decodeBinaryWordsetLazy(encodeBinaryWordset({
      version: 1,
      hiraganaWords: [{ kana: "あ", romaji: "a", type: "hiragana", groups: ["h1"] }],
      katakanaWords: [{ kana: "ア", romaji: "a", type: "katakana", groups: ["k1"] }],
      bothForms: [],
    }))
    for (const emptyList of [
      emptyLazy.hiraganaWords,
      emptyLazy.katakanaWords,
      explicitEmptyBothFormsLazy.bothForms!,
    ]) {
      expect(() => emptyList.sort()).toThrow(new TypeError("Lazy binary wordset lists are read-only"))
      expect(() => emptyList.sort((a, b) => a.kana.localeCompare(b.kana))).toThrow(
        new TypeError("Lazy binary wordset lists are read-only"),
      )
      expect(() => emptyList.reverse()).toThrow(new TypeError("Lazy binary wordset lists are read-only"))
      expect(() => emptyList.fill(replacement)).toThrow(new TypeError("Lazy binary wordset lists are read-only"))
      expect(() => emptyList.copyWithin(0, 0)).toThrow(new TypeError("Lazy binary wordset lists are read-only"))
      expect(() => emptyList.push(replacement)).toThrow(TypeError)
      expect(() => emptyList.unshift(replacement)).toThrow(TypeError)
      expect(() => emptyList.pop()).toThrow(TypeError)
      expect(() => emptyList.shift()).toThrow(TypeError)
      expect(() => emptyList.splice(0, 0, replacement)).toThrow(TypeError)
      expect(() => { emptyList[0] = replacement }).toThrow(TypeError)
      expect(() => { emptyList.length = 1 }).toThrow(TypeError)
      expect(() => Object.defineProperty(emptyList, "0", { value: replacement })).toThrow(TypeError)
      expect(() => Object.defineProperty(emptyList, "length", { value: 1 })).toThrow(TypeError)
      expect(() => { delete (emptyList as unknown as Record<string, unknown>).extra }).toThrow(TypeError)
      expect(() => Object.setPrototypeOf(emptyList, {})).toThrow(TypeError)
      expect(() => Object.preventExtensions(emptyList)).toThrow(TypeError)
      expect(Array.isArray(emptyList)).toBe(true)
      expect(isLazyBinaryWordList(emptyList)).toBe(true)
      expect(isLazyDerivedGroupPool(emptyList)).toBe(true)
      expect(emptyList).toHaveLength(0)
      expect(emptyList).toEqual([])
      expect([...emptyList]).toEqual([])
      expect(emptyList.slice()).toEqual([])
    }
    expect(emptyLazy).toEqual(emptyEager)

    // None of the failed mutations altered length, elements, or memoized object identity.
    expect(list).toHaveLength(3)
    expect(list[0]).toBe(originalFirst)
    expect(list[1]).toBe(originalSecond)
    expect(list[2]).toBe(originalThird)

    // Non-mutating copy, filter, and eager parity continue to work identically.
    const spreadCopy = [...list]
    const sliceCopy = list.slice()
    const filtered = list.filter(word => word.kana !== "い")
    expect(spreadCopy).toEqual(eager.hiraganaWords)
    expect(sliceCopy).toEqual(eager.hiraganaWords)
    expect(filtered.map(word => word.kana)).toEqual(["う", "あ"])

    // Copies are normal mutable arrays.
    spreadCopy.pop()
    expect(spreadCopy).toHaveLength(2)
    expect(list).toHaveLength(3)

    expect(lazy).toEqual(eager)
  })

  test("regression: lazy binary reader isolates input bytes before validation so post-open buffer mutations leave all values intact", () => {
    const sample: WordSets = {
      version: 6,
      assetChecksum: "d".repeat(64),
      hiraganaWords: [
        ...Array.from({ length: 40 }, (_, i) => ({
          kana: `あいう${i}`,
          romaji: `aiu${i}`,
          type: "hiragana" as const,
          groups: ["h1"],
          meaning: `meaning-${i}`,
          kanji: `漢字${i}`,
        })),
        {
          kana: "えお",
          romaji: "custom-eo",
          type: "hiragana",
          groups: ["h1", "custom-group"],
          meaning: "override-meaning",
          kanji: "絵尾",
          length: 9,
        },
      ],
      katakanaWords: [
        {
          kana: "アイウ",
          romaji: "aiu",
          type: "katakana",
          groups: ["k1"],
          meaning: "kata-meaning",
          kanji: "亜伊宇",
        },
      ],
      bothForms: [
        {
          kana: "カキク",
          romaji: "kakiku",
          type: "katakana",
          groups: ["k2"],
          meaning: "both-meaning",
          kanji: "柿句",
          length: 3,
        },
      ],
    }

    const encoded = encodeBinaryWordset(sample)
    const eager = decodeBinaryWordset(encoded)

    const verifyIsolated = (mutableBytes: Uint8Array, mutate: (bytes: Uint8Array) => void) => {
      const lazy = decodeBinaryWordsetLazy(mutableBytes, {
        version: sample.version,
        assetChecksum: sample.assetChecksum,
      })

      // Materialize one word's kana before mutation while leaving its lazy meaning/kanji and all other words unread.
      const preReadWord = lazy.hiraganaWords[0]!
      expect(preReadWord.kana).toBe("あいう0")
      expect(Object.getOwnPropertyDescriptor(preReadWord, "meaning")?.get).toBeTypeOf("function")
      expect(Object.getOwnPropertyDescriptor(preReadWord, "kanji")?.get).toBeTypeOf("function")

      mutate(mutableBytes)

      // Previously unread lazy fields on the already-materialized word remain intact.
      expect(preReadWord.meaning).toBe("meaning-0")
      expect(preReadWord.kanji).toBe("漢字0")

      // Full sequential scan (triggering bulk kana promotion), sparse overrides, katakanaWords, and bothForms remain intact.
      expect(lazy).toEqual(eager)
      expect(lazy.hiraganaWords[40]).toEqual(eager.hiraganaWords[40])
      expect(lazy.katakanaWords[0]).toEqual(eager.katakanaWords[0])
      expect(lazy.bothForms?.[0]).toEqual(eager.bothForms?.[0])
    }

    // 1. Destructive overwrite (0xff across header, flags, offsets, string columns, and overrides) on aligned Uint8Array.
    verifyIsolated(encoded.slice(), bytes => {
      bytes.fill(0xff)
    })

    // 2. Targeted valid-UTF-8 in-place mutation of string payload bytes (silent tampering check).
    verifyIsolated(encoded.slice(), bytes => {
      const needle = new TextEncoder().encode("override-meaning")
      let pos = -1
      for (let i = 0; i <= bytes.byteLength - needle.byteLength; i += 1) {
        let match = true
        for (let j = 0; j < needle.byteLength; j += 1) {
          if (bytes[i + j] !== needle[j]) {
            match = false
            break
          }
        }
        if (match) {
          pos = i
          break
        }
      }
      expect(pos).toBeGreaterThan(-1)
      bytes.set(new TextEncoder().encode("TAMPERED-MEANING"), pos)
    })

    // 3. Node/Bun Buffer input (where Buffer.prototype.slice returns a shared view rather than a copy).
    verifyIsolated(Buffer.from(encoded), bytes => {
      bytes.fill(0x00)
    })

    // 4. Aligned subarray view (byteOffset = 4) into a larger mutable backing buffer.
    const padded = new Uint8Array(encoded.byteLength + 8)
    padded.set(encoded, 4)
    const alignedSubarray = padded.subarray(4, 4 + encoded.byteLength)
    verifyIsolated(alignedSubarray, () => {
      padded.fill(0xaa)
    })
  })

  test("deterministic validator parity: eager and lazy decoders accept or reject identical byte and offset mutations across all columns, variants, and 4-byte ASCII alignments", () => {
    const align4 = (n: number) => Math.ceil(n / 4) * 4

    type ColumnName = "kana" | "meaning" | "kanji"
    type DecodeOutcome =
      | { ok: true; value: WordSets }
      | { ok: false; kind: string }

    const runDecode = (
      fn: (bytes: Uint8Array) => WordSets,
      bytes: Uint8Array,
    ): DecodeOutcome => {
      try {
        return { ok: true, value: fn(bytes) }
      } catch (error) {
        if (error instanceof WordsetError) {
          return { ok: false, kind: error.kind }
        }
        throw error
      }
    }

    let acceptedCases = 0
    let rejectedCases = 0
    const assertParity = (label: string, bytes: Uint8Array) => {
      const eager = runDecode(decodeBinaryWordset, bytes)
      const lazy = runDecode(decodeBinaryWordsetLazy, bytes)
      expect(lazy.ok, `accept/reject mismatch for ${label}`).toBe(eager.ok)
      if (!eager.ok) {
        expect(lazy.ok ? "ok" : lazy.kind, `error kind mismatch for ${label}`).toBe(eager.kind)
        expect(eager.kind, `expected validation error for ${label}`).toBe("validation")
        rejectedCases += 1
      } else {
        expect(lazy.ok ? lazy.value : null, `decoded value mismatch for ${label}`).toEqual(eager.value)
        acceptedCases += 1
      }
    }

    const columnInfoOf = (bytes: Uint8Array, column: ColumnName) => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const totalWords = view.getUint32(24, true) + view.getUint32(28, true) + view.getUint32(32, true)
      const kanaLen = view.getUint32(36, true)
      const meaningLen = view.getUint32(40, true)
      const kanjiLen = view.getUint32(44, true)
      const checksumLen = view.getUint32(68, true)
      const flagsOffset = 72 + checksumLen
      const kanaOffsetsPos = align4(flagsOffset + totalWords)
      const offsetBytes = (totalWords + 1) * 4
      const meaningOffsetsPos = kanaOffsetsPos + offsetBytes
      const kanjiOffsetsPos = meaningOffsetsPos + offsetBytes
      const kanaBytesPos = kanjiOffsetsPos + offsetBytes
      const meaningBytesPos = kanaBytesPos + kanaLen
      const kanjiBytesPos = meaningBytesPos + meaningLen

      if (column === "kana") {
        return { totalWords, offsetsPos: kanaOffsetsPos, bytesPos: kanaBytesPos, bytesLen: kanaLen }
      }
      if (column === "meaning") {
        return { totalWords, offsetsPos: meaningOffsetsPos, bytesPos: meaningBytesPos, bytesLen: meaningLen }
      }
      return { totalWords, offsetsPos: kanjiOffsetsPos, bytesPos: kanjiBytesPos, bytesLen: kanjiLen }
    }

    const mutate = (
      base: Uint8Array,
      column: ColumnName,
      fn: (buf: Uint8Array, offsets: Uint32Array, info: ReturnType<typeof columnInfoOf>) => void,
    ): Uint8Array => {
      const copy = base.slice()
      const info = columnInfoOf(copy, column)
      const offsets = new Uint32Array(copy.buffer, info.offsetsPos, info.totalWords + 1)
      fn(copy, offsets, info)
      return copy
    }

    const columns: readonly ColumnName[] = ["kana", "meaning", "kanji"]

    for (const nulSeparated of [true, false] as const) {
      const sepTag = nulSeparated ? "nul" : "non-nul"
      const nulEmbed = nulSeparated ? "" : "\0"
      const seenKanaWord1Alignments = new Set<number>()
      const seenMeaningAlignments = new Set<number>()
      const seenKanjiAlignments = new Set<number>()

      for (const align of [0, 1, 2, 3] as const) {
        // Varying word 0 kana pad by 0..3 bytes shifts kana word 1, meaningBytesPos, and kanjiBytesPos across all 4 mod-4 alignments.
        const pad = "p".repeat(align)
        const longAscii = "abcdefghijklmnopqrstuvwxyz012345" // 32 bytes -> 8 full SWAR u32 words
        const base = encodeBinaryWordset({
          version: 1,
          hiraganaWords: [
            {
              kana: `a${pad}${nulEmbed}`,
              type: "hiragana",
              meaning: `m${nulEmbed}`,
              kanji: `k${nulEmbed}`,
            },
            {
              kana: longAscii,
              type: "hiragana",
              meaning: longAscii,
              kanji: longAscii,
            },
            {
              kana: "éあ🌸",
              type: "hiragana",
              meaning: "café漢字🌸",
              kanji: "亜é🌸",
            },
            {
              kana: "end0123456789abcd",
              type: "hiragana",
              meaning: "tail0123456789abcd",
              kanji: "last0123456789abcd",
            },
          ],
          katakanaWords: [],
        })

        // Verify expected header NUL-separated flags and record achieved column byte alignments.
        const headerFlags = new DataView(base.buffer, base.byteOffset, base.byteLength).getUint32(8, true)
        expect((headerFlags & (1 << 3)) !== 0).toBe(nulSeparated)
        expect((headerFlags & (1 << 4)) !== 0).toBe(nulSeparated)
        expect((headerFlags & (1 << 5)) !== 0).toBe(nulSeparated)
        const kanaBaseInfo = columnInfoOf(base, "kana")
        const kanaBaseOffsets = new Uint32Array(base.buffer, kanaBaseInfo.offsetsPos, kanaBaseInfo.totalWords + 1)
        seenKanaWord1Alignments.add((kanaBaseInfo.bytesPos + kanaBaseOffsets[1]!) & 3)
        seenMeaningAlignments.add(columnInfoOf(base, "meaning").bytesPos & 3)
        seenKanjiAlignments.add(columnInfoOf(base, "kanji").bytesPos & 3)

        assertParity(`${sepTag}[align=${align}] base`, base)

        for (const col of columns) {
          const baseInfo = columnInfoOf(base, col)
          const baseOffsets = new Uint32Array(base.buffer, baseInfo.offsetsPos, baseInfo.totalWords + 1)
          const longStart = baseOffsets[1]!
          const longEnd = nulSeparated ? baseOffsets[2]! - 1 : baseOffsets[2]!
          const multiStart = baseOffsets[2]!

          // 1. Corrupt every 4-byte SWAR lane (0..3) inside the long ASCII word.
          const singleByteCorruptions = [0x00, 0x80, 0xc0, 0xc2, 0xe3, 0xf0, 0xff]
          for (let lane = 0; lane < 4; lane += 1) {
            const targetPos = baseInfo.bytesPos + longStart + 4 + lane
            for (const badByte of singleByteCorruptions) {
              assertParity(
                `${sepTag}[align=${align}][${col}] lane=${lane} byte=0x${badByte.toString(16)}`,
                mutate(base, col, b => {
                  b[targetPos] = badByte
                }),
              )
            }
          }

          // 2. Multi-byte invalid UTF-8 sequences inside the long ASCII run.
          const invalidSequences: Array<[string, number[]]> = [
            ["overlong-2", [0xc1, 0xbf]],
            ["overlong-3", [0xe0, 0x9f, 0x80]],
            ["surrogate-lo", [0xed, 0xa0, 0x80]],
            ["surrogate-hi", [0xed, 0xbf, 0xbf]],
            ["overlong-4", [0xf0, 0x8f, 0x80, 0x80]],
            ["above-max-scalar", [0xf4, 0x90, 0x80, 0x80]],
            ["lead-f5", [0xf5, 0x80, 0x80, 0x80]],
          ]
          for (const [seqName, seq] of invalidSequences) {
            const pos = baseInfo.bytesPos + longStart + 8 + align
            assertParity(
              `${sepTag}[align=${align}][${col}] invalid-${seqName}`,
              mutate(base, col, b => {
                for (let j = 0; j < seq.length; j += 1) {
                  b[pos + j] = seq[j]!
                }
              }),
            )
          }

          // 3. Valid multi-byte UTF-8 sequences spliced inside the long ASCII run.
          const validSequences: Array<[string, number[]]> = [
            ["utf8-2byte", [0xc3, 0xa9]], // é
            ["utf8-3byte", [0xe3, 0x81, 0x82]], // あ
            ["utf8-4byte", [0xf0, 0x9f, 0x8c, 0xb8]], // 🌸
            ["utf8-u180e-non-ws", [0xe1, 0xa0, 0x8e]], // U+180E (not ECMAScript \s)
          ]
          for (const [seqName, seq] of validSequences) {
            const pos = baseInfo.bytesPos + longStart + 8 + align
            assertParity(
              `${sepTag}[align=${align}][${col}] valid-${seqName}`,
              mutate(base, col, b => {
                for (let j = 0; j < seq.length; j += 1) {
                  b[pos + j] = seq[j]!
                }
              }),
            )
          }

          // 4. Truncated multi-byte UTF-8 sequences at column EOF.
          const truncatedEof: Array<[string, number[]]> = [
            ["eof-2byte", [0xc2]],
            ["eof-3byte", [0xe3, 0x81]],
            ["eof-4byte", [0xf0, 0x9f, 0x8c]],
          ]
          for (const [seqName, seq] of truncatedEof) {
            assertParity(
              `${sepTag}[align=${align}][${col}] ${seqName}`,
              mutate(base, col, (b, _offsets, info) => {
                const start = info.bytesPos + info.bytesLen - seq.length
                for (let j = 0; j < seq.length; j += 1) {
                  b[start + j] = seq[j]!
                }
              }),
            )
          }

          // 5. Whitespace-only word replacement (rejected for kana, accepted for meaning/kanji).
          const whitespaceFills: Array<[string, number[]]> = [
            ["ascii-space", [0x20]],
            ["ascii-tab-crlf", [0x09, 0x0a, 0x0d]],
            ["nbsp-2byte", [0xc2, 0xa0]],
            ["ideographic-3byte", [0xe3, 0x80, 0x80]],
            ["bom-3byte", [0xef, 0xbb, 0xbf]],
          ]
          for (const [wsName, pattern] of whitespaceFills) {
            assertParity(
              `${sepTag}[align=${align}][${col}] ws-${wsName}`,
              mutate(base, col, b => {
                const sliceLen = longEnd - longStart
                const usable = Math.floor(sliceLen / pattern.length) * pattern.length
                for (let j = 0; j < usable; j += 1) {
                  b[baseInfo.bytesPos + longStart + j] = pattern[j % pattern.length]!
                }
                for (let j = usable; j < sliceLen; j += 1) {
                  b[baseInfo.bytesPos + longStart + j] = 0x20
                }
              }),
            )
          }

          // 6. Offset mutations: start, end, non-monotonic, out-of-bounds, boundary shifts, and NUL separator corruption.
          assertParity(
            `${sepTag}[align=${align}][${col}] nonzero-start-offset`,
            mutate(base, col, (_b, offsets) => { offsets[0] = 1 }),
          )
          assertParity(
            `${sepTag}[align=${align}][${col}] short-end-offset`,
            mutate(base, col, (_b, offsets, info) => { offsets[info.totalWords] = info.bytesLen - 1 }),
          )
          assertParity(
            `${sepTag}[align=${align}][${col}] long-end-offset`,
            mutate(base, col, (_b, offsets, info) => { offsets[info.totalWords] = info.bytesLen + 1 }),
          )
          assertParity(
            `${sepTag}[align=${align}][${col}] equal-adjacent-offsets`,
            mutate(base, col, (_b, offsets) => { offsets[1] = offsets[2]! }),
          )
          assertParity(
            `${sepTag}[align=${align}][${col}] decreasing-offsets`,
            mutate(base, col, (_b, offsets) => { offsets[2] = offsets[1]! - 1 }),
          )
          assertParity(
            `${sepTag}[align=${align}][${col}] oob-interior-offset`,
            mutate(base, col, (_b, offsets, info) => { offsets[1] = info.bytesLen + 2 }),
          )
          // Shift boundary around word 2 (multi-byte UTF-8 start) by -1, +1, +2 bytes.
          for (const delta of [-1, 1, 2]) {
            assertParity(
              `${sepTag}[align=${align}][${col}] shift-multi-boundary=${delta}`,
              mutate(base, col, (_b, offsets) => { offsets[2] = multiStart + delta }),
            )
          }
          // Corrupt the byte immediately before offsets[1] (NUL separator in NUL-separated variant).
          assertParity(
            `${sepTag}[align=${align}][${col}] overwrite-separator`,
            mutate(base, col, (b, offsets, info) => {
              b[info.bytesPos + offsets[1]! - 1] = 0x41
            }),
          )
        }
      }
      // Confirm all four 4-byte alignments were exercised for kana word 1, meaning, and kanji columns in this variant.
      expect(seenKanaWord1Alignments.size).toBe(4)
      expect(seenMeaningAlignments.size).toBe(4)
      expect(seenKanjiAlignments.size).toBe(4)
    }

    // 7. Deterministic seeded fuzz pass mutating random bytes and offsets across both variants and all columns.
    let seed = 0x51a7c0de
    const nextU32 = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }
    const nextInt = (bound: number) => Math.floor((nextU32() / 0x100000000) * bound)
    const fuzzBases = [true, false].map(nulSeparated => {
      const nulEmbed = nulSeparated ? "" : "\0"
      return {
        tag: nulSeparated ? "fuzz-nul" : "fuzz-non-nul",
        bytes: encodeBinaryWordset({
          version: 1,
          hiraganaWords: [
            { kana: `あ${nulEmbed}0123456789abcdef`, type: "hiragana", meaning: `hello${nulEmbed}world0123456789`, kanji: `漢${nulEmbed}字0123456789` },
            { kana: "é🌸あいうえお0123456789", type: "hiragana", meaning: "café🌸0123456789", kanji: "亜伊宇🌸0123456789" },
            { kana: "xyz0123456789abcdef", type: "hiragana", meaning: "end0123456789abcdef", kanji: "終0123456789abcdef" },
          ],
          katakanaWords: [],
        }),
      }
    })
    const fuzzCoverage = new Map<string, { offset: number; oneByte: number; twoBytes: number }>()
    for (const baseEntry of fuzzBases) {
      for (const col of columns) {
        fuzzCoverage.set(`${baseEntry.tag}[${col}]`, { offset: 0, oneByte: 0, twoBytes: 0 })
      }
    }
    const fuzzByteResiduesMod4 = new Set<number>()
    for (let i = 0; i < 120; i += 1) {
      const baseEntry = fuzzBases[i % fuzzBases.length]!
      const col = columns[i % columns.length]!
      const coverage = fuzzCoverage.get(`${baseEntry.tag}[${col}]`)!
      const mutated = mutate(baseEntry.bytes, col, (b, offsets, info) => {
        if (nextInt(4) === 0) {
          // Mutate an interior offset deterministically.
          const idx = 1 + nextInt(info.totalWords - 1)
          const rawDelta = nextInt(6) - 3
          const delta = rawDelta >= 0 ? rawDelta + 1 : rawDelta
          offsets[idx] = Math.max(0, offsets[idx]! + delta)
          coverage.offset += 1
        } else {
          // Mutate 1 or 2 bytes in the column payload.
          const count = 1 + nextInt(2)
          if (count === 1) {
            coverage.oneByte += 1
          } else {
            coverage.twoBytes += 1
          }
          for (let k = 0; k < count; k += 1) {
            const pos = info.bytesPos + nextInt(info.bytesLen)
            const value = nextInt(256)
            b[pos] = value
            fuzzByteResiduesMod4.add(value & 3)
          }
        }
      })
      assertParity(`${baseEntry.tag}[${col}]#${i}`, mutated)
    }

    for (const baseEntry of fuzzBases) {
      for (const col of columns) {
        const key = `${baseEntry.tag}[${col}]`
        const counts = fuzzCoverage.get(key)!
        expect(counts.offset, `${key} should receive offset mutations`).toBeGreaterThan(0)
        expect(counts.oneByte, `${key} should receive 1-byte mutations`).toBeGreaterThan(0)
        expect(counts.twoBytes, `${key} should receive 2-byte mutations`).toBeGreaterThan(0)
      }
    }
    expect(fuzzByteResiduesMod4.size, "fuzz byte values should span all mod-4 residues").toBe(4)

    expect(acceptedCases).toBeGreaterThan(50)
    expect(rejectedCases).toBeGreaterThan(200)
  })

  test("regression: lazy binary reader validates string columns with the existing TextDecoder rather than a manual UTF-8 validator", async () => {
    const checksum = "a".repeat(64)
    for (const nulEmbed of ["", "\0"] as const) {
      const sample = {
        version: 2,
        assetChecksum: checksum,
        hiraganaWords: [
          { kana: `あ${nulEmbed}`, type: "hiragana" as const, meaning: `m1${nulEmbed}`, kanji: `亜${nulEmbed}` },
          { kana: "い", type: "hiragana" as const, meaning: "m2", kanji: "伊" },
        ],
        katakanaWords: [
          { kana: "ア", type: "katakana" as const, meaning: "m3", kanji: "阿" },
        ],
      }
      const bytes = encodeBinaryWordset(sample)
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const expectedColumnBytes = view.getUint32(36, true) + view.getUint32(40, true) + view.getUint32(44, true)
      const envelope = createWordsetEnvelope(sample, bytes)

      const originalDecode = TextDecoder.prototype.decode
      let decodedBytes = 0
      let callCount = 0
      const spy = spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, input, options) {
        callCount += 1
        if (input && "byteLength" in input) {
          decodedBytes += input.byteLength
        }
        return originalDecode.call(this, input, options)
      })

      try {
        // Cache envelope integrity check must validate all string columns via TextDecoder.
        decodeWordsetEnvelope(envelope)
        expect(callCount).toBeGreaterThanOrEqual(4)
        expect(decodedBytes).toBe(64 + expectedColumnBytes)

        // Downloaded binary integrity check must also validate all string columns via TextDecoder.
        callCount = 0
        decodedBytes = 0
        decodeDownloadedBytesSync(bytes, {
          version: sample.version,
          checksum,
          format: COMPACT_WORDSET_BINARY_FORMAT,
        })
        expect(callCount).toBeGreaterThanOrEqual(4)
        expect(decodedBytes).toBe(64 + expectedColumnBytes)
      } finally {
        spy.mockRestore()
      }

      // If TextDecoder rejects a string column (fatal UTF-8 error), both cache and download checks must reject with WordsetError("validation").
      let seenCalls = 0
      const failSpy = spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, input, options) {
        seenCalls += 1
        // Allow the 64-byte checksum decode (call 1), fail on the first string column decode (call 2).
        if (seenCalls === 2) {
          throw new TypeError("The encoded data was not valid for encoding utf-8")
        }
        return originalDecode.call(this, input, options)
      })
      try {
        expect(() => decodeWordsetEnvelope(envelope)).toThrow(WordsetError)
        seenCalls = 0
        expect(() => decodeDownloadedBytesSync(bytes, {
          version: sample.version,
          checksum,
          format: COMPACT_WORDSET_BINARY_FORMAT,
        })).toThrow(WordsetError)
      } finally {
        failSpy.mockRestore()
      }
    }

    // Static check: compact.ts must not contain a manual UTF-8 validator replacing TextDecoder.
    const source = await Bun.file("src/lib/japanese/wordsets/compact.ts").text()
    expect(source).not.toMatch(/\bvalidateUtf8Range\b/)
    expect(source).not.toMatch(/\bisThreeByteWhitespace\b/)
    expect(source).not.toMatch(/b0 === 0xe0/)
    expect(source).not.toMatch(/b0 === 0xed/)
    expect(source).not.toMatch(/b0 >= 0xf0 && b0 <= 0xf4/)
    const validateBlockMatch = source.match(/function validateStringColumn\([\s\S]*?\n\}/)
    expect(validateBlockMatch).not.toBeNull()
    expect(validateBlockMatch![0]).toContain("decodeUtf8(")
  })

  test("regression: full-column and sliced binary readers share a single decodeStringColumn implementation", async () => {
    const source = await Bun.file("src/lib/japanese/wordsets/compact.ts").text()
    const countMatches = (pattern: RegExp) => [...source.matchAll(pattern)].length

    // Both eager full-column reads and lazy bulk-kana slice reads must share one column decoder.
    expect(countMatches(/\bfunction decode(?:StringColumn|ColumnSlice)\(/g)).toBe(1)
    expect(countMatches(/\.split\("\\0"\)/g)).toBe(1)
    expect(countMatches(/\bdecodeStringColumn\(/g)).toBeGreaterThanOrEqual(5)

    // Verify full-column (eager) and bulk-promoted slice (lazy) parity across leading, middle,
    // and trailing slices for both NUL-separated and non-NUL-separated columns.
    for (const nulEmbed of ["", "\0"] as const) {
      const makeList = (prefix: string, type: "hiragana" | "katakana", count: number) =>
        Array.from({ length: count }, (_, i) => ({
          kana: `${prefix}${i === 0 ? nulEmbed : ""}${i}`,
          type,
          meaning: `m-${prefix}-${i}`,
          kanji: `漢-${prefix}-${i}`,
        }))

      const binaryBytes = encodeBinaryWordset({
        version: 1,
        hiraganaWords: makeList("あ", "hiragana", 40),
        katakanaWords: makeList("ア", "katakana", 40),
        bothForms: makeList("イ", "katakana", 40),
      })

      const eager = decodeBinaryWordset(binaryBytes)
      const lazy = decodeBinaryWordsetLazy(binaryBytes)

      // Sequential scans over >32 entries trigger bulk slice promotion on all three lists.
      expect(lazy.hiraganaWords.map(w => w.kana)).toEqual(eager.hiraganaWords.map(w => w.kana))
      expect(lazy.katakanaWords.map(w => w.kana)).toEqual(eager.katakanaWords.map(w => w.kana))
      expect(lazy.bothForms!.map(w => w.kana)).toEqual(eager.bothForms!.map(w => w.kana))
      expect(lazy).toEqual(eager)
    }
  })
})
