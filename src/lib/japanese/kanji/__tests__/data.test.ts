import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { openDb, resetDbConnection } from "@/lib/core/db"
import {
    clearKanjiMemoryCache,
    getRandomKanji,
    getRandomOptions,
    loadKanjiByLevels,
    seedKanjiMemoryCache,
} from "../data"
import type { KanjiEntry } from "@/types/japanese"

const entry = (char: string): KanjiEntry => ({ char, reading: char })

describe("getRandomKanji", () => {
    it("returns the only entry when the list has a single item and no exclude", () => {
        const only = entry("一")
        expect(getRandomKanji([only])).toBe(only)
    })

    it("does not hang when the single-entry list equals exclude", () => {
        const only = entry("一")
        // Must return within the test's normal timeout, not loop forever.
        expect(getRandomKanji([only], only)).toBe(only)
    })

    it("never returns the excluded entry when other candidates exist", () => {
        const a = entry("一")
        const b = entry("二")
        for (let i = 0; i < 20; i++) {
            expect(getRandomKanji([a, b], a)).toBe(b)
        }
    })
})

describe("getRandomOptions", () => {
    it("always includes the correct entry among the returned options", () => {
        const correct = entry("三")
        const pool = [correct, entry("四"), entry("五"), entry("六")]
        const options = getRandomOptions(pool, correct, 3)
        expect(options).toHaveLength(3)
        expect(options.some(o => o.char === correct.char)).toBe(true)
    })

    it("excludes alternate characters with the correct reading", () => {
        const correct = { char: "一", reading: "いち" }
        const pool = [correct, { char: "壱", reading: "いち" }, { char: "弌", reading: " いち " },
            { char: "二", reading: "に" }, { char: "三", reading: "さん" }]
        for (let attempt = 0; attempt < 20; attempt++) {
            const options = getRandomOptions(pool, correct)
            expect(new Set(options.map(option => option.char))).toEqual(new Set(["一", "二", "三"]))
        }
    })

    it("does not repeat distractor readings or pad a small pool", () => {
        const correct = { char: "一", reading: "いち" }
        const pool = [correct, { char: "二", reading: "に" }, { char: "弐", reading: "に" }]
        for (let attempt = 0; attempt < 20; attempt++) {
            const options = getRandomOptions(pool, correct)
            expect(options).toHaveLength(2)
            expect(options).toContain(correct)
            expect(new Set(options.map(option => option.reading)).size).toBe(2)
        }
        expect(getRandomOptions([correct, { char: "壱", reading: "いち" }], correct)).toEqual([correct])
    })

    it("excludes empty and whitespace-only distractor readings", () => {
        const correct = { char: "一", reading: "いち" }
        const pool = [correct, { char: "空", reading: "" }, { char: "白", reading: " \t " },
            { char: "二", reading: "に" }, { char: "三", reading: "さん" }]
        expect(new Set(getRandomOptions(pool, correct).map(option => option.char)))
            .toEqual(new Set(["一", "二", "三"]))
    })
})

