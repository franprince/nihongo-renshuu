/** Own acquisition state, shared requests, memory and background refreshes. */
import type { AcquisitionState, DatasetLanguage, StoredWordsetEnvelope, WordsetEvent, WordsetFetch, WordsetManifest, WordsetMetadata, WordsetStorage, WordsetTier, WordSets } from "./contracts"
import { ConsentRequired, wordsetFailure as failure, WordsetError } from "./errors"
import { resolveWordsetTierMetadata } from "./manifest"
import { normalizeLang, isMobileDevice, isSaveDataEnabled, recordConfirmation } from "./policy"
import { createWordsetEnvelope, hasValidEnvelopeShape, indexedDbStorage, isStoredWordsetEnvelope } from "./storage"
import { downloadWordsetWithEnvelope, fetchWordsetManifest } from "./transport"
import { validateWordset } from "./validation"
import { defaultWordsetDecoder, type WordsetDecoder } from "./worker-client"

const checkAbort = (signal?: AbortSignal) => { signal?.throwIfAborted() }
const downloadingPercent = (received: number, total: number | null) =>
  total && total > 0 ? Math.max(0, Math.min(99, Math.floor((received / total) * 100))) : 0
const DEFAULT_MANIFEST_CACHE_TTL_MS = 30_000

function areBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true
  const { byteLength } = a
  if (byteLength !== b.byteLength) return false
  if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
    const wordCount = Math.floor(byteLength / 4)
    if (wordCount > 0) {
      const aWords = new Uint32Array(a.buffer, a.byteOffset, wordCount)
      const bWords = new Uint32Array(b.buffer, b.byteOffset, wordCount)
      for (let i = 0; i < wordCount; i++) {
        if (aWords[i] !== bWords[i]) return false
      }
    }
    for (let i = wordCount * 4; i < byteLength; i++) {
      if (a[i] !== b[i]) return false
    }
    return true
  }
  for (let i = 0; i < byteLength; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

type Options = { consent?: boolean; signal?: AbortSignal; verifyCache?: boolean; tier?: WordsetTier }
type SharedOperation<T> = { controller: AbortController; promise: Promise<T>; users: number }
const FULL_TIER_RETRY_DELAYS_MS = [5_000, 30_000, 120_000]
const TIER_RANK: Record<WordsetTier, number> = { mobile: 0, full: 1 }
const isInferiorTier = (storedTier: WordsetTier | undefined, memoryTier: WordsetTier | undefined): boolean =>
  storedTier !== undefined && memoryTier !== undefined && TIER_RANK[storedTier] < TIER_RANK[memoryTier]
const satisfiesRequestedTier = (
  currentTier: WordsetTier | undefined,
  requestedTier: WordsetTier | undefined,
): boolean =>
  requestedTier === undefined ||
  currentTier === requestedTier ||
  isInferiorTier(requestedTier, currentTier)
export class WordsetAcquisition {
  private states = new Map<DatasetLanguage, AcquisitionState>()
  private readonly idleStates: Record<DatasetLanguage, AcquisitionState> = {
    en: { lang: "en", status: "idle" },
    es: { lang: "es", status: "idle" },
  }
  private memory = new Map<DatasetLanguage, WordSets>()
  private memoryOnly = new Set<DatasetLanguage>()
  private cachedTiers = new Map<DatasetLanguage, WordsetTier>()
  private operations = new Map<string, SharedOperation<WordSets>>()
  private refreshing = new Map<DatasetLanguage, Promise<void>>()
  private pendingWrites = new Map<DatasetLanguage, Promise<void>>()
  private activePersistTiers = new Map<DatasetLanguage, WordsetTier[]>()
  private writeGenerations = new Map<DatasetLanguage, number>()
  private committedWrites = new Map<DatasetLanguage, number>()
  private cachedManifest: { manifest: WordsetManifest; fetchedAt: number } | null = null
  private inFlightManifest: SharedOperation<WordsetManifest> | null = null
  private awaitingFullTier = new Set<DatasetLanguage>()
  private stateListeners = new Set<(state: AcquisitionState) => void>()
  private eventListeners = new Set<(event: WordsetEvent) => void>()
  constructor(private deps: {
    storage: WordsetStorage; fetch: WordsetFetch; mobile: () => boolean
    confirmation: (lang: string, confirmed: boolean) => void
    decoder?: WordsetDecoder
    saveData?: () => boolean
    now?: () => number
    manifestCacheTtlMs?: number
    fullTierRetryDelays?: readonly number[]
  }) {}
  private get decoder(): WordsetDecoder {
    return this.deps.decoder ?? defaultWordsetDecoder
  }
  private isSaveData(): boolean {
    return (this.deps.saveData ?? isSaveDataEnabled)()
  }
  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }
  private get manifestCacheTtlMs(): number {
    return this.deps.manifestCacheTtlMs ?? DEFAULT_MANIFEST_CACHE_TTL_MS
  }
  private subscribeToOperation<T>(
    shared: SharedOperation<T>,
    signal: AbortSignal | undefined,
    onLastAbort: () => void,
  ): Promise<T> {
    shared.users++
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error?: unknown, value?: T) => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", abort)
        shared.users--
        if (error !== undefined) reject(error)
        else resolve(value!)
      }
      const abort = () => {
        finish(signal!.reason)
        if (!shared.users) onLastAbort()
      }
      signal?.addEventListener("abort", abort, { once: true })
      shared.promise.then(value => finish(undefined, value), error => finish(error))
    })
  }
  private loadManifest(options: { signal?: AbortSignal; forceRefresh?: boolean } = {}): Promise<WordsetManifest> {
    if (options.signal?.aborted) return Promise.reject(options.signal.reason)
    if (
      !options.forceRefresh &&
      this.cachedManifest &&
      (this.now() - this.cachedManifest.fetchedAt) < this.manifestCacheTtlMs
    ) {
      return Promise.resolve(this.cachedManifest.manifest)
    }
    let operation = this.inFlightManifest
    if (!operation || operation.controller.signal.aborted) {
      const controller = new AbortController()
      operation = { controller, users: 0, promise: Promise.resolve(null as unknown as WordsetManifest) }
      const current = operation
      operation.promise = Promise.resolve()
        .then(() => fetchWordsetManifest(this.deps.fetch, controller.signal))
        .then(manifest => {
          this.cachedManifest = { manifest, fetchedAt: this.now() }
          return manifest
        })
        .finally(() => {
          if (this.inFlightManifest === current) this.inFlightManifest = null
        })
      operation.promise.catch(() => {})
      this.inFlightManifest = operation
    }
    const shared = operation
    return this.subscribeToOperation(shared, options.signal, () => {
      if (this.inFlightManifest === shared) this.inFlightManifest = null
      shared.controller.abort()
    })
  }
  async getMetadata(language: string, tier: WordsetTier = "full", signal?: AbortSignal): Promise<WordsetMetadata> {
    const lang = normalizeLang(language)
    const manifest = await this.loadManifest({ signal })
    return resolveWordsetTierMetadata(manifest.datasets[lang], tier)
  }
  peekMetadata(language: string, tier: WordsetTier = "full"): WordsetMetadata | null {
    if (!this.cachedManifest || (this.now() - this.cachedManifest.fetchedAt) >= this.manifestCacheTtlMs) {
      return null
    }
    return resolveWordsetTierMetadata(this.cachedManifest.manifest.datasets[normalizeLang(language)], tier)
  }
  state(lang: string): AcquisitionState {
    const normalized = normalizeLang(lang)
    return this.states.get(normalized) ?? this.idleStates[normalized]
  }
  subscribe(listener: (state: AcquisitionState) => void) {
    this.stateListeners.add(listener)
    return () => { this.stateListeners.delete(listener) }
  }
  subscribeUpdates(listener: (event: WordsetEvent) => void) {
    this.eventListeners.add(listener)
    return () => { this.eventListeners.delete(listener) }
  }
  private notify<T>(listeners: Set<(value: T) => void>, value: T) {
    for (const listener of listeners) {
      try { listener(value) }
      catch (error) { console.warn("Wordset subscriber failed", error) }
    }
  }
  private publish(state: AcquisitionState) {
    const previous = this.states.get(state.lang)
    if (
      state.status === "downloading" &&
      previous?.status === "downloading" &&
      downloadingPercent(state.received, state.total) === downloadingPercent(previous.received, previous.total)
    ) {
      return
    }
    this.states.set(state.lang, state)
    this.notify(this.stateListeners, state)
  }
  private emit(event: WordsetEvent) { this.notify(this.eventListeners, event) }
  private confirm(lang: DatasetLanguage, confirmed: boolean) {
    try { this.deps.confirmation(lang, confirmed) }
    catch (error) { this.emit({ type: "diagnostic", lang, error: failure(error, "storage") }) }
  }
  private resolveStoredTier(lang: DatasetLanguage, raw: unknown, decoded: WordSets): WordsetTier | undefined {
    if (isStoredWordsetEnvelope(raw) && raw.tier !== undefined) {
      return raw.tier
    }
    const entry = this.cachedManifest?.manifest.datasets[lang]
    if (
      entry?.mobile !== undefined &&
      entry.mobile.checksum !== entry.checksum &&
      decoded.assetChecksum === entry.mobile.checksum
    ) {
      return "mobile"
    }
    return undefined
  }
  private highestProtectedTier(lang: DatasetLanguage): WordsetTier | undefined {
    let highest = this.cachedTiers.get(lang)
    const activeTiers = this.activePersistTiers.get(lang)
    if (activeTiers) {
      for (const tier of activeTiers) {
        if (highest === undefined || TIER_RANK[tier] > TIER_RANK[highest]) {
          highest = tier
        }
      }
    }
    return highest
  }
  private hasMemoryOnlyBackup(lang: DatasetLanguage): boolean {
    return this.memoryOnly.has(lang) && this.memory.has(lang)
  }
  private isMemoryOnlyCacheMismatch(
    lang: DatasetLanguage,
    storedChecksum: string | undefined,
    storedTier: WordsetTier | undefined,
    currentMemory: WordSets,
    currentMemoryTier: WordsetTier | undefined,
  ): boolean {
    return (
      this.hasMemoryOnlyBackup(lang) &&
      (
        storedChecksum !== currentMemory.assetChecksum ||
        (currentMemoryTier !== undefined && storedTier !== currentMemoryTier)
      )
    )
  }
  async readCache(language: string, signal?: AbortSignal): Promise<WordSets | null> {
    const lang = normalizeLang(language)
    const entry = await this.readCacheEntry(lang, signal, this.hasMemoryOnlyBackup(lang))
    return entry?.data ?? null
  }
  private async readCacheEntry(
    lang: DatasetLanguage,
    signal: AbortSignal | undefined,
    preserveMemory: boolean,
  ): Promise<{ data: WordSets; tier: WordsetTier | undefined; explicitTier: WordsetTier | undefined } | null> {
    checkAbort(signal)
    const commitsBeforeRead = this.committedWrites.get(lang) ?? 0
    let raw: unknown
    try { raw = await this.deps.storage.read(lang) }
    catch (error) { checkAbort(signal); throw failure(error, "storage") }
    checkAbort(signal)
    if (raw === null || raw === undefined) {
      if ((this.committedWrites.get(lang) ?? 0) !== commitsBeforeRead) {
        return null
      }
      if (!preserveMemory && !this.pendingWrites.has(lang) && !this.hasMemoryOnlyBackup(lang)) {
        this.nextWriteGeneration(lang)
        this.memory.delete(lang)
        this.memoryOnly.delete(lang)
        this.cachedTiers.delete(lang)
        this.awaitingFullTier.delete(lang)
      }
      this.confirm(lang, false)
      return null
    }
    try {
      const decoded = isStoredWordsetEnvelope(raw)
        ? await this.decoder.decodeEnvelope(raw, signal)
        : validateWordset(raw)
      if ((this.committedWrites.get(lang) ?? 0) !== commitsBeforeRead) {
        return null
      }
      const storedTier = this.resolveStoredTier(lang, raw, decoded)
      const explicitTier = isStoredWordsetEnvelope(raw) ? raw.tier : storedTier
      return { data: decoded, tier: storedTier, explicitTier }
    }
    catch (error) {
      if (signal?.aborted || (error instanceof WordsetError && error.kind === "storage")) throw error
      this.emit({ type: "diagnostic", lang, error: failure(error, "validation") })
      if ((this.committedWrites.get(lang) ?? 0) !== commitsBeforeRead) {
        return null
      }
      const hasPendingWrite = this.pendingWrites.has(lang)
      if (!preserveMemory && !hasPendingWrite && !this.hasMemoryOnlyBackup(lang)) {
        this.nextWriteGeneration(lang)
        this.memory.delete(lang)
        this.memoryOnly.delete(lang)
        this.cachedTiers.delete(lang)
        this.awaitingFullTier.delete(lang)
      }
      this.confirm(lang, false)
      const removal = this.enqueueWrite(lang, async () => {
        if ((this.committedWrites.get(lang) ?? 0) !== commitsBeforeRead) return
        try { await this.deps.storage.remove(lang) }
        catch (cause) { this.emit({ type: "diagnostic", lang, error: failure(cause, "storage") }) }
      })
      if (!hasPendingWrite) {
        await removal
      }
      return null
    }
  }
  private nextWriteGeneration(lang: DatasetLanguage): number {
    const next = (this.writeGenerations.get(lang) ?? 0) + 1
    this.writeGenerations.set(lang, next)
    return next
  }
  private enqueueWrite<T>(lang: DatasetLanguage, task: () => Promise<T>): Promise<T> {
    const previous = this.pendingWrites.get(lang)
    const run = previous ? previous.catch(() => {}).then(task) : task()
    const cleanup = () => {
      if (this.pendingWrites.get(lang) === tracked) {
        this.pendingWrites.delete(lang)
      }
    }
    const tracked: Promise<void> = run.then(cleanup, cleanup)
    this.pendingWrites.set(lang, tracked)
    return run
  }
  private isMatchingStoredEnvelope(saved: unknown, envelope: StoredWordsetEnvelope): boolean {
    return (
      hasValidEnvelopeShape(saved) &&
      saved.format === envelope.format &&
      saved.version === envelope.version &&
      saved.assetChecksum === envelope.assetChecksum &&
      saved.tier === envelope.tier &&
      saved.bytes.byteLength === envelope.bytes.byteLength &&
      areBytesEqual(saved.bytes, envelope.bytes)
    )
  }
  private scheduleBackgroundPersist(
    lang: DatasetLanguage,
    envelope: StoredWordsetEnvelope,
    generation: number,
  ): void {
    void this.enqueueWrite(lang, async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      if (this.writeGenerations.get(lang) !== generation || isInferiorTier(envelope.tier, this.highestProtectedTier(lang))) return
      try {
        await this.deps.storage.write(lang, envelope)
        if (this.writeGenerations.get(lang) !== generation || isInferiorTier(envelope.tier, this.highestProtectedTier(lang))) return
        const saved = await this.deps.storage.read(lang)
        if (this.writeGenerations.get(lang) !== generation || isInferiorTier(envelope.tier, this.highestProtectedTier(lang))) return
        if (!this.isMatchingStoredEnvelope(saved, envelope)) {
          throw new WordsetError("storage")
        }
      } catch (error) {
        if (this.writeGenerations.get(lang) !== generation || isInferiorTier(envelope.tier, this.highestProtectedTier(lang))) return
        const warning = failure(error, "storage")
        this.confirm(lang, false)
        this.publish({ lang, status: "ready", persistence: "memory", warning })
        this.emit({ type: "diagnostic", lang, error: warning })
        return
      }
      if (this.writeGenerations.get(lang) !== generation || isInferiorTier(envelope.tier, this.highestProtectedTier(lang))) return
      this.committedWrites.set(lang, (this.committedWrites.get(lang) ?? 0) + 1)
      this.memoryOnly.delete(lang)
      this.confirm(lang, true)
      this.publish({ lang, status: "ready", persistence: "durable" })
    })
  }
  private async verifyPersistedEnvelope(
    lang: DatasetLanguage,
    envelope: StoredWordsetEnvelope,
    signal?: AbortSignal,
    clearMemoryOnFailure = true,
  ): Promise<void> {
    let saved: unknown
    try { saved = await this.deps.storage.read(lang) }
    catch (error) { checkAbort(signal); throw failure(error, "storage") }
    checkAbort(signal)
    if (!this.isMatchingStoredEnvelope(saved, envelope)) {
      if (clearMemoryOnFailure && !isInferiorTier(envelope.tier, this.highestProtectedTier(lang))) {
        this.memory.delete(lang)
        this.memoryOnly.delete(lang)
        this.cachedTiers.delete(lang)
        this.awaitingFullTier.delete(lang)
        this.confirm(lang, false)
      }
      throw new WordsetError("storage")
    }
  }
  private async persistValidated(
    lang: DatasetLanguage,
    data: WordSets,
    envelope: StoredWordsetEnvelope,
    signal?: AbortSignal,
    clearMemoryOnFailure = true,
  ): Promise<{ data: WordSets; persisted: boolean }> {
    checkAbort(signal)
    const activeTier = envelope.tier
    const activeTiers = activeTier !== undefined
      ? (this.activePersistTiers.get(lang) ?? [])
      : null
    if (activeTiers && activeTier !== undefined) {
      activeTiers.push(activeTier)
      this.activePersistTiers.set(lang, activeTiers)
    }
    try {
      return await this.enqueueWrite(lang, async () => {
        checkAbort(signal)
        if (isInferiorTier(envelope.tier, this.highestProtectedTier(lang))) {
          return { data: this.memory.get(lang) ?? data, persisted: false }
        }
        const generation = this.nextWriteGeneration(lang)
        try { await this.deps.storage.write(lang, envelope, signal) }
        catch (error) { throw failure(error, "storage") }
        checkAbort(signal)
        await this.verifyPersistedEnvelope(lang, envelope, signal, clearMemoryOnFailure)
        this.committedWrites.set(lang, (this.committedWrites.get(lang) ?? 0) + 1)
        if (
          this.writeGenerations.get(lang) === generation &&
          !isInferiorTier(envelope.tier, this.highestProtectedTier(lang))
        ) {
          this.confirm(lang, true)
          this.memory.set(lang, data)
          this.memoryOnly.delete(lang)
          if (envelope.tier !== undefined) {
            this.cachedTiers.set(lang, envelope.tier)
            if (envelope.tier === "full") this.awaitingFullTier.delete(lang)
          } else {
            this.cachedTiers.delete(lang)
          }
          return { data, persisted: true }
        }
        return { data: this.memory.get(lang) ?? data, persisted: false }
      })
    } finally {
      if (activeTiers && activeTier !== undefined) {
        const index = activeTiers.indexOf(activeTier)
        if (index !== -1) activeTiers.splice(index, 1)
        if (activeTiers.length === 0) this.activePersistTiers.delete(lang)
      }
    }
  }
  async prime(language: string, raw: unknown, signal?: AbortSignal): Promise<WordSets> {
    checkAbort(signal)
    const lang = normalizeLang(language)
    const data = validateWordset(raw)
    return (await this.persistValidated(lang, data, createWordsetEnvelope(data), signal)).data
  }
  private requiresConsent(requestedTier?: WordsetTier): boolean {
    const mobileTier: WordsetTier = requestedTier ?? "mobile"
    return this.deps.mobile() && (mobileTier === "full" || this.isSaveData())
  }
  private operationKey(lang: DatasetLanguage, options: Options): string {
    const tierKey = options.tier ?? "default"
    const consentKey = this.requiresConsent(options.tier)
      ? (options.consent ? "consented" : "unconsented")
      : "open"
    return `${lang}:${tierKey}:${consentKey}`
  }
  private hasActiveOperation(lang: DatasetLanguage): boolean {
    const prefix = `${lang}:`
    for (const [key, operation] of this.operations) {
      if (key.startsWith(prefix) && !operation.controller.signal.aborted) {
        return true
      }
    }
    return false
  }
  acquire(language: string, options: Options = {}): Promise<WordSets> {
    const lang = normalizeLang(language)
    if (options.signal?.aborted) return Promise.reject(options.signal.reason)
    const available = this.memory.get(lang)
    if (
      available &&
      !options.verifyCache &&
      satisfiesRequestedTier(this.cachedTiers.get(lang), options.tier)
    ) {
      return Promise.resolve(available)
    }
    const key = this.operationKey(lang, options)
    let operation = this.operations.get(key)
    if (!operation || operation.controller.signal.aborted) {
      const controller = new AbortController()
      operation = { controller, users: 0, promise: Promise.resolve(null as unknown as WordSets) }
      const current = operation
      operation.promise = Promise.resolve().then(() => this.run(lang, !!options.consent, controller.signal, options.tier)).finally(() => {
        if (this.operations.get(key) === current) this.operations.delete(key)
      })
      this.operations.set(key, operation)
    }
    const shared = operation
    return this.subscribeToOperation(shared, options.signal, () => {
      if (this.operations.get(key) === shared) this.operations.delete(key)
      shared.controller.abort()
      if (!this.hasActiveOperation(lang)) {
        this.publish({ lang, status: "awaiting-consent" })
      }
    })
  }
  private async run(lang: DatasetLanguage, consent: boolean, signal: AbortSignal, requestedTier?: WordsetTier): Promise<WordSets> {
    const publish = (state: AcquisitionState) => { checkAbort(signal); this.publish(state) }
    const mobileTier: WordsetTier = requestedTier ?? "mobile"
    const requiresConsent = this.requiresConsent(requestedTier)
    const previousState = this.state(lang)
    const memoryTier = this.cachedTiers.get(lang)
    const memoryFallback =
      !requiresConsent &&
      previousState.status === "ready" &&
      previousState.persistence === "memory" &&
      satisfiesRequestedTier(memoryTier, requestedTier)
        ? this.memory.get(lang) ?? null
        : null
    const hasFreshManifest = Boolean(
      this.cachedManifest && (this.now() - this.cachedManifest.fetchedAt) < this.manifestCacheTtlMs,
    )
    const manifestController =
      !memoryFallback && (!requiresConsent || consent) && !hasFreshManifest
        ? new AbortController()
        : null
    const onRunAbort = () => manifestController?.abort(signal.reason)
    let handedOffManifest = false
    if (manifestController) {
      signal.addEventListener("abort", onRunAbort, { once: true })
    }
    const manifestPromise = manifestController
      ? this.loadManifest({ signal: manifestController.signal })
      : null
    manifestPromise?.catch(() => {})
    try {
      publish({ lang, status: "checking-cache" })
      const commitsBeforeCacheCheck = this.committedWrites.get(lang) ?? 0
      let cached: { data: WordSets; tier: WordsetTier | undefined; explicitTier: WordsetTier | undefined } | null = null
      try { cached = await this.readCacheEntry(lang, signal, memoryFallback !== null) }
      catch (error) {
        checkAbort(signal)
        if (this.deps.mobile() && !memoryFallback) throw error
        this.emit({ type: "diagnostic", lang, error: failure(error, "storage") })
      }
      checkAbort(signal)
      if ((this.committedWrites.get(lang) ?? 0) !== commitsBeforeCacheCheck) {
        const committedMemory = this.memory.get(lang)
        const committedTier = this.cachedTiers.get(lang)
        if (
          committedMemory &&
          satisfiesRequestedTier(committedTier, requestedTier)
        ) {
          if (this.state(lang).status === "checking-cache") {
            publish({ lang, status: "ready", persistence: "durable" })
          }
          return committedMemory
        }
      }
      const currentMemory = this.memory.get(lang)
      const currentMemoryTier = this.cachedTiers.get(lang)
      const memoryOnlyMismatch =
        cached !== null &&
        currentMemory !== undefined &&
        this.isMemoryOnlyCacheMismatch(lang, cached.data.assetChecksum, cached.explicitTier, currentMemory, currentMemoryTier)
      const preserveMemoryOverStaleCache =
        cached !== null &&
        currentMemory !== undefined &&
        (
          isInferiorTier(cached.tier, currentMemoryTier) ||
          (
            memoryOnlyMismatch &&
            satisfiesRequestedTier(currentMemoryTier, requestedTier)
          )
        )
      if (preserveMemoryOverStaleCache) {
        if (this.state(lang).status === "checking-cache") {
          publish(previousState)
        }
        return currentMemory
      }
      if (memoryOnlyMismatch) {
        cached = null
      }
      if (cached && satisfiesRequestedTier(cached.tier, requestedTier)) {
        if (isInferiorTier(cached.tier, this.highestProtectedTier(lang))) {
          if (this.state(lang).status === "checking-cache") {
            publish(previousState)
          }
          return currentMemory ?? cached.data
        }
        this.nextWriteGeneration(lang)
        this.memory.set(lang, cached.data)
        this.memoryOnly.delete(lang)
        if (cached.tier !== undefined) {
          this.cachedTiers.set(lang, cached.tier)
          if (cached.tier === "mobile" && !this.deps.mobile()) this.awaitingFullTier.add(lang)
          else if (cached.tier === "full") this.awaitingFullTier.delete(lang)
        } else {
          this.cachedTiers.delete(lang)
        }
        this.confirm(lang, true)
        publish({ lang, status: "ready", persistence: "durable" })
        handedOffManifest = true
        signal.removeEventListener("abort", onRunAbort)
        void this.revalidate(lang, cached.data, manifestPromise ?? undefined)
        return cached.data
      }
      if (memoryFallback) {
        if (this.state(lang).status === "checking-cache") {
          publish(previousState)
        }
        return memoryFallback
      }
      if (requiresConsent && !consent) {
        publish({ lang, status: "awaiting-consent" })
        throw new ConsentRequired("Wordset fetch blocked until user confirms")
      }
      publish({ lang, status: "downloading", received: 0, total: null })
      const progressForTier = (tier: WordsetTier) => (received: number, total: number | null) => {
        if (isInferiorTier(tier, this.highestProtectedTier(lang))) return
        publish({ lang, status: "downloading", received, total })
      }
      const resolveMetadata = async (tier: WordsetTier): Promise<WordsetMetadata> => {
        if (manifestPromise) {
          const manifest = await manifestPromise
          return resolveWordsetTierMetadata(manifest.datasets[lang], tier)
        }
        return this.getMetadata(lang, tier, signal)
      }
      if (!this.deps.mobile()) {
        const manifestEntry = await resolveMetadata("full")
        checkAbort(signal)
        const hasStarterTier = manifestEntry.mobile !== undefined && manifestEntry.mobile.checksum !== manifestEntry.checksum
        const targetTier: WordsetTier = requestedTier === "full" || !hasStarterTier ? "full" : "mobile"
        const downloaded = await downloadWordsetWithEnvelope(this.deps.fetch, lang, {
          signal, tier: targetTier, metadata: manifestEntry, decoder: this.decoder, progress: progressForTier(targetTier),
        })
        if (typeof downloaded === "string") throw new WordsetError("http")
        const { data, envelope } = downloaded
        checkAbort(signal)
        const existingMemory = this.memory.get(lang)
        if (isInferiorTier(targetTier, this.highestProtectedTier(lang))) {
          return existingMemory ?? data
        }
        const tieredEnvelope: StoredWordsetEnvelope = { ...envelope, tier: targetTier }
        if (targetTier === "mobile") {
          this.awaitingFullTier.add(lang)
        } else {
          this.awaitingFullTier.delete(lang)
        }
        const generation = this.nextWriteGeneration(lang)
        this.memory.set(lang, data)
        this.memoryOnly.add(lang)
        this.cachedTiers.set(lang, targetTier)
        publish({ lang, status: "ready", persistence: "memory" })
        this.scheduleBackgroundPersist(lang, tieredEnvelope, generation)
        return data
      }
      const metadata = await resolveMetadata(mobileTier)
      checkAbort(signal)
      const downloaded = await downloadWordsetWithEnvelope(this.deps.fetch, lang, {
        signal, tier: mobileTier, metadata, decoder: this.decoder, progress: progressForTier(mobileTier),
      })
      if (typeof downloaded === "string") throw new WordsetError("http")
      const { data, envelope } = downloaded
      checkAbort(signal)
      const existingMemory = this.memory.get(lang)
      if (isInferiorTier(mobileTier, this.highestProtectedTier(lang))) {
        return existingMemory ?? data
      }
      const tieredEnvelope: StoredWordsetEnvelope = { ...envelope, tier: mobileTier }
      if (requiresConsent) {
        publish({ lang, status: "persisting" })
        const { data: persistedData, persisted } = await this.persistValidated(lang, data, tieredEnvelope, signal)
        if (persisted) {
          publish({ lang, status: "ready", persistence: "durable" })
        }
        return persistedData
      }
      const generation = this.nextWriteGeneration(lang)
      this.memory.set(lang, data)
      this.memoryOnly.add(lang)
      this.cachedTiers.set(lang, mobileTier)
      publish({ lang, status: "ready", persistence: "memory" })
      this.scheduleBackgroundPersist(lang, tieredEnvelope, generation)
      return data
    } catch (error) {
      checkAbort(signal)
      if (error instanceof ConsentRequired) throw error
      this.cachedManifest = null
      const typed = failure(error, "network")
      publish({ lang, status: "failed", error: typed })
      throw typed
    } finally {
      signal.removeEventListener("abort", onRunAbort)
      if (!handedOffManifest && manifestController && !manifestController.signal.aborted) {
        manifestController.abort()
      }
    }
  }
  async requestFullTier(language: string, options: { explicit?: boolean } = {}): Promise<void> {
    const lang = normalizeLang(language)
    const explicit = Boolean(options.explicit)
    if (!explicit && (this.deps.mobile() || this.isSaveData())) return
    if (!explicit && !this.awaitingFullTier.has(lang) && this.cachedTiers.get(lang) !== "mobile") return
    if (this.cachedTiers.get(lang) === "full" && !this.awaitingFullTier.has(lang)) return
    const existing = this.refreshing.get(lang)
    if (existing) return existing
    let manifestEntry: WordsetMetadata
    try {
      manifestEntry = await this.getMetadata(lang, "full")
    } catch (error) {
      this.emit({ type: "diagnostic", lang, error: failure(error, "network") })
      return
    }
    const hasStarterTier = manifestEntry.mobile !== undefined && manifestEntry.mobile.checksum !== manifestEntry.checksum
    if (!hasStarterTier && this.memory.has(lang)) {
      this.awaitingFullTier.delete(lang)
      this.cachedTiers.set(lang, "full")
      return
    }
    this.awaitingFullTier.add(lang)
    return this.upgradeToFull(lang, manifestEntry)
  }
  private upgradeToFull(lang: DatasetLanguage, manifestEntry: WordsetMetadata, attempt = 0): Promise<void> {
    const existing = this.refreshing.get(lang)
    if (existing) return existing
    const pending = (async () => {
      let entry = manifestEntry
      if (attempt > 0) {
        // A deploy mid-session retires the captured checksum-named URL.
        try { entry = (await this.loadManifest({ forceRefresh: true })).datasets[lang] }
        catch (error) { this.emit({ type: "diagnostic", lang, error: failure(error, "network") }) }
      }
      let result: Awaited<ReturnType<typeof downloadWordsetWithEnvelope>>
      try {
        result = await downloadWordsetWithEnvelope(this.deps.fetch, lang, {
          metadata: entry, tier: "full", decoder: this.decoder,
        })
      } catch (error) {
        this.emit({ type: "diagnostic", lang, error: failure(error, "network") })
        this.retryFullTier(lang, entry, attempt)
        return
      }
      if (typeof result === "string") {
        this.retryFullTier(lang, entry, attempt)
        return
      }
      this.awaitingFullTier.delete(lang)
      this.memory.set(lang, result.data)
      this.memoryOnly.add(lang)
      this.cachedTiers.set(lang, "full")
      const fullEnvelope: StoredWordsetEnvelope = { ...result.envelope, tier: "full" }
      try {
        await this.persistValidated(lang, result.data, fullEnvelope, undefined, false)
        this.publish({ lang, status: "ready", persistence: "durable" })
      } catch (error) {
        const warning = failure(error, "storage")
        this.memory.set(lang, result.data)
        this.memoryOnly.add(lang)
        this.cachedTiers.set(lang, "full")
        this.confirm(lang, false)
        this.publish({ lang, status: "ready", persistence: "memory", warning })
        this.emit({ type: "diagnostic", lang, error: warning })
      }
      this.emit({ type: "tier-upgraded", lang })
    })().finally(() => {
      if (this.refreshing.get(lang) === pending) this.refreshing.delete(lang)
    })
    this.refreshing.set(lang, pending)
    return pending
  }
  private retryFullTier(lang: DatasetLanguage, manifestEntry: WordsetMetadata, attempt: number) {
    const delay = (this.deps.fullTierRetryDelays ?? FULL_TIER_RETRY_DELAYS_MS)[attempt]
    if (delay === undefined) return
    setTimeout(() => {
      if (!this.awaitingFullTier.has(lang)) return
      void Promise.resolve(this.refreshing.get(lang)).then(() => {
        if (this.awaitingFullTier.has(lang)) void this.upgradeToFull(lang, manifestEntry, attempt + 1)
      })
    }, delay)
  }
  revalidate(language: string, cached: WordSets, prefetchedManifest?: Promise<WordsetManifest>): Promise<void> {
    const lang = normalizeLang(language)
    const existing = this.refreshing.get(lang)
    if (existing) return existing
    const pending = (async () => {
      try {
        const manifest = prefetchedManifest
          ? await prefetchedManifest
          : await this.loadManifest({ forceRefresh: true })
        let tier: WordsetTier
        if (this.deps.mobile()) {
          tier = "mobile"
        } else {
          const tracked = this.cachedTiers.get(lang)
          if (tracked !== undefined) {
            tier = tracked
          } else {
            const mobileMeta = manifest.datasets[lang].mobile
            const isCachedStarter =
              mobileMeta !== undefined &&
              mobileMeta.checksum !== manifest.datasets[lang].checksum &&
              cached.assetChecksum === mobileMeta.checksum
            tier = isCachedStarter ? "mobile" : "full"
            if (!isInferiorTier(tier, this.highestProtectedTier(lang))) {
              this.cachedTiers.set(lang, tier)
              if (tier === "mobile") this.awaitingFullTier.add(lang)
            }
          }
        }
        if (isInferiorTier(tier, this.highestProtectedTier(lang))) return
        const metadata = resolveWordsetTierMetadata(manifest.datasets[lang], tier)
        const result = await downloadWordsetWithEnvelope(this.deps.fetch, lang, {
          checksum: cached.assetChecksum,
          metadataOnly: this.deps.mobile() || this.isSaveData(),
          tier,
          metadata,
          decoder: this.decoder,
        })
        if (result === "not-modified") return
        if (isInferiorTier(tier, this.highestProtectedTier(lang))) return
        if (result === "update-available") { this.emit({ type: result, lang }); return }
        const { persisted } = await this.persistValidated(lang, result.data, { ...result.envelope, tier }, undefined, false)
        if (!persisted) return
        this.emit({ type: "updated", lang })
      } catch (error) {
        this.emit({ type: "revalidation-failed", lang, error: failure(error, "network") })
      }
    })().finally(() => {
      if (this.refreshing.get(lang) === pending) this.refreshing.delete(lang)
    })
    this.refreshing.set(lang, pending)
    return pending
  }
  async update(language: string, options: { tier?: WordsetTier } = {}): Promise<WordSets> {
    const lang = normalizeLang(language)
    await this.refreshing.get(lang)
    const tier: WordsetTier = options.tier ?? (
      this.deps.mobile()
        ? "mobile"
        : this.isSaveData() && this.cachedTiers.get(lang) === "mobile"
          ? "mobile"
          : "full"
    )
    const manifest = await this.loadManifest({ forceRefresh: true })
    const metadata = resolveWordsetTierMetadata(manifest.datasets[lang], tier)
    const downloaded = await downloadWordsetWithEnvelope(this.deps.fetch, lang, { tier, metadata, decoder: this.decoder })
    if (typeof downloaded === "string") throw new WordsetError("http")
    const { data: persistedData, persisted } = await this.persistValidated(lang, downloaded.data, { ...downloaded.envelope, tier })
    if (persisted) {
      if (tier === "full") this.awaitingFullTier.delete(lang)
      this.publish({ lang, status: "ready", persistence: "durable" })
      this.emit({ type: "updated", lang })
    }
    return persistedData
  }
}

