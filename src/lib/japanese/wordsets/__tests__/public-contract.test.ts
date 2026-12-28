import { describe, expect, mock, spyOn, test } from "bun:test"
import path from "node:path"
import { ConsentRequired, WordsetAcquisition, WordsetError, normalizeLang, getWordsetCacheKey, wordsetAcquisition } from "../index"
import { validateWordset } from "../build"
import { wordsetAcquisition as ownedService } from "../acquisition"
import { recordConfirmation } from "../policy"

describe("public dataset contract", () => {
    test("runtime and build validation expose the same error identity", () => {
        expect(() => validateWordset({ version: 0 })).toThrow(WordsetError)
    })
    test("lazy-initializes default wordsetAcquisition on first use and reuses the same instance", () => {
        const indexPath = path.resolve(import.meta.dir, "../index.ts")
        const probeScript = `
import { pathToFileURL } from "node:url"

const instances = []
globalThis.__trackWordsetAcquisition = (instance) => {
  instances.push(instance)
}

Bun.plugin({
  name: "track-wordset-acquisition-construction",
  setup(build) {
    build.onLoad({ filter: /wordsets[\\\\/]acquisition\\.ts$/ }, async (args) => {
      const source = await Bun.file(args.path).text()
      const marker = "export class WordsetAcquisition {"
      if (!source.includes(marker)) {
        throw new Error("Expected WordsetAcquisition class declaration in acquisition.ts")
      }
      const instrumented = source.replace(
        marker,
        marker + "\\n  private readonly __tracked = (globalThis as { __trackWordsetAcquisition?: (instance: unknown) => void }).__trackWordsetAcquisition?.(this)",
      )
      const transpiler = new Bun.Transpiler({ loader: "ts" })
      return { contents: transpiler.transformSync(instrumented), loader: "js" }
    })
  },
})

const { WordsetAcquisition, wordsetAcquisition } = await import(pathToFileURL(process.env.WORDSETS_INDEX_PATH).href)
const countAfterImport = instances.length
const isInstanceBeforeUse = wordsetAcquisition instanceof WordsetAcquisition
const countAfterInstanceof = instances.length

const firstEnState = wordsetAcquisition.state("en")
const countAfterFirstUse = instances.length
const firstInstance = instances[0]
const firstInstanceIsWordsetAcquisition = firstInstance instanceof WordsetAcquisition

const delegatedStateCalls = []
const originalState = firstInstance.state.bind(firstInstance)
firstInstance.state = (lang) => {
  delegatedStateCalls.push(lang)
  return originalState(lang)
}

const secondJaState = wordsetAcquisition.state("ja")
const peekedMetadata = wordsetAcquisition.peekMetadata("en")
const unsubscribe = wordsetAcquisition.subscribe(() => {})
unsubscribe()
const thirdEsState = wordsetAcquisition.state("es")
const countAfterSubsequentUses = instances.length

console.log(JSON.stringify({
  countAfterImport,
  isInstanceBeforeUse,
  countAfterInstanceof,
  countAfterFirstUse,
  firstInstanceIsWordsetAcquisition,
  countAfterSubsequentUses,
  sameIdleSnapshot: firstEnState === secondJaState,
  distinctEsSnapshot: thirdEsState !== firstEnState,
  peekedMetadata,
  delegatedStateCalls,
}))
`
        const result = Bun.spawnSync([process.execPath, "-e", probeScript], {
            cwd: process.cwd(),
            env: { ...process.env, WORDSETS_INDEX_PATH: indexPath },
            stdout: "pipe",
            stderr: "pipe",
        })
        const stderr = result.stderr.toString().trim()
        expect(result.exitCode, stderr || "Isolated probe subprocess failed").toBe(0)
        const report = JSON.parse(result.stdout.toString()) as {
            countAfterImport: number
            isInstanceBeforeUse: boolean
            countAfterInstanceof: number
            countAfterFirstUse: number
            firstInstanceIsWordsetAcquisition: boolean
            countAfterSubsequentUses: number
            sameIdleSnapshot: boolean
            distinctEsSnapshot: boolean
            peekedMetadata: unknown
            delegatedStateCalls: string[]
        }
        expect(report.countAfterImport).toBe(0)
        expect(report.isInstanceBeforeUse).toBe(true)
        expect(report.countAfterInstanceof).toBe(0)
        expect(report.countAfterFirstUse).toBe(1)
        expect(report.firstInstanceIsWordsetAcquisition).toBe(true)
        expect(report.countAfterSubsequentUses).toBe(1)
        expect(report.sameIdleSnapshot).toBe(true)
        expect(report.distinctEsSnapshot).toBe(true)
        expect(report.peekedMetadata).toBeNull()
        expect(report.delegatedStateCalls).toEqual(["ja", "es"])
    })
    test("one default service provides stable normalized idle snapshots", async () => {
        expect(wordsetAcquisition).toBe(ownedService)
        expect(wordsetAcquisition).toBeInstanceOf(WordsetAcquisition)
        expect(wordsetAcquisition.state("en")).toBe(wordsetAcquisition.state("ja"))
        expect(wordsetAcquisition.state("es")).not.toBe(wordsetAcquisition.state("en"))
        const acquireSpy = spyOn(wordsetAcquisition, "acquire").mockResolvedValue({
            version: 1,
            hiraganaWords: [],
            katakanaWords: [],
        })
        try {
            await expect(wordsetAcquisition.acquire("en")).resolves.toEqual({
                version: 1,
                hiraganaWords: [],
                katakanaWords: [],
            })
            expect(acquireSpy).toHaveBeenCalledTimes(1)
        } finally {
            acquireSpy.mockRestore()
        }
        const service = new WordsetAcquisition({
            storage: { read: async () => null, write: async () => {}, remove: async () => {} },
            fetch, mobile: () => true, confirmation: () => {},
        })
        expect(service.state("en")).toBe(service.state("ja"))
        expect(service.state("es")).not.toBe(service.state("en"))
    })
    test("a real consent failure matches the public error class without downloading", async () => {
        const download = mock(fetch)
        const service = new WordsetAcquisition({
            storage: { read: async () => null, write: async () => {}, remove: async () => {} },
            fetch: download, mobile: () => true, saveData: () => true, confirmation: () => {},
        })
        await expect(service.acquire("ja")).rejects.toBeInstanceOf(ConsentRequired)
        expect(download).not.toHaveBeenCalled()
        expect(service.state("en")).toMatchObject({ status: "awaiting-consent", lang: "en" })
    })
    test("language, cache and confirmation keys preserve existing browser data", () => {
        expect(["en", "EN", "ja", "JA", "es", "unknown"].map(normalizeLang)).toEqual(["en", "en", "en", "en", "es", "es"])
        expect(normalizeLang()).toBe("es")
        expect(getWordsetCacheKey("ja")).toBe("prod-en")
        const key = "wordset-confirmed-en"
        const saved = localStorage.getItem(key)
        try {
            recordConfirmation("ja", true)
            expect(localStorage.getItem(key)).toBe("1")
            recordConfirmation("en", false)
            expect(localStorage.getItem(key)).toBeNull()
        } finally {
            if (saved === null) localStorage.removeItem(key)
            else localStorage.setItem(key, saved)
        }
    })
})
