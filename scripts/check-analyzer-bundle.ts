import { readFile } from "node:fs/promises"
import path from "node:path"
import { gzipSync } from "node:zlib"

export interface ForbiddenAnalyzerModule {
  name: string
  pattern: RegExp
}

export const FORBIDDEN_INITIAL_ANALYZER_MODULES: readonly ForbiddenAnalyzerModule[] = [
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

export interface AnalyzerBundleAudit {
  chunks: string[]
  rawBytes: number
  gzipBytes: number
  violations: string[]
}

export async function auditAnalyzerInitialBundle(rootDir = process.cwd()): Promise<AnalyzerBundleAudit> {
  const manifestPath = path.join(rootDir, ".next", "server", "app", "analyzer", "page_client-reference-manifest.js")
  const manifestSource = await readFile(manifestPath, "utf8")
  const chunkSet = new Set<string>()
  for (const match of manifestSource.matchAll(CHUNK_RE)) {
    chunkSet.add(match[0])
  }

  const chunks = Array.from(chunkSet).sort()
  let rawBytes = 0
  let gzipBytes = 0
  const violations: string[] = []

  for (const chunk of chunks) {
    const chunkPath = path.join(rootDir, ".next", chunk)
    const buffer = await readFile(chunkPath)
    rawBytes += buffer.byteLength
    gzipBytes += gzipSync(buffer, { level: 9 }).byteLength
    const content = buffer.toString("utf8")

    for (const mod of FORBIDDEN_INITIAL_ANALYZER_MODULES) {
      const matched = content.match(mod.pattern)
      if (matched) {
        violations.push(`Initial /analyzer chunk ${chunk} contains deferred module ${mod.name} (matched ${JSON.stringify(matched[0])})`)
      }
    }
  }

  return { chunks, rawBytes, gzipBytes, violations }
}

if (import.meta.main) {
  const audit = await auditAnalyzerInitialBundle()
  const rawKiB = (audit.rawBytes / 1024).toFixed(2)
  const gzipKiB = (audit.gzipBytes / 1024).toFixed(2)
  console.log(`/analyzer initial JS: ${audit.chunks.length} chunk(s), ${rawKiB} KiB raw / ${gzipKiB} KiB gzip9`)

  if (audit.violations.length > 0) {
    for (const violation of audit.violations) {
      console.error(`  FAIL: ${violation}`)
    }
    process.exitCode = 1
  } else {
    console.log(
      "Analyzer bundle audit passed: dictionary, dictionary-worker-client, wanakana, ime, tokenizer, JapaneseTextareaIme, and StudyBridgeBar are excluded from initial /analyzer chunks.",
    )
  }
}
