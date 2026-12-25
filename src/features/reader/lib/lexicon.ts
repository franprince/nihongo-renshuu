// Builds the conversion lexicon from data the reader already loads: kuromoji's IPADIC dictionary
// (every word with its reading and costs) and JMdict's common words (to favour learner vocabulary).
import type { IpadicFeatures, Tokenizer } from 'kuromoji'
import type { Entry, Lexicon } from './convert'
import type { RawWord } from './dictionary'
import { baseReading, kataToHira } from './japanese'

// kuromoji's dictionary internals, which its types do not describe.
type Buffer = { buffer: Uint8Array; getShort(i: number): number; getInt(i: number): number }
type Internals = {
  token_info_dictionary: { dictionary: Buffer; pos_buffer: Buffer }
  viterbi_searcher: { connection_costs: { get(right: number, left: number): number } }
}

// Each token info record is left id, right id and cost (2 bytes each), then its feature offset (4).
const RECORD = 10
// IPADIC features after the surface: pos, 3 subclasses, conjugation type and form, base, reading.
const POS = 1, SUB = 2, BASE = 7, READING = 8

/** Bonus for JMdict's common words; JLPT words get more, the easiest levels most. */
const JLPT_BONUS: Record<string, number> = { N5: 4000, N4: 3300, N3: 2600, N2: 1900, N1: 1200 }
const COMMON_BONUS = 800

/** JMdict's common words: the bonus for each spelling and reading, and whether it is a noun. */
export type CommonWords = Map<string, { bonus: number; noun: boolean }>

/** Compact main-thread → worker tuple for IME conversion: [surface, readingHira, bonus, noun]. */
export type CommonWordTuple = [surface: string, reading: string, bonus: number, noun: boolean]

const key = (surface: string, reading: string) => `${surface}\t${reading}`

// JMdict has no potential verbs (弾ける, can play), which IPADIC lists as words of their own; they
// take the bonus of the verb they are made from, found by turning the e-row ending back: ける → く.
const POTENTIAL: Record<string, string> = { え: 'う', け: 'く', げ: 'ぐ', せ: 'す', て: 'つ', ね: 'ぬ', べ: 'ぶ', め: 'む', れ: 'る' }

function addCommonWordTuples(
  deduped: Map<string, CommonWordTuple>,
  kanji: string[],
  kana: string[],
  bonus: number,
  noun: boolean,
) {
  for (const reading of kana) {
    const hira = kataToHira(reading)
    for (const surface of kanji) {
      const k = key(surface, hira)
      const current = deduped.get(k)
      if (current) {
        if (bonus > current[2]) current[2] = bonus
        if (noun) current[3] = true
      } else {
        deduped.set(k, [surface, hira, bonus, noun])
      }
    }
  }
}

export function commonWordTuples(raw: RawWord[]): CommonWordTuple[] {
  const deduped = new Map<string, CommonWordTuple>()
  for (const [kanji, kana, senses, flags, jlpt] of raw) {
    const bonus = JLPT_BONUS[jlpt] ?? ((flags & 1) === 1 ? COMMON_BONUS : 0)
    if (!bonus || !kanji.length) continue
    const noun = senses.some(([pos]) => pos.includes('noun'))
    addCommonWordTuples(deduped, kanji, kana, bonus, noun)
  }
  return [...deduped.values()]
}

export function commonWordsFromTuples(tuples: CommonWordTuple[]): CommonWords {
  const words: CommonWords = new Map()
  for (const [surface, reading, bonus, noun] of tuples) {
    const k = key(surface, reading)
    const current = words.get(k)
    if (current) {
      words.set(k, { bonus: Math.max(current.bonus, bonus), noun: noun || current.noun })
    } else {
      words.set(k, { bonus, noun })
    }
  }
  return words
}

export function commonWords(raw: RawWord[]): CommonWords {
  return commonWordsFromTuples(commonWordTuples(raw))
}

// JMdict nouns IPADIC lacks for a reading, or has only as a proper noun (日本 read にほん), join as
// plain nouns at this cost.
const ADDED_NOUN_COST = 6000

const COMMA = 0x2c
const ASTERISK = 0x2a
const DEFAULT_CHUNK_SIZE = 16_384

const utf8Encoder = new TextEncoder()
const NOUN_POS_BYTES = utf8Encoder.encode('名詞')
const GENERAL_SUB_BYTES = utf8Encoder.encode('一般')

