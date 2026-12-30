import { StrictMode } from "react"
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useMobileWordset } from "../use-mobile-wordset"
import { ConsentRequired, WordsetAcquisition, type WordsetFetch } from "@/lib/japanese/wordsets"
import { fixtureChecksum, fixtureManifest } from "@/test/wordset-fixture"
import type { WordSets } from "@/types/api"
import type { Language } from "@/lib/i18n"

const data: WordSets = { version: 1, hiraganaWords: [], katakanaWords: [] }
const originalFetch = globalThis.fetch
const originalMatchMedia = window.matchMedia
beforeEach(() => {
    window.matchMedia = (query: string) => ({ matches: query.includes("max-width: 768px") }) as MediaQueryList
    globalThis.fetch = mock(async () => new Response(JSON.stringify(fixtureManifest(data)))) as unknown as typeof fetch
})
afterEach(() => {
    globalThis.fetch = originalFetch
    window.matchMedia = originalMatchMedia
})

function harness(saveData = false, customManifest = fixtureManifest(data), initialSaved?: Record<string, unknown>) {
    const saved = new Map<string, unknown>(Object.entries(initialSaved ?? {}))
    const storageRead = mock(async (lang: string) => saved.get(lang))
    const manifestFetch = mock(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(customManifest)))
    const fetcher = mock<WordsetFetch>(async () => new Response(JSON.stringify(data)))
    const confirmation = mock((_lang: string, _value: boolean) => {})
    const service = new WordsetAcquisition({
        storage: {
            read: storageRead,
            write: async (lang, value) => { saved.set(lang, value) },
            remove: async lang => { saved.delete(lang) },
        },
        fetch: (input, init) => String(input).endsWith("manifest.json") ? manifestFetch(input, init) : fetcher(input, init),
        mobile: () => true,
        saveData: () => saveData,
        confirmation,
    })
    return { service, fetcher, manifestFetch, storageRead, confirmation, saved }
}
async function waitForConsentModal(result: { current: ReturnType<typeof useMobileWordset> }) {
    await waitFor(() => {
        expect(result.current.mobileConfirmOpen).toBe(true)
        expect(result.current.busy).toBe(false)
    })
}

describe("mobile standard auto-load", () => {
    test("defaults mobile to words mode and auto-downloads starter wordset without modal", async () => {
        const h = harness(false)
        const { result } = renderHook(() => useMobileWordset("en", h.service))
        expect(result.current.isMobile).toBe(true)
        expect(result.current.gameType).toBe("words")
        await waitFor(() => expect(h.saved.has("en")).toBe(true))
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(h.fetcher).toHaveBeenCalledTimes(1)
        expect(h.confirmation).toHaveBeenCalledWith("en", true)
    })

    test("switching UI language from EN to ES auto-loads es starter without modal or downgrade", async () => {
        const h = harness(false)
        const { result, rerender } = renderHook(({ lang }: { lang: Language }) => useMobileWordset(lang, h.service), { initialProps: { lang: "en" as Language } })
        await waitFor(() => expect(h.saved.has("en")).toBe(true))
        expect(result.current.gameType).toBe("words")
        rerender({ lang: "es" })
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
        await waitFor(() => expect(h.saved.has("es")).toBe(true))
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(h.fetcher).toHaveBeenCalledTimes(2)
    })

    test("offline download failure on standard connection keeps words mode without opening modal", async () => {
        const h = harness(false)
        h.fetcher.mockImplementation(async () => { throw new Error("offline") })
        const { result } = renderHook(() => useMobileWordset("en", h.service))
        await waitFor(() => expect(result.current.downloadError).toBe("words.downloadError.network"))
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
    })

    test("guess mode remains available without downloading a wordset", async () => {
        const h = harness(false)
        const { result } = renderHook(() => useMobileWordset("en", h.service, "guess"))
        await waitFor(() => expect(result.current.busy).toBe(false))
        expect(result.current.gameType).toBe("guess")
        expect(h.fetcher).not.toHaveBeenCalled()
    })
})

