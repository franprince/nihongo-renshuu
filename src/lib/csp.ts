export const CSP_HASH_MANIFEST_FILENAME = "csp-hashes.json"

export interface CspHashManifest {
  generatedAt: string
  routes: Record<string, string[]>
}

export interface RouteCspLookup {
  routes: Map<string, string>
  fallback: string
}

/**
 * Normalizes a request pathname so it matches keys in the build-time CSP manifest.
 */
export function normalizeRoutePathname(pathname: string): string {
  if (!pathname || pathname === "/") return "/"
  const trimmed = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
  return trimmed || "/"
}

/**
 * Builds a Content-Security-Policy header value using build-time SHA-256 hashes
 * for inline scripts and `'self'` for same-origin external script chunks.
 */
export function buildContentSecurityPolicy(
  scriptHashes: readonly string[] = [],
  isDev = process.env.NODE_ENV === "development",
): string {
  const formattedHashes = scriptHashes.map(hash =>
    hash.startsWith("'") && hash.endsWith("'") ? hash : `'${hash}'`,
  )

  const scriptSrc = [
    "'self'",
    ...formattedHashes,
    ...(isDev ? ["'unsafe-eval'"] : []),
    "https://va.vercel-scripts.com",
  ].join(" ")

  return [
    "default-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "worker-src 'self' blob:",
    "img-src 'self' data: blob: https://i.scdn.co https://*.scdn.co https://*.spotifycdn.com",
    "connect-src 'self' https://open.spotify.com https://va.vercel-scripts.com",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
  ].join("; ")
}

/**
 * Precomputes per-route Content-Security-Policy headers from a build-time hash manifest.
 */
export function buildRouteCspLookup(
  manifest: CspHashManifest | null,
  isDev = process.env.NODE_ENV === "development",
): RouteCspLookup {
  const routes = new Map<string, string>()

  if (manifest?.routes) {
    for (const [route, hashes] of Object.entries(manifest.routes)) {
      const normalized = normalizeRoutePathname(route)
      routes.set(normalized, buildContentSecurityPolicy(hashes, isDev))
    }
  }

  const fallback =
    routes.get("/_not-found") ?? buildContentSecurityPolicy([], isDev)

  return { routes, fallback }
}
