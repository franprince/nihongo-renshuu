// Builds the static data the app loads at runtime:
//  public/reader/dict/<hash>/*          trimmed kuromoji IPADIC tokenizer dictionary (immutable)
//  public/reader/dict/manifest.json     active dictionary content hash and asset base path
//  public/reader/data/<hash>/words-*.json    JMdict entries [kanji[], kana[], senses, flags, jlpt, searchOnly[]?]
//                                    where senses = [[pos labels], [glosses], [notes]]
//                                    and flags bit 1 = common word
//  public/reader/data/<hash>/gloss-*.json    pre-normalized trimmed English glosses parallel to words-*.json
//  public/reader/data/<hash>/ime-common.json precomputed deduplicated CommonWordTuple[] for the IME worker
//  public/reader/data/<hash>/kanji.json      KANJIDIC2 joyo kanji [char, meanings, onyomi, kunyomi, strokes, grade, jlpt]
//  public/reader/data/<hash>/strokes/*.json  KanjiVG stroke paths sharded by codePointAt(0) % 64 { char: [path, ...] }
//  public/reader/data/<hash>/meta.json       dictionary source versions and gloss digests
//  public/reader/data/manifest.json     active reader data content hash and asset base path
//
// Words come from the official JMdict_e (English) file of the EDRDG when it is
// at data-src/reader/JMdict_e.gz (or $JMDICT_PATH). With JMDICT_DOWNLOAD=1 the
// file is downloaded over HTTPS ($JMDICT_URL) and verified against a pinned
// SHA-256 digest ($JMDICT_SHA256) before writing to disk. Otherwise the JMdict
// common-word subset bundled in the kotobako-data npm package is used.
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { POS_LABELS } from './jmdict-labels.mjs'
import { parseJMdict } from './jmdict.mjs'

export const DEFAULT_JMDICT_URL = 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz'
// SHA-256 of EDRDG JMdict_e.gz snapshot (override via JMDICT_SHA256 env var when updating).
export const DEFAULT_JMDICT_SHA256 = 'a013cb152c73a45d324b9eaa503d8a7563929140bf55b2ade6f445bc4a746873'
export const MAX_COMPRESSED_BYTES = 32 * 1024 * 1024
export const MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024
export const DOWNLOAD_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export function validateJMdictUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid JMdict URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`JMdict download URL must use https: protocol (got ${parsed.protocol})`)
  }
  return parsed
}

export function normalizeExpectedSha256(expectedSha256) {
  if (typeof expectedSha256 !== 'string' || !SHA256_HEX_RE.test(expectedSha256.trim())) {
    throw new Error('Expected JMdict SHA-256 digest must be a 64-character hex string')
  }
  return expectedSha256.trim().toLowerCase()
}

export function verifySha256(buffer, expectedSha256) {
  const expected = normalizeExpectedSha256(expectedSha256)
  const actual = createHash('sha256').update(buffer).digest('hex')
  const expectedBytes = Buffer.from(expected, 'hex')
  const actualBytes = Buffer.from(actual, 'hex')
  if (!timingSafeEqual(actualBytes, expectedBytes)) {
    throw new Error(`JMdict SHA-256 mismatch: expected ${expected}, got ${actual}`)
  }
  return actual
}

