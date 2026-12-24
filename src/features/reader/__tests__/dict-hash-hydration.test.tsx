import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useEffect } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import ReaderLayout from '../../../../app/analyzer/layout'
import { ReaderDictHashHydrator } from '../components/ReaderDictHashHydrator'
import { readReaderDictHash } from '../lib/dict-manifest.server'
import { resetTokenizerForTests, setReaderDictHash, warmUp } from '../lib/tokenizer'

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

describe('ReaderDictHashHydrator and ReaderLayout', () => {
  afterEach(() => {
    cleanup()
    resetTokenizerForTests()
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
    })
  })
})
