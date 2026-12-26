const DICT_HASH_RE = /^[a-f0-9]{8,64}$/i
let configuredDictHash: string | undefined

/** Configures the pre-resolved Kuromoji dictionary hash for the worker. */
export function setReaderDictHash(hash?: string) {
  configuredDictHash = typeof hash === 'string' && DICT_HASH_RE.test(hash) ? hash : undefined
}

export function getReaderDictHash(): string | undefined {
  if (configuredDictHash) return configuredDictHash
  const hash = process.env.NEXT_PUBLIC_READER_DICT_HASH
  return typeof hash === 'string' && DICT_HASH_RE.test(hash) ? hash : undefined
}
