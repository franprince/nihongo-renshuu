import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { IpadicFeatures } from 'kuromoji'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import { LyricsView } from '../components/LyricsView'
import type { ReadingLine, Segment } from '../lib/analyze'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import { resetTokenizerForTests } from '../lib/tokenizer'
import * as translate from '../lib/translate'
import ReaderApp from '../reader-app'
import { vi } from './vi'

const LYRICS_TEXT = '本を読む\n猫を見る'

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>
        <main id="main-content" tabIndex={-1}>
          {children}
        </main>
      </LiveAnnouncerProvider>
    </I18nProvider>
  )
}

function makeToken(
  surface: string,
  pos: string,
  reading: string,
  basic = surface,
  detail = '一般',
): IpadicFeatures {
  return {
    word_id: 1,
    word_type: 'KNOWN',
    word_position: 1,
    surface_form: surface,
    pos,
    pos_detail_1: detail,
    pos_detail_2: '*',
    pos_detail_3: '*',
    conjugated_type: '*',
    conjugated_form: '*',
    basic_form: basic,
    reading,
    pronunciation: reading,
  }
}

function tokenizeFixture(text: string): IpadicFeatures[] {
  if (text.includes('\n')) {
    return [
      makeToken('本', '名詞', 'ホン'),
      makeToken('を', '助詞', 'ヲ', 'を', '格助詞'),
      makeToken('読む', '動詞', 'ヨム', '読む', '自立'),
      makeToken('\n', '記号', '\n', '\n', '空白'),
      makeToken('猫', '名詞', 'ネコ'),
      makeToken('を', '助詞', 'ヲ', 'を', '格助詞'),
      makeToken('見る', '動詞', 'ミル', '見る', '自立'),
    ]
  }
  return [
    makeToken('本', '名詞', 'ホン'),
    makeToken('を', '助詞', 'ヲ', 'を', '格助詞'),
    makeToken('読む', '動詞', 'ヨム', '読む', '自立'),
  ]
}

const CORE_WORDS: dictionary.RawWord[] = [
  [['本'], ['ほん'], [[['noun'], ['book'], []]], 1, 'N5'],
  [['読む'], ['よむ'], [[['godan verb'], ['to read'], []]], 1, 'N5'],
  [['猫'], ['ねこ'], [[['noun'], ['cat'], []]], 1, 'N5'],
  [['見る'], ['みる'], [[['ichidan verb'], ['to see'], []]], 1, 'N5'],
]

const CORE_KANJI = [
  ['本', ['book', 'origin'], ['ホン'], ['もと'], 5, 1, 'N5'],
  ['読', ['read'], ['ドク'], ['よ.む'], 14, 2, 'N5'],
  ['猫', ['cat'], ['ビョウ'], ['ねこ'], 11, null, 'N3'],
  ['見', ['see'], ['ケン'], ['み.る'], 7, 1, 'N5'],
]

const META: dictionary.Meta = { words: 'test-words', kanji: 'test-kanji' }

class MockWorker {
  onmessage: ((e: MessageEvent) => void) | null = null
  postMessage(msg: { id: number; text?: string }) {
    const tokens = msg.text ? tokenizeFixture(msg.text) : undefined
    queueMicrotask(() => {
      this.onmessage?.({ data: { id: msg.id, tokens } } as MessageEvent)
    })
  }
}

