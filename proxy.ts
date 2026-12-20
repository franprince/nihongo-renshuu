import { readFileSync } from "node:fs"
import path from "node:path"
import { NextResponse, type NextRequest } from "next/server"
import {
  buildRouteCspLookup,
  CSP_HASH_MANIFEST_FILENAME,
  normalizeRoutePathname,
  type CspHashManifest,
  type RouteCspLookup,
} from "@/lib/csp"

let cachedLookup: { isDev: boolean; lookup: RouteCspLookup } | null = null
let testManifestOverride: CspHashManifest | null | undefined

function readManifestFromDisk(): CspHashManifest | null {
  const manifestPath = path.join(process.cwd(), ".next", CSP_HASH_MANIFEST_FILENAME)
  try {
    const raw = readFileSync(manifestPath, "utf8")
    return JSON.parse(raw) as CspHashManifest
  } catch {
    return null
  }
}

function getRouteCspLookup(): RouteCspLookup {
  const isDev = process.env.NODE_ENV === "development"
  if (cachedLookup && cachedLookup.isDev === isDev) {
    return cachedLookup.lookup
  }

  const manifest =
    testManifestOverride !== undefined
      ? testManifestOverride
      : readManifestFromDisk()
  const lookup = buildRouteCspLookup(manifest, isDev)
  cachedLookup = { isDev, lookup }
  return lookup
}

/**
 * Overrides the loaded CSP hash manifest for unit tests and resets the startup cache.
 */
export function setCspManifestForTests(manifest?: CspHashManifest | null): void {
  testManifestOverride = manifest
  cachedLookup = null
}

export function proxy(request: NextRequest) {
  const lookup = getRouteCspLookup()
  const pathname = normalizeRoutePathname(request.nextUrl.pathname)
  const csp = lookup.routes.get(pathname) ?? lookup.fallback

  const response = NextResponse.next()
  response.headers.set("Content-Security-Policy", csp)

  return response
}

export const config = {
  matcher: [
    {
      source:
        "/((?!api(?:/|$)|_next/static/|_next/image(?:/|$)|favicon\\.ico$|robots\\.txt$|sitemap\\.xml$|manifest\\.webmanifest$|icon\\.svg$|opengraph-image(?:/|$)|wordsets/|fonts/|reader/|kanji-n[1-5]\\.json$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
}
