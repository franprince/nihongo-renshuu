import { afterEach, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { resolveReaderDataDir } from '../lib/data-manifest.server'
import type { RawWord } from '../lib/dictionary'
import { commonWords, commonWordsFromTuples, commonWordTuples, type CommonWordTuple } from '../lib/lexicon'
import {
  buildGlossArtifact,
  buildImeCommonTuples,
  buildPreNormalizedGlosses,
  DEFAULT_JMDICT_SHA256,
  DEFAULT_JMDICT_URL,
  decompressJMdict,
  downloadJMdict,
  KUROMOJI_DICT_FILES,
  normalizeExpectedSha256,
  normalizeGlossTrimmed,
  publishKuromojiDict,
  publishReaderData,
  readBoundedResponseBody,
  trimKuromojiBuffer,
  validateJMdictUrl,
  verifySha256,
} from '../../../../scripts/reader/build-data.mjs'

const tempDirs: string[] = []

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'jmdict-build-data-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('JMdict download security checks', () => {
  it('defaults to an HTTPS URL and a valid 64-char SHA-256 digest', () => {
    expect(validateJMdictUrl(DEFAULT_JMDICT_URL).protocol).toBe('https:')
    expect(normalizeExpectedSha256(DEFAULT_JMDICT_SHA256)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rejects non-HTTPS URLs before making any network request', async () => {
    const dir = makeTempDir()
    const destPath = join(dir, 'JMdict_e.gz')
    let called = false
    const fakeFetch = async () => {
      called = true
      return new Response('ok')
    }

    for (const badUrl of [
      'http://ftp.edrdg.org/pub/Nihongo/JMdict_e.gz',
      'ftp://ftp.edrdg.org/pub/Nihongo/JMdict_e.gz',
      'file:///etc/passwd',
      'not-a-url',
      '',
    ]) {
      await expect(
        downloadJMdict({
          url: badUrl,
          expectedSha256: DEFAULT_JMDICT_SHA256,
          destPath,
          fetchImpl: fakeFetch,
        }),
      ).rejects.toThrow()
    }
    expect(called).toBe(false)
    expect(existsSync(destPath)).toBe(false)
  })

  it('rejects HTTPS-to-HTTP redirect downgrades', async () => {
    const dir = makeTempDir()
    const destPath = join(dir, 'JMdict_e.gz')
    let calls = 0
    const fakeFetch = async () => {
      calls++
      return new Response(null, {
        status: 302,
        headers: { location: 'http://ftp.edrdg.org/pub/Nihongo/JMdict_e.gz' },
      })
    }

    await expect(
      downloadJMdict({
        url: 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz',
        expectedSha256: DEFAULT_JMDICT_SHA256,
        destPath,
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(/https:/)
    expect(calls).toBe(1)
    expect(existsSync(destPath)).toBe(false)
  })

  it('rejects missing or malformed expected SHA-256 before fetching', async () => {
    const dir = makeTempDir()
    const destPath = join(dir, 'JMdict_e.gz')
    let called = false
    const fakeFetch = async () => {
      called = true
      return new Response('ok')
    }

    for (const badDigest of ['', 'not-hex', 'abc123', 'g'.repeat(64)]) {
      await expect(
        downloadJMdict({
          url: 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz',
          expectedSha256: badDigest,
          destPath,
          fetchImpl: fakeFetch,
        }),
      ).rejects.toThrow(/SHA-256/)
    }
    expect(called).toBe(false)
  })

  it('fails closed on SHA-256 mismatch and preserves any existing local file', async () => {
    const dir = makeTempDir()
    const destPath = join(dir, 'JMdict_e.gz')
    const existing = Buffer.from('existing-valid-jmdict')
    writeFileSync(destPath, existing)

    const tampered = gzipSync('<JMdict><entry><sense><gloss>TAMPERED</gloss></sense></entry></JMdict>')
    const expectedDigest = createHash('sha256').update('different-content').digest('hex')

    const fakeFetch = async (_input: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      return new Response(tampered, { status: 200 })
    }

    await expect(
      downloadJMdict({
        url: 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz',
        expectedSha256: expectedDigest,
        destPath,
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(/SHA-256 mismatch/)

    expect(readFileSync(destPath)).toEqual(existing)
  })

  it('downloads and writes bytes when HTTPS, size, and SHA-256 all succeed', async () => {
    const dir = makeTempDir()
    const destPath = join(dir, 'nested', 'JMdict_e.gz')
    const payload = gzipSync('<JMdict></JMdict>')
    const expectedDigest = createHash('sha256').update(payload).digest('hex')

    let capturedSignal: AbortSignal | null | undefined
    const fakeFetch = async (_input: string, init?: RequestInit) => {
      capturedSignal = init?.signal
      return new Response(payload, {
        status: 200,
        headers: { 'content-length': String(payload.byteLength) },
      })
    }

    const result = await downloadJMdict({
      url: 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz',
      expectedSha256: expectedDigest.toUpperCase(),
      destPath,
      fetchImpl: fakeFetch,
    })

    expect(capturedSignal).toBeInstanceOf(AbortSignal)
    expect(result).toEqual({ bytes: payload.byteLength, sha256: expectedDigest })
    expect(readFileSync(destPath)).toEqual(payload)
  })

  it('rejects oversized compressed downloads via Content-Length and streaming cap', async () => {
    const headerRes = new Response(Buffer.alloc(16), {
      status: 200,
      headers: { 'content-length': '1024' },
    })
    await expect(readBoundedResponseBody(headerRes, 512)).rejects.toThrow(/exceeds maximum size/)

    const streamedRes = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(300))
          controller.enqueue(new Uint8Array(300))
          controller.close()
        },
      }),
      { status: 200 },
    )
    await expect(readBoundedResponseBody(streamedRes, 512)).rejects.toThrow(/exceeds maximum size/)
  })

  it('verifies matching SHA-256 digests and rejects mismatches', () => {
    const data = Buffer.from('hello jmdict')
    const digest = createHash('sha256').update(data).digest('hex')
    expect(verifySha256(data, digest)).toBe(digest)
    expect(() => verifySha256(data, '0'.repeat(64))).toThrow(/SHA-256 mismatch/)
  })

  it('rejects oversized gzip payloads via maxOutputLength and allows valid payloads', () => {
    const dir = makeTempDir()
    const bombPath = join(dir, 'bomb.gz')
    const validPath = join(dir, 'valid.gz')

    // Highly compressible 2 MiB payload (~2 KiB gzipped) exceeding a 64 KiB cap.
    writeFileSync(bombPath, gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x41)))
    expect(() => decompressJMdict(bombPath, 64 * 1024)).toThrow()

    const xml = '<JMdict></JMdict>'
    writeFileSync(validPath, gzipSync(xml))
    expect(decompressJMdict(validPath, 64 * 1024)).toBe(xml)
  })
})