describe("mobile Save-Data consent UI", () => {
    test("uses manifest byte metadata for consent size without downloading", async () => {
        const manifest = fixtureManifest(data)
        manifest.datasets.en.bytes = 12 * 1024 * 1024
        const globalFetch = mock(async () => new Response(JSON.stringify(manifest)))
        globalThis.fetch = globalFetch as unknown as typeof fetch
        const h = harness(true, manifest)
        const { result } = renderHook(() => useMobileWordset("en", h.service))
        await waitForConsentModal(result)
        await waitFor(() => expect(result.current.wordsetSizeMB).toBe(12))
        expect(result.current.wordsetSizeLabel).toBe("12 MB")
        expect(h.fetcher).not.toHaveBeenCalled()
        expect(globalFetch).not.toHaveBeenCalled()
    })

    test("displays mobile tier byte size in KB when manifest includes mobile metadata", async () => {
        const manifest = fixtureManifest(data, { version: 1 })
        manifest.datasets.en.bytes = 18 * 1024 * 1024
        manifest.datasets.en.mobile!.bytes = 90 * 1024
        const globalFetch = mock(async () => new Response(JSON.stringify(manifest)))
        globalThis.fetch = globalFetch as unknown as typeof fetch
        const h = harness(true, manifest)
        const { result } = renderHook(() => useMobileWordset("en", h.service))
        await waitForConsentModal(result)
        await waitFor(() => expect(result.current.wordsetSizeLabel).toBe("90 KB"))
        expect(result.current.wordsetSizeMB).toBe(0.1)
        expect(h.fetcher).not.toHaveBeenCalled()
        expect(globalFetch).not.toHaveBeenCalled()
    })

    test("failure keeps characters and the modal; retry activates words only after saving", async () => {
        const h = harness(true)
        h.fetcher.mockImplementationOnce(async () => new Response(null, { status: 503 }))
        const { result } = renderHook(() => useMobileWordset("en", h.service))
        await waitForConsentModal(result)
        expect(h.fetcher).not.toHaveBeenCalled()
        await act(async () => { await result.current.confirmWordMode() })
        expect(result.current.downloadError).toBe("words.downloadError.http")
        expect(result.current.mobileConfirmOpen).toBe(true)
        expect(result.current.gameType).toBe("characters")
        expect(h.confirmation).not.toHaveBeenCalledWith("en", true)
        await act(async () => { await result.current.confirmWordMode() })
        expect(result.current.downloadError).toBeNull()
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(result.current.gameType).toBe("words")
        await waitFor(() => expect(h.saved.get("en")).toMatchObject({ format: "compact-bin-v1", version: data.version }))
        expect(await h.service.readCache("en")).toEqual({ ...data, assetChecksum: fixtureChecksum(data) })
    })
    test("cancels a pending download and ignores a late response", async () => {
        const h = harness(true)
        let respond!: (response: Response) => void
        h.fetcher.mockImplementation(() => new Promise(resolve => { respond = resolve }))
        const { result } = renderHook(() => useMobileWordset("en", h.service))
        await waitForConsentModal(result)
        let pending!: Promise<void>
        act(() => { pending = result.current.confirmWordMode() })
        await waitFor(() => expect(h.fetcher).toHaveBeenCalledTimes(1))
        expect(result.current.busy).toBe(true)
        expect(result.current.downloadProgress).toBeNull()
        await act(async () => { result.current.cancelConfirm(); await pending })
        expect(h.fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
        await act(async () => { respond(new Response(JSON.stringify(data))); await new Promise(resolve => setTimeout(resolve, 0)) })
        expect(result.current.gameType).toBe("characters")
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(h.saved.size).toBe(0)
    })
    test("language switching aborts obsolete work and clears errors and progress", async () => {
        const h = harness(true)
        h.fetcher.mockImplementationOnce((_input, options) => new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(options.signal?.reason))
        }))
        const { result, rerender } = renderHook(({ lang }: { lang: Language }) => useMobileWordset(lang, h.service), { initialProps: { lang: "en" as Language } })
        await waitForConsentModal(result)
        act(() => { void result.current.confirmWordMode() })
        await waitFor(() => expect(h.fetcher).toHaveBeenCalledTimes(1))
        rerender({ lang: "es" })
        await waitFor(() => expect(result.current.busy).toBe(false))
        expect(h.fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
        expect(result.current.downloadProgress).toBeNull()
        expect(result.current.downloadError).toBeNull()
        expect(result.current.gameType).toBe("characters")
        expect(result.current.wordsetSizeMB).toBe(0)
        await act(async () => { await result.current.confirmWordMode() })
        await waitFor(() => expect(h.saved.has("es")).toBe(true))
        expect(h.saved.has("en")).toBe(false)
        expect(result.current.gameType).toBe("words")
    })
    test("English and Japanese share cached availability without a second download", async () => {
        const h = harness(true)
        const { result, rerender } = renderHook(({ lang }: { lang: Language }) => useMobileWordset(lang, h.service), { initialProps: { lang: "en" as Language } })
        await waitForConsentModal(result)
        await act(async () => { await result.current.confirmWordMode() })
        rerender({ lang: "ja" })
        expect(result.current.gameType).toBe("words")
        expect(h.fetcher).toHaveBeenCalledTimes(1)
    })
    test("cancel after failure closes the modal without enabling words", async () => {
        const h = harness(true)
        h.fetcher.mockImplementation(async () => { throw new Error("offline") })
        const { result } = renderHook(() => useMobileWordset("en", h.service))
        await waitForConsentModal(result)
        await act(async () => { await result.current.confirmWordMode() })
        act(() => result.current.cancelConfirm())
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(result.current.gameType).toBe("characters")
        expect(result.current.downloadError).toBeNull()
    })
    test("unmount aborts a pending download", async () => {
        const h = harness(true)
        h.fetcher.mockImplementation((_input, options) => new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(options.signal?.reason))
        }))
        const { result, unmount } = renderHook(() => useMobileWordset("en", h.service))
        await waitForConsentModal(result)
        act(() => { void result.current.confirmWordMode() })
        await waitFor(() => expect(h.fetcher).toHaveBeenCalledTimes(1))
        unmount()
        expect(h.fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    })
})


