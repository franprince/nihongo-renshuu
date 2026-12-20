import { spawn, type ChildProcess } from "node:child_process"
import { access, readFile } from "node:fs/promises"
import { createServer } from "node:net"
import path from "node:path"
import { gzipSync } from "node:zlib"

export const PRERENDERED_ROUTES = [
  { route: "/", htmlFile: "index.html" },
  { route: "/kanji", htmlFile: "kanji.html" },
  { route: "/words", htmlFile: "words.html" },
  { route: "/numbers", htmlFile: "numbers.html" },
  { route: "/dates", htmlFile: "dates.html" },
  { route: "/analyzer", htmlFile: "analyzer.html" },
  { route: "/_not-found", htmlFile: "_not-found.html" },
] as const

const FORBIDDEN_CJK_FAMILIES = [
  "Klee One",
  "Zen Kaku Gothic New",
  "Shippori Mincho",
] as const

// Guard against regressions returning large CJK font stylesheets to <head>.
export const MAX_HEAD_CSS_GZIP_BYTES = 25 * 1024

// Guard against unhashed or oversized bootstrap-injected CJK font stylesheets.
export const VERSIONED_CJK_CORE_CSS_HREF_RE = /^\/fonts\/[a-f0-9]{12}\/notebook-cjk-core\.css$/
export const VERSIONED_CJK_EXTENDED_CSS_HREF_RE = /^\/fonts\/[a-f0-9]{12}\/notebook-cjk-extended\.css$/
export const MAX_BOOTSTRAP_CJK_CORE_CSS_GZIP_BYTES = 12 * 1024
export const MAX_BOOTSTRAP_CJK_EXTENDED_CSS_GZIP_BYTES = 55 * 1024

const HEAD_RE = /<head\b[^>]*>([\s\S]*?)<\/head>/i
const LINK_TAG_RE = /<link\b[^>]*>/gi
const SCRIPT_TAG_RE = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
const BOOTSTRAP_CJK_HREF_RE = /["'](\/fonts\/[^"']*notebook-cjk[^"']*\.css)["']/g
const ATTR_RE = /([a-zA-Z0-9_-]+)="([^"]*)"/g

export function extractHeadStylesheetHrefs(html: string): string[] {
  const headMatch = html.match(HEAD_RE)
  const head = headMatch?.[1]
  if (!head) return []
  const hrefs: string[] = []

  for (const tag of head.match(LINK_TAG_RE) ?? []) {
    const attrs: Record<string, string> = {}
    for (const match of tag.matchAll(ATTR_RE)) {
      const key = match[1]
      const value = match[2]
      if (key !== undefined && value !== undefined) {
        attrs[key.toLowerCase()] = value
      }
    }
    if (attrs.rel?.split(/\s+/).includes("stylesheet") && attrs.href) {
      hrefs.push(attrs.href)
    }
  }
  return hrefs
}

export function extractBootstrapCjkStylesheetHrefs(html: string): string[] {
  const headMatch = html.match(HEAD_RE)
  const head = headMatch?.[1]
  if (!head) return []
  const hrefs = new Set<string>()

  for (const scriptMatch of head.matchAll(SCRIPT_TAG_RE)) {
    const scriptBody = scriptMatch[1]
    if (!scriptBody) continue
    for (const hrefMatch of scriptBody.matchAll(BOOTSTRAP_CJK_HREF_RE)) {
      if (hrefMatch[1]) hrefs.add(hrefMatch[1])
    }
  }
  return Array.from(hrefs)
}

