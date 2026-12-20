export const NONCE_HEADER = "x-nonce"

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