test("acquisition snapshots are stable while idle and Strict Mode never downloads without consent on Save-Data", async () => {
    const h = harness(true)
    expect(h.service.state("en")).toBe(h.service.state("ja"))
    expect(h.service.state("es")).toBe(h.service.state("es"))
    const { result } = renderHook(() => useMobileWordset("en", h.service), { wrapper: StrictMode })
    await waitForConsentModal(result)
    expect(result.current.gameType).toBe("characters")
    expect(result.current.mobileConfirmOpen).toBe(true)
    expect(h.fetcher).not.toHaveBeenCalled()
})

describe("desktop gating", () => {
    test("skips manifest metadata fetches and acquisition subscriptions on desktop with zero re-renders during chunked download", async () => {
        window.matchMedia = () => ({ matches: false }) as MediaQueryList
        const manifestFetch = mock(async () => new Response(JSON.stringify(fixtureManifest(data))))
        globalThis.fetch = manifestFetch as unknown as typeof fetch

        const saved = new Map<string, unknown>()
        const body = JSON.stringify(data) + " ".repeat(4096)
        const payloadBytes = new TextEncoder().encode(body)
        const digest = await crypto.subtle.digest("SHA-256", payloadBytes)
        const checksum = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("")
        const manifest = fixtureManifest(data)
        manifest.datasets.en.bytes = payloadBytes.byteLength
        manifest.datasets.en.checksum = checksum
        manifest.datasets.en.url = `/wordsets/en-${checksum}.json`

        const service = new WordsetAcquisition({
            storage: {
                read: async lang => saved.get(lang),
                write: async (lang, value) => { saved.set(lang, value) },
                remove: async lang => { saved.delete(lang) },
            },
            fetch: async input => {
                if (String(input).endsWith("manifest.json")) {
                    return new Response(JSON.stringify(manifest))
                }
                return new Response(new ReadableStream<Uint8Array>({
                    start(controller) {
                        for (let offset = 0; offset < payloadBytes.byteLength; offset += 16) {
                            controller.enqueue(payloadBytes.subarray(offset, Math.min(offset + 16, payloadBytes.byteLength)))
                        }
                        controller.close()
                    },
                }))
            },
            mobile: () => false,
            confirmation: () => {},
        })

        const subscribeSpy = mock(service.subscribe.bind(service))
        service.subscribe = subscribeSpy

        let renderCount = 0
        const { result, rerender } = renderHook(
            ({ lang }: { lang: Language }) => {
                renderCount += 1
                return useMobileWordset(lang, service)
            },
            { initialProps: { lang: "en" as Language } },
        )

        expect(result.current.isMobile).toBe(false)
        expect(result.current.gameType).toBe("words")
        expect(result.current.busy).toBe(false)
        expect(result.current.downloadProgress).toBeNull()
        expect(result.current.wordsetSizeMB).toBe(13)
        expect(manifestFetch).not.toHaveBeenCalled()
        expect(subscribeSpy).not.toHaveBeenCalled()

        const rendersBeforeDownload = renderCount
        await act(async () => {
            await service.acquire("en")
        })

        expect(renderCount).toBe(rendersBeforeDownload)
        expect(manifestFetch).not.toHaveBeenCalled()
        expect(subscribeSpy).not.toHaveBeenCalled()

        rerender({ lang: "es" })
        expect(result.current.wordsetSizeMB).toBe(2.5)
        expect(manifestFetch).not.toHaveBeenCalled()
    })
})

