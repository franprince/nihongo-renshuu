export const NONCE_HEADER = "x-nonce"
export const CSP_HEADER = "content-security-policy"

const CSP_NONCE_PATTERN = /^[A-Za-z0-9+/]{22}==$/

/**
 * Generates a cryptographically random 128-bit base64 nonce for CSP.
 */
export function generateCspNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let binary = ""
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

/**
 * Extracts and validates the per-request CSP nonce forwarded by `proxy.ts`.
 * Returns `undefined` when `x-nonce` is missing, does not match the expected
 * 128-bit base64 format, or does not match a `'nonce-<value>'` token in the
 * forwarded `Content-Security-Policy` `script-src` directive.
 */
export function getVerifiedCspNonce(
  requestHeaders: Pick<Headers, "get">,
): string | undefined {
  const nonce = requestHeaders.get(NONCE_HEADER)
  if (!nonce || !CSP_NONCE_PATTERN.test(nonce)) {
    return undefined
  }

  const csp = requestHeaders.get(CSP_HEADER)
  if (!csp) {
    return undefined
  }

  const scriptSrc = csp
    .split(";")
    .map(directive => directive.trim())
    .find(directive => directive.startsWith("script-src "))

  if (!scriptSrc) {
    return undefined
  }

  const tokens = scriptSrc.split(/\s+/)
  return tokens.includes(`'nonce-${nonce}'`) ? nonce : undefined
}

/**
 * Builds the per-request Content-Security-Policy header value using a nonce
 * and `'strict-dynamic'` for script execution.
 */
export function buildContentSecurityPolicy(
  nonce: string,
  isDev = process.env.NODE_ENV === "development",
): string {
  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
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