// Compact binary reading index format ("NRLX" v2):
// Header (32 bytes, little-endian uint32):
//   0..3:   magic "NRLX" (0x4e, 0x52, 0x4c, 0x58)
//   4..7:   version (2)
//   8..11:  readingCount (R)
//   12..15: postingCount (P)
//   16..19: nounId (byte offset into token_info_dictionary.dictionary, or NO_NOUN_ID)
//   20..23: readingsByteLength (B)
//   24..27: payloadChecksum (Murmur3-32 over all bytes after the 32-byte header)
//   28..31: dictFingerprint (32-bit fingerprint of tid.dat and tid_pos.dat byte lengths)
// Sections (all Uint32Array sections are 4-byte aligned, followed by UTF-8 reading bytes):
//   readingOffsets: Uint32Array(R + 1) at offset 32
//   postingOffsets: Uint32Array(R + 1) at offset 32 + (R + 1) * 4
//   postings:       Uint32Array(P)     at offset 32 + (R + 1) * 8
//   readingsBytes:  Uint8Array(B)      at offset 32 + (R + 1) * 8 + P * 4
const INDEX_MAGIC_0 = 0x4e // 'N'
const INDEX_MAGIC_1 = 0x52 // 'R'
const INDEX_MAGIC_2 = 0x4c // 'L'
const INDEX_MAGIC_3 = 0x58 // 'X'
const INDEX_VERSION = 2
const INDEX_HEADER_BYTES = 32
const NO_NOUN_ID = 0xffffffff
const LOOKUP_SCRATCH_BYTES = 256
const CHECKSUM_SEED = 0x9e3779b1
const DICT_FINGERPRINT_SEED = 0x85ebca6b

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer ||
    (typeof value === 'object' && value !== null && Object.prototype.toString.call(value) === '[object ArrayBuffer]')
  )
}

function compareUtf8Bytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const diff = a[i]! - b[i]!
    if (diff !== 0) return diff
  }
  return a.length - b.length
}

function compareByteSlices(
  bytes: Uint8Array,
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): number {
  const aLen = aEnd - aStart
  const bLen = bEnd - bStart
  const len = Math.min(aLen, bLen)
  for (let i = 0; i < len; i++) {
    const diff = bytes[aStart + i]! - bytes[bStart + i]!
    if (diff !== 0) return diff
  }
  return aLen - bLen
}

