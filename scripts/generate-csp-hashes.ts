import { createHash } from "node:crypto"
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  CSP_HASH_MANIFEST_FILENAME,
  type CspHashManifest,
} from "../src/lib/csp"

const REQUIRED_ROUTES = [
  "/",
  "/words",
  "/kanji",
  "/numbers",
  "/dates",
  "/analyzer",
  "/_not-found",
] as const

const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
const ATTR_RE = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

const EXECUTABLE_SCRIPT_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
  "text/jscript",
  "text/livescript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/x-ecmascript",
  "text/x-javascript",
  "application/x-ecmascript",
  "application/x-javascript",
])

function parseAttributes(rawAttrs: string): Map<string, string> {
  const attrs = new Map<string, string>()
  for (const match of rawAttrs.matchAll(ATTR_RE)) {
    const name = match[1]?.toLowerCase()
    if (!name) continue
    const value = match[2] ?? match[3] ?? match[4] ?? ""
    attrs.set(name, value)
  }
  return attrs
}

/**
 * Extracts SHA-256 CSP hashes (`sha256-...`) for every executable inline
 * `<script>` element in an HTML document, excluding external `src` scripts and
 * non-executable data blocks such as `application/ld+json`.
 */
export function extractInlineScriptHashes(html: string): string[] {
  const hashes = new Set<string>()

  for (const match of html.matchAll(SCRIPT_TAG_RE)) {
    const rawAttrs = match[1] ?? ""
    const body = match[2] ?? ""
    if (body.length === 0) continue

    const attrs = parseAttributes(rawAttrs)
    if (attrs.has("src")) continue

    const rawType = (attrs.get("type") ?? "").split(";")[0]?.trim().toLowerCase() ?? ""
    if (!EXECUTABLE_SCRIPT_TYPES.has(rawType)) continue

    const digest = createHash("sha256").update(body, "utf8").digest("base64")
    hashes.add(`sha256-${digest}`)
  }

  return Array.from(hashes)
}

/**
 * Maps a relative HTML path under `.next/server/app/` to its application route.
 */
export function htmlFileToRoute(relativeHtmlPath: string): string {
  const normalized = relativeHtmlPath.replace(/\\/g, "/")
  const withoutExt = normalized.replace(/\.html$/i, "")
  if (withoutExt === "index") return "/"
  if (withoutExt.endsWith("/index")) {
    return `/${withoutExt.slice(0, -"/index".length)}`
  }
  return `/${withoutExt}`
}

async function collectHtmlFiles(dir: string, baseDir = dir): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collectHtmlFiles(fullPath, baseDir)))
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      files.push(path.relative(baseDir, fullPath))
    }
  }

  return files.sort()
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export async function generateCspHashManifest(
  rootDir = process.cwd(),
): Promise<CspHashManifest> {
  const appServerDir = path.join(rootDir, ".next", "server", "app")
  const htmlFiles = await collectHtmlFiles(appServerDir)
  const routes: Record<string, string[]> = {}

  for (const relativeHtmlPath of htmlFiles) {
    const htmlPath = path.join(appServerDir, relativeHtmlPath)
    const html = await readFile(htmlPath, "utf8")
    const route = htmlFileToRoute(relativeHtmlPath)
    routes[route] = extractInlineScriptHashes(html)
  }

  for (const requiredRoute of REQUIRED_ROUTES) {
    const hashes = routes[requiredRoute]
    if (!hashes) {
      throw new Error(
        `Missing prerendered HTML for required route "${requiredRoute}" under ${appServerDir}`,
      )
    }
    if (hashes.length === 0) {
      throw new Error(
        `Expected at least one executable inline script hash for route "${requiredRoute}"`,
      )
    }
  }

  const manifest: CspHashManifest = {
    generatedAt: new Date().toISOString(),
    routes,
  }

  const serialized = `${JSON.stringify(manifest, null, 2)}\n`
  const primaryManifestPath = path.join(rootDir, ".next", CSP_HASH_MANIFEST_FILENAME)
  await writeFile(primaryManifestPath, serialized, "utf8")

  const standaloneNextDir = path.join(rootDir, ".next", "standalone", ".next")
  if (await pathExists(standaloneNextDir)) {
    await mkdir(standaloneNextDir, { recursive: true })
    await writeFile(
      path.join(standaloneNextDir, CSP_HASH_MANIFEST_FILENAME),
      serialized,
      "utf8",
    )
  }

  return manifest
}

if (import.meta.main) {
  const manifest = await generateCspHashManifest()
  const routeCount = Object.keys(manifest.routes).length
  const totalHashes = Object.values(manifest.routes).reduce(
    (sum, hashes) => sum + hashes.length,
    0,
  )
  console.log(
    `Generated CSP hash manifest for ${routeCount} prerendered route(s) (${totalHashes} inline script hash entries).`,
  )
}