export async function readBoundedResponseBody(res, maxBytes = MAX_COMPRESSED_BYTES) {
  const contentLengthHeader = res.headers?.get?.('content-length')
  if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== '') {
    const contentLength = Number(contentLengthHeader)
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await res.body?.cancel?.()
      throw new Error(`JMdict download exceeds maximum size of ${maxBytes} bytes (Content-Length: ${contentLength})`)
    }
  }

  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new Error(`JMdict download exceeds maximum size of ${maxBytes} bytes`)
    }
    return buf
  }

  const reader = res.body.getReader()
  const chunks = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel()
        throw new Error(`JMdict download exceeds maximum size of ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock?.()
  }
  return Buffer.concat(chunks, totalBytes)
}

export async function downloadJMdict({
  url = DEFAULT_JMDICT_URL,
  expectedSha256 = DEFAULT_JMDICT_SHA256,
  destPath,
  fetchImpl = fetch,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  maxCompressedBytes = MAX_COMPRESSED_BYTES,
}) {
  let currentUrl = validateJMdictUrl(url)
  const normalizedSha256 = normalizeExpectedSha256(expectedSha256)

  let res
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    res = await fetchImpl(currentUrl.toString(), {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    })
    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers?.get?.('location')
      await res.body?.cancel?.()
      if (!location) {
        throw new Error(`HTTP ${res.status} redirect without Location header`)
      }
      if (redirects === MAX_REDIRECTS) {
        throw new Error(`Too many redirects (>${MAX_REDIRECTS}) while downloading JMdict`)
      }
      currentUrl = validateJMdictUrl(new URL(location, currentUrl).toString())
      continue
    }
    break
  }

  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  if (res.url) {
    validateJMdictUrl(res.url)
  }

  const bytes = await readBoundedResponseBody(res, maxCompressedBytes)
  const digest = verifySha256(bytes, normalizedSha256)

  mkdirSync(dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`
  try {
    writeFileSync(tmpPath, bytes)
    renameSync(tmpPath, destPath)
  } catch (err) {
    rmSync(tmpPath, { force: true })
    throw err
  }
  return { bytes: bytes.byteLength, sha256: digest }
}

export function decompressJMdict(path, maxOutputLength = MAX_DECOMPRESSED_BYTES) {
  return gunzipSync(readFileSync(path), { maxOutputLength }).toString('utf8')
}

/**
 * Normalizes an English gloss string using the exact rules of `normalizeGloss` in
 * `src/features/reader/lib/dictionary.ts`, returning the trimmed result (without outer spaces).
 */
