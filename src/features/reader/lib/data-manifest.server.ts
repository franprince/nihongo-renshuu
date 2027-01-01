import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DATA_HASH_RE = /^[a-f0-9]{8,64}$/i

/**
 * Reads and validates the build-time reader data hash from
 * `public/reader/data/manifest.json`. Returns `undefined` when the manifest
 * is missing, unreadable, or malformed so callers fall back to runtime
 * manifest discovery.
 */
export function readReaderDataHash(
  manifestPath = join(process.cwd(), 'public', 'reader', 'data', 'manifest.json'),
): string | undefined {
  try {
    if (!existsSync(manifestPath)) return undefined
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { hash?: unknown }
    return typeof manifest?.hash === 'string' && DATA_HASH_RE.test(manifest.hash) ? manifest.hash : undefined
  } catch {
    return undefined
  }
}

/**
 * Resolves the active reader data directory on disk (`public/reader/data/<hash>`)
 * using `public/reader/data/manifest.json`, falling back to `public/reader/data`
 * when no valid manifest is present.
 */
export function resolveReaderDataDir(baseDir = process.cwd()): string {
  const dataRoot = join(baseDir, 'public', 'reader', 'data')
  const hash = readReaderDataHash(join(dataRoot, 'manifest.json'))
  return hash ? join(dataRoot, hash) : dataRoot
}
