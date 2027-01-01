import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { act, render, screen, waitFor } from "@testing-library/react"
import { toast } from "sonner"
import ts from "typescript"
import { I18nProvider } from "@/lib/i18n"
import * as wordsets from "@/lib/japanese/wordsets"
import type { WordsetEvent } from "@/lib/japanese/wordsets"
import { ThemeProvider } from "@/lib/theme"
import WordsLayout from "../../../../app/words/layout"
import { loadReadyToaster } from "@/components/cache-invalidator"

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..")

const parsedTsConfig = (() => {
  const configPath = path.join(REPO_ROOT, "tsconfig.json")
  const config = ts.readConfigFile(configPath, ts.sys.readFile)
  if (config.error) {
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"))
  }
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT)
  return { ...parsed.options, baseUrl: path.resolve(REPO_ROOT, parsed.options.baseUrl ?? ".") }
})()

const moduleResolutionCache = ts.createModuleResolutionCache(REPO_ROOT, file => file, parsedTsConfig)

function parseStaticValueImports(relativePath: string) {
  const fullPath = path.join(REPO_ROOT, relativePath)
  const sourceText = fs.readFileSync(fullPath, "utf8")
  const kind = relativePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(fullPath, sourceText, ts.ScriptTarget.Latest, true, kind)

  return sourceFile.statements
    .filter(ts.isImportDeclaration)
    .filter(node => !node.importClause?.isTypeOnly)
    .map(node => node.moduleSpecifier)
    .filter(ts.isStringLiteral)
    .map(specifier => specifier.text)
}

function parseStaticValueSpecifiers(relativePath: string): string[] {
  const fullPath = path.join(REPO_ROOT, relativePath)
  const sourceText = fs.readFileSync(fullPath, "utf8")
  const kind = relativePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(fullPath, sourceText, ts.ScriptTarget.Latest, true, kind)
  const specifiers: string[] = []

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause
      if (clause?.isTypeOnly) continue
      if (
        clause &&
        !clause.name &&
        clause.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.length > 0 &&
        clause.namedBindings.elements.every(element => element.isTypeOnly)
      ) {
        continue
      }
      if (ts.isStringLiteral(statement.moduleSpecifier)) {
        specifiers.push(statement.moduleSpecifier.text)
      }
      continue
    }

    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      if (statement.isTypeOnly) continue
      if (
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause) &&
        statement.exportClause.elements.length > 0 &&
        statement.exportClause.elements.every(element => element.isTypeOnly)
      ) {
        continue
      }
      specifiers.push(statement.moduleSpecifier.text)
    }
  }

  return specifiers
}

function resolveLocalSourceModule(fromRelativePath: string, specifier: string): string | null {
  if (!specifier.startsWith(".") && !specifier.startsWith("@/")) return null
  const containingFile = path.join(REPO_ROOT, fromRelativePath)
  const resolved = ts.resolveModuleName(
    specifier,
    containingFile,
    parsedTsConfig,
    ts.sys,
    moduleResolutionCache,
  ).resolvedModule
  if (!resolved || resolved.isExternalLibraryImport) return null
  const relativeTarget = path.relative(REPO_ROOT, resolved.resolvedFileName).replaceAll("\\", "/")
  if (relativeTarget.startsWith("..") || relativeTarget.includes("node_modules/")) return null
  if (!/\.[cm]?[jt]sx?$/.test(relativeTarget) || relativeTarget.endsWith(".d.ts")) return null
  return relativeTarget
}

function findTransitiveValueImportPath(entryFiles: string[], forbiddenTargets: ReadonlySet<string>): string[] | null {
  const queue: string[][] = entryFiles.map(file => [file])
  const visited = new Set<string>(entryFiles)

  for (let i = 0; i < queue.length; i += 1) {
    const trace = queue[i]!
    const current = trace.at(-1)!
    for (const specifier of parseStaticValueSpecifiers(current)) {
      const target = resolveLocalSourceModule(current, specifier)
      if (!target) continue
      if (forbiddenTargets.has(target)) {
        return [...trace, target]
      }
      if (!visited.has(target)) {
        visited.add(target)
        queue.push([...trace, target])
      }
    }
  }

  return null
}

function collectNonTestSourceFiles(relativeDir: string): string[] {
  const results: string[] = []
  const rootDir = path.join(REPO_ROOT, relativeDir)

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === "__tests__") continue
        walk(path.join(dir, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue
      if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".test.tsx")) continue
      results.push(path.relative(REPO_ROOT, path.join(dir, entry.name)).replaceAll("\\", "/"))
    }
  }

  walk(rootDir)
  return results.sort()
}

afterEach(() => {
  toast.dismiss()
  localStorage.clear()
  document.documentElement.removeAttribute("data-theme")
})