function fmix32(h: number): number {
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/** Derives a 32-bit dictionary compatibility fingerprint from tid.dat and tid_pos.dat byte lengths. */
function computeDictFingerprint(dictByteLength: number, posByteLength: number): number {
  let h = DICT_FINGERPRINT_SEED
  let k1 = Math.imul(dictByteLength >>> 0, 0xcc9e2d51)
  k1 = (k1 << 15) | (k1 >>> 17)
  k1 = Math.imul(k1, 0x1b873593)
  h ^= k1
  h = (h << 13) | (h >>> 19)
  h = (Math.imul(h, 5) + 0xe6546b64) | 0

  let k2 = Math.imul(posByteLength >>> 0, 0xcc9e2d51)
  k2 = (k2 << 15) | (k2 >>> 17)
  k2 = Math.imul(k2, 0x1b873593)
  h ^= k2
  h = (h << 13) | (h >>> 19)
  h = (Math.imul(h, 5) + 0xe6546b64) | 0

  return fmix32(h ^ 8)
}

/** Computes a fast single-pass 32-bit Murmur3 checksum over all payload bytes after the 32-byte NRLX header. */
function computePayloadChecksum(buffer: ArrayBuffer): number {
  const payloadLength = buffer.byteLength - INDEX_HEADER_BYTES
  const wordCount = payloadLength >>> 2
  const words = new Uint32Array(buffer, INDEX_HEADER_BYTES, wordCount)
  let h = CHECKSUM_SEED

  for (let i = 0; i < wordCount; i++) {
    let k = Math.imul(words[i]!, 0xcc9e2d51)
    k = (k << 15) | (k >>> 17)
    k = Math.imul(k, 0x1b873593)
    h ^= k
    h = (h << 13) | (h >>> 19)
    h = (Math.imul(h, 5) + 0xe6546b64) | 0
  }

  const tailOffset = INDEX_HEADER_BYTES + wordCount * 4
  const tailLen = payloadLength & 3
  if (tailLen > 0) {
    const tail = new Uint8Array(buffer, tailOffset, tailLen)
    let k = 0
    if (tailLen === 3) k ^= tail[2]! << 16
    if (tailLen >= 2) k ^= tail[1]! << 8
    k ^= tail[0]!
    k = Math.imul(k, 0xcc9e2d51)
    k = (k << 15) | (k >>> 17)
    k = Math.imul(k, 0x1b873593)
    h ^= k
  }

  return fmix32(h ^ payloadLength)
}

interface ParsedLexiconIndexHeader {
  readingCount: number
  postingCount: number
  noun: number | undefined
  readingsByteLength: number
  payloadChecksum: number
  dictFingerprint: number
  readingOffsetsStart: number
  postingOffsetsStart: number
  postingsStart: number
  readingsStart: number
}

function parseLexiconIndexHeader(value: unknown): ParsedLexiconIndexHeader | undefined {
  if (!isArrayBuffer(value) || value.byteLength < INDEX_HEADER_BYTES) return undefined
  const header = new DataView(value, 0, INDEX_HEADER_BYTES)
  if (
    header.getUint8(0) !== INDEX_MAGIC_0 ||
    header.getUint8(1) !== INDEX_MAGIC_1 ||
    header.getUint8(2) !== INDEX_MAGIC_2 ||
    header.getUint8(3) !== INDEX_MAGIC_3
  ) {
    return undefined
  }
  if (header.getUint32(4, true) !== INDEX_VERSION) return undefined

  const readingCount = header.getUint32(8, true)
  const postingCount = header.getUint32(12, true)
  const rawNounId = header.getUint32(16, true)
  const readingsByteLength = header.getUint32(20, true)
  const payloadChecksum = header.getUint32(24, true)
  const dictFingerprint = header.getUint32(28, true)

  if (rawNounId !== NO_NOUN_ID && rawNounId % RECORD !== 0) return undefined
  if (readingCount === 0 && (postingCount !== 0 || readingsByteLength !== 0)) return undefined

  const readingOffsetsStart = INDEX_HEADER_BYTES
  const readingOffsetsLen = (readingCount + 1) * 4
  const postingOffsetsStart = readingOffsetsStart + readingOffsetsLen
  const postingOffsetsLen = (readingCount + 1) * 4
  const postingsStart = postingOffsetsStart + postingOffsetsLen
  const postingsLen = postingCount * 4
  const readingsStart = postingsStart + postingsLen
  const expectedByteLength = readingsStart + readingsByteLength

  if (value.byteLength !== expectedByteLength) return undefined

  return {
    readingCount,
    postingCount,
    noun: rawNounId === NO_NOUN_ID ? undefined : rawNounId,
    readingsByteLength,
    payloadChecksum,
    dictFingerprint,
    readingOffsetsStart,
    postingOffsetsStart,
    postingsStart,
    readingsStart,
  }
}

/** O(1) validation of the NRLX v2 header and exact byte length without scanning or allocating payload views. */
export function isValidLexiconIndexHeader(value: unknown): value is ArrayBuffer {
  return parseLexiconIndexHeader(value) !== undefined
}

/** Validates the NRLX v2 header, checksum, offset tables, UTF-8 reading sort order, and posting record alignment. */
export function isValidLexiconIndexBuffer(value: unknown): value is ArrayBuffer {
  const parsed = parseLexiconIndexHeader(value)
  if (!parsed) return false
  const buffer = value as ArrayBuffer
  if (computePayloadChecksum(buffer) !== parsed.payloadChecksum) return false

  const {
    readingCount,
    postingCount,
    readingsByteLength,
    readingOffsetsStart,
    postingOffsetsStart,
    postingsStart,
    readingsStart,
  } = parsed
  const readingOffsets = new Uint32Array(buffer, readingOffsetsStart, readingCount + 1)
  const postingOffsets = new Uint32Array(buffer, postingOffsetsStart, readingCount + 1)
  const postings = new Uint32Array(buffer, postingsStart, postingCount)
  const readingsBytes = new Uint8Array(buffer, readingsStart, readingsByteLength)

  if (readingOffsets[0] !== 0 || readingOffsets[readingCount] !== readingsByteLength) return false
  if (postingOffsets[0] !== 0 || postingOffsets[readingCount] !== postingCount) return false

  let prevReadingStart = 0
  let prevReadingEnd = 0
  for (let i = 0; i < readingCount; i++) {
    const rStart = readingOffsets[i]!
    const rEnd = readingOffsets[i + 1]!
    if (rStart >= rEnd || rEnd > readingsByteLength) return false
    if (i > 0 && compareByteSlices(readingsBytes, prevReadingStart, prevReadingEnd, rStart, rEnd) >= 0) {
      return false
    }
    prevReadingStart = rStart
    prevReadingEnd = rEnd

    const pStart = postingOffsets[i]!
    const pEnd = postingOffsets[i + 1]!
    if (pStart >= pEnd || pEnd > postingCount) return false
  }

  for (let i = 0; i < postingCount; i++) {
    if (postings[i]! % RECORD !== 0) return false
  }

  return true
}

function hasSurrogateCodeUnit(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdfff) return true
  }
  return false
}

