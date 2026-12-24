/** [kanji, kana, senses, flags, jlpt, search-only spellings]; see scripts/reader/build-data.mjs. */
export type RawWord = [string[], string[], [string[], string[], string[]][], number, string, string[]?]

/** Pre-normalized trimmed glosses parallel to RawWord senses: senses[si][gi]. */
export type PreNormalizedWordGlosses = string[][]

export type GlossBoundarySample = { index: number; entry: unknown }

export const DEFAULT_DICTIONARY_BATCH_SIZE = 1500

export function getGlossBoundaryIndices(count: number): number[] {
  if (count <= 0) return []
  const raw = [
    0,
    Math.floor(count / 4),
    Math.floor(count / 2),
    Math.floor((count * 3) / 4),
    count - 1,
  ]
  const unique: number[] = []
  let prev = -1
  for (let i = 0; i < raw.length; i++) {
    const idx = raw[i]!
    if (idx !== prev) {
      unique.push(idx)
      prev = idx
    }
  }
  return unique
}

export type DictionaryDecodeWorkerRequest =
  | { type: 'load'; id: number; url: string; batchSize?: number }
  | {
      type: 'loadGlosses'
      id: number
      url: string
      expectedSource: string
      expectedCount: number
      batchSize?: number
    }
  | { type: 'ack'; id: number }
  | { type: 'cancel'; id: number }

export type DictionaryDecodeWorkerResponse =
  | { type: 'ready' }
  | { type: 'batch'; id: number; words: RawWord[] }
  | { type: 'glossMeta'; id: number; total: number; samples: GlossBoundarySample[] }
  | { type: 'glossBatch'; id: number; offset: number; glosses: PreNormalizedWordGlosses[] }
  | { type: 'done'; id: number; total: number }
  | { type: 'error'; id: number; message: string }