describe('pre-normalized gloss builder', () => {
  const referenceNormalizeGlossTrimmed = (g: string) =>
    g.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/^\s*to\s+/, '').replace(/[^\p{L}\p{N}'-]+/gu, ' ').trim()

  it('normalizes English gloss strings identically to dictionary normalizeGloss rules', () => {
    const samples = [
      'to remember',
      '  TO   eat (food)  ',
      '(archaic) to run-fast, quickly!',
      "one's café (note)",
      '(only parenthetical)',
      '   ',
      'New Year / spring-time',
    ]
    for (const s of samples) {
      expect(normalizeGlossTrimmed(s)).toBe(referenceNormalizeGlossTrimmed(s))
    }
  })

  it('produces deterministic pre-normalized gloss arrays parallel to raw word tuples', () => {
    const rawWords: RawWord[] = [
      [['記憶'], ['きおく'], [[['noun'], ['(formal) Memory', 'to recall (something)'], []]], 1, 'N3'],
      [['食べる'], ['たべる'], [[['verb'], ['to eat', '(colloquial)'], []], [['verb'], ['to live on'], []]], 1, 'N5'],
    ]

    const first = buildPreNormalizedGlosses(rawWords)
    const second = buildPreNormalizedGlosses(rawWords)

    expect(first).toEqual([
      [['memory', 'recall']],
      [['eat', ''], ['live on']],
    ])
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
  })

  it('emits matching SHA-256 source digests in buildGlossArtifact and public/reader/data/meta.json', () => {
    const rawWords: RawWord[] = [
      [['記憶'], ['きおく'], [[['noun'], ['(formal) Memory', 'to recall (something)'], []]], 1, 'N3'],
      [['食べる'], ['たべる'], [[['verb'], ['to eat', '(colloquial)'], []]], 1, 'N5'],
    ]

    const artifact = buildGlossArtifact(rawWords)
    const expectedSource = createHash('sha256')
      .update(JSON.stringify(rawWords.map((word) => word[2].map((sense) => sense[1]))))
      .digest('hex')
    const parsed = JSON.parse(artifact.json) as { source: string; glosses: string[][][] }

    expect(artifact.source).toBe(expectedSource)
    expect(parsed.source).toBe(expectedSource)
    expect(parsed.glosses).toEqual(buildPreNormalizedGlosses(rawWords))

    const readerDataDir = resolveReaderDataDir()
    if (existsSync(join(readerDataDir, 'meta.json'))) {
      const meta = JSON.parse(readFileSync(join(readerDataDir, 'meta.json'), 'utf8')) as {
        glossDigests?: { common?: string; rest?: string }
      }
      const commonGloss = JSON.parse(readFileSync(join(readerDataDir, 'gloss-common.json'), 'utf8')) as { source: string }
      const restGloss = JSON.parse(readFileSync(join(readerDataDir, 'gloss-rest.json'), 'utf8')) as { source: string }

      expect(meta.glossDigests?.common).toBe(commonGloss.source)
      expect(meta.glossDigests?.rest).toBe(restGloss.source)
    }
  })
})

describe('Kuromoji dictionary trimming and manifest publishing', () => {
  it('preserves 10-byte record alignment, 4-byte alignment, null terminators, and untouched files', () => {
    // 10-byte record boundary for tid.dat.gz / unk.dat.gz
    const tid = Buffer.alloc(100)
    tid[0] = 1
    tid[17] = 0x42 // last non-zero byte at index 17 -> 18 bytes used -> rounds up to 20
    expect(trimKuromojiBuffer('tid.dat.gz', tid).byteLength).toBe(20)
    expect(trimKuromojiBuffer('unk.dat.gz', tid).byteLength).toBe(20)

    // Null-terminated strings for tid_pos.dat.gz / unk_pos.dat.gz / unk_invoke.dat.gz
    const pos = Buffer.concat([Buffer.from('猫,名詞', 'utf8'), Buffer.alloc(64)])
    const trimmedPos = trimKuromojiBuffer('tid_pos.dat.gz', pos)
    expect(trimmedPos.byteLength).toBe(Buffer.byteLength('猫,名詞', 'utf8') + 1)
    expect(trimmedPos[trimmedPos.byteLength - 1]).toBe(0)
    expect(trimKuromojiBuffer('unk_pos.dat.gz', pos).byteLength).toBe(trimmedPos.byteLength)
    expect(trimKuromojiBuffer('unk_invoke.dat.gz', pos).byteLength).toBe(trimmedPos.byteLength)

    // 4-byte boundary for tid_map.dat.gz / unk_map.dat.gz / unk_compat.dat.gz
    const map = Buffer.alloc(64)
    map[0] = 1
    map[9] = 7 // 10 bytes used -> rounds up to 12
    expect(trimKuromojiBuffer('tid_map.dat.gz', map).byteLength).toBe(12)
    expect(trimKuromojiBuffer('unk_map.dat.gz', map).byteLength).toBe(12)
    expect(trimKuromojiBuffer('unk_compat.dat.gz', map).byteLength).toBe(12)

    // Untouched files keep trailing zeros intact
    const untouched = Buffer.alloc(32)
    untouched[0] = 5
    for (const file of ['base.dat.gz', 'check.dat.gz', 'cc.dat.gz', 'unk_char.dat.gz']) {
      expect(trimKuromojiBuffer(file, untouched).byteLength).toBe(32)
    }
  })

  it('publishes deterministic content-hashed files and manifest.json and prunes stale entries', () => {
    const srcDir = makeTempDir()
    const outDir = makeTempDir()
    for (const file of KUROMOJI_DICT_FILES) {
      const payload = Buffer.alloc(128)
      payload[0] = 1
      payload[5] = 0x61
      writeFileSync(join(srcDir, file), gzipSync(payload))
    }

    // Seed a stale legacy file and stale hash directory to confirm cleanup.
    writeFileSync(join(outDir, 'base.dat.gz'), 'legacy')
    const first = publishKuromojiDict(srcDir, outDir)
    const second = publishKuromojiDict(srcDir, outDir)

    expect(first.manifest).toEqual(second.manifest)
    expect(first.manifest.schemaVersion).toBe(1)
    expect(first.manifest.hash).toMatch(/^[a-f0-9]{16}$/)
    expect(first.manifest.basePath).toBe(`/reader/dict/${first.manifest.hash}/`)
    expect(first.manifest.files).toEqual(KUROMOJI_DICT_FILES)
    expect(first.rawBytesAfter).toBeLessThan(first.rawBytesBefore)
    expect(existsSync(join(outDir, 'base.dat.gz'))).toBe(false)
    expect(existsSync(join(outDir, 'manifest.json'))).toBe(true)

    for (const file of KUROMOJI_DICT_FILES) {
      const gz = readFileSync(join(outDir, first.manifest.hash, file))
      const inflated = gunzipSync(gz)
      expect(inflated.byteLength).toBeGreaterThan(0)
    }
  })

  it('publishes deterministic content-hashed reader data files, stroke shards, and manifest.json and prunes stale entries', () => {
    const outDir = makeTempDir()
    writeFileSync(join(outDir, 'words-common.json'), 'legacy')
    const staleDir = join(outDir, '0000000000000000')
    rmSync(staleDir, { recursive: true, force: true })

    const files = [
      { path: 'strokes/0.json', content: JSON.stringify({ 一: ['M0 0'] }) },
      { path: 'meta.json', content: JSON.stringify({ words: 'test', kanji: 'test' }) },
      { path: 'words-common.json', content: JSON.stringify([]) },
    ]
    const first = publishReaderData(files, outDir)
    const second = publishReaderData([...files].reverse(), outDir)

    expect(first.manifest).toEqual(second.manifest)
    expect(first.manifest.schemaVersion).toBe(1)
    expect(first.manifest.hash).toMatch(/^[a-f0-9]{16}$/)
    expect(first.manifest.basePath).toBe(`/reader/data/${first.manifest.hash}/`)
    expect(existsSync(join(outDir, 'words-common.json'))).toBe(false)
    expect(existsSync(join(outDir, 'manifest.json'))).toBe(true)
    expect(JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))).toEqual(first.manifest)
    expect(readFileSync(join(outDir, first.manifest.hash, 'strokes', '0.json'), 'utf8')).toBe('{"一":["M0 0"]}')

    // Publishing updated data produces a new hash and removes the previous hash directory.
    const updated = publishReaderData(
      [
        ...files.slice(0, 2),
        { path: 'words-common.json', content: JSON.stringify([[['猫'], ['ねこ'], [], 1, 'N5']]) },
      ],
      outDir,
    )
    expect(updated.manifest.hash).not.toBe(first.manifest.hash)
    expect(existsSync(join(outDir, first.manifest.hash))).toBe(false)
    expect(existsSync(join(outDir, updated.manifest.hash, 'words-common.json'))).toBe(true)
  })
})

