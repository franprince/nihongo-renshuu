import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "bun:test"
import { getReaderDictHash, setReaderDictHash } from "../lib/dict-hash"
import * as japanese from "../lib/japanese"
import { hasJapanese, hasKanji, isKanji, kataToHira, looksLikeRomaji } from "../lib/japanese-script"
import { clearRomajiCache, hepburn, romajiToKana, toRomaji } from "../lib/romaji"

interface ForbiddenAnalyzerModule {
  name: string
  pattern: RegExp
}

const FORBIDDEN_INITIAL_ANALYZER_MODULES: readonly ForbiddenAnalyzerModule[] = [
  {
    name: "dictionary.ts",
    pattern: /words-common\.json|words-rest\.json|gloss-common\.json/,
  },
  {
    name: "dictionary-worker-client.ts",
    pattern: /dictionary-decode\.worker|createDictionaryWorkerDecoder|Dictionary decode worker/,
  },
  {
    name: "wanakana",
    pattern: /customKanaMapping|passRomaji|upcaseKatakana|useObsoleteKana/,
  },
  {
    name: "ime.ts",
    pattern: /IMEMode|imeInput/,
  },
  {
    name: "tokenizer.ts",
    pattern: /tokenizer\.worker|imeCommonUrl|Text analyzer worker|Text analyzer timed out/,
  },
  {
    name: "JapaneseTextareaIme.tsx",
    pattern: /ime-overlay|ime-hint|ime-candidate-number|deleteContentBackward/,
  },
  {
    name: "StudyBridgeBar.tsx",
    pattern: /study-bridge-bar|study-bridge-dock|review-deck-manager-dialog/,
  },
]

const CHUNK_RE = /static\/chunks\/[^"'\\]+\.js/g
const REPO_ROOT = path.resolve(import.meta.dir, "../../../..")

function findForbiddenModulesInChunk(chunkName: string, content: string): string[] {
  const violations: string[] = []
  for (const mod of FORBIDDEN_INITIAL_ANALYZER_MODULES) {
    const matched = content.match(mod.pattern)
    if (matched) {
      violations.push(
        `Initial /analyzer chunk ${chunkName} contains deferred module ${mod.name} (matched ${JSON.stringify(matched[0])})`,
      )
    }
  }
  return violations
}

function auditAnalyzerInitialChunks(rootDir = REPO_ROOT): { chunks: string[]; violations: string[] } | null {
  const manifestPath = path.join(rootDir, ".next", "server", "app", "analyzer", "page_client-reference-manifest.js")
  if (!existsSync(manifestPath)) return null

  const manifestSource = readFileSync(manifestPath, "utf8")
  const chunkSet = new Set<string>()
  for (const match of manifestSource.matchAll(CHUNK_RE)) {
    chunkSet.add(match[0])
  }

  const chunks = Array.from(chunkSet).sort()
  const violations: string[] = []
  for (const chunk of chunks) {
    const chunkPath = path.join(rootDir, ".next", chunk)
    if (!existsSync(chunkPath)) continue
    const content = readFileSync(chunkPath, "utf8")
    violations.push(...findForbiddenModulesInChunk(chunk, content))
  }

  return { chunks, violations }
}

afterEach(() => {
  setReaderDictHash(undefined)
  clearRomajiCache()
})

describe("analyzer split module contracts", () => {
  it("preserves Japanese script detection helpers without wanakana", () => {
    expect(hasJapanese("本を読む")).toBe(true)
    expect(hasJapanese("hello world")).toBe(false)
    expect(hasKanji("本")).toBe(true)
    expect(hasKanji("かな")).toBe(false)
    expect(isKanji("本")).toBe(true)
    expect(isKanji("あ")).toBe(false)
    expect(kataToHira("カタカナ")).toBe("かたかな")
    expect(looksLikeRomaji("watashi wa neko desu")).toBe(true)
    expect(looksLikeRomaji("strength through rhythm")).toBe(false)
  })

  it("keeps japanese.ts backward-compatible with japanese-script.ts and romaji.ts", () => {
    expect(japanese.hasJapanese).toBe(hasJapanese)
    expect(japanese.hasKanji).toBe(hasKanji)
    expect(japanese.isKanji).toBe(isKanji)
    expect(japanese.kataToHira).toBe(kataToHira)
    expect(japanese.looksLikeRomaji).toBe(looksLikeRomaji)
    expect(japanese.toRomaji).toBe(toRomaji)
    expect(japanese.hepburn).toBe(hepburn)
    expect(japanese.romajiToKana).toBe(romajiToKana)
    expect(japanese.clearRomajiCache).toBe(clearRomajiCache)
    expect(romajiToKana("neko")).toBe("ねこ")
    expect(toRomaji("ねこ")).toBe("neko")
  })

  it("validates and stores reader dictionary hash in isolated dict-hash leaf module", () => {
    expect(getReaderDictHash()).toBeUndefined()
    setReaderDictHash("a1b2c3d4e5f6")
    expect(getReaderDictHash()).toBe("a1b2c3d4e5f6")
    setReaderDictHash("invalid-hash!")
    expect(getReaderDictHash()).toBeUndefined()
  })
})

describe("analyzer initial bundle guard", () => {
  it("detects every forbidden deferred module marker in chunk content", () => {
    expect(findForbiddenModulesInChunk("clean.js", "export const ok = true")).toEqual([])
    expect(findForbiddenModulesInChunk("dict.js", "fetch('/reader/data/words-common.json')")).toHaveLength(1)
    expect(findForbiddenModulesInChunk("worker.js", "createDictionaryWorkerDecoder")).toHaveLength(1)
    expect(findForbiddenModulesInChunk("wanakana.js", "customKanaMapping")).toHaveLength(1)
    expect(findForbiddenModulesInChunk("ime.js", "imeInput")).toHaveLength(1)
    expect(findForbiddenModulesInChunk("tok.js", "tokenizer.worker")).toHaveLength(1)
    expect(findForbiddenModulesInChunk("ime-ui.js", "ime-candidate-number")).toHaveLength(1)
    expect(findForbiddenModulesInChunk("bridge.js", "study-bridge-dock")).toHaveLength(1)
  })

  it("excludes deferred modules from built /analyzer initial chunks when .next build output is present", () => {
    const audit = auditAnalyzerInitialChunks()
    if (!audit) return
    expect(audit.chunks.length).toBeGreaterThan(0)
    expect(audit.violations).toEqual([])
  })
})