describe("manifest coordination and post-hydration preference reconciliation", () => {
    test("warm mobile mount records 1 storage.read and 1 manifest fetch from background revalidation", async () => {
        const manifest = fixtureManifest(data)
        const cached = { ...data, assetChecksum: manifest.datasets.en.checksum }
        const globalFetch = mock(async () => new Response(JSON.stringify(manifest)))
        globalThis.fetch = globalFetch as unknown as typeof fetch
        const h = harness(false, manifest, { en: cached })

        const { result } = renderHook(() => useMobileWordset("en", h.service, "words"))
        await waitFor(() => expect(result.current.gameType).toBe("words"))
        await waitFor(() => expect(h.manifestFetch).toHaveBeenCalledTimes(1))
        await new Promise(resolve => setTimeout(resolve, 10))

        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(h.storageRead).toHaveBeenCalledTimes(1)
        expect(h.manifestFetch).toHaveBeenCalledTimes(1)
        expect(h.fetcher).not.toHaveBeenCalled()
        expect(globalFetch).not.toHaveBeenCalled()
    })

    test("cold Save-Data mobile mount in characters followed by setGameType('words') and confirmWordMode() issues 1 manifest fetch before asset download", async () => {
        const manifest = fixtureManifest(data)
        const globalFetch = mock(async () => new Response(JSON.stringify(manifest)))
        globalThis.fetch = globalFetch as unknown as typeof fetch
        const h = harness(true, manifest)

        const { result } = renderHook(() => useMobileWordset("en", h.service, "characters"))
        await waitFor(() => expect(result.current.busy).toBe(false))
        expect(h.manifestFetch).not.toHaveBeenCalled()

        act(() => result.current.setGameType("words"))
        await waitForConsentModal(result)
        await waitFor(() => expect(h.manifestFetch).toHaveBeenCalledTimes(1))
        expect(h.fetcher).not.toHaveBeenCalled()

        await act(async () => { await result.current.confirmWordMode() })
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(h.manifestFetch).toHaveBeenCalledTimes(1)
        expect(h.fetcher).toHaveBeenCalledTimes(1)
        expect(globalFetch).not.toHaveBeenCalled()
    })

    test("preferredType transition from null to 'words' during checking-cache aborts 0 acquires, reads storage once, and opens modal when uncached on Save-Data", async () => {
        const manifest = fixtureManifest(data)
        let resolveRead!: (value: unknown) => void
        const storageRead = mock(() => new Promise<unknown>(resolve => { resolveRead = resolve }))
        const manifestFetch = mock(async () => new Response(JSON.stringify(manifest)))
        const fetcher = mock<WordsetFetch>(async () => new Response(JSON.stringify(data)))
        const service = new WordsetAcquisition({
            storage: {
                read: storageRead,
                write: async () => {},
                remove: async () => {},
            },
            fetch: (input, init) => String(input).endsWith("manifest.json") ? manifestFetch() : fetcher(input, init),
            mobile: () => true,
            saveData: () => true,
            confirmation: () => {},
        })

        const signals: Array<AbortSignal | undefined> = []
        const originalAcquire = service.acquire.bind(service)
        const acquireSpy = mock((lang: string, options?: Parameters<WordsetAcquisition["acquire"]>[1]) => {
            signals.push(options?.signal)
            return originalAcquire(lang, options)
        })
        service.acquire = acquireSpy

        const { result, rerender } = renderHook(
            ({ preferred }: { preferred: "words" | "characters" | "guess" | null }) =>
                useMobileWordset("en", service, preferred),
            { initialProps: { preferred: null as "words" | "characters" | "guess" | null } },
        )

        await waitFor(() => expect(storageRead).toHaveBeenCalledTimes(1))
        rerender({ preferred: "words" })
        expect(signals.every(signal => !signal?.aborted)).toBe(true)
        expect(acquireSpy).toHaveBeenCalledTimes(1)

        await act(async () => {
            resolveRead(undefined)
            await new Promise(resolve => setTimeout(resolve, 0))
        })

        await waitFor(() => expect(result.current.mobileConfirmOpen).toBe(true))
        expect(storageRead).toHaveBeenCalledTimes(1)
        expect(acquireSpy).toHaveBeenCalledTimes(1)
        expect(signals.every(signal => !signal?.aborted)).toBe(true)
        expect(manifestFetch).toHaveBeenCalledTimes(1)
    })

    test("preferredType transition from null to 'words' after awaiting-consent aborts 0 acquires, reads storage once, and keeps modal open on Save-Data", async () => {
        const h = harness(true)
        const signals: Array<AbortSignal | undefined> = []
        const originalAcquire = h.service.acquire.bind(h.service)
        const acquireSpy = mock((lang: string, options?: Parameters<WordsetAcquisition["acquire"]>[1]) => {
            signals.push(options?.signal)
            return originalAcquire(lang, options)
        })
        h.service.acquire = acquireSpy

        const { result, rerender } = renderHook(
            ({ preferred }: { preferred: "words" | "characters" | "guess" | null }) =>
                useMobileWordset("en", h.service, preferred),
            { initialProps: { preferred: null as "words" | "characters" | "guess" | null } },
        )

        await waitFor(() => expect(h.service.state("en").status).toBe("awaiting-consent"))
        await waitFor(() => expect(result.current.mobileConfirmOpen).toBe(true))
        expect(h.storageRead).toHaveBeenCalledTimes(1)

        rerender({ preferred: "words" })
        await waitFor(() => expect(result.current.mobileConfirmOpen).toBe(true))
        await waitFor(() => expect(h.manifestFetch).toHaveBeenCalledTimes(1))

        expect(h.storageRead).toHaveBeenCalledTimes(1)
        expect(acquireSpy).toHaveBeenCalledTimes(1)
        expect(signals.every(signal => !signal?.aborted)).toBe(true)

        act(() => result.current.cancelConfirm())
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(result.current.gameType).toBe("characters")
    })
    test("a remount after an earlier awaiting-consent keeps the modal closed until its own cache check settles", async () => {
        const manifest = fixtureManifest(data)
        const reads: Array<(value: unknown) => void> = []
        const storageRead = mock(() => new Promise<unknown>(resolve => { reads.push(resolve) }))
        const manifestFetch = mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
            await new Promise(resolve => setTimeout(resolve, 5))
            init?.signal?.throwIfAborted()
            return new Response(JSON.stringify(manifest))
        })
        const service = new WordsetAcquisition({
            storage: { read: storageRead, write: async () => {}, remove: async () => {} },
            fetch: (input, init) => String(input).endsWith("manifest.json")
                ? manifestFetch(input, init)
                : Promise.resolve(new Response(JSON.stringify(data))),
            mobile: () => true,
            saveData: () => true,
            confirmation: () => {},
        })

        const first = service.acquire("en")
        await waitFor(() => expect(reads).toHaveLength(1))
        reads[0]!(undefined)
        await expect(first).rejects.toBeInstanceOf(ConsentRequired)
        expect(service.state("en").status).toBe("awaiting-consent")

        const openHistory: boolean[] = []
        const { result } = renderHook(() => {
            const value = useMobileWordset("en", service, "words")
            openHistory.push(value.mobileConfirmOpen)
            return value
        })
        await waitFor(() => expect(reads).toHaveLength(2))
        expect(openHistory.every(open => !open)).toBe(true)

        await act(async () => {
            reads[1]!(undefined)
            await new Promise(resolve => setTimeout(resolve, 0))
        })
        await waitFor(() => expect(result.current.mobileConfirmOpen).toBe(true))
        await new Promise(resolve => setTimeout(resolve, 20))

        expect(openHistory.slice(openHistory.indexOf(true)).every(Boolean)).toBe(true)
        expect(manifestFetch).toHaveBeenCalledTimes(1)
        expect(manifestFetch.mock.calls.every(([, init]) => !init?.signal?.aborted)).toBe(true)
    })

    test("standard mobile enables words mode immediately while IndexedDB write is deferred, stays playable on write rejection, and does not re-download when re-selecting words", async () => {
        const manifest = fixtureManifest(data)
        const saved = new Map<string, unknown>()
        let resolveWriteStarted!: () => void
        const writeStarted = new Promise<void>(resolve => { resolveWriteStarted = resolve })
        let rejectWrite!: (reason: unknown) => void
        const writeGate = new Promise<void>((_resolve, reject) => {
            rejectWrite = reject
        })
        const fetcher = mock<WordsetFetch>(async () => new Response(JSON.stringify(data)))
        const confirmation = mock((_lang: string, _confirmed: boolean) => {})
        const service = new WordsetAcquisition({
            storage: {
                read: async lang => saved.get(lang),
                write: async (lang, value) => {
                    resolveWriteStarted()
                    await writeGate
                    saved.set(lang, value)
                },
                remove: async lang => { saved.delete(lang) },
            },
            fetch: (input, init) => String(input).endsWith("manifest.json")
                ? Promise.resolve(new Response(JSON.stringify(manifest)))
                : fetcher(input, init),
            mobile: () => true,
            saveData: () => false,
            confirmation,
        })

        const { result } = renderHook(() => useMobileWordset("en", service))

        await waitFor(() => {
            expect(service.state("en")).toEqual({ lang: "en", status: "ready", persistence: "memory" })
        })
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(result.current.busy).toBe(false)
        expect(result.current.gameType).toBe("words")
        expect(result.current.downloadError).toBeNull()

        // Background write failure keeps words mode active and clears storage confirmation.
        await writeStarted
        act(() => {
            rejectWrite(new DOMException("quota", "QuotaExceededError"))
        })
        await waitFor(() => {
            expect(service.state("en")).toMatchObject({ lang: "en", status: "ready", persistence: "memory", warning: { kind: "storage" } })
        })
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(result.current.busy).toBe(false)
        expect(result.current.downloadError).toBeNull()
        expect(confirmation).toHaveBeenCalledWith("en", false)

        // Re-selecting words runs verifyCache without clearing memory or re-downloading.
        act(() => result.current.setGameType("characters"))
        act(() => result.current.setGameType("words"))
        await new Promise(resolve => setTimeout(resolve, 10))
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(fetcher).toHaveBeenCalledTimes(1)
    })

    test("re-selecting words on mobile keeps ready state and avoids re-downloading when IndexedDB read rejects with in-memory fallback", async () => {
        const manifest = fixtureManifest(data)
        const saved = new Map<string, unknown>()
        let failRead = false
        const storageRead = mock(async (lang: string) => {
            if (failRead) throw new DOMException("read blocked", "InvalidStateError")
            return saved.get(lang)
        })
        const fetcher = mock<WordsetFetch>(async () => new Response(JSON.stringify(data)))
        const service = new WordsetAcquisition({
            storage: {
                read: storageRead,
                write: async () => { throw new DOMException("quota", "QuotaExceededError") },
                remove: async lang => { saved.delete(lang) },
            },
            fetch: (input, init) => String(input).endsWith("manifest.json")
                ? Promise.resolve(new Response(JSON.stringify(manifest)))
                : fetcher(input, init),
            mobile: () => true,
            saveData: () => false,
            confirmation: () => {},
        })

        const { result } = renderHook(() => useMobileWordset("en", service))

        await waitFor(() => {
            expect(service.state("en")).toMatchObject({ lang: "en", status: "ready", persistence: "memory", warning: { kind: "storage" } })
        })
        expect(result.current.gameType).toBe("words")
        expect(result.current.downloadError).toBeNull()
        expect(fetcher).toHaveBeenCalledTimes(1)

        // Simulate IndexedDB read rejection when re-selecting words.
        failRead = true
        const readsBefore = storageRead.mock.calls.length
        act(() => result.current.setGameType("characters"))
        act(() => result.current.setGameType("words"))

        await waitFor(() => expect(storageRead.mock.calls.length).toBeGreaterThan(readsBefore))
        await waitFor(() => expect(result.current.busy).toBe(false))
        expect(service.state("en")).toMatchObject({ lang: "en", status: "ready", persistence: "memory", warning: { kind: "storage" } })
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(result.current.downloadError).toBeNull()
        expect(fetcher).toHaveBeenCalledTimes(1)
    })

    test("Save-Data consent awaits IndexedDB commit and surfaces storage error in modal when write rejects", async () => {
        const manifest = fixtureManifest(data)
        const saved = new Map<string, unknown>()
        const confirmation = mock((_lang: string, _confirmed: boolean) => {})
        const service = new WordsetAcquisition({
            storage: {
                read: async lang => saved.get(lang),
                write: async () => { throw new DOMException("quota", "QuotaExceededError") },
                remove: async lang => { saved.delete(lang) },
            },
            fetch: input => String(input).endsWith("manifest.json")
                ? Promise.resolve(new Response(JSON.stringify(manifest)))
                : Promise.resolve(new Response(JSON.stringify(data))),
            mobile: () => true,
            saveData: () => true,
            confirmation,
        })

        const { result } = renderHook(() => useMobileWordset("en", service))
        await waitForConsentModal(result)

        await act(async () => { await result.current.confirmWordMode() })
        expect(result.current.mobileConfirmOpen).toBe(true)
        expect(result.current.gameType).toBe("characters")
        expect(result.current.downloadError).toBe("words.downloadError.storage")
        expect(confirmation).not.toHaveBeenCalledWith("en", true)
        expect(saved.size).toBe(0)
    })
})