function compareQueryToSlice(
  query: Uint8Array,
  queryLen: number,
  haystack: Uint8Array,
  start: number,
  end: number,
): number {
  const sliceLen = end - start
  const len = Math.min(queryLen, sliceLen)
  for (let i = 0; i < len; i++) {
    const diff = query[i]! - haystack[start + i]!
    if (diff !== 0) return diff
  }
  return queryLen - sliceLen
}

function serializeReadingIndex(
  byReading: Map<string, number | number[]>,
  noun: number | undefined,
  dictFingerprint: number,
): ArrayBuffer {
  const readingCount = byReading.size
  const readings = new Array<string>(readingCount)
  let postingCount = 0
  let maxUtf8Bytes = 0
  let anySurrogate = false
  let idx = 0

  for (const [reading, stored] of byReading) {
    readings[idx++] = reading
    postingCount += typeof stored === 'number' ? 1 : stored.length
    maxUtf8Bytes += reading.length * 3
    if (!anySurrogate && hasSurrogateCodeUnit(reading)) anySurrogate = true
  }

  let sortedBytes: Uint8Array[] | undefined
  let readingsByteLength = 0
  let encodedBuf: Uint8Array | undefined
  let encodedOffsets: Uint32Array | undefined

  if (anySurrogate) {
    const entries = new Array<{ reading: string; bytes: Uint8Array }>(readingCount)
    for (let i = 0; i < readingCount; i++) {
      const reading = readings[i]!
      const bytes = utf8Encoder.encode(reading)
      entries[i] = { reading, bytes }
      readingsByteLength += bytes.length
    }
    entries.sort((a, b) => compareUtf8Bytes(a.bytes, b.bytes))
    sortedBytes = new Array<Uint8Array>(readingCount)
    for (let i = 0; i < readingCount; i++) {
      readings[i] = entries[i]!.reading
      sortedBytes[i] = entries[i]!.bytes
    }
  } else {
    // For BMP-only strings, UTF-16 code unit order is identical to UTF-8 byte order.
    readings.sort()
    encodedBuf = new Uint8Array(maxUtf8Bytes)
    encodedOffsets = new Uint32Array(readingCount + 1)
    let cursor = 0
    for (let i = 0; i < readingCount; i++) {
      encodedOffsets[i] = cursor
      const { written } = utf8Encoder.encodeInto(readings[i]!, encodedBuf.subarray(cursor))
      cursor += written
    }
    encodedOffsets[readingCount] = cursor
    readingsByteLength = cursor
  }

  const readingOffsetsStart = INDEX_HEADER_BYTES
  const readingOffsetsLen = (readingCount + 1) * 4
  const postingOffsetsStart = readingOffsetsStart + readingOffsetsLen
  const postingOffsetsLen = (readingCount + 1) * 4
  const postingsStart = postingOffsetsStart + postingOffsetsLen
  const postingsLen = postingCount * 4
  const readingsStart = postingsStart + postingsLen
  const totalBytes = readingsStart + readingsByteLength

  const buffer = new ArrayBuffer(totalBytes)
  const header = new DataView(buffer, 0, INDEX_HEADER_BYTES)
  header.setUint8(0, INDEX_MAGIC_0)
  header.setUint8(1, INDEX_MAGIC_1)
  header.setUint8(2, INDEX_MAGIC_2)
  header.setUint8(3, INDEX_MAGIC_3)
  header.setUint32(4, INDEX_VERSION, true)
  header.setUint32(8, readingCount, true)
  header.setUint32(12, postingCount, true)
  header.setUint32(16, noun === undefined ? NO_NOUN_ID : noun, true)
  header.setUint32(20, readingsByteLength, true)
  header.setUint32(24, 0, true)
  header.setUint32(28, dictFingerprint >>> 0, true)

  const readingOffsets = new Uint32Array(buffer, readingOffsetsStart, readingCount + 1)
  const postingOffsets = new Uint32Array(buffer, postingOffsetsStart, readingCount + 1)
  const postings = new Uint32Array(buffer, postingsStart, postingCount)
  const readingsBytes = new Uint8Array(buffer, readingsStart, readingsByteLength)

  if (sortedBytes) {
    let rCursor = 0
    for (let i = 0; i < readingCount; i++) {
      const bytes = sortedBytes[i]!
      readingOffsets[i] = rCursor
      readingsBytes.set(bytes, rCursor)
      rCursor += bytes.length
    }
    readingOffsets[readingCount] = rCursor
  } else {
    readingOffsets.set(encodedOffsets!)
    readingsBytes.set(encodedBuf!.subarray(0, readingsByteLength))
  }

  let pCursor = 0
  for (let i = 0; i < readingCount; i++) {
    postingOffsets[i] = pCursor
    const stored = byReading.get(readings[i]!)!
    if (typeof stored === 'number') {
      postings[pCursor++] = stored
    } else {
      for (let j = 0; j < stored.length; j++) {
        postings[pCursor++] = stored[j]!
      }
    }
  }
  postingOffsets[readingCount] = pCursor
  header.setUint32(24, computePayloadChecksum(buffer), true)

  return buffer
}