function createMatchMediaController(initialWide: boolean) {
  let isWide = initialWide
  const listeners = new Set<(event: MediaQueryListEvent) => void>()
  const mm = ((query: string) => ({
    get matches() {
      return query.includes('1024') ? isWide : false
    },
    media: query,
    onchange: null,
    addListener: (cb: (event: MediaQueryListEvent) => void) => listeners.add(cb),
    removeListener: (cb: (event: MediaQueryListEvent) => void) => listeners.delete(cb),
    addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => listeners.add(cb),
    removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => listeners.delete(cb),
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  vi.stubGlobal('matchMedia', mm)
  window.matchMedia = mm
  return {
    setWide(next: boolean) {
      isWide = next
      for (const listener of listeners) {
        listener({ matches: next } as MediaQueryListEvent)
      }
    },
  }
}

function stubReaderFetch() {
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('words-common.json')) return new Response(JSON.stringify(CORE_WORDS))
    if (url.endsWith('kanji.json')) return new Response(JSON.stringify(CORE_KANJI))
    if (url.endsWith('meta.json')) return new Response(JSON.stringify(META))
    if (url.endsWith('words-rest.json')) return new Response('[]')
    if (url.endsWith('strokes.json')) return new Response('{}')
    if (url.includes('/api/reader/languages')) {
      return new Response(JSON.stringify({ languages: [], detected: 'EN-US', configured: false }))
    }
    return new Response(JSON.stringify({ text: 'Read a book', provider: 'DeepL' }))
  }) as typeof fetch)
}

function makeWordSegment(index: number, surface: string, reading: string, romaji: string): Segment {
  return {
    type: 'word',
    index,
    surface,
    base: surface,
    reading,
    romaji,
    furigana: [{ text: surface, rt: reading }],
    posLabel: 'noun',
    parts: [],
    entries: [],
  }
}

function LyricsCloseHarness({ removeLinesOnClose = false }: { removeLinesOnClose?: boolean }) {
  const initialLines = useMemo<ReadingLine[]>(
    () => [
      {
        text: '本読む',
        segments: [
          makeWordSegment(0, '本', 'ほん', 'hon'),
          makeWordSegment(1, '読む', 'よむ', 'yomu'),
        ],
      },
      {
        text: '猫見る',
        segments: [
          makeWordSegment(2, '猫', 'ねこ', 'neko'),
          makeWordSegment(3, '見る', 'みる', 'miru'),
        ],
      },
    ],
    [],
  )
  const [lines, setLines] = useState<ReadingLine[]>(initialLines)
  const [selected, setSelected] = useState<number | undefined>(2)
  const [options, setOptions] = useState({ furigana: true, romaji: true })
  const language = useMemo(
    () => ({ languages: [], choice: { mode: 'auto' as const }, onChoice: () => {} }),
    [],
  )
  const handleSelect = useCallback(
    (index: number) => {
      setSelected((current) => {
        const closing = current === index
        if (closing && removeLinesOnClose) {
          setLines([])
        }
        return closing ? undefined : index
      })
    },
    [removeLinesOnClose],
  )
  const handleKanji = useCallback(() => {}, [])

  return (
    <div>
      <button type="button">External action</button>
      <LyricsView
        text={lines.map((line) => line.text).join('\n')}
        lines={lines}
        options={options}
        onOptions={setOptions}
        language={language}
        selected={selected}
        onSelect={handleSelect}
        onKanji={handleKanji}
      />
    </div>
  )
}