let defaultWordsetAcquisition: WordsetAcquisition | null = null

function getWordsetAcquisition(): WordsetAcquisition {
  if (!defaultWordsetAcquisition) {
    defaultWordsetAcquisition = new WordsetAcquisition({
      storage: indexedDbStorage,
      fetch: (...args) => fetch(...args),
      mobile: isMobileDevice,
      confirmation: recordConfirmation,
    })
  }
  return defaultWordsetAcquisition
}

function createLazyWordsetAcquisition(): WordsetAcquisition {
  return Object.assign(Object.create(WordsetAcquisition.prototype), {
    getMetadata: (...args: Parameters<WordsetAcquisition["getMetadata"]>) =>
      getWordsetAcquisition().getMetadata(...args),
    peekMetadata: (...args: Parameters<WordsetAcquisition["peekMetadata"]>) =>
      getWordsetAcquisition().peekMetadata(...args),
    state: (...args: Parameters<WordsetAcquisition["state"]>) =>
      getWordsetAcquisition().state(...args),
    subscribe: (...args: Parameters<WordsetAcquisition["subscribe"]>) =>
      getWordsetAcquisition().subscribe(...args),
    subscribeUpdates: (...args: Parameters<WordsetAcquisition["subscribeUpdates"]>) =>
      getWordsetAcquisition().subscribeUpdates(...args),
    readCache: (...args: Parameters<WordsetAcquisition["readCache"]>) =>
      getWordsetAcquisition().readCache(...args),
    prime: (...args: Parameters<WordsetAcquisition["prime"]>) =>
      getWordsetAcquisition().prime(...args),
    acquire: (...args: Parameters<WordsetAcquisition["acquire"]>) =>
      getWordsetAcquisition().acquire(...args),
    requestFullTier: (...args: Parameters<WordsetAcquisition["requestFullTier"]>) =>
      getWordsetAcquisition().requestFullTier(...args),
    revalidate: (...args: Parameters<WordsetAcquisition["revalidate"]>) =>
      getWordsetAcquisition().revalidate(...args),
    update: (...args: Parameters<WordsetAcquisition["update"]>) =>
      getWordsetAcquisition().update(...args),
  }) as WordsetAcquisition
}

export const wordsetAcquisition: WordsetAcquisition = /*#__PURE__*/ createLazyWordsetAcquisition()