describe('prebuilt IME common tuples builder', () => {
  it('deduplicates, normalizes katakana readings, and merges bonus/noun identically to commonWordTuples', () => {
    const rawWords: RawWord[] = [
      [['漢字'], ['カンジ'], [[['noun'], ['kanji'], []]], 1, 'N5'],
      [['漢字'], ['かんじ'], [[['verb'], ['feeling'], []]], 1, 'N3'],
      [['食べる'], ['たべる'], [[['ichidan verb'], ['to eat'], []]], 1, ''],
      [['食べる'], ['たべる'], [[['noun'], ['eating'], []]], 1, 'N4'],
      [[], ['とても'], [[['adverb'], ['very'], []]], 1, 'N5'],
      [['稀語'], ['まれご'], [[['noun'], ['rare word'], []]], 0, ''],
    ]

    expect(buildImeCommonTuples(rawWords)).toEqual(commonWordTuples(rawWords))
    expect(buildImeCommonTuples(rawWords)).toEqual([
      ['漢字', 'かんじ', 4000, true],
      ['食べる', 'たべる', 3300, true],
    ])
  })

  it('matches commonWordTuples and generated ime-common.json across public/reader/data/words-common.json', () => {
    const readerDataDir = resolveReaderDataDir()
    const rawCommon = JSON.parse(readFileSync(join(readerDataDir, 'words-common.json'), 'utf8')) as RawWord[]
    const expected = commonWordTuples(rawCommon)
    const built = buildImeCommonTuples(rawCommon)
    const emitted = JSON.parse(readFileSync(join(readerDataDir, 'ime-common.json'), 'utf8')) as CommonWordTuple[]

    expect(built).toEqual(expected)
    expect(emitted).toEqual(expected)
    expect(commonWordsFromTuples(emitted)).toEqual(commonWords(rawCommon))
    expect(emitted).toHaveLength(18_477)
  })
})
