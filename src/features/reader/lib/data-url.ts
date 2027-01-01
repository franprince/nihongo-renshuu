const DATA_HASH_RE = /^[a-f0-9]{8,64}$/i
const READER_DATA_BASE = '/reader/data'
const READER_DATA_MANIFEST_PATH = `${READER_DATA_BASE}/manifest.json`

let configuredDataHash: string | undefined
let manifestHashPromise: Promise<string | undefined> | undefined

function isValidDataHash(value: unknown): value is string {
  return typeof value === 'string' && DATA_HASH_RE.test(value)
}

function resolveManifestUrl(): string {
  if (typeof location !== 'undefined' && location.href) {
    try {
      return new URL(READER_DATA_MANIFEST_PATH, location.href).href
    } catch {
      // Fall back to relative path when location.href cannot serve as a URL base (e.g. about:blank).
    }
  }
  return READER_DATA_MANIFEST_PATH
}

/** Configures the pre-resolved reader data hash hydrated from the server layout. */
export function setReaderDataHash(hash?: string): void {
  configuredDataHash = isValidDataHash(hash) ? hash : undefined
  manifestHashPromise = undefined
}

/** Returns the synchronously configured reader data hash, if hydrated or provided via env. */
export function getConfiguredReaderDataHash(): string | undefined {
  if (configuredDataHash) return configuredDataHash
  const envHash = process.env.NEXT_PUBLIC_READER_DATA_HASH
  return isValidDataHash(envHash) ? envHash : undefined
}

/**
 * Resolves the active reader data content hash: returns the hydrated hash immediately
 * when set, otherwise fetches `/reader/data/manifest.json` once and caches the result.
 */
export function resolveReaderDataHash(): Promise<string | undefined> {
  const configured = getConfiguredReaderDataHash()
  if (configured) return Promise.resolve(configured)
  if (!manifestHashPromise) {
    const pending = (async () => {
      try {
        const res = await fetch(resolveManifestUrl())
        if (!res.ok) return undefined
        const manifest = (await res.json()) as { hash?: unknown }
        return isValidDataHash(manifest?.hash) ? manifest.hash : undefined
      } catch {
        return undefined
      }
    })().then((hash) => {
      if (!hash && manifestHashPromise === pending) {
        manifestHashPromise = undefined
      }
      return hash
    })
    manifestHashPromise = pending
  }
  return manifestHashPromise
}

/** Builds a `/reader/data/<hash>/<file>` path when a hash is available, or `/reader/data/<file>` otherwise. */
export function buildReaderDataPath(file: string, hash?: string): string {
  let start = 0
  while (start < file.length && file.charCodeAt(start) === 47) start++
  const normalizedFile = start === 0 ? file : file.slice(start)
  return hash ? `${READER_DATA_BASE}/${hash}/${normalizedFile}` : `${READER_DATA_BASE}/${normalizedFile}`
}

/** Resets hydrated and cached manifest hash state (for tests). */
export function resetReaderDataHashForTests(): void {
  configuredDataHash = undefined
  manifestHashPromise = undefined
}
