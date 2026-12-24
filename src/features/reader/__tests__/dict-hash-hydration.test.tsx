import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useEffect } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import ReaderLayout from '../../../../app/analyzer/layout'
import { ReaderDictHashHydrator } from '../components/ReaderDictHashHydrator'
import { readReaderDataHash, resolveReaderDataDir } from '../lib/data-manifest.server'
import { getConfiguredReaderDataHash, resetReaderDataHashForTests, setReaderDataHash } from '../lib/data-url'
import { readReaderDictHash } from '../lib/dict-manifest.server'
import { prepareConversion, resetTokenizerForTests, setReaderDictHash, warmUp } from '../lib/tokenizer'

describe('readReaderDictHash', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function writeTempManifest(contents: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'reader-dict-manifest-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'manifest.json')
    writeFileSync(filePath, contents, 'utf8')
    return filePath
  }

  it('returns the validated hash from a valid manifest file', () => {
    const filePath = writeTempManifest(JSON.stringify({ schemaVersion: 1, hash: '80af5953889e9bcc' }))
    expect(readReaderDictHash(filePath)).toBe('80af5953889e9bcc')
  })

  it('returns undefined when the manifest is missing, malformed, or has an invalid hash', () => {
    expect(readReaderDictHash(join(tmpdir(), 'nonexistent-reader-manifest-12345.json'))).toBeUndefined()
    expect(readReaderDictHash(writeTempManifest('{not valid json'))).toBeUndefined()
    expect(readReaderDictHash(writeTempManifest(JSON.stringify({ hash: '../etc/passwd' })))).toBeUndefined()
    expect(readReaderDictHash(writeTempManifest(JSON.stringify({ hash: 'short' })))).toBeUndefined()
    expect(readReaderDictHash(writeTempManifest(JSON.stringify({ hash: 12345678 })))).toBeUndefined()
  })

  it('matches public/reader/dict/manifest.json when generated', () => {
    const manifestPath = join(process.cwd(), 'public', 'reader', 'dict', 'manifest.json')
    const expected = existsSync(manifestPath)
      ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as { hash?: string }).hash
      : undefined
    expect(readReaderDictHash()).toBe(expected)
  })
})

describe('readReaderDataHash and resolveReaderDataDir', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function writeTempManifest(contents: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'reader-data-manifest-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'manifest.json')
    writeFileSync(filePath, contents, 'utf8')
    return filePath
  }

  it('returns the validated hash from a valid data manifest file', () => {
    const filePath = writeTempManifest(JSON.stringify({ schemaVersion: 1, hash: 'd5c9ddf26297121a' }))
    expect(readReaderDataHash(filePath)).toBe('d5c9ddf26297121a')
  })

  it('returns undefined when the data manifest is missing, malformed, or has an invalid hash', () => {
    expect(readReaderDataHash(join(tmpdir(), 'nonexistent-reader-data-manifest-12345.json'))).toBeUndefined()
    expect(readReaderDataHash(writeTempManifest('{not valid json'))).toBeUndefined()
    expect(readReaderDataHash(writeTempManifest(JSON.stringify({ hash: '../etc/passwd' })))).toBeUndefined()
    expect(readReaderDataHash(writeTempManifest(JSON.stringify({ hash: 'short' })))).toBeUndefined()
    expect(readReaderDataHash(writeTempManifest(JSON.stringify({ hash: 12345678 })))).toBeUndefined()
  })

  it('matches public/reader/data/manifest.json and resolves the hashed data directory when generated', () => {
    const manifestPath = join(process.cwd(), 'public', 'reader', 'data', 'manifest.json')
    const expected = existsSync(manifestPath)
      ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as { hash?: string }).hash
      : undefined
    expect(readReaderDataHash()).toBe(expected)
    const expectedDir = expected
      ? join(process.cwd(), 'public', 'reader', 'data', expected)
      : join(process.cwd(), 'public', 'reader', 'data')
    expect(resolveReaderDataDir()).toBe(expectedDir)
  })
})