describe('LyricsView close word details focus handoff', () => {
  beforeEach(() => {
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/analyzer')
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    sessionStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('returns focus to the originating word button when Close word details is activated from inside the panel', async () => {
    render(<LyricsCloseHarness />, { wrapper: Wrapper })

    const closeBtn = screen.getByRole('button', { name: 'Close word details' })
    const originatingWordBtn = document.querySelector<HTMLButtonElement>('button[data-word-index="2"]')
    expect(originatingWordBtn).not.toBeNull()
    expect(originatingWordBtn).toHaveAttribute('aria-pressed', 'true')

    closeBtn.focus()
    fireEvent.click(closeBtn)

    expect(screen.queryByRole('button', { name: 'Close word details' })).toBeNull()
    await waitFor(() => {
      expect(document.activeElement === originatingWordBtn).toBe(true)
    })
    expect(originatingWordBtn).toHaveAttribute('aria-pressed', 'false')
  })

  it('does not steal focus when focus was outside the word details panel', async () => {
    render(<LyricsCloseHarness />, { wrapper: Wrapper })

    const externalBtn = screen.getByRole('button', { name: 'External action' })
    externalBtn.focus()

    const closeBtn = screen.getByRole('button', { name: 'Close word details' })
    fireEvent.click(closeBtn)

    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(document.activeElement === externalBtn).toBe(true)
  })

  it('falls back to #main-content when the originating word button is gone after closing', async () => {
    render(<LyricsCloseHarness removeLinesOnClose />, { wrapper: Wrapper })

    const closeBtn = screen.getByRole('button', { name: 'Close word details' })
    closeBtn.focus()
    fireEvent.click(closeBtn)

    const main = document.getElementById('main-content')
    await waitFor(() => {
      expect(document.activeElement === main).toBe(true)
    })
  })
})

describe('ReaderApp desktop kanji panel focus handoff', () => {
  beforeEach(() => {
    resetTokenizerForTests()
    dictionary.resetDictionary()
    languages.resetLanguageCacheForTests()
    translate.resetTranslateCacheForTests()
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/analyzer')
    localStorage.clear()
    sessionStorage.clear()
    vi.stubGlobal('Worker', MockWorker)
    stubReaderFetch()
  })

  afterEach(() => {
    cleanup()
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/')
    localStorage.clear()
    sessionStorage.clear()
    languages.resetLanguageCacheForTests()
    translate.resetTranslateCacheForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  afterAll(() => {
    resetTokenizerForTests()
    dictionary.resetDictionary()
  })

  it('hands focus between Hide kanji panel and Show kanji panel without stealing focus on openKanji or resize', async () => {
    const mm = createMatchMediaController(true)
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent(LYRICS_TEXT)}`)

    render(<ReaderApp title="Reader" />, { wrapper: Wrapper })

    await screen.findByRole('list', { name: 'Lyrics' })
    const hideBtn = await screen.findByRole('button', { name: 'Hide kanji panel' })

    // Initial hydration must not steal focus onto Hide kanji panel
    expect(document.activeElement === hideBtn).toBe(false)

    // Hide kanji panel -> focus moves to Show kanji panel
    hideBtn.focus()
    await act(async () => {
      fireEvent.click(hideBtn)
    })
    const showBtn = await screen.findByRole('button', { name: 'Show kanji panel' })
    expect(screen.queryByRole('complementary', { name: 'Kanji' })).toBeNull()
    expect(document.activeElement === showBtn).toBe(true)

    // Show kanji panel -> focus moves to Hide kanji panel
    await act(async () => {
      fireEvent.click(showBtn)
    })
    const reopenedHideBtn = await screen.findByRole('button', { name: 'Hide kanji panel' })
    expect(screen.queryByRole('button', { name: 'Show kanji panel' })).toBeNull()
    expect(document.activeElement === reopenedHideBtn).toBe(true)

    // Hide again, then open a word card and click its kanji chip (openKanji): must NOT steal focus to Hide kanji panel
    await act(async () => {
      fireEvent.click(reopenedHideBtn)
    })
    await screen.findByRole('button', { name: 'Show kanji panel' })

    const catWordBtn = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('猫'))
    expect(catWordBtn).toBeDefined()
    await act(async () => {
      fireEvent.click(catWordBtn!)
    })

    const kanjiChip = await screen.findByRole('button', { name: '猫 cat' })
    kanjiChip.focus()
    await act(async () => {
      fireEvent.click(kanjiChip)
    })
    const hideBtnAfterOpenKanji = await screen.findByRole('button', { name: 'Hide kanji panel' })
    expect(document.activeElement === hideBtnAfterOpenKanji).toBe(false)

    // Viewport resize (wide true -> false -> true) must not steal focus
    const textarea = screen.getByLabelText('Text to read')
    textarea.focus()
    await act(async () => {
      mm.setWide(false)
    })
    await act(async () => {
      mm.setWide(true)
    })
    // Radix restores focus asynchronously as the narrow-screen dialog unmounts.
    await waitFor(() => expect(document.activeElement === textarea).toBe(true))
  })
})
