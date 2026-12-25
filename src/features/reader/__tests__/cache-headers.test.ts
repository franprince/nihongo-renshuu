import { describe, expect, it } from 'bun:test'
import nextConfig from '../../../../next.config.mjs'

const DICT_SOURCE = '/reader/dict/:hash([a-f0-9]{8,64})/:file([^/]+\\.dat\\.gz)'
const DICT_MANIFEST_SOURCE = '/reader/dict/manifest.json'
const DATA_SOURCE = '/reader/data/:hash([a-f0-9]{8,64})/:file(.*\\.json)'
const DATA_MANIFEST_SOURCE = '/reader/data/manifest.json'
const SAMPLE_DICT_HASH = '80af5953889e9bcc'
const SAMPLE_DATA_HASH = 'd5c9ddf26297121a'

const DICT_FILES = [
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

const DATA_FILES = [
  'words-common.json',
  'words-rest.json',
  'gloss-common.json',
  'gloss-rest.json',
  'ime-common.json',
  'kanji.json',
  'strokes/0.json',
  'strokes/63.json',
  'meta.json',
]

/** Compile a Next.js `:param(pattern)` header source into a full-path RegExp. */
function compileSource(source: string): RegExp {
  const regexBody = source.replace(/:[A-Za-z0-9_]+\(([^)]+)\)/g, '($1)')
  return new RegExp(`^${regexBody}$`)
}

describe('next.config.mjs Cache-Control header rules', () => {
  it('defines immutable Cache-Control on hashed reader dict/data assets and no-cache on manifest.json', async () => {
    expect(typeof nextConfig.headers).toBe('function')
    const rules = await nextConfig.headers!()

    const dictRule = rules.find((rule) => rule.source === DICT_SOURCE)
    expect(dictRule).toBeDefined()
    expect(dictRule?.headers).toContainEqual({
      key: 'Cache-Control',
      value: 'public, max-age=31536000, immutable',
    })

    const manifestRule = rules.find((rule) => rule.source === DICT_MANIFEST_SOURCE)
    expect(manifestRule).toBeDefined()
    expect(manifestRule?.headers).toContainEqual({
      key: 'Cache-Control',
      value: 'no-cache',
    })

    const dataRule = rules.find((rule) => rule.source === DATA_SOURCE)
    expect(dataRule).toBeDefined()
    expect(dataRule?.headers).toContainEqual({
      key: 'Cache-Control',
      value: 'public, max-age=31536000, immutable',
    })

    const dataManifestRule = rules.find((rule) => rule.source === DATA_MANIFEST_SOURCE)
    expect(dataManifestRule).toBeDefined()
    expect(dataManifestRule?.headers).toContainEqual({
      key: 'Cache-Control',
      value: 'no-cache',
    })
  })

  it('preserves existing wordset and kanji Cache-Control rules', async () => {
    const rules = await nextConfig.headers!()

    expect(rules).toContainEqual({
      source: '/wordsets/:asset((?:en|es)(?:-mobile)?-[a-f0-9]{64}\\.json)',
      headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
    })
    expect(rules).toContainEqual({
      source: '/wordsets/:asset((?:en|es)(?:-mobile)?-[a-f0-9]{64}\\.bin)',
      headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
    })
    expect(rules).toContainEqual({
      source: '/wordsets/manifest.json',
      headers: [{ key: 'Cache-Control', value: 'no-cache' }],
    })
    expect(rules).toContainEqual({
      source: '/kanji-n:level([1-5]).json',
      headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }],
    })
  })

  it('matches all static reader assets and excludes dynamic /api/reader/* routes', async () => {
    const rules = await nextConfig.headers!()
    const dictRule = rules.find((rule) => rule.source === DICT_SOURCE)
    const manifestRule = rules.find((rule) => rule.source === DICT_MANIFEST_SOURCE)
    const dataRule = rules.find((rule) => rule.source === DATA_SOURCE)
    const dataManifestRule = rules.find((rule) => rule.source === DATA_MANIFEST_SOURCE)

    expect(dictRule).toBeDefined()
    expect(manifestRule).toBeDefined()
    expect(dataRule).toBeDefined()
    expect(dataManifestRule).toBeDefined()

    const dictMatcher = compileSource(dictRule!.source)
    const manifestMatcher = compileSource(manifestRule!.source)
    const dataMatcher = compileSource(dataRule!.source)
    const dataManifestMatcher = compileSource(dataManifestRule!.source)

    for (const file of DICT_FILES) {
      const hashedPath = `/reader/dict/${SAMPLE_DICT_HASH}/${file}`
      expect(dictMatcher.test(hashedPath)).toBe(true)
      expect(manifestMatcher.test(hashedPath)).toBe(false)
      expect(dataMatcher.test(hashedPath)).toBe(false)
      expect(dataManifestMatcher.test(hashedPath)).toBe(false)
    }

    expect(manifestMatcher.test('/reader/dict/manifest.json')).toBe(true)
    expect(dictMatcher.test('/reader/dict/manifest.json')).toBe(false)

    for (const file of DATA_FILES) {
      const hashedPath = `/reader/data/${SAMPLE_DATA_HASH}/${file}`
      expect(dataMatcher.test(hashedPath)).toBe(true)
      expect(dataManifestMatcher.test(hashedPath)).toBe(false)
      expect(dictMatcher.test(hashedPath)).toBe(false)
    }

    expect(dataManifestMatcher.test('/reader/data/manifest.json')).toBe(true)
    expect(dataMatcher.test('/reader/data/manifest.json')).toBe(false)

    for (const apiPath of [
      '/api/reader/languages',
      '/api/reader/locale',
      '/api/reader/translate',
      '/api/reader/spotify',
      '/reader/dict/base.dat.gz',
      `/reader/dict/${SAMPLE_DICT_HASH}/base.json`,
      '/reader/dict/not-a-hash/base.dat.gz',
      '/reader/data/kanji.json',
      '/reader/data/strokes/0.json',
      '/reader/data/not-a-hash/kanji.json',
      `/reader/data/${SAMPLE_DATA_HASH}/notes.txt`,
      '/reader/data/notes.txt',
    ]) {
      expect(dictMatcher.test(apiPath)).toBe(false)
      expect(manifestMatcher.test(apiPath)).toBe(false)
      expect(dataMatcher.test(apiPath)).toBe(false)
      expect(dataManifestMatcher.test(apiPath)).toBe(false)
    }
  })
})