function installInstrumentedIndexedDb(
    options: { holdWrites?: boolean; failRead?: boolean; failWrite?: boolean } = {},
) {
    const originalIndexedDb = globalThis.indexedDB
    const storeMap = new Map<string, unknown>()
    let openCalls = 0
    let closeCalls = 0
    const transactions: Array<{ mode: IDBTransactionMode; keys: string[] }> = []

    const fakeIndexedDb = {
        open: () => {
            openCalls++
            const db = {
                objectStoreNames: { contains: () => true },
                onversionchange: null,
                onclose: null,
                onerror: null,
                close: () => {
                    closeCalls++
                },
                transaction: (_storeName: string, mode: IDBTransactionMode) => {
                    if (options.failRead && mode === "readonly") {
                        throw new DOMException("Read transaction failed", "NotFoundError")
                    }
                    if (options.failWrite && mode === "readwrite") {
                        throw new DOMException("Write transaction failed", "QuotaExceededError")
                    }
                    const record = { mode, keys: [] as string[] }
                    transactions.push(record)
                    const tx = {
                        error: null,
                        oncomplete: null as ((ev: Event) => void) | null,
                        onerror: null as ((ev: Event) => void) | null,
                        onabort: null as ((ev: Event) => void) | null,
                        abort: () => {
                            tx.onabort?.(new Event("abort"))
                        },
                        objectStore: () => ({
                            get: (key: string) => {
                                record.keys.push(key)
                                const req = {
                                    result: storeMap.get(key),
                                    error: null,
                                    onsuccess: null,
                                    onerror: null,
                                } as unknown as IDBRequest
                                queueMicrotask(() => {
                                    ;(req as unknown as { onsuccess: ((ev: Event) => void) | null }).onsuccess?.(
                                        new Event("success"),
                                    )
                                })
                                return req
                            },
                            put: (value: unknown, key: string) => {
                                record.keys.push(key)
                                storeMap.set(key, value)
                                const req = {
                                    result: key,
                                    error: null,
                                    onsuccess: null,
                                    onerror: null,
                                } as unknown as IDBRequest
                                queueMicrotask(() => {
                                    ;(req as unknown as { onsuccess: ((ev: Event) => void) | null }).onsuccess?.(
                                        new Event("success"),
                                    )
                                })
                                return req
                            },
                        }),
                    } as unknown as IDBTransaction
                    if (!(options.holdWrites && mode === "readwrite")) {
                        queueMicrotask(() => {
                            queueMicrotask(() => {
                                tx.oncomplete?.(new Event("complete"))
                            })
                        })
                    }
                    return tx
                },
            } as unknown as IDBDatabase

            const req = {
                result: db,
                error: null,
                onblocked: null as ((ev: Event) => void) | null,
                onupgradeneeded: null as ((ev: Event) => void) | null,
                onsuccess: null as ((ev: Event) => void) | null,
                onerror: null as ((ev: Event) => void) | null,
            }
            queueMicrotask(() => {
                req.onsuccess?.(new Event("success"))
            })
            return req as unknown as IDBOpenDBRequest
        },
    }

    resetDbConnection()
    Object.defineProperty(globalThis, "indexedDB", {
        value: fakeIndexedDb,
        configurable: true,
        writable: true,
    })

    return {
        get openCalls() {
            return openCalls
        },
        get closeCalls() {
            return closeCalls
        },
        transactions,
        storeMap,
        restore: () => {
            resetDbConnection()
            Object.defineProperty(globalThis, "indexedDB", {
                value: originalIndexedDb,
                configurable: true,
                writable: true,
            })
        },
    }
}

