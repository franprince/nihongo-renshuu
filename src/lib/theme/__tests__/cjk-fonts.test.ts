import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { gzipSync } from "node:zlib"
import nextConfig from "../../../../next.config.mjs"
import {
  CJK_FONT_SPECS,
  SHIPPORI_MINCHO_ALLOWED_CHARS,
  SHIPPORI_MINCHO_HANKO_CHARS,
  SHIPPORI_MINCHO_PAD_KEY_CHARS,
  buildBaseKanaAndPunctuationChars,
  codePointsFromChars,
  collectCoreCjkAllowedChars,
  computeCjkFontsVersion,
  extractCjkCharsFromText,
  getWoff2CmapCodePoints,
  interleaveFontFaceBlocks,
  parseUnicodeRange,
  publishCjkFonts,
  unicodeRangesMatchCodePoint,
} from "../../../../scripts/publish-cjk-fonts"
import {
  MAX_BOOTSTRAP_CJK_CORE_CSS_GZIP_BYTES,
  MAX_BOOTSTRAP_CJK_EXTENDED_CSS_GZIP_BYTES,
  PRERENDERED_ROUTES,
  auditPrerenderedHeadCss,
  readAuditHtml,
  extractBootstrapCjkStylesheetHrefs,
} from "../../../../scripts/check-head-css"
import { numberPadKeysArabic, numberPadKeysKanji } from "@/lib/japanese/numbers"
import {
  NOTEBOOK_CJK_CORE_FONTS_HREF,
  NOTEBOOK_CJK_EXTENDED_FONTS_HREF,
  NOTEBOOK_CJK_FONTS_VERSION,
} from "../cjk-fonts.generated"

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

function extractWoff2Urls(blocks: string[]): string[] {
  return blocks
    .map(block => block.match(/url\(['"]([^'"]+\.woff2)['"]\)/)?.[1])
    .filter((url): url is string => Boolean(url))
}

function makeHighEntropyBuffer(size: number): Buffer {
  const buf = Buffer.alloc(size)
  let state = 0x12345678
  for (let i = 0; i < buf.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    buf[i] = (state >>> 24) & 0xff
  }
  return buf
}