describe("demand gating, prior-mode restoration, and deferred persistence", () => {
    test("suspends acquisition and keeps modal closed while enabled is false, then resumes when enabled becomes true", async () => {
        const h = harness(true)
        const acquireSpy = mock(h.service.acquire.bind(h.service))
        h.service.acquire = acquireSpy

        const { result, rerender } = renderHook(
            ({ enabled }: { enabled: boolean }) => useMobileWordset("en", h.service, "words", { enabled }),
            { initialProps: { enabled: false } },
        )

        await new Promise(resolve => setTimeout(resolve, 20))
        expect(acquireSpy).not.toHaveBeenCalled()
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(result.current.gameType).toBe("words")

        rerender({ enabled: true })
        await waitForConsentModal(result)
        expect(acquireSpy).toHaveBeenCalledTimes(1)
        expect(result.current.mobileConfirmOpen).toBe(true)
        expect(result.current.gameType).toBe("characters")
    })

    test("restores guess mode on cancel instead of hardcoding characters when switching from guess to words", async () => {
        const h = harness(true)
        const { result } = renderHook(() => useMobileWordset("en", h.service, "guess"))
        await waitFor(() => expect(result.current.busy).toBe(false))
        expect(result.current.gameType).toBe("guess")

        act(() => result.current.setGameType("words"))
        await waitForConsentModal(result)
        expect(result.current.gameType).toBe("guess")

        act(() => result.current.cancelConfirm())
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(result.current.gameType).toBe("guess")
        expect(h.fetcher).not.toHaveBeenCalled()
    })

    test("tracks latest confirmed non-words mode across preferredType and setGameType transitions", async () => {
        const h = harness(true)
        const { result, rerender } = renderHook(
            ({ preferred, enabled }: { preferred: "words" | "characters" | "guess" | null; enabled: boolean }) =>
                useMobileWordset("en", h.service, preferred, { enabled }),
            { initialProps: { preferred: null as "words" | "characters" | "guess" | null, enabled: false } },
        )

        // Hydrate Beginner preset ("guess") before enabling acquisition
        rerender({ preferred: "guess", enabled: true })
        await new Promise(resolve => setTimeout(resolve, 10))
        expect(result.current.gameType).toBe("guess")
        expect(result.current.mobileConfirmOpen).toBe(false)

        // Switch to words -> cancel restores guess
        act(() => result.current.setGameType("words"))
        await waitForConsentModal(result)
        act(() => result.current.cancelConfirm())
        expect(result.current.gameType).toBe("guess")

        // Switch to characters -> words -> cancel restores characters
        act(() => result.current.setGameType("characters"))
        expect(result.current.gameType).toBe("characters")
        act(() => result.current.setGameType("words"))
        await waitForConsentModal(result)
        act(() => result.current.cancelConfirm())
        expect(result.current.gameType).toBe("characters")
    })

    test("invokes onWordsAcquired only after confirmWordMode succeeds, not on prompt, failure, or cancel", async () => {
        const h = harness(true)
        h.fetcher.mockImplementationOnce(async () => new Response(null, { status: 503 }))
        const onWordsAcquired = mock((_source: "auto" | "confirm") => {})

        const { result } = renderHook(() =>
            useMobileWordset("en", h.service, "guess", { onWordsAcquired }),
        )
        expect(result.current.gameType).toBe("guess")

        act(() => result.current.setGameType("words"))
        await waitForConsentModal(result)
        expect(onWordsAcquired).not.toHaveBeenCalled()

        // Failed download does not trigger onWordsAcquired
        await act(async () => { await result.current.confirmWordMode() })
        expect(result.current.downloadError).toBe("words.downloadError.http")
        expect(onWordsAcquired).not.toHaveBeenCalled()

        // Cancel restores guess and does not trigger onWordsAcquired
        act(() => result.current.cancelConfirm())
        expect(result.current.gameType).toBe("guess")
        expect(onWordsAcquired).not.toHaveBeenCalled()

        // Re-try and succeed -> triggers onWordsAcquired("confirm")
        act(() => result.current.setGameType("words"))
        await waitForConsentModal(result)
        await act(async () => { await result.current.confirmWordMode() })
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
        expect(onWordsAcquired).toHaveBeenCalledTimes(1)
        expect(onWordsAcquired).toHaveBeenCalledWith("confirm")
    })

    test("invokes onWordsAcquired with 'auto' when switching from guess to words on standard mobile connection", async () => {
        const h = harness(false)
        const onWordsAcquired = mock((_source: "auto" | "confirm") => {})

        const { result } = renderHook(() =>
            useMobileWordset("en", h.service, "guess", { onWordsAcquired }),
        )
        expect(result.current.gameType).toBe("guess")
        expect(onWordsAcquired).not.toHaveBeenCalled()

        act(() => result.current.setGameType("words"))
        await waitFor(() => expect(onWordsAcquired).toHaveBeenCalledTimes(1))
        expect(onWordsAcquired).toHaveBeenCalledWith("auto")
        expect(result.current.gameType).toBe("words")
        expect(result.current.mobileConfirmOpen).toBe(false)
    })

    test("invokes onWordsAcquired once when a failed auto download is retried through the shared service", async () => {
        const h = harness(false)
        h.fetcher.mockImplementationOnce(async () => new Response(null, { status: 503 }))
        const onWordsAcquired = mock((_source: "auto" | "confirm") => {})

        const { result } = renderHook(() =>
            useMobileWordset("en", h.service, "guess", { onWordsAcquired }),
        )
        act(() => result.current.setGameType("words"))
        await waitFor(() => expect(result.current.downloadError).toBe("words.downloadError.http"))
        expect(onWordsAcquired).not.toHaveBeenCalled()

        await act(async () => { await h.service.acquire("en") })
        await waitFor(() => expect(onWordsAcquired).toHaveBeenCalledTimes(1))
        expect(onWordsAcquired).toHaveBeenCalledWith("auto")
        expect(result.current.downloadError).toBeNull()
        expect(result.current.gameType).toBe("words")
    })
})