describe("loadKanjiByLevels batching, connection reuse, and memory seeding", () => {
    afterEach(() => {
        clearKanjiMemoryCache()
        resetDbConnection()
    })

    it("batches cold and warm Hard-mode loads into 1 open + 2 cold / 1 warm transactions and skips seeded n5", async () => {
        const idb = installInstrumentedIndexedDb()
        const fetchedUrls: string[] = []
        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
            Object.assign(
                async (input: RequestInfo | URL) => {
                    const url = String(input)
                    fetchedUrls.push(url)
                    const level = url.replace("/kanji-", "").replace(".json", "")
                    return new Response(JSON.stringify([entry(`${level}-字`)]))
                },
                { preconnect: globalThis.fetch.preconnect },
            ),
        )

        try {
            const n5Seed = [entry("五")]
            seedKanjiMemoryCache("n5", n5Seed)

            // Cold Hard-mode load: n5 is seeded, n4-n1 miss IDB and are fetched + written in one batch.
            const cold = await loadKanjiByLevels(["n5", "n4", "n3", "n2", "n1"])
            expect(cold).toEqual([entry("五"), entry("n4-字"), entry("n3-字"), entry("n2-字"), entry("n1-字")])
            await new Promise(resolve => setTimeout(resolve, 0))
            expect(idb.openCalls).toBe(1)
            expect(idb.closeCalls).toBe(0)
            expect(idb.transactions).toEqual([
                { mode: "readonly", keys: ["kanji-level-v2-n4", "kanji-level-v2-n3", "kanji-level-v2-n2", "kanji-level-v2-n1"] },
                { mode: "readwrite", keys: ["kanji-level-v2-n4", "kanji-level-v2-n3", "kanji-level-v2-n2", "kanji-level-v2-n1"] },
            ])
            expect(fetchedUrls.sort()).toEqual([
                "/kanji-n1.json",
                "/kanji-n2.json",
                "/kanji-n3.json",
                "/kanji-n4.json",
            ])

            // Warm Hard-mode load: clear memory cache, re-seed n5, reuse active connection with 0 opens and 1 readonly tx.
            clearKanjiMemoryCache()
            seedKanjiMemoryCache("n5", n5Seed)
            await openDb()
            const opensBeforeWarm = idb.openCalls
            const txCountBeforeWarm = idb.transactions.length
            const fetchCountBeforeWarm = fetchedUrls.length

            const warm = await loadKanjiByLevels(["n5", "n4", "n3", "n2", "n1"])
            expect(warm).toEqual([entry("五"), entry("n4-字"), entry("n3-字"), entry("n2-字"), entry("n1-字")])
            expect(idb.openCalls - opensBeforeWarm).toBe(0)
            expect(idb.closeCalls).toBe(0)
            expect(fetchedUrls.length - fetchCountBeforeWarm).toBe(0)
            expect(idb.transactions.slice(txCountBeforeWarm)).toEqual([
                { mode: "readonly", keys: ["kanji-level-v2-n4", "kanji-level-v2-n3", "kanji-level-v2-n2", "kanji-level-v2-n1"] },
            ])
        } finally {
            fetchSpy.mockRestore()
            idb.restore()
        }
    })

    it("resolves fetched levels without waiting for the cache write to commit", async () => {
        const idb = installInstrumentedIndexedDb({ holdWrites: true })
        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
            Object.assign(
                async (input: RequestInfo | URL) => {
                    const level = String(input).replace("/kanji-", "").replace(".json", "")
                    return new Response(JSON.stringify([entry(`${level}-字`)]))
                },
                { preconnect: globalThis.fetch.preconnect },
            ),
        )

        try {
            const result = await Promise.race([
                loadKanjiByLevels(["n4"]),
                new Promise<"timeout">(resolve => setTimeout(() => resolve("timeout"), 200)),
            ])
            expect(result).toEqual([entry("n4-字")])
            expect(idb.transactions.map(tx => tx.mode)).toEqual(["readonly", "readwrite"])
        } finally {
            fetchSpy.mockRestore()
            idb.restore()
        }
    })

    it("deduplicates concurrent overlapping loadKanjiByLevels requests per level", async () => {
        const idb = installInstrumentedIndexedDb()
        const fetchedUrls: string[] = []
        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
            Object.assign(
                async (input: RequestInfo | URL) => {
                    const url = String(input)
                    fetchedUrls.push(url)
                    const level = url.replace("/kanji-", "").replace(".json", "")
                    return new Response(JSON.stringify([entry(`${level}-字`)]))
                },
                { preconnect: globalThis.fetch.preconnect },
            ),
        )

        try {
            const [medium, hard] = await Promise.all([
                loadKanjiByLevels(["n5", "n4", "n3"]),
                loadKanjiByLevels(["n5", "n4", "n3", "n2", "n1"]),
            ])

            expect(medium).toEqual([entry("n5-字"), entry("n4-字"), entry("n3-字")])
            expect(hard).toEqual([
                entry("n5-字"),
                entry("n4-字"),
                entry("n3-字"),
                entry("n2-字"),
                entry("n1-字"),
            ])
            expect(fetchedUrls.sort()).toEqual([
                "/kanji-n1.json",
                "/kanji-n2.json",
                "/kanji-n3.json",
                "/kanji-n4.json",
                "/kanji-n5.json",
            ])
            expect(idb.openCalls).toBe(1)
        } finally {
            fetchSpy.mockRestore()
            idb.restore()
        }
    })

    it("reuses valid cached levels without network requests and refetches and rewrites expired entries", async () => {
        const idb = installInstrumentedIndexedDb()
        const now = 20 * 24 * 60 * 60 * 1000
        const sixDaysMs = 6 * 24 * 60 * 60 * 1000
        const eightDaysMs = 8 * 24 * 60 * 60 * 1000
        const validTimestamp = now - sixDaysMs
        const expiredTimestamp = now - eightDaysMs

        idb.storeMap.set("kanji-level-v2-n3", {
            data: [entry("現")],
            timestamp: validTimestamp,
        })
        idb.storeMap.set("kanji-level-v2-n4", {
            data: [entry("旧")],
            timestamp: expiredTimestamp,
        })

        const fetchedUrls: string[] = []
        const dateNowSpy = spyOn(Date, "now").mockReturnValue(now)
        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
            Object.assign(
                async (input: RequestInfo | URL) => {
                    const url = String(input)
                    fetchedUrls.push(url)
                    return new Response(JSON.stringify([entry("新")]))
                },
                { preconnect: globalThis.fetch.preconnect },
            ),
        )

        try {
            const result = await loadKanjiByLevels(["n3", "n4"])
            expect(result).toEqual([entry("現"), entry("新")])
            expect(fetchedUrls).toEqual(["/kanji-n4.json"])

            await new Promise(resolve => setTimeout(resolve, 0))
            expect(idb.transactions).toEqual([
                { mode: "readonly", keys: ["kanji-level-v2-n3", "kanji-level-v2-n4"] },
                { mode: "readwrite", keys: ["kanji-level-v2-n4"] },
            ])
            expect(idb.storeMap.get("kanji-level-v2-n4")).toEqual({
                data: [entry("新")],
                timestamp: now,
            })
            expect(idb.storeMap.get("kanji-level-v2-n3")).toEqual({
                data: [entry("現")],
                timestamp: validTimestamp,
            })
        } finally {
            dateNowSpy.mockRestore()
            fetchSpy.mockRestore()
            idb.restore()
        }
    })

    it("falls back to network fetch when IndexedDB batch read fails", async () => {
        const idb = installInstrumentedIndexedDb({ failRead: true })
        const fetchedUrls: string[] = []
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {})
        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
            Object.assign(
                async (input: RequestInfo | URL) => {
                    const url = String(input)
                    fetchedUrls.push(url)
                    return new Response(JSON.stringify([entry("網")]))
                },
                { preconnect: globalThis.fetch.preconnect },
            ),
        )

        try {
            const result = await loadKanjiByLevels(["n4"])
            expect(result).toEqual([entry("網")])
            expect(fetchedUrls).toEqual(["/kanji-n4.json"])
            expect(consoleErrorSpy).toHaveBeenCalledTimes(1)
            expect(consoleErrorSpy.mock.calls[0]?.[0]).toBe("Kanji cache batch read failed")
        } finally {
            consoleErrorSpy.mockRestore()
            fetchSpy.mockRestore()
            idb.restore()
        }
    })

    it("resolves fetched levels gracefully when IndexedDB batch write fails", async () => {
        const idb = installInstrumentedIndexedDb({ failWrite: true })
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {})
        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
            Object.assign(
                async () => new Response(JSON.stringify([entry("書")])),
                { preconnect: globalThis.fetch.preconnect },
            ),
        )

        try {
            const result = await loadKanjiByLevels(["n4"])
            expect(result).toEqual([entry("書")])
            await new Promise(resolve => setTimeout(resolve, 0))
            expect(consoleErrorSpy).toHaveBeenCalledTimes(1)
            expect(consoleErrorSpy.mock.calls[0]?.[0]).toBe("Kanji cache batch write failed")
        } finally {
            consoleErrorSpy.mockRestore()
            fetchSpy.mockRestore()
            idb.restore()
        }
    })
})
