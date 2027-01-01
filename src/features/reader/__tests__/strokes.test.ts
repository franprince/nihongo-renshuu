import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { readReaderDataHash, resolveReaderDataDir } from '../lib/data-manifest.server'
import { resetReaderDataHashForTests, setReaderDataHash } from '../lib/data-url'
import { clearStrokeCache, getStrokes, strokeBucketFor } from '../lib/dictionary'

const SAMPLE_DATA_HASH = 'd5c9ddf26297121a'
const originalFetch = globalThis.fetch

const mockFetch = (fn: (input: string | URL | Request) => Promise<Response>) => {
  globalThis.fetch = fn as unknown as typeof fetch
}

afterEach(() => {
  globalThis.fetch = originalFetch
  clearStrokeCache()
  resetReaderDataHashForTests()
})

describe('getStrokes', () => {
  it('routes characters to deterministic codePointAt(0) % 64 bucket URLs', async () => {
    setReaderDataHash(SAMPLE_DATA_HASH)
    const requested: string[] = []
    mockFetch(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requested.push(url)
      return new Response(JSON.stringify({ 私: ['M1 1'], 日: ['M2 2'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const watashiBucket = '私'.codePointAt(0)! % 64
    const hiBucket = '日'.codePointAt(0)! % 64
    expect(strokeBucketFor('私')).toBe(watashiBucket)
    expect(strokeBucketFor('日')).toBe(hiBucket)
    expect(watashiBucket).not.toBe(hiBucket)

    expect(await getStrokes('私')).toEqual(['M1 1'])
    expect(await getStrokes('日')).toEqual(['M2 2'])
    expect(requested).toEqual([
      `/reader/data/${SAMPLE_DATA_HASH}/strokes/${watashiBucket}.json`,
      `/reader/data/${SAMPLE_DATA_HASH}/strokes/${hiBucket}.json`,
    ])
  })

  it('falls back to /reader/data/manifest.json when dataHash is not hydrated', async () => {
    const requested: string[] = []
    mockFetch(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requested.push(url)
      if (url.endsWith('/reader/data/manifest.json')) {
        return new Response(JSON.stringify({ schemaVersion: 1, hash: SAMPLE_DATA_HASH }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ 私: ['M1 1'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const watashiBucket = '私'.codePointAt(0)! % 64
    expect(await getStrokes('私')).toEqual(['M1 1'])
    expect(requested).toHaveLength(2)
    expect(requested[0]).toMatch(/\/reader\/data\/manifest\.json$/)
    expect(requested[1]).toBe(`/reader/data/${SAMPLE_DATA_HASH}/strokes/${watashiBucket}.json`)
  })

  it('deduplicates concurrent in-flight and repeated lookups for the same bucket', async () => {
    setReaderDataHash(SAMPLE_DATA_HASH)
    // '一' (U+4E00, 19968 % 64 === 0) and '互' (U+4E92) — construct two chars guaranteed in the same bucket:
    const charA = '私'
    const charB = String.fromCodePoint(charA.codePointAt(0)! + 64)
    expect(strokeBucketFor(charA)).toBe(strokeBucketFor(charB))

    let resolveFetch!: (res: Response) => void
    let fetchCalls = 0
    mockFetch(() => {
      fetchCalls += 1
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    })

    const p1 = getStrokes(charA)
    const p2 = getStrokes(charB)
    const p3 = getStrokes(charA)
    expect(fetchCalls).toBe(1)

    resolveFetch(
      new Response(JSON.stringify({ [charA]: ['M10 10'], [charB]: ['M20 20'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    expect(await Promise.all([p1, p2, p3])).toEqual([['M10 10'], ['M20 20'], ['M10 10']])
    // Subsequent lookup after resolution still hits the in-memory cache.
    expect(await getStrokes(charB)).toEqual(['M20 20'])
    expect(fetchCalls).toBe(1)
  })

  it('clears failed bucket promises from cache so a later lookup can retry', async () => {
    setReaderDataHash(SAMPLE_DATA_HASH)
    let attempt = 0
    mockFetch(async () => {
      attempt += 1
      if (attempt === 1) {
        return new Response('Server Error', { status: 500 })
      }
      if (attempt === 2) {
        throw new Error('Network down')
      }
      return new Response(JSON.stringify({ 本: ['M3 3'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    await expect(getStrokes('本')).rejects.toThrow(/500/)
    await expect(getStrokes('本')).rejects.toThrow('Network down')
    expect(await getStrokes('本')).toEqual(['M3 3'])
    expect(attempt).toBe(3)
    // Now cached after recovery.
    expect(await getStrokes('本')).toEqual(['M3 3'])
    expect(attempt).toBe(3)
  })

  it('returns undefined for unknown characters, empty strings, and prototype keys', async () => {
    setReaderDataHash(SAMPLE_DATA_HASH)
    let fetchCalls = 0
    mockFetch(async () => {
      fetchCalls += 1
      return new Response(JSON.stringify({ 私: ['M1 1'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    expect(await getStrokes('')).toBeUndefined()
    expect(fetchCalls).toBe(0)

    expect(await getStrokes('あ')).toBeUndefined()
    expect(await getStrokes('toString')).toBeUndefined()
    expect(fetchCalls).toBe(2)
  })

  it('resolves every joyo kanji in kanji.json to the exact source stroke paths across 64 generated buckets', async () => {
    const dataDir = resolveReaderDataDir()
    const dataHash = readReaderDataHash()
    expect(dataHash).toMatch(/^[a-f0-9]{16}$/)
    setReaderDataHash(dataHash)
    const strokesDir = join(dataDir, 'strokes')

    expect(existsSync(join(dataDir, 'strokes.json'))).toBe(false)
    expect(existsSync(strokesDir)).toBe(true)

    const bucketFiles = readdirSync(strokesDir).sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
    expect(bucketFiles).toHaveLength(64)
    expect(bucketFiles).toEqual(Array.from({ length: 64 }, (_, i) => `${i}.json`))

    const require = createRequire(import.meta.url)
    const bundled = JSON.parse(readFileSync(require.resolve('kotobako-data/kotobako-static.json'), 'utf8')) as {
      datasets: { kanji: Array<{ char: string; strokes: string[] }> }
    }
    const expectedByChar = new Map(bundled.datasets.kanji.map((k) => [k.char, k.strokes]))
    const kanjiRows = JSON.parse(readFileSync(join(dataDir, 'kanji.json'), 'utf8')) as Array<[string, ...unknown[]]>
    expect(kanjiRows).toHaveLength(2136)

    mockFetch(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const rel = url.replace(new RegExp(`^/reader/data/${dataHash}/`), '')
      const content = readFileSync(join(dataDir, rel), 'utf8')
      return new Response(content, { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

    for (const [char] of kanjiRows) {
      const strokes = await getStrokes(char)
      expect(strokes).toEqual(expectedByChar.get(char))
    }
  })
})