function bytesEqual(bytes: Uint8Array, start: number, end: number, target: Uint8Array): boolean {
  const len = target.length
  if (end - start !== len) return false
  for (let i = 0; i < len; i++) {
    if (bytes[start + i] !== target[i]) return false
  }
  return true
}

const MAX_DIRECT_CODE_UNITS = 64

/** Decodes a UTF-8 reading slice directly into hiragana, falling back to TextDecoder for 4-byte, long, or invalid UTF-8. */
function decodeReadingAsHira(bytes: Uint8Array, start: number, end: number, utf8: TextDecoder, codes: number[]): string {
  let n = 0
  let i = start
  while (i < end) {
    if (n >= MAX_DIRECT_CODE_UNITS) return kataToHira(utf8.decode(bytes.subarray(start, end)))
    const b1 = bytes[i]!
    if (b1 < 0x80) {
      codes[n++] = b1
      i++
    } else if (b1 >= 0xc2 && b1 <= 0xdf && i + 1 < end) {
      const b2 = bytes[i + 1]!
      if ((b2 & 0xc0) !== 0x80) return kataToHira(utf8.decode(bytes.subarray(start, end)))
      codes[n++] = ((b1 & 0x1f) << 6) | (b2 & 0x3f)
      i += 2
    } else if (b1 >= 0xe0 && b1 <= 0xef && i + 2 < end) {
      const b2 = bytes[i + 1]!
      const b3 = bytes[i + 2]!
      if ((b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
        return kataToHira(utf8.decode(bytes.subarray(start, end)))
      }
      let cp = ((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) {
        return kataToHira(utf8.decode(bytes.subarray(start, end)))
      }
      if (cp >= 0x30a1 && cp <= 0x30f6) cp -= 0x60
      codes[n++] = cp
      i += 3
    } else {
      return kataToHira(utf8.decode(bytes.subarray(start, end)))
    }
  }
  switch (n) {
    case 0:
      return ''
    case 1:
      return String.fromCharCode(codes[0]!)
    case 2:
      return String.fromCharCode(codes[0]!, codes[1]!)
    case 3:
      return String.fromCharCode(codes[0]!, codes[1]!, codes[2]!)
    case 4:
      return String.fromCharCode(codes[0]!, codes[1]!, codes[2]!, codes[3]!)
    case 5:
      return String.fromCharCode(codes[0]!, codes[1]!, codes[2]!, codes[3]!, codes[4]!)
    case 6:
      return String.fromCharCode(codes[0]!, codes[1]!, codes[2]!, codes[3]!, codes[4]!, codes[5]!)
    case 7:
      return String.fromCharCode(codes[0]!, codes[1]!, codes[2]!, codes[3]!, codes[4]!, codes[5]!, codes[6]!)
    case 8:
      return String.fromCharCode(codes[0]!, codes[1]!, codes[2]!, codes[3]!, codes[4]!, codes[5]!, codes[6]!, codes[7]!)
    default:
      codes.length = n
      return String.fromCharCode(...codes)
  }
}

export type AsyncLexiconOptions = {
  /** Number of dictionary records to index per event-loop turn. */
  chunkSize?: number
  /** Custom yield function between chunks (defaults to a macrotask turn). */
  yieldToEventLoop?: () => Promise<void>
}

function createYielder(): { yieldTurn: () => Promise<void>; close: () => void } {
  if (typeof MessageChannel !== 'undefined') {
    const channel = new MessageChannel()
    return {
      yieldTurn: () =>
        new Promise<void>((resolve) => {
          channel.port1.onmessage = () => resolve()
          channel.port2.postMessage(undefined)
        }),
      close: () => {
        channel.port1.onmessage = null
        channel.port1.close()
        channel.port2.close()
      },
    }
  }
  return {
    yieldTurn: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    close: () => undefined,
  }
}

function createLexicon(
  tokenizer: Tokenizer<IpadicFeatures>,
  noun: number | undefined,
  common: CommonWords,
  pushIpadicEntries: (reading: string, entries: Entry[], decodeEntry: (id: number) => Entry) => void,
): Lexicon {
  const { token_info_dictionary: info, viterbi_searcher: searcher } = tokenizer as unknown as Internals
  const { dictionary, pos_buffer: features } = info
  const bytes = features.buffer
  const bytesLen = bytes.length
  const utf8 = new TextDecoder()
  const featuresAt = (id: number) => {
    const start = dictionary.getInt(id + 6)
    const end = bytes.indexOf(0, start)
    return utf8.decode(bytes.subarray(start, end === -1 ? bytesLen : end))
  }

  const commonNounsByReading = new Map<string, string[]>()
  let nounLeft = 0
  let nounRight = 0
  if (noun !== undefined) {
    nounLeft = dictionary.getShort(noun)
    nounRight = dictionary.getShort(noun + 2)
    for (const [k, word] of common) {
      if (!word.noun) continue
      const tab = k.indexOf('\t')
      if (tab === -1) continue
      const surface = k.slice(0, tab)
      const reading = k.slice(tab + 1)
      const list = commonNounsByReading.get(reading)
      if (list) list.push(surface)
      else commonNounsByReading.set(reading, [surface])
    }
  }

  const decoded = new Map<string, Entry[]>()
  const costs = searcher.connection_costs
  const bonusOf = (surface: string, reading: string) => common.get(key(surface, reading))?.bonus ?? 0
  const decodeEntry = (id: number): Entry => {
    const f = featuresAt(id).split(',')
    return {
      surface: f[0]!,
      left: dictionary.getShort(id),
      right: dictionary.getShort(id + 2),
      cost: dictionary.getShort(id + 4),
      pos: f[POS]!,
      sub: f[SUB]!,
      base: f[BASE]!,
    }
  }

  return {
    lookup(reading) {
      let entries = decoded.get(reading)
      if (!entries) {
        entries = []
        pushIpadicEntries(reading, entries, decodeEntry)
        const candidates = commonNounsByReading.get(reading)
        if (candidates) {
          const ipadicCount = entries.length
          for (let i = 0; i < candidates.length; i++) {
            const surface = candidates[i]!
            let hasNonProper = false
            for (let j = 0; j < ipadicCount; j++) {
              const existing = entries[j]!
              if (existing.surface === surface && existing.sub !== '固有名詞') {
                hasNonProper = true
                break
              }
            }
            if (!hasNonProper) {
              entries.push({
                surface,
                left: nounLeft,
                right: nounRight,
                cost: ADDED_NOUN_COST,
                pos: '名詞',
                sub: '一般',
                base: surface,
              })
            }
          }
        }
        decoded.set(reading, entries)
      }
      return entries
    },
    connect: (right, left) => costs.get(right, left),
    bonus: (entry, reading) => bonusOf(entry.surface, reading),
    // JMdict lists dictionary forms, so a conjugated verb is looked up as one: 弾き/ひき as 弾く/ひく.
    verbBonus({ surface, base }, reading) {
      const read = baseReading(surface, base, reading)
      const bonus = bonusOf(base, read)
      const u = POTENTIAL[base.at(-2) ?? '']
      if (!u || !base.endsWith('る') || read.at(-2) !== base.at(-2)) return bonus
      return Math.max(bonus, bonusOf(base.slice(0, -2) + u, read.slice(0, -2) + u))
    },
  }
}

function createLexiconBuilder(tokenizer: Tokenizer<IpadicFeatures>) {
  const { token_info_dictionary: info } = tokenizer as unknown as Internals
  const { dictionary, pos_buffer: features } = info
  // Feature strings are UTF-8 ending in a 0 byte; scanning bytes directly avoids decoding the
  // entire 40 MB buffer or allocating per-record field arrays during indexing.
  const bytes = features.buffer
  const bytesLen = bytes.length
  const utf8 = new TextDecoder()

  const totalLimit = Math.floor(dictionary.buffer.length / RECORD) * RECORD
  // Reading → single record offset or array of offsets. Records are decoded once they are looked up.
  const byReading = new Map<string, number | number[]>()
  const codes = new Array<number>(MAX_DIRECT_CODE_UNITS)
  let noun: number | undefined

  function indexRange(startId: number, endId: number): boolean {
    for (let id = startId; id < endId; id += RECORD) {
      const start = dictionary.getInt(id + 6)
      // kuromoji's dictionary buffer is zero-padded; only record 0 uses offset 0.
      if (id > 0 && start === 0) return false
      if (start < 0 || start >= bytesLen) continue

      let p = start
      let commas = 0
      let surfaceEnd = -1
      let posEnd = -1
      let subEnd = -1
      let readingStart = -1
      let readingEnd = -1

      while (p < bytesLen) {
        const b = bytes[p]!
        if (b === 0) break
        if (b === COMMA) {
          commas++
          if (commas === 1) surfaceEnd = p
          else if (commas === 2) posEnd = p
          else if (commas === 3) subEnd = p
          else if (commas === READING) readingStart = p + 1
          else if (commas === READING + 1) {
            readingEnd = p
            break
          }
        }
        p++
      }
      if (readingStart === -1) continue
      if (readingEnd === -1) readingEnd = p
      if (readingEnd <= readingStart) continue
      if (readingEnd - readingStart === 1 && bytes[readingStart] === ASTERISK) continue

      const hira = decodeReadingAsHira(bytes, readingStart, readingEnd, utf8, codes)
      const existing = byReading.get(hira)
      if (existing === undefined) {
        byReading.set(hira, id)
      } else if (typeof existing === 'number') {
        byReading.set(hira, [existing, id])
      } else {
        existing.push(id)
      }

      if (
        noun === undefined &&
        bytesEqual(bytes, surfaceEnd + 1, posEnd, NOUN_POS_BYTES) &&
        bytesEqual(bytes, posEnd + 1, subEnd, GENERAL_SUB_BYTES)
      ) {
        noun = id
      }
    }
    return true
  }

  function finalize(common: CommonWords): Lexicon {
    return createLexicon(tokenizer, noun, common, (reading, entries, decodeEntry) => {
      const stored = byReading.get(reading)
      if (typeof stored === 'number') {
        entries.push(decodeEntry(stored))
      } else if (stored !== undefined) {
        for (let i = 0; i < stored.length; i++) entries.push(decodeEntry(stored[i]!))
      }
    })
  }

  function serializeIndex(): ArrayBuffer {
    return serializeReadingIndex(byReading, noun, computeDictFingerprint(dictionary.buffer.length, bytesLen))
  }

  return { totalLimit, indexRange, finalize, serializeIndex }
}

/** Constructs a conversion lexicon directly from a compact serialized reading index without scanning IPADIC. */
export function kuromojiLexiconFromIndex(
  tokenizer: Tokenizer<IpadicFeatures>,
  indexBuffer: ArrayBuffer,
  common: CommonWords = new Map(),
): Lexicon {
  const parsed = parseLexiconIndexHeader(indexBuffer)
  if (!parsed) {
    throw new Error('Invalid lexicon index buffer')
  }
  const { token_info_dictionary: info } = tokenizer as unknown as Internals
  const { dictionary, pos_buffer: features } = info
  const dictLen = dictionary.buffer.length
  const posBytesLen = features.buffer.length
  const maxRecordId = dictLen - RECORD

  if (parsed.dictFingerprint !== computeDictFingerprint(dictLen, posBytesLen)) {
    throw new Error('Lexicon index dictionary fingerprint mismatch')
  }

  const isValidRecordId = (id: number): boolean => {
    if (id % RECORD !== 0 || id > maxRecordId) return false
    const featureOffset = dictionary.getInt(id + 6)
    return !(id > 0 && featureOffset === 0) && featureOffset >= 0 && featureOffset < posBytesLen
  }

  if (parsed.noun !== undefined && !isValidRecordId(parsed.noun)) {
    throw new Error('Lexicon index noun record offset is out of range')
  }

  if (computePayloadChecksum(indexBuffer) !== parsed.payloadChecksum) {
    throw new Error('Lexicon index payload checksum mismatch')
  }

  const {
    readingCount,
    postingCount,
    readingsByteLength,
    readingOffsetsStart,
    postingOffsetsStart,
    postingsStart,
    readingsStart,
  } = parsed
  const readingOffsets = new Uint32Array(indexBuffer, readingOffsetsStart, readingCount + 1)
  const postingOffsets = new Uint32Array(indexBuffer, postingOffsetsStart, readingCount + 1)
  const postings = new Uint32Array(indexBuffer, postingsStart, postingCount)
  const readingsBytes = new Uint8Array(indexBuffer, readingsStart, readingsByteLength)

  if (
    readingOffsets[0] !== 0 ||
    readingOffsets[readingCount] !== readingsByteLength ||
    postingOffsets[0] !== 0 ||
    postingOffsets[readingCount] !== postingCount
  ) {
    throw new Error('Invalid lexicon index buffer')
  }

  for (let i = 0; i < readingCount; i++) {
    const rStart = readingOffsets[i]!
    const rEnd = readingOffsets[i + 1]!
    if (rStart >= rEnd || rEnd > readingsByteLength) {
      throw new Error('Invalid lexicon index buffer')
    }
    const pStart = postingOffsets[i]!
    const pEnd = postingOffsets[i + 1]!
    if (pStart >= pEnd || pEnd > postingCount) {
      throw new Error('Invalid lexicon index buffer')
    }
  }

  for (let i = 0; i < postings.length; i++) {
    if (!isValidRecordId(postings[i]!)) {
      throw new Error('Lexicon index posting record offset is out of range')
    }
  }

  const scratch = new Uint8Array(LOOKUP_SCRATCH_BYTES)

  return createLexicon(tokenizer, parsed.noun, common, (reading, entries, decodeEntry) => {
    if (readingCount === 0) return
    let queryBytes: Uint8Array
    let queryLen: number
    if (reading.length * 3 <= LOOKUP_SCRATCH_BYTES) {
      queryBytes = scratch
      queryLen = utf8Encoder.encodeInto(reading, scratch).written
    } else {
      queryBytes = utf8Encoder.encode(reading)
      queryLen = queryBytes.length
    }

    let lo = 0
    let hi = readingCount - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const rStart = readingOffsets[mid]!
      const rEnd = readingOffsets[mid + 1]!
      if (rStart > rEnd || rEnd > readingsBytes.length) return
      const cmp = compareQueryToSlice(queryBytes, queryLen, readingsBytes, rStart, rEnd)
      if (cmp === 0) {
        const pStart = postingOffsets[mid]!
        const pEnd = postingOffsets[mid + 1]!
        if (pStart > pEnd || pEnd > postings.length) return
        for (let i = pStart; i < pEnd; i++) {
          entries.push(decodeEntry(postings[i]!))
        }
        return
      }
      if (cmp < 0) hi = mid - 1
      else lo = mid + 1
    }
  })
}

export function kuromojiLexicon(tokenizer: Tokenizer<IpadicFeatures>, common: CommonWords = new Map()): Lexicon {
  const builder = createLexiconBuilder(tokenizer)
  builder.indexRange(0, builder.totalLimit)
  return builder.finalize(common)
}

async function runLexiconBuilderAsync(
  tokenizer: Tokenizer<IpadicFeatures>,
  options: AsyncLexiconOptions = {},
) {
  const builder = createLexiconBuilder(tokenizer)
  const chunkBytes = Math.max(1, Math.floor(options.chunkSize ?? DEFAULT_CHUNK_SIZE)) * RECORD
  const yielder = options.yieldToEventLoop ? undefined : createYielder()
  const yieldTurn = options.yieldToEventLoop ?? yielder!.yieldTurn
  try {
    for (let id = 0; id < builder.totalLimit; id += chunkBytes) {
      const more = builder.indexRange(id, Math.min(id + chunkBytes, builder.totalLimit))
      if (!more) break
      if (id + chunkBytes < builder.totalLimit) await yieldTurn()
    }
  } finally {
    yielder?.close()
  }
  return builder
}

/** Builds the conversion lexicon in cooperative chunks so worker messages can interleave. */
export async function kuromojiLexiconAsync(
  tokenizer: Tokenizer<IpadicFeatures>,
  common: CommonWords = new Map(),
  options: AsyncLexiconOptions = {},
): Promise<Lexicon> {
  const builder = await runLexiconBuilderAsync(tokenizer, options)
  return builder.finalize(common)
}

/** Builds the conversion lexicon asynchronously and returns a lazy serializer for caching the compact reading index. */
export async function kuromojiLexiconWithIndexAsync(
  tokenizer: Tokenizer<IpadicFeatures>,
  common: CommonWords = new Map(),
  options: AsyncLexiconOptions = {},
): Promise<{ lexicon: Lexicon; serializeIndex: () => ArrayBuffer }> {
  const builder = await runLexiconBuilderAsync(tokenizer, options)
  return {
    lexicon: builder.finalize(common),
    serializeIndex: builder.serializeIndex,
  }
}