export interface RouteCssAudit {
  route: string
  stylesheets: string[]
  rawBytes: number
  gzipBytes: number
  bootstrapCjkHrefs: string[]
  bootstrapCjkCoreRawBytes: number
  bootstrapCjkCoreGzipBytes: number
  bootstrapCjkExtendedRawBytes: number
  bootstrapCjkExtendedGzipBytes: number
  violations: string[]
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      server.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

async function startTempServer(rootDir: string): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  const port = await getFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const standaloneServer = path.join(rootDir, ".next", "standalone", "server.js")
  const child: ChildProcess = spawn("node", [standaloneServer], {
    cwd: rootDir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
    },
    stdio: "ignore",
  })

  const stop = async () => {
    if (child.exitCode === null && !child.killed) {
      child.kill("SIGTERM")
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL")
          resolve()
        }, 5000)
        child.once("exit", () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }

  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Temporary Next.js server exited early with code ${child.exitCode}`)
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(Math.max(1, Math.min(2000, deadline - Date.now()))),
        redirect: "error",
      })
      await res.body?.cancel()
      if (res.ok) return { baseUrl, stop }
    } catch {
      // server still starting
    }
    await new Promise(resolve => setTimeout(resolve, 150))
  }

  await stop()
  throw new Error("Timed out waiting for temporary Next.js server to start")
}

export async function readAuditHtml(route: string, response: Response): Promise<string> {
  const expected = route === "/_not-found" ? 404 : 200
  const contentType = response.headers.get("content-type") ?? ""
  if (response.status !== expected || !/^text\/html(?:;|$)/i.test(contentType)) {
    await response.body?.cancel()
    throw new Error(`Unexpected audit response for ${route}: ${response.status} ${contentType}`)
  }
  const html = await response.text()
  if (!HEAD_RE.test(html)) throw new Error(`Missing <head> for ${route}`)
  return html
}

export async function auditPrerenderedHeadCss(rootDir = process.cwd()): Promise<RouteCssAudit[]> {
  const appServerDir = path.join(rootDir, ".next", "server", "app")
  const publicFontsDir = path.resolve(rootDir, "public", "fonts")
  const results: RouteCssAudit[] = []
  let tempServer: { baseUrl: string; stop: () => Promise<void> } | null = null

  try {
    for (const { route, htmlFile } of PRERENDERED_ROUTES) {
      const htmlPath = path.join(appServerDir, htmlFile)
      let html: string
      if (await fileExists(htmlPath)) {
        html = await readFile(htmlPath, "utf8")
      } else {
        if (!tempServer) {
          tempServer = await startTempServer(rootDir)
        }
        const requestPath = route === "/_not-found" ? "/__head_css_audit_not_found__" : route
        const response = await fetch(`${tempServer.baseUrl}${requestPath}`, {
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        })
        html = await readAuditHtml(route, response)
      }
      const hrefs = extractHeadStylesheetHrefs(html)
      const bootstrapCjkHrefs = extractBootstrapCjkStylesheetHrefs(html)
      const violations: string[] = []
      let rawBytes = 0
      let gzipBytes = 0
      let bootstrapCjkCoreRawBytes = 0
      let bootstrapCjkCoreGzipBytes = 0
      let bootstrapCjkExtendedRawBytes = 0
      let bootstrapCjkExtendedGzipBytes = 0

      for (const href of hrefs) {
        if (href.includes("/fonts/") || href.includes("notebook-cjk")) {
          violations.push(`Render-blocking CJK font stylesheet link found in <head>: ${href}`)
          continue
        }
        const cleanHref = href.split("?")[0]
        if (!cleanHref || !cleanHref.startsWith("/_next/")) continue
        const assetPath = path.join(rootDir, ".next", cleanHref.slice("/_next/".length))
        const css = await readFile(assetPath)
        rawBytes += css.byteLength
        gzipBytes += gzipSync(css).byteLength

        const cssText = css.toString("utf8")
        for (const family of FORBIDDEN_CJK_FAMILIES) {
          const fontFacePattern = new RegExp(`@font-face\\s*\\{[^}]*font-family\\s*:\\s*['"]?${family}`, "i")
          if (fontFacePattern.test(cssText)) {
            violations.push(`Render-blocking <head> stylesheet ${cleanHref} contains @font-face for "${family}"`)
          }
        }
      }

      if (gzipBytes > MAX_HEAD_CSS_GZIP_BYTES) {
        violations.push(
          `Render-blocking <head> CSS gzipped size ${(gzipBytes / 1024).toFixed(1)} KB exceeds ${(MAX_HEAD_CSS_GZIP_BYTES / 1024).toFixed(1)} KB budget`,
        )
      }

      let foundCore = false
      let foundExtended = false

      if (bootstrapCjkHrefs.length === 0) {
        violations.push("Missing bootstrap-injected CJK font stylesheet references in <head> script")
      } else {
        for (const href of bootstrapCjkHrefs) {
          const isCore = VERSIONED_CJK_CORE_CSS_HREF_RE.test(href)
          const isExtended = VERSIONED_CJK_EXTENDED_CSS_HREF_RE.test(href)
          if (!isCore && !isExtended) {
            violations.push(
              `Bootstrap-injected CJK font stylesheet URL must be versioned (/fonts/<12-hex>/notebook-cjk-{core,extended}.css), found: ${href}`,
            )
            continue
          }
          if (isCore) foundCore = true
          if (isExtended) foundExtended = true

          const resolvedCssPath = path.resolve(rootDir, "public", href.slice(1))
          const relToFonts = path.relative(publicFontsDir, resolvedCssPath)
          if (relToFonts.startsWith("..") || path.isAbsolute(relToFonts)) {
            violations.push(`Bootstrap-injected CJK font stylesheet escapes public/fonts/: ${href}`)
            continue
          }
          try {
            const css = await readFile(resolvedCssPath)
            const raw = css.byteLength
            const gzip = gzipSync(css).byteLength
            if (isCore) {
              bootstrapCjkCoreRawBytes += raw
              bootstrapCjkCoreGzipBytes += gzip
              if (gzip > MAX_BOOTSTRAP_CJK_CORE_CSS_GZIP_BYTES) {
                violations.push(
                  `Bootstrap-injected core CJK CSS ${href} gzipped size ${(gzip / 1024).toFixed(1)} KB exceeds ${(MAX_BOOTSTRAP_CJK_CORE_CSS_GZIP_BYTES / 1024).toFixed(1)} KB budget`,
                )
              }
            } else {
              bootstrapCjkExtendedRawBytes += raw
              bootstrapCjkExtendedGzipBytes += gzip
              if (gzip > MAX_BOOTSTRAP_CJK_EXTENDED_CSS_GZIP_BYTES) {
                violations.push(
                  `Bootstrap-injected extended CJK CSS ${href} gzipped size ${(gzip / 1024).toFixed(1)} KB exceeds ${(MAX_BOOTSTRAP_CJK_EXTENDED_CSS_GZIP_BYTES / 1024).toFixed(1)} KB budget`,
                )
              }
            }
          } catch {
            violations.push(`Bootstrap-injected CJK font stylesheet file not found at public${href}`)
          }
        }

        if (!foundCore) {
          violations.push("Missing versioned core CJK font stylesheet reference in <head> script")
        }
        if (!foundExtended) {
          violations.push("Missing versioned extended CJK font stylesheet reference in <head> script")
        }
      }

      results.push({
        route,
        stylesheets: hrefs,
        rawBytes,
        gzipBytes,
        bootstrapCjkHrefs,
        bootstrapCjkCoreRawBytes,
        bootstrapCjkCoreGzipBytes,
        bootstrapCjkExtendedRawBytes,
        bootstrapCjkExtendedGzipBytes,
        violations,
      })
    }
  } finally {
    if (tempServer) {
      await tempServer.stop()
    }
  }

  return results
}

if (import.meta.main) {
  const audits = await auditPrerenderedHeadCss()
  let hasViolations = false

  for (const audit of audits) {
    const rawKb = (audit.rawBytes / 1024).toFixed(1)
    const gzipKb = (audit.gzipBytes / 1024).toFixed(1)
    const coreGzipKb = (audit.bootstrapCjkCoreGzipBytes / 1024).toFixed(1)
    const extendedGzipKb = (audit.bootstrapCjkExtendedGzipBytes / 1024).toFixed(1)
    console.log(
      `${audit.route.padEnd(12)} ${audit.stylesheets.length} stylesheet(s)  ${rawKb} KB raw / ${gzipKb} KB gzip  (CJK core: ${coreGzipKb} KB, extended: ${extendedGzipKb} KB gzip)`,
    )
    for (const violation of audit.violations) {
      hasViolations = true
      console.error(`  FAIL: ${violation}`)
    }
  }

  if (hasViolations) {
    process.exitCode = 1
  } else {
    console.log(
      "Head CSS audit passed: zero CJK @font-face stylesheets in render-blocking <head>, and versioned core & extended CJK CSS are within budget.",
    )
  }
}
