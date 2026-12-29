import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "bun:test"
import ts from "typescript"

const REPO_ROOT = path.resolve(import.meta.dir, "../..")

const FORBIDDEN_STATIC_ANALYSIS_MODULES = new Set([
  "node:fs",
  "fs",
  "node:fs/promises",
  "fs/promises",
  "node:path",
  "path",
  "typescript",
])

const UNRELATED_TEST_FILE_PATTERN =
  /(?:study-bridge|reader-memoization|word-card-chunks|words-page)\.test\.tsx?/

const FORBIDDEN_STATIC_IDENTIFIERS = new Set([
  "wordsetAcquisition",
  "setDefaultTimeout",
  "createSourceFile",
  "collectExplicitTestTimeouts",
  "collectWordsetAcquisitionStateOverrides",
])

function findUnrelatedStaticAnalysisViolations(relativePath: string, sourceText: string): string[] {
  const kind = relativePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(relativePath, sourceText, ts.ScriptTarget.Latest, true, kind)
  const violations: string[] = []

  const record = (node: ts.Node, message: string) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    violations.push(`${relativePath}:${line + 1}: ${message}`)
  }

  const checkModuleSpecifier = (specifier: ts.Node | undefined) => {
    if (
      specifier &&
      ts.isStringLiteralLike(specifier) &&
      FORBIDDEN_STATIC_ANALYSIS_MODULES.has(specifier.text)
    ) {
      record(specifier, `forbidden static-analysis module import "${specifier.text}"`)
    }
  }

  const checkTextValue = (node: ts.Node, value: string) => {
    if (UNRELATED_TEST_FILE_PATTERN.test(value)) {
      record(node, `unrelated test file reference "${value}"`)
    }
    if (value.includes("wordsetAcquisition")) {
      record(node, `unrelated wordsetAcquisition reference "${value}"`)
    }
    if (value === "setDefaultTimeout" || value === "createSourceFile") {
      record(node, `unrelated timeout/AST analysis reference "${value}"`)
    }
  }

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      checkModuleSpecifier(node.moduleSpecifier)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      checkModuleSpecifier(node.moduleSpecifier)
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      checkModuleSpecifier(node.moduleReference.expression)
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      checkModuleSpecifier(node.arguments[0])
    } else if (ts.isIdentifier(node) && FORBIDDEN_STATIC_IDENTIFIERS.has(node.text)) {
      record(node, `forbidden static-analysis identifier "${node.text}"`)
    } else if (ts.isStringLiteralLike(node)) {
      checkTextValue(node, node.text)
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      checkTextValue(node, node.text)
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return violations
}

describe("review-deck behavioral test scope guard", () => {
  it("flags filesystem, TypeScript AST, and unrelated test references if reintroduced", () => {
    const sample = [
      'import { readFileSync } from "node:fs"',
      'import path from "node:path"',
      'import ts from "typescript"',
      'const target = path.resolve(import.meta.dir, "../../features/reader/__tests__/study-bridge.test.tsx")',
      'const sourceFile = ts.createSourceFile(target, readFileSync(target, "utf8"), ts.ScriptTarget.Latest, true)',
      'const marker = "wordsetAcquisition"',
      'const timeoutFn = "setDefaultTimeout"',
      "void [sourceFile, marker, timeoutFn]",
    ].join("\n")

    const violations = findUnrelatedStaticAnalysisViolations(
      "src/hooks/__tests__/use-review-deck.test.ts",
      sample,
    )

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('forbidden static-analysis module import "node:fs"'),
        expect.stringContaining('forbidden static-analysis module import "node:path"'),
        expect.stringContaining('forbidden static-analysis module import "typescript"'),
        expect.stringContaining("study-bridge.test.tsx"),
        expect.stringContaining('forbidden static-analysis identifier "createSourceFile"'),
        expect.stringContaining('unrelated wordsetAcquisition reference "wordsetAcquisition"'),
        expect.stringContaining('unrelated timeout/AST analysis reference "setDefaultTimeout"'),
      ]),
    )
  })

  it("keeps src/hooks/__tests__/use-review-deck.test.ts free of unrelated static analysis", () => {
    const relativePath = "src/hooks/__tests__/use-review-deck.test.ts"
    const sourceText = readFileSync(path.join(REPO_ROOT, relativePath), "utf8")
    expect(findUnrelatedStaticAnalysisViolations(relativePath, sourceText)).toEqual([])
  })

  it("keeps src/features/reader/__tests__/study-bridge.test.tsx free of unrelated static analysis", () => {
    const relativePath = "src/features/reader/__tests__/study-bridge.test.tsx"
    const sourceText = readFileSync(path.join(REPO_ROOT, relativePath), "utf8")
    expect(findUnrelatedStaticAnalysisViolations(relativePath, sourceText)).toEqual([])
  })
})
