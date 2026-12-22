/** [kanji, kana, senses, flags, jlpt, search-only spellings]; see scripts/reader/build-data.mjs. */
export type RawWord = [string[], string[], [string[], string[], string[]][], number, string, string[]?]

export const DEFAULT_DICTIONARY_BATCH_SIZE = 1500

export type DictionaryDecodeWorkerRequest =
  | { type: 'load'; id: number; url: string; batchSize?: number }
  | { type: 'ack'; id: number }
  | { type: 'cancel'; id: number }

export type DictionaryDecodeWorkerResponse =
  | { type: 'ready' }
  | { type: 'batch'; id: number; words: RawWord[] }
  | { type: 'done'; id: number; total: number }
  | { type: 'error'; id: number; message: string }