describe("RootLayout and WordsLayout scoping", () => {
  it("does not import CacheInvalidator, Toaster, sonner, or wordsets in app/layout.tsx", () => {
    const moduleSpecifiers = parseStaticValueImports("app/layout.tsx")

    for (const specifier of moduleSpecifiers) {
      expect(specifier).not.toBe("sonner")
      expect(specifier).not.toBe("@/components/cache-invalidator")
      expect(specifier).not.toBe("@/components/ui/sonner")
      expect(specifier).not.toStartWith("@/lib/japanese/wordsets")
    }
  })

  it("does not statically import sonner or Toaster in app/words/layout.tsx", () => {
    const moduleSpecifiers = parseStaticValueImports("app/words/layout.tsx")

    for (const specifier of moduleSpecifiers) {
      expect(specifier).not.toBe("sonner")
      expect(specifier).not.toBe("@/components/ui/sonner")
    }
  })

  it("keeps deferred modal, slider, and toast modules out of static route imports", () => {
    expect(parseStaticValueImports("src/hooks/use-wordset-update.ts")).not.toContain("sonner")
    expect(parseStaticValueImports("src/components/cache-invalidator.tsx")).not.toContain("@/components/ui/sonner")
    expect(parseStaticValueImports("src/components/cache-invalidator.tsx")).not.toContain("sonner")

    const wordsPageImports = parseStaticValueImports("app/words/page.tsx")
    expect(wordsPageImports).toContain("@/components/words/words-practice-client")
    expect(wordsPageImports).not.toContain("@/components/words")

    const wordsClientImports = parseStaticValueImports("src/components/words/words-practice-client.tsx")
    expect(wordsClientImports).not.toContain("./words-settings-overlay")
    expect(wordsClientImports).not.toContain("./mobile-wordset-modal")
    expect(wordsClientImports).not.toContain("@/components/game/practice-settings-dialog")

    expect(parseStaticValueImports("src/components/game/practice-settings.tsx")).not.toContain("./practice-settings-dialog")
    expect(parseStaticValueImports("src/components/game/practice-settings-trigger.tsx")).not.toContain("@radix-ui/react-dialog")

    for (const file of [
      "src/components/game/home-review-deck-card.tsx",
      "src/components/game/lazy-review-deck-manager.tsx",
      "src/components/game/practice-page-shell.tsx",
      "src/components/words/words-practice-client.tsx",
      "src/features/reader/components/StudyBridgeBar.tsx",
    ]) {
      for (const specifier of parseStaticValueImports(file)) {
        expect(specifier).not.toContain("review-deck-manager-dialog")
      }
    }
    expect(parseStaticValueImports("src/lib/review-deck.ts")).not.toContain("wanakana")

    const readerAppImports = parseStaticValueImports("src/features/reader/reader-app.tsx")
    expect(readerAppImports).not.toContain("./components/KanjiSheet")
    expect(readerAppImports).not.toContain("./components/KanjiDetails")
    expect(readerAppImports).not.toContain("./components/LyricsView")
    expect(readerAppImports).not.toContain("./components/SentenceView")
    expect(readerAppImports).not.toContain("./components/StudyBridgeBar")
    expect(readerAppImports).not.toContain("./components/WordCard")
    expect(readerAppImports).not.toContain("./lib/analyze")
    expect(readerAppImports).not.toContain("./lib/dictionary")
    expect(readerAppImports).not.toContain("./lib/glyph-normalize")
    expect(readerAppImports).not.toContain("./lib/glyph-map")
    expect(readerAppImports).not.toContain("./lib/japanese")
    expect(readerAppImports).not.toContain("./lib/romaji")
    expect(readerAppImports).not.toContain("./lib/spotify")
    expect(readerAppImports).not.toContain("./lib/tokenizer")
    expect(readerAppImports).not.toContain("./lib/translate")
    expect(readerAppImports).not.toContain("wanakana")

    const japaneseTextareaImports = parseStaticValueImports("src/features/reader/components/JapaneseTextarea.tsx")
    expect(japaneseTextareaImports).not.toContain("wanakana")
    expect(japaneseTextareaImports).not.toContain("../lib/ime")
    expect(japaneseTextareaImports).not.toContain("../lib/tokenizer")
    expect(japaneseTextareaImports).not.toContain("../lib/japanese")
    expect(japaneseTextareaImports).not.toContain("../lib/romaji")
    expect(japaneseTextareaImports).not.toContain("./JapaneseTextareaIme")

    const dictHashHydratorImports = parseStaticValueImports("src/features/reader/components/ReaderDictHashHydrator.tsx")
    expect(dictHashHydratorImports).not.toContain("../lib/tokenizer")

    const japaneseScriptImports = parseStaticValueImports("src/features/reader/lib/japanese-script.ts")
    expect(japaneseScriptImports).not.toContain("wanakana")

    const japaneseLibImports = parseStaticValueImports("src/features/reader/lib/japanese.ts")
    expect(japaneseLibImports).not.toContain("./glyph-map")
    expect(japaneseLibImports).not.toContain("./glyph-normalize")

    expect(parseStaticValueImports("src/features/reader/components/KanjiDetails.tsx")).not.toContain("@/components/ui/dialog")
    expect(parseStaticValueImports("src/features/reader/components/KanjiDetails.tsx")).not.toContain("@radix-ui/react-dialog")
  })

  it("does not import words or wordsets modules from app/kanji or src/components/kanji", () => {
    const kanjiFiles = [
      ...collectNonTestSourceFiles("app/kanji"),
      ...collectNonTestSourceFiles("src/components/kanji"),
    ]

    expect(kanjiFiles.length).toBeGreaterThan(0)

    for (const file of kanjiFiles) {
      const moduleSpecifiers = parseStaticValueImports(file)
      for (const specifier of moduleSpecifiers) {
        expect(specifier).not.toBe("@/lib/japanese/words")
        expect(specifier).not.toStartWith("@/lib/japanese/words/")
        expect(specifier).not.toBe("@/lib/japanese/wordsets")
        expect(specifier).not.toStartWith("@/lib/japanese/wordsets/")
      }
    }
  })

  it("does not transitively reach wordsets runtime modules from non-words routes or ReviewDeckManagerDialog", () => {
    const forbiddenWordsetRuntime = new Set([
      "src/lib/japanese/wordsets/acquisition.ts",
      "src/lib/japanese/wordsets/storage.ts",
      "src/lib/japanese/wordsets/loader.ts",
    ])

    const scopedEntryGroups: Record<string, string[]> = {
      "/": ["app/layout.tsx", "app/page.tsx"],
      "/dates": collectNonTestSourceFiles("app/dates"),
      "/kanji": [
        ...collectNonTestSourceFiles("app/kanji"),
        ...collectNonTestSourceFiles("src/components/kanji"),
      ],
      "/numbers": collectNonTestSourceFiles("app/numbers"),
      "/analyzer": collectNonTestSourceFiles("app/analyzer"),
      ReviewDeckManagerDialog: ["src/components/game/review-deck-manager-dialog.tsx"],
    }

    const leaks: string[] = []
    for (const [label, entryFiles] of Object.entries(scopedEntryGroups)) {
      expect(entryFiles.length).toBeGreaterThan(0)
      const leakPath = findTransitiveValueImportPath(entryFiles, forbiddenWordsetRuntime)
      if (leakPath) {
        leaks.push(`${label}: ${leakPath.join(" -> ")}`)
      }
    }

    expect(leaks).toEqual([])
  })

  it("does not transitively reach deferred dictionary, IME, tokenizer, wanakana, or StudyBridgeBar modules from app/analyzer", () => {
    const forbiddenAnalyzerRuntime = new Set([
      "src/features/reader/lib/dictionary.ts",
      "src/features/reader/lib/dictionary-worker-client.ts",
      "src/features/reader/lib/ime.ts",
      "src/features/reader/lib/tokenizer.ts",
      "src/features/reader/lib/romaji.ts",
      "src/features/reader/components/JapaneseTextareaIme.tsx",
      "src/features/reader/components/StudyBridgeBar.tsx",
    ])

    const analyzerEntries = collectNonTestSourceFiles("app/analyzer")
    expect(analyzerEntries.length).toBeGreaterThan(0)
    const leakPath = findTransitiveValueImportPath(analyzerEntries, forbiddenAnalyzerRuntime)
    expect(leakPath).toBeNull()
  })

  it("renders children without mounting Toaster initially, and mounts a theme-synced Toaster on wordset update events", async () => {
    localStorage.setItem("theme", "notebook-dark")
    let emit: ((event: WordsetEvent) => void) | undefined
    const subscribeSpy = spyOn(wordsets, "subscribeWordsetUpdates").mockImplementation((listener) => {
      emit = listener
      return () => { emit = undefined }
    })

    let unmount: (() => void) | undefined
    try {
      ;({ unmount } = render(
        <ThemeProvider>
          <I18nProvider initialLang="en">
            <WordsLayout>
              <div>Words practice content</div>
            </WordsLayout>
          </I18nProvider>
        </ThemeProvider>,
      ))

      expect(screen.getByText("Words practice content")).toBeTruthy()
      expect(document.querySelector("[data-sonner-toaster]")).toBeNull()

      await act(async () => {
        emit?.({ type: "update-available", lang: "en" })
      })

      await waitFor(() => {
        const toaster = document.querySelector("[data-sonner-toaster]")
        expect(toaster).not.toBeNull()
        expect(toaster?.getAttribute("data-theme")).toBe("dark")
        expect(screen.getByText("Update Available")).toBeTruthy()
      })
    } finally {
      unmount?.()
      subscribeSpy.mockRestore()
    }
  })

  it("renders nothing instead of throwing when the Toaster chunk fails to load", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const ReadyToaster = await loadReadyToaster(() => Promise.reject(new Error("ChunkLoadError")))
      const onReady = () => {}
      const { container } = render(<ReadyToaster onReady={onReady} />)
      expect(container.innerHTML).toBe("")
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