export function normalizeGlossTrimmed(g) {
  return g
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/^\s*to\s+/, '')
    .replace(/[^\p{L}\p{N}'-]+/gu, ' ')
    .trim()
}

/**
 * Builds deterministic pre-normalized gloss arrays parallel to raw word tuples:
 * each word maps to `senses[si][gi]` containing trimmed normalized gloss strings.
 */
export function buildPreNormalizedGlosses(rawWords) {
  return rawWords.map((word) => word[2].map((sense) => sense[1].map(normalizeGlossTrimmed)))
}

export const KUROMOJI_DICT_FILES = [
  'base.dat.gz',
  'cc.dat.gz',
  'check.dat.gz',
  'tid.dat.gz',
  'tid_map.dat.gz',
  'tid_pos.dat.gz',
  'unk.dat.gz',
  'unk_char.dat.gz',
  'unk_compat.dat.gz',
  'unk_invoke.dat.gz',
  'unk_map.dat.gz',
  'unk_pos.dat.gz',
]

const KUROMOJI_RECORD_ALIGN_FILES = new Set(['tid.dat.gz', 'unk.dat.gz'])
const KUROMOJI_NULL_TERM_FILES = new Set(['tid_pos.dat.gz', 'unk_pos.dat.gz', 'unk_invoke.dat.gz'])
const KUROMOJI_UINT32_ALIGN_FILES = new Set(['tid_map.dat.gz', 'unk_map.dat.gz', 'unk_compat.dat.gz'])
const KUROMOJI_UNTOUCHED_FILES = new Set(['base.dat.gz', 'check.dat.gz', 'cc.dat.gz', 'unk_char.dat.gz'])
const KUROMOJI_RECORD_BYTES = 10
const KUROMOJI_HASH_PREFIX_LEN = 16

/**
 * Trims unused trailing zero padding from an uncompressed Kuromoji IPADIC buffer while
 * preserving the exact record alignment, 4-byte typed-array alignment, or null-terminator
 * contract expected by kuromoji's DictionaryLoader and src/features/reader/lib/lexicon.ts.
 */
export function trimKuromojiBuffer(filename, rawBuffer) {
  if (KUROMOJI_UNTOUCHED_FILES.has(filename)) {
    return rawBuffer
  }

  let lastNonZero = rawBuffer.length - 1
  while (lastNonZero >= 0 && rawBuffer[lastNonZero] === 0) {
    lastNonZero--
  }

  if (KUROMOJI_RECORD_ALIGN_FILES.has(filename)) {
    if (lastNonZero < 0) return rawBuffer.subarray(0, 0)
    const trimmedLen = Math.min(rawBuffer.length, Math.ceil((lastNonZero + 1) / KUROMOJI_RECORD_BYTES) * KUROMOJI_RECORD_BYTES)
    return rawBuffer.subarray(0, trimmedLen)
  }

  if (KUROMOJI_NULL_TERM_FILES.has(filename)) {
    if (lastNonZero < 0) return rawBuffer.subarray(0, Math.min(1, rawBuffer.length))
    // Keep one trailing 0x00 terminator byte for UTF-8 null-terminated strings.
    const trimmedLen = Math.min(rawBuffer.length, lastNonZero + 2)
    return rawBuffer.subarray(0, trimmedLen)
  }

  if (KUROMOJI_UINT32_ALIGN_FILES.has(filename)) {
    if (lastNonZero < 0) return rawBuffer.subarray(0, 0)
    const trimmedLen = Math.min(rawBuffer.length, Math.ceil((lastNonZero + 1) / 4) * 4)
    return rawBuffer.subarray(0, trimmedLen)
  }

  return rawBuffer
}

/**
 * Publishes trimmed Kuromoji IPADIC files under `<outDir>/<hash>/` alongside `<outDir>/manifest.json`.
 */
export function publishKuromojiDict(sourceDir, outDir, publicBasePath = '/reader/dict') {
  const prepared = []
  let rawBytesBefore = 0
  let rawBytesAfter = 0
  let gzBytesAfter = 0

  for (const filename of KUROMOJI_DICT_FILES) {
    const gzInput = readFileSync(join(sourceDir, filename))
    const rawInput = gunzipSync(gzInput)
    rawBytesBefore += rawInput.byteLength

    if (KUROMOJI_UNTOUCHED_FILES.has(filename)) {
      rawBytesAfter += rawInput.byteLength
      gzBytesAfter += gzInput.byteLength
      prepared.push({ filename, gzBytes: gzInput })
      continue
    }

    const trimmed = trimKuromojiBuffer(filename, rawInput)
    rawBytesAfter += trimmed.byteLength
    const gzOutput = trimmed.byteLength === rawInput.byteLength ? gzInput : gzipSync(trimmed, { level: 9 })
    gzBytesAfter += gzOutput.byteLength
    prepared.push({ filename, gzBytes: gzOutput })
  }

  const digest = createHash('sha256')
  for (const { filename, gzBytes } of prepared) {
    digest.update(filename)
    digest.update('\0')
    digest.update(gzBytes)
    digest.update('\0')
  }
  const hash = digest.digest('hex').slice(0, KUROMOJI_HASH_PREFIX_LEN)
  const normalizedBase = publicBasePath.replace(/\/+$/, '')
  const basePath = `${normalizedBase}/${hash}/`
  const versionDir = join(outDir, hash)

  mkdirSync(versionDir, { recursive: true })
  for (const { filename, gzBytes } of prepared) {
    writeFileSync(join(versionDir, filename), gzBytes)
  }

  const manifest = {
    schemaVersion: 1,
    hash,
    basePath,
    files: [...KUROMOJI_DICT_FILES],
  }
  const manifestTmp = join(outDir, `manifest.json.tmp.${process.pid}.${Date.now()}`)
  writeFileSync(manifestTmp, JSON.stringify(manifest) + '\n')
  renameSync(manifestTmp, join(outDir, 'manifest.json'))

  for (const entry of readdirSync(outDir)) {
    if (entry === hash || entry === 'manifest.json') continue
    rmSync(join(outDir, entry), { recursive: true, force: true })
  }

  return {
    manifest,
    versionDir,
    rawBytesBefore,
    rawBytesAfter,
    gzBytesAfter,
  }
}

const READER_DATA_HASH_PREFIX_LEN = 16

/**
 * Publishes generated reader JSON files under `<outDir>/<hash>/` alongside an atomic
 * `<outDir>/manifest.json` and deletes stale hash directories or legacy unhashed files.
 */
export function publishReaderData(files, outDir, publicBasePath = '/reader/data') {
  const entries = (Array.isArray(files) ? files : Object.entries(files).map(([path, content]) => ({ path, content })))
    .map(({ path, content }) => ({
      path: path.replace(/\\/g, '/').replace(/^\/+/, ''),
      content,
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const digest = createHash('sha256')
  for (const { path, content } of entries) {
    digest.update(path)
    digest.update('\0')
    digest.update(content)
    digest.update('\0')
  }
  const hash = digest.digest('hex').slice(0, READER_DATA_HASH_PREFIX_LEN)
  const normalizedBase = publicBasePath.replace(/\/+$/, '')
  const basePath = `${normalizedBase}/${hash}/`
  const versionDir = join(outDir, hash)

  mkdirSync(versionDir, { recursive: true })
  for (const { path, content } of entries) {
    const dest = join(versionDir, path)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, content)
  }

  const manifest = {
    schemaVersion: 1,
    hash,
    basePath,
  }
  const manifestTmp = join(outDir, `manifest.json.tmp.${process.pid}.${Date.now()}`)
  writeFileSync(manifestTmp, JSON.stringify(manifest) + '\n')
  renameSync(manifestTmp, join(outDir, 'manifest.json'))

  for (const entry of readdirSync(outDir)) {
    if (entry === hash || entry === 'manifest.json') continue
    rmSync(join(outDir, entry), { recursive: true, force: true })
  }

  return {
    manifest,
    versionDir,
  }
}

// The word and gloss files can be cached independently across deployments.
export function buildGlossArtifact(rawWords) {
  const original = rawWords.map((word) => word[2].map((sense) => sense[1]))
  const source = createHash('sha256').update(JSON.stringify(original)).digest('hex')
  return {
    source,
    json: JSON.stringify({ source, glosses: buildPreNormalizedGlosses(rawWords) }),
  }
}

const IME_JLPT_BONUS = { N5: 4000, N4: 3300, N3: 2600, N2: 1900, N1: 1200 }
const IME_COMMON_BONUS = 800

function kataToHira(s) {
  let out = ''
  let last = 0
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code >= 0x30a1 && code <= 0x30f6) {
      if (i > last) out += s.slice(last, i)
      out += String.fromCharCode(code - 0x60)
      last = i + 1
    }
  }
  if (last === 0) return s
  return last < s.length ? out + s.slice(last) : out
}

/**
 * Builds the deduplicated CommonWordTuple[] array using the exact rules of `commonWordTuples` in
 * `src/features/reader/lib/lexicon.ts`: `[surface, readingHira, bonus, noun]`.
 */
export function buildImeCommonTuples(rawWords) {
  const deduped = new Map()
  for (const [kanji, kana, senses, flags, jlpt] of rawWords) {
    const bonus = Object.hasOwn(IME_JLPT_BONUS, jlpt)
      ? IME_JLPT_BONUS[jlpt]
      : (flags & 1) === 1
        ? IME_COMMON_BONUS
        : 0
    if (!bonus || !kanji.length) continue
    const noun = senses.some(([pos]) => pos.includes('noun'))
    for (const reading of kana) {
      const hira = kataToHira(reading)
      for (const surface of kanji) {
        const k = `${surface}\t${hira}`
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
  return [...deduped.values()]
}

async function main() {
  const require = createRequire(import.meta.url)
  // Ported from Nihongo Rubi; output goes under public/reader so it doesn't mix with the practice data.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const out = join(root, 'public', 'reader', 'data')
  mkdirSync(out, { recursive: true })

  const dictResult = publishKuromojiDict(
    join(dirname(require.resolve('kuromoji/package.json')), 'dict'),
    join(root, 'public', 'reader', 'dict'),
  )
  console.log(
    `dict: ${dictResult.manifest.hash} (${(dictResult.rawBytesBefore / 1048576).toFixed(2)} MiB -> ${(dictResult.rawBytesAfter / 1048576).toFixed(2)} MiB raw, ${(dictResult.gzBytesAfter / 1048576).toFixed(2)} MiB gz)`,
  )

  const bundled = JSON.parse(readFileSync(require.resolve('kotobako-data/kotobako-static.json'), 'utf8'))
  const COMMON = 1

  // JLPT levels from the bundled lists, keyed by written form and reading.
  const jlpt = new Map()
  for (const v of bundled.datasets.vocab) {
    if (!v.jlpt) continue
    for (const w of [v.word, v.altWord]) if (w) jlpt.set(`${w}\t${v.reading}`, v.jlpt)
  }

  // Some JLPT list rows that kotobako-data could not match to a JMdict entry (ids vocab_waller_*) are
  // words the list writes in kana and JMdict in kanji: はく, N5, "to put on (items below your waist)",
  // is 履く. Each passes its level on to the one kanji word read the same way whose glosses share the
  // most words with it, unless that word has a level of its own.
  const UNMATCHED = 'vocab_waller_'
  const passedOn = new Map()
  const glossWords = (meanings) =>
    new Set(
      meanings
        .join(' ')
        .toLowerCase()
        .replace(/\([^)]*\)/g, ' ')
        .split(/[^a-z']+/)
        .filter(
          (w) => w.length > 2 && !['the', 'and', 'for', 'one', "one's", 'etc', 'something', 'someone'].includes(w),
        ),
    )
  const kanjiWords = new Map()
  for (const v of bundled.datasets.vocab) {
    if (v.id.startsWith(UNMATCHED) || v.word === v.reading) continue
    kanjiWords.set(v.reading, [...(kanjiWords.get(v.reading) ?? []), v])
  }
  for (const row of bundled.datasets.vocab) {
    if (!row.id.startsWith(UNMATCHED) || row.word !== row.reading || !row.jlpt) continue
    const want = glossWords(row.meanings)
    const [best, next] = (kanjiWords.get(row.reading) ?? [])
      .map((v) => ({ v, shared: [...glossWords(v.meanings)].filter((w) => want.has(w)).length }))
      .sort((a, b) => b.shared - a.shared)
    if (!best?.shared || next?.shared === best.shared || best.v.jlpt) continue
    passedOn.set(best.v.id, row.jlpt)
    for (const w of [best.v.word, best.v.altWord]) if (w) jlpt.set(`${w}\t${row.reading}`, row.jlpt)
    console.log(`jlpt: ${row.reading} (${row.jlpt}) → ${best.v.word}`)
  }
  const jlptOf = (kanji, kana) => {
    for (const r of kana) {
      for (const k of kanji.length ? kanji : [r]) {
        const level = jlpt.get(`${k}\t${r}`)
        if (level) return level
      }
    }
    return ''
  }

  function fromJMdict(path) {
    const { date, entries } = parseJMdict(decompressJMdict(path))
    return {
      source: `JMdict_e ${date} (EDRDG)`,
      words: entries.map((e) => [
        e.kanji,
        e.kana,
        e.senses.map((s) => [s.pos, s.gloss, s.notes]),
        e.common ? COMMON : 0,
        jlptOf(e.kanji, e.kana),
        ...(e.hidden.length ? [e.hidden] : []),
      ]),
    }
  }

  function fromBundled() {
    const seen = new Set()
    const words = []
    for (const v of bundled.datasets.vocab) {
      const kanji = [v.word, v.altWord].filter((w) => w && w !== v.reading)
      const key = [...kanji, v.reading, v.meanings.join('|')].join('\t')
      if (seen.has(key)) continue
      seen.add(key)
      const pos = v.pos ? v.pos.split(' · ').map((p) => POS_LABELS[p] ?? p) : []
      words.push([kanji, [v.reading], [[pos, v.meanings, []]], COMMON, v.jlpt ?? passedOn.get(v.id) ?? ''])
    }
    return { source: `JMdict common subset (jmdict-simplified ${bundled.version.split(' ')[0]})`, words }
  }

  const jmdictUrl = process.env.JMDICT_URL ?? DEFAULT_JMDICT_URL
  const jmdictSha256 = process.env.JMDICT_SHA256 ?? DEFAULT_JMDICT_SHA256
  const jmdictPath = process.env.JMDICT_PATH ?? join(root, 'data-src', 'reader', 'JMdict_e.gz')

  if (process.env.JMDICT_DOWNLOAD === '1') {
    try {
      await downloadJMdict({
        url: jmdictUrl,
        expectedSha256: jmdictSha256,
        destPath: jmdictPath,
      })
    } catch (err) {
      console.warn(`JMdict download failed (${err.cause?.message ?? err.message}); using what is available locally`)
    }
  }
  const { source, words } = existsSync(jmdictPath) ? fromJMdict(jmdictPath) : fromBundled()

  // Common words load first; the rest of JMdict streams in afterwards.
  const common = words.filter((w) => w[3] & COMMON)
  const rest = words.filter((w) => !(w[3] & COMMON))
  const commonGloss = buildGlossArtifact(common)
  const restGloss = buildGlossArtifact(rest)
  const { kanji } = bundled.datasets
  const STROKE_BUCKET_COUNT = 64

  const strokeBuckets = Array.from({ length: STROKE_BUCKET_COUNT }, () => ({}))
  for (const k of kanji) {
    const codePoint = k.char.codePointAt(0)
    if (codePoint === undefined) continue
    strokeBuckets[codePoint % STROKE_BUCKET_COUNT][k.char] = k.strokes
  }

  const dataFiles = [
    { path: 'words-common.json', content: JSON.stringify(common) },
    { path: 'words-rest.json', content: JSON.stringify(rest) },
    { path: 'gloss-common.json', content: commonGloss.json },
    { path: 'gloss-rest.json', content: restGloss.json },
    { path: 'ime-common.json', content: JSON.stringify(buildImeCommonTuples(common)) },
    {
      path: 'kanji.json',
      content: JSON.stringify(
        kanji.map((k) => [k.char, k.meanings, k.onyomi, k.kunyomi, k.strokeCount, k.grade, k.jlpt ?? '']),
      ),
    },
    ...strokeBuckets.map((bucketData, bucket) => ({
      path: `strokes/${bucket}.json`,
      content: JSON.stringify(bucketData),
    })),
    {
      path: 'meta.json',
      content: JSON.stringify({
        words: source,
        kanji: `KANJIDIC2 / KanjiVG (${bundled.version.split(' / ')[1]})`,
        restCount: rest.length,
        glossDigests: {
          common: commonGloss.source,
          rest: restGloss.source,
        },
      }),
    },
  ]

  const dataResult = publishReaderData(dataFiles, out)

  console.log(
    `data: ${dataResult.manifest.hash} (${common.length} common + ${rest.length} other words from ${source}; ${kanji.length} kanji)`,
  )
}

const isDirectRun =
  import.meta.main ?? (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))

if (isDirectRun) {
  await main()
}
