import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DICT_HASH_RE = /^[a-f0-9]{8,64}$/i

/**
 * Reads and validates the build-time Kuromoji dictionary hash from
 * `public/reader/dict/manifest.json`. Returns `undefined` when the manifest
 * is missing, unreadable, or malformed so callers fall back to runtime
 * manifest discovery.
 */
export function readReaderDictHash(
  manifestPath = join(process.cwd(), 'public', 'reader', 'dict', 'manifest.json'),
): string | undefined {
  try {
    if (!existsSync(manifestPath)) return undefined
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { hash?: unknown }
    return typeof manifest?.hash === 'string' && DICT_HASH_RE.test(manifest.hash) ? manifest.hash : undefined
  } catch {
    return undefined
  }
}
