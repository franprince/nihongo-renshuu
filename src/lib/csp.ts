import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

export const NONCE_HEADER = "x-nonce"
export const NONCE_SIGNATURE_HEADER = "x-nonce-signature"
export const CSP_HEADER = "content-security-policy"

const CSP_NONCE_PATTERN = /^[A-Za-z0-9+/]{22}==$/
const CSP_NONCE_HMAC_KEY_SYMBOL = Symbol.for(
  "nihongo-renshuu.csp-nonce-hmac-key",
)

function getCspNonceHmacKey(): Buffer {
  const globalStore = globalThis as Record<symbol, Buffer | undefined>
  let key = globalStore[CSP_NONCE_HMAC_KEY_SYMBOL]
  if (!key) {
    key = randomBytes(32)
    globalStore[CSP_NONCE_HMAC_KEY_SYMBOL] = key
  }
  return key
}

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
 * Signs a generated CSP nonce with the per-process HMAC-SHA256 secret so
 * server components can authenticate that `proxy.ts` minted the header.
 */
export function signCspNonce(nonce: string): string {
  return createHmac("sha256", getCspNonceHmacKey())
    .update(nonce)
    .digest("base64url")
}

/**
 * Extracts and validates the per-request CSP nonce forwarded by `proxy.ts`.
 * Returns `undefined` when `x-nonce` is missing, does not match the expected
 * 128-bit base64 format, lacks a valid per-process HMAC-SHA256 signature, or
 * does not match a `'nonce-<value>'` token in the forwarded
 * `Content-Security-Policy` `script-src` directive.
 */
export function getVerifiedCspNonce(
  requestHeaders: Pick<Headers, "get">,
): string | undefined {
  const nonce = requestHeaders.get(NONCE_HEADER)
  if (!nonce || !CSP_NONCE_PATTERN.test(nonce)) {
    return undefined
  }

  const signature = requestHeaders.get(NONCE_SIGNATURE_HEADER)
  if (!signature) {
    return undefined
  }

  const expectedSignature = Buffer.from(signCspNonce(nonce), "utf8")
  const actualSignature = Buffer.from(signature, "utf8")
  if (
    actualSignature.length !== expectedSignature.length ||
    !timingSafeEqual(actualSignature, expectedSignature)
  ) {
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