describe("publish-cjk-fonts", () => {
  it("keeps the Shippori Mincho static allowlist in sync with .hanko and number pad keys", () => {
    const expectedHanko = "よくできた完正"
    const expectedPadKeys = [
      ...numberPadKeysKanji.map(k => k.char),
      ...numberPadKeysArabic.map(k => k.char),
    ].join("")

    expect(SHIPPORI_MINCHO_HANKO_CHARS).toBe(expectedHanko)
    expect(codePointsFromChars(SHIPPORI_MINCHO_PAD_KEY_CHARS)).toEqual(codePointsFromChars(expectedPadKeys))
    expect(codePointsFromChars(SHIPPORI_MINCHO_ALLOWED_CHARS).size).toBe(31)
  })

  it("writes versioned subsetted core and non-overlapping extended CSS with <= 12 KB gzip core and zero shadowed latin/cyrillic slices", async () => {
    const tmpDir = await createTempDir("cjk-fonts-publish-")
    const publicDir = path.join(tmpDir, "public")
    const metadataPath = path.join(tmpDir, "cjk-fonts.generated.ts")

    const result = await publishCjkFonts(publicDir, metadataPath)

    expect(result.fontsVersion).toBe(NOTEBOOK_CJK_FONTS_VERSION)
    expect(result.coreCssHref).toBe(NOTEBOOK_CJK_CORE_FONTS_HREF)
    expect(result.extendedCssHref).toBe(NOTEBOOK_CJK_EXTENDED_FONTS_HREF)
    expect(result.coreCssHref).toMatch(/^\/fonts\/[a-f0-9]{12}\/notebook-cjk-core\.css$/)
    expect(result.extendedCssHref).toMatch(/^\/fonts\/[a-f0-9]{12}\/notebook-cjk-extended\.css$/)
    expect(result.coreCssPath).toBe(path.join(publicDir, "fonts", result.fontsVersion, "notebook-cjk-core.css"))
    expect(result.extendedCssPath).toBe(path.join(publicDir, "fonts", result.fontsVersion, "notebook-cjk-extended.css"))
    // 6 subsetted core rules (1 Shippori Mincho 800, 2 Klee One, 3 Zen Kaku Gothic New) + 242 Klee One extended rules
    expect(result.coreWoff2Count).toBe(6)
    expect(result.coreRuleCount).toBe(6)
    expect(result.extendedRuleCount).toBe(242)
    expect(result.ruleCount).toBe(248)

    const coreCssText = await readFile(result.coreCssPath, "utf8")
    const extendedCssText = await readFile(result.extendedCssPath, "utf8")
    const coreBlocks = coreCssText.match(/@font-face\s*\{[\s\S]*?\}/g) ?? []
    const extendedBlocks = extendedCssText.match(/@font-face\s*\{[\s\S]*?\}/g) ?? []
    const allBlocks = [...coreBlocks, ...extendedBlocks]

    expect(coreBlocks).toHaveLength(6)
    expect(extendedBlocks).toHaveLength(242)
    expect(allBlocks).toHaveLength(248)

    // Core and extended must not overlap on any woff2 file.
    const coreUrls = extractWoff2Urls(coreBlocks)
    const extendedUrls = extractWoff2Urls(extendedBlocks)
    const coreUrlSet = new Set(coreUrls)
    for (const url of extendedUrls) {
      expect(coreUrlSet.has(url)).toBe(false)
    }

    // Neither stylesheet may contain shadowed latin, latin-ext, or cyrillic rules for any of the 3 families.
    for (const block of allBlocks) {
      expect(block).not.toMatch(/-(?:latin|latin-ext|cyrillic)-\d+-normal\.woff2/i)
      expect(block).not.toContain("shippori-mincho-latin-800-normal.woff2")
    }

    const kleeCoreBlocks = coreBlocks.filter(block => /font-family:\s*['"]?Klee One['"]?/i.test(block))
    const zenCoreBlocks = coreBlocks.filter(block => /font-family:\s*['"]?Zen Kaku Gothic New['"]?/i.test(block))
    const shipporiBlocks = coreBlocks.filter(block => /font-family:\s*['"]?Shippori Mincho['"]?/i.test(block))

    expect(kleeCoreBlocks).toHaveLength(2)
    expect(zenCoreBlocks).toHaveLength(3)
    expect(shipporiBlocks).toHaveLength(1)

    // Shippori Mincho 800 lives exclusively in the core stylesheet as a single compact subset WOFF2 (< 15 KiB).
    const extendedShippori = extendedBlocks.filter(block => /font-family:\s*['"]?Shippori Mincho['"]?/i.test(block))
    expect(extendedShippori).toHaveLength(0)

    // Zen Kaku Gothic New (400, 500, 700) lives exclusively in the core stylesheet with zero extended slices.
    const extendedZen = extendedBlocks.filter(block => /font-family:\s*['"]?Zen Kaku Gothic New['"]?/i.test(block))
    expect(extendedZen).toHaveLength(0)

    const zenDir = path.join(publicDir, "fonts", result.fontsVersion, "zen-kaku-gothic-new")
    const zenWoff2Files = (await readdir(zenDir)).sort()
    expect(zenWoff2Files).toEqual([
      "zen-kaku-gothic-new-core-400-normal.woff2",
      "zen-kaku-gothic-new-core-500-normal.woff2",
      "zen-kaku-gothic-new-core-700-normal.woff2",
    ])

    const shipporiDir = path.join(publicDir, "fonts", result.fontsVersion, "shippori-mincho")
    const shipporiWoff2Files = await readdir(shipporiDir)
    expect(shipporiWoff2Files).toEqual(["shippori-mincho-core-800-normal.woff2"])
    expect(shipporiWoff2Files).not.toContain("shippori-mincho-latin-800-normal.woff2")

    const shipporiWoff2Bytes = await readFile(path.join(shipporiDir, "shippori-mincho-core-800-normal.woff2"))
    expect(shipporiWoff2Bytes.byteLength).toBeLessThan(15 * 1024)

    // Verify every static character used by .hanko and .pad-key-glyph is in both unicode-range AND the actual WOFF2 cmap.
    const shipporiRanges = shipporiBlocks.flatMap(block => {
      const rangeMatch = block.match(/unicode-range\s*:\s*([^;]+);/i)
      return rangeMatch?.[1] ? parseUnicodeRange(rangeMatch[1]) : []
    })
    const shipporiCmap = await getWoff2CmapCodePoints(shipporiWoff2Bytes, SHIPPORI_MINCHO_ALLOWED_CHARS)
    const requiredShipporiChars = [
      ..."よくできた完正",
      ...numberPadKeysKanji.map(k => k.char),
      ...numberPadKeysArabic.map(k => k.char),
    ]
    for (const ch of requiredShipporiChars) {
      const cp = ch.codePointAt(0)!
      expect(unicodeRangesMatchCodePoint(shipporiRanges, cp)).toBe(true)
      expect(shipporiCmap.has(cp)).toBe(true)
    }

    // Verify 100% unicode-range coverage and actual WOFF2 cmap coverage for scanned core characters
    // (including both src/locales/ja.json and src/locales/reader/ja.json)
    // in BOTH Klee One (400, 600) and Zen Kaku Gothic New (400, 500, 700) inside the core stylesheet.
    const jaLocaleRaw = await readFile(path.join(process.cwd(), "src", "locales", "ja.json"), "utf8")
    const jaLocaleChars = extractCjkCharsFromText(jaLocaleRaw, false).join("")
    const readerJaLocaleRaw = await readFile(path.join(process.cwd(), "src", "locales", "reader", "ja.json"), "utf8")
    const readerJaLocaleChars = extractCjkCharsFromText(readerJaLocaleRaw, false).join("")
    const allCoreAllowedChars = await collectCoreCjkAllowedChars(process.cwd())
    const baseKanaCodePoints = codePointsFromChars(buildBaseKanaAndPunctuationChars())
    const requiredCoreChars = new Set([
      ...baseKanaCodePoints,
      ...codePointsFromChars(jaLocaleChars),
      ...codePointsFromChars(readerJaLocaleChars),
      ...codePointsFromChars(allCoreAllowedChars),
    ])
    const scannedCoreChars = new Set(Array.from(requiredCoreChars).filter(cp => !baseKanaCodePoints.has(cp)))

    for (const { slug, family, weights } of [
      { slug: "klee-one", family: "Klee One", weights: [400, 600] },
      { slug: "zen-kaku-gothic-new", family: "Zen Kaku Gothic New", weights: [400, 500, 700] },
    ]) {
      for (const weight of weights) {
        const familyWeightBlocks = coreBlocks.filter(
          block =>
            new RegExp(`font-family:\\s*['"]?${family}['"]?`, "i").test(block) &&
            new RegExp(`font-weight:\\s*${weight}\\b`).test(block),
        )
        expect(familyWeightBlocks).toHaveLength(1)
        const ranges = familyWeightBlocks.flatMap(block => {
          const rangeMatch = block.match(/unicode-range\s*:\s*([^;]+);/i)
          return rangeMatch?.[1] ? parseUnicodeRange(rangeMatch[1]) : []
        })
        for (const cp of requiredCoreChars) {
          expect(unicodeRangesMatchCodePoint(ranges, cp)).toBe(true)
        }

        const coreWoff2Path = path.join(publicDir, "fonts", result.fontsVersion, slug, `${slug}-core-${weight}-normal.woff2`)
        const coreWoff2Bytes = await readFile(coreWoff2Path)
        const coreCmap = await getWoff2CmapCodePoints(coreWoff2Bytes, allCoreAllowedChars)
        for (const cp of scannedCoreChars) {
          expect(coreCmap.has(cp)).toBe(true)
        }

        // Extended blocks for this family/weight must NOT overlap any core allowed code point.
        const extFamilyWeightBlocks = extendedBlocks.filter(
          block =>
            new RegExp(`font-family:\\s*['"]?${family}['"]?`, "i").test(block) &&
            new RegExp(`font-weight:\\s*${weight}\\b`).test(block),
        )
        const extRanges = extFamilyWeightBlocks.flatMap(block => {
          const rangeMatch = block.match(/unicode-range\s*:\s*([^;]+);/i)
          return rangeMatch?.[1] ? parseUnicodeRange(rangeMatch[1]) : []
        })
        for (const cp of requiredCoreChars) {
          expect(unicodeRangesMatchCodePoint(extRanges, cp)).toBe(false)
        }
      }
    }

    // Core stylesheet must be <= 12 KB gzip and extended stylesheet within budget.
    const coreGzipBytes = gzipSync(Buffer.from(coreCssText, "utf8")).byteLength
    const extendedGzipBytes = gzipSync(Buffer.from(extendedCssText, "utf8")).byteLength
    const extendedGzip9Bytes = gzipSync(Buffer.from(extendedCssText, "utf8"), { level: 9 }).byteLength
    expect(coreGzipBytes).toBeLessThanOrEqual(MAX_BOOTSTRAP_CJK_CORE_CSS_GZIP_BYTES)
    expect(extendedGzipBytes).toBeLessThanOrEqual(MAX_BOOTSTRAP_CJK_EXTENDED_CSS_GZIP_BYTES)
    expect(extendedGzip9Bytes).toBeLessThanOrEqual(50 * 1024)

    // Extended stylesheet must interleave weights within each (family, slice) so identical unicode-range rules are adjacent.
    const parseRuleMeta = (block: string) => ({
      family: block.match(/font-family:\s*['"]?([^'";]+)['"]?;/)?.[1] ?? "",
      weight: Number(block.match(/font-weight:\s*(\d+)\b/)?.[1] ?? 0),
      unicodeRange: block.match(/unicode-range:\s*([^;]+);/i)?.[1]?.trim() ?? "",
    })
    const kleeExtended = extendedBlocks.map(parseRuleMeta).filter(r => r.family === "Klee One")
    const zenExtended = extendedBlocks.map(parseRuleMeta).filter(r => r.family === "Zen Kaku Gothic New")
    expect(kleeExtended).toHaveLength(242)
    expect(zenExtended).toHaveLength(0)
    expect(extendedBlocks.map(parseRuleMeta).every(r => r.family === "Klee One")).toBe(true)
    for (let i = 0; i < kleeExtended.length; i += 2) {
      expect(kleeExtended[i]?.weight).toBe(400)
      expect(kleeExtended[i + 1]?.weight).toBe(600)
      expect(kleeExtended[i]?.unicodeRange).toBe(kleeExtended[i + 1]?.unicodeRange)
    }

    const generatedModule = await readFile(metadataPath, "utf8")
    expect(generatedModule).toContain(`NOTEBOOK_CJK_FONTS_VERSION = "${result.fontsVersion}"`)
    expect(generatedModule).toContain(`NOTEBOOK_CJK_CORE_FONTS_HREF = "${result.coreCssHref}"`)
    expect(generatedModule).toContain(`NOTEBOOK_CJK_EXTENDED_FONTS_HREF = "${result.extendedCssHref}"`)
  }, 20_000)

  it("changes fontsVersion when the Shippori Mincho character allowlist changes", () => {
    const basePackages = CJK_FONT_SPECS.map(spec => ({ spec, version: "5.3.1" }))
    const modifiedPackages = CJK_FONT_SPECS.map(spec => ({
      spec: spec.slug === "shippori-mincho" ? { ...spec, allowedChars: `${spec.allowedChars}花` } : spec,
      version: "5.3.1",
    }))

    expect(computeCjkFontsVersion(basePackages)).not.toBe(computeCjkFontsVersion(modifiedPackages))
  })

  it("changes fontsVersion when core CSS, extended CSS, or subsetted WOFF2 bytes change", () => {
    const packages = CJK_FONT_SPECS.map(spec => ({ spec, version: "5.3.1" }))
    const coreCss = "@font-face { font-display: swap; }\n"
    const extendedCss = "@font-face { font-weight: 400; }\n"
    const assetA = [{ fileName: "shippori-mincho-core-800-normal.woff2", content: Buffer.from("woff2-a") }]
    const assetB = [{ fileName: "shippori-mincho-core-800-normal.woff2", content: Buffer.from("woff2-b") }]

    const base = computeCjkFontsVersion(packages, coreCss, extendedCss, assetA)
    expect(base).toBe(computeCjkFontsVersion(packages, coreCss, extendedCss, assetA))
    expect(base).not.toBe(computeCjkFontsVersion(packages, coreCss.replace("swap", "optional"), extendedCss, assetA))
    expect(base).not.toBe(computeCjkFontsVersion(packages, coreCss, extendedCss.replace("400", "600"), assetA))
    expect(base).not.toBe(computeCjkFontsVersion(packages, coreCss, extendedCss, assetB))
  })

  it("keeps fontsVersion deterministic for identical core characters and updates it when a new kanji enters the core subset", async () => {
    const jaLocale = await readFile(path.join(process.cwd(), "src", "locales", "ja.json"), "utf8")
    const rootA = await createTempDir("cjk-fonts-root-a-")
    await mkdir(path.join(rootA, "src", "locales"), { recursive: true })
    await writeFile(path.join(rootA, "src", "locales", "ja.json"), jaLocale)
    const first = await publishCjkFonts(path.join(rootA, "public"), undefined, rootA)

    // Re-running with the same characters produces the exact same version hash.
    const repeat = await publishCjkFonts(path.join(rootA, "public"), undefined, rootA)
    expect(repeat.fontsVersion).toBe(first.fontsVersion)

    // Adding a brand-new kanji not in the core subset changes the subsetted WOFF2 and version hash.
    const allowed = codePointsFromChars(await collectCoreCjkAllowedChars(rootA))
    let extra: string | undefined
    for (let cp = 0x4e00; cp <= 0x9fff && !extra; cp++) {
      if (!allowed.has(cp)) extra = String.fromCodePoint(cp)
    }
    expect(extra).toBeDefined()

    const rootB = await createTempDir("cjk-fonts-root-b-")
    await mkdir(path.join(rootB, "src", "locales"), { recursive: true })
    await writeFile(path.join(rootB, "src", "locales", "ja.json"), `${jaLocale}\n${extra}`)
    const second = await publishCjkFonts(path.join(rootB, "public"), undefined, rootB)

    expect(second.fontsVersion).not.toBe(first.fontsVersion)
  }, 20_000)

  it("interleaves @font-face blocks across weights by matching unicode-range", () => {
    const w400 = [
      "@font-face { font-weight: 400; unicode-range: U+4E00-4E10; }",
      "@font-face { font-weight: 400; unicode-range: U+4E11-4E20; }",
    ] as const
    const w600 = [
      "@font-face { font-weight: 600; unicode-range: U+4E00-4E10; }",
      "@font-face { font-weight: 600; unicode-range: U+4E11-4E20; }",
    ] as const

    expect(interleaveFontFaceBlocks([w400, w600])).toEqual([
      w400[0],
      w600[0],
      w400[1],
      w600[1],
    ])
  })
})

describe("next.config.mjs CJK font CSS cache headers", () => {
  it("serves both versioned core and extended CJK CSS as immutable and removes unhashed rules", async () => {
    const rules = await nextConfig.headers!()

    expect(rules).toContainEqual({
      source: "/fonts/:version/notebook-cjk-core.css",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    })
    expect(rules).toContainEqual({
      source: "/fonts/:version/notebook-cjk-extended.css",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    })
    expect(rules.some(rule => rule.source === "/fonts/notebook-cjk.css")).toBe(false)
    expect(rules.some(rule => rule.source === "/fonts/:version/notebook-cjk.css")).toBe(false)
  })
})

describe("check-head-css bootstrap CJK stylesheet audit", () => {
  it("only audits the expected HTML document and keeps the deliberate 404", async () => {
    const html = "<html><head></head><body>test</body></html>"
    const page = (status: number) => new Response(html, {
      status,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    })
    expect(await readAuditHtml("/", page(200))).toBe(html)
    expect(await readAuditHtml("/_not-found", page(404))).toBe(html)
    await expect(readAuditHtml("/", page(404))).rejects.toThrow("Unexpected audit response")
    await expect(readAuditHtml("/", page(500))).rejects.toThrow("Unexpected audit response")
    await expect(readAuditHtml("/", Response.json({}))).rejects.toThrow("Unexpected audit response")
  })

  async function writeFixtureSite(
    rootDir: string,
    hrefs: string[],
    payloads: Record<string, Buffer> = {},
  ) {
    const appDir = path.join(rootDir, ".next", "server", "app")
    await mkdir(appDir, { recursive: true })
    const scriptRefs = hrefs.map(href => `add(${JSON.stringify(href)});`).join("")
    const html = `<!doctype html><html><head><script>(function(){${scriptRefs}})()</script></head><body></body></html>`
    for (const { htmlFile } of PRERENDERED_ROUTES) {
      await writeFile(path.join(appDir, htmlFile), html, "utf8")
    }
    for (const [href, payload] of Object.entries(payloads)) {
      const targetPath = path.join(rootDir, "public", href.slice(1))
      await mkdir(path.dirname(targetPath), { recursive: true })
      await writeFile(targetPath, payload)
    }
  }

  it("extracts both core and extended bootstrap CJK stylesheet hrefs from head scripts", () => {
    const html = `<html><head><script>a("${NOTEBOOK_CJK_CORE_FONTS_HREF}");a("${NOTEBOOK_CJK_EXTENDED_FONTS_HREF}")</script></head></html>`
    expect(extractBootstrapCjkStylesheetHrefs(html)).toEqual([
      NOTEBOOK_CJK_CORE_FONTS_HREF,
      NOTEBOOK_CJK_EXTENDED_FONTS_HREF,
    ])
  })

  it("passes when both core and extended stylesheets are versioned, exist, and are within budget", async () => {
    const rootDir = await createTempDir("head-css-pass-")
    await writeFixtureSite(
      rootDir,
      [NOTEBOOK_CJK_CORE_FONTS_HREF, NOTEBOOK_CJK_EXTENDED_FONTS_HREF],
      {
        [NOTEBOOK_CJK_CORE_FONTS_HREF]: Buffer.from("@font-face { font-family: 'Klee One'; }\n"),
        [NOTEBOOK_CJK_EXTENDED_FONTS_HREF]: Buffer.from("@font-face { font-family: 'Zen Kaku Gothic New'; }\n"),
      },
    )

    const audits = await auditPrerenderedHeadCss(rootDir)
    expect(audits).toHaveLength(PRERENDERED_ROUTES.length)
    for (const audit of audits) {
      expect(audit.violations).toEqual([])
      expect(audit.bootstrapCjkHrefs).toEqual([
        NOTEBOOK_CJK_CORE_FONTS_HREF,
        NOTEBOOK_CJK_EXTENDED_FONTS_HREF,
      ])
    }
  })

  it("fails if an unhashed /fonts/notebook-cjk.css URL is reintroduced", async () => {
    const rootDir = await createTempDir("head-css-unhashed-")
    await writeFixtureSite(rootDir, ["/fonts/notebook-cjk.css"], {
      "/fonts/notebook-cjk.css": Buffer.from("/* css */"),
    })

    const audits = await auditPrerenderedHeadCss(rootDir)
    for (const audit of audits) {
      expect(audit.violations.some(v => v.includes("must be versioned"))).toBe(true)
    }
  })

  it("fails if either versioned CJK stylesheet file is missing under public/fonts/", async () => {
    const rootDir = await createTempDir("head-css-missing-")
    await writeFixtureSite(
      rootDir,
      [NOTEBOOK_CJK_CORE_FONTS_HREF, NOTEBOOK_CJK_EXTENDED_FONTS_HREF],
      {
        [NOTEBOOK_CJK_CORE_FONTS_HREF]: Buffer.from("/* core */"),
      },
    )

    const audits = await auditPrerenderedHeadCss(rootDir)
    for (const audit of audits) {
      expect(audit.violations.some(v => v.includes("file not found"))).toBe(true)
    }
  })

  it("fails if the core CJK stylesheet exceeds the 12 KB gzip budget", async () => {
    const rootDir = await createTempDir("head-css-core-oversized-")
    await writeFixtureSite(
      rootDir,
      [NOTEBOOK_CJK_CORE_FONTS_HREF, NOTEBOOK_CJK_EXTENDED_FONTS_HREF],
      {
        [NOTEBOOK_CJK_CORE_FONTS_HREF]: makeHighEntropyBuffer(MAX_BOOTSTRAP_CJK_CORE_CSS_GZIP_BYTES + 4 * 1024),
        [NOTEBOOK_CJK_EXTENDED_FONTS_HREF]: Buffer.from("/* extended */"),
      },
    )

    const audits = await auditPrerenderedHeadCss(rootDir)
    for (const audit of audits) {
      expect(audit.violations.some(v => v.includes("core CJK CSS") && v.includes("exceeds"))).toBe(true)
    }
  })

  it("fails if the extended CJK stylesheet exceeds its gzip budget", async () => {
    const rootDir = await createTempDir("head-css-extended-oversized-")
    await writeFixtureSite(
      rootDir,
      [NOTEBOOK_CJK_CORE_FONTS_HREF, NOTEBOOK_CJK_EXTENDED_FONTS_HREF],
      {
        [NOTEBOOK_CJK_CORE_FONTS_HREF]: Buffer.from("/* core */"),
        [NOTEBOOK_CJK_EXTENDED_FONTS_HREF]: makeHighEntropyBuffer(MAX_BOOTSTRAP_CJK_EXTENDED_CSS_GZIP_BYTES + 16 * 1024),
      },
    )

    const audits = await auditPrerenderedHeadCss(rootDir)
    for (const audit of audits) {
      expect(audit.violations.some(v => v.includes("extended CJK CSS") && v.includes("exceeds"))).toBe(true)
    }
  })
})