describe('ReaderDictHashHydrator and ReaderLayout', () => {
  afterEach(() => {
    cleanup()
    resetTokenizerForTests()
    resetReaderDataHashForTests()
  })

  function withFakeWorker(run: (posted: Array<Record<string, unknown>>) => Promise<void>) {
    const prevWorker = globalThis.Worker
    const prevEnvHash = process.env.NEXT_PUBLIC_READER_DICT_HASH
    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    const prevHref = location.href
    const posted: Array<Record<string, unknown>> = []

    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null
      onerror: ((e: ErrorEvent) => void) | null = null
      onmessageerror: (() => void) | null = null
      postMessage(msg: Record<string, unknown>) {
        posted.push(msg)
        queueMicrotask(() => {
          this.onmessage?.({ data: { id: msg.id, tokens: [] } } as MessageEvent)
        })
      }
      terminate() {}
    }

    delete process.env.NEXT_PUBLIC_READER_DICT_HASH
    win.happyDOM?.setURL('http://localhost/analyzer')
    globalThis.Worker = FakeWorker as unknown as typeof Worker
    return run(posted).finally(() => {
      resetTokenizerForTests()
      if (prevEnvHash === undefined) delete process.env.NEXT_PUBLIC_READER_DICT_HASH
      else process.env.NEXT_PUBLIC_READER_DICT_HASH = prevEnvHash
      globalThis.Worker = prevWorker
      win.happyDOM?.setURL(prevHref)
    })
  }

  it('hydrates dictHash before sibling child effects invoke warmUp()', async () => {
    await withFakeWorker(async (posted) => {
      function ChildCaller() {
        useEffect(() => {
          void warmUp()
        }, [])
        return <div>ready</div>
      }

      const { container } = render(
        <>
          <ReaderDictHashHydrator dictHash="80af5953889e9bcc" />
          <ChildCaller />
        </>,
      )

      await waitFor(() => expect(posted).toHaveLength(1))
      expect(posted[0]?.dicPath).toBe('http://localhost/reader/dict/80af5953889e9bcc/')
      expect(posted[0]?.dictHash).toBe('80af5953889e9bcc')
      expect(container.innerHTML).toBe('<div>ready</div>')
    })
  })

  it('falls back to unhashed /reader/dict/ when hydrator or setter receives an invalid hash', async () => {
    await withFakeWorker(async (posted) => {
      setReaderDictHash('80af5953889e9bcc')
      setReaderDictHash('../invalid-hash')
      await warmUp()
      expect(posted).toHaveLength(1)
      expect(posted[0]?.dicPath).toBe('http://localhost/reader/dict/')
      expect('dictHash' in (posted[0] ?? {})).toBe(false)

      posted.length = 0
      resetTokenizerForTests()
      function ChildCaller() {
        useEffect(() => {
          void warmUp()
        }, [])
        return null
      }

      render(
        <>
          <ReaderDictHashHydrator dictHash="../invalid-hash" />
          <ChildCaller />
        </>,
      )

      await waitFor(() => expect(posted).toHaveLength(1))
      expect(posted[0]?.dicPath).toBe('http://localhost/reader/dict/')
      expect('dictHash' in (posted[0] ?? {})).toBe(false)
    })
  })

  it('hydrates the build-time manifest hash when rendered through ReaderLayout', async () => {
    await withFakeWorker(async (posted) => {
      const expectedHash = readReaderDictHash()
      function ChildCaller() {
        useEffect(() => {
          void warmUp()
        }, [])
        return <div>analyzer</div>
      }

      render(
        <ReaderLayout>
          <ChildCaller />
        </ReaderLayout>,
      )

      await waitFor(() => expect(posted).toHaveLength(1))
      if (expectedHash) {
        expect(posted[0]?.dicPath).toBe(`http://localhost/reader/dict/${expectedHash}/`)
        expect(posted[0]?.dictHash).toBe(expectedHash)
      } else {
        expect(posted[0]?.dicPath).toBe('http://localhost/reader/dict/')
        expect('dictHash' in (posted[0] ?? {})).toBe(false)
      }
      expect(getConfiguredReaderDataHash()).toBe(readReaderDataHash())
    })
  })

  it('hydrates dataHash before sibling child effects invoke prepareConversion() and rejects invalid hashes', async () => {
    await withFakeWorker(async (posted) => {
      function ChildCaller() {
        useEffect(() => {
          void prepareConversion()
        }, [])
        return <div>ready</div>
      }

      render(
        <>
          <ReaderDictHashHydrator dictHash="80af5953889e9bcc" dataHash="d5c9ddf26297121a" />
          <ChildCaller />
        </>,
      )

      await waitFor(() => expect(posted).toHaveLength(1))
      expect(posted[0]?.imeCommonUrl).toBe('http://localhost/reader/data/d5c9ddf26297121a/ime-common.json')

      setReaderDataHash('../invalid-hash')
      expect(getConfiguredReaderDataHash()).toBeUndefined()
    })
  })
})
