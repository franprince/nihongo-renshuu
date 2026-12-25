import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { IpadicFeatures } from 'kuromoji'
import type { ReactNode } from 'react'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import { KanjiHint } from '../components/WordCard'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import { resetTokenizerForTests } from '../lib/tokenizer'
import * as translate from '../lib/translate'
import ReaderApp from '../reader-app'
import { vi } from './vi'

const SIDEBAR_GRID_CLASS = 'lg:grid-cols-[minmax(0,1fr)_340px]'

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
  if (text.includes('本')) {
    return [
      makeToken('本', '名詞', 'ホン'),
      makeToken('を', '助詞', 'ヲ', 'を', '格助詞'),
      makeToken('読む', '動詞', 'ヨム', '読む', '自立'),
    ]
  }
  return [
    makeToken('わたし', '名詞', 'ワタシ', 'わたし', '代名詞'),
    makeToken('は', '助詞', 'ハ', 'は', '係助詞'),
    makeToken('すし', '名詞', 'スシ'),
    makeToken('が', '助詞', 'ガ', 'が', '格助詞'),
    makeToken('たべたい', '動詞', 'タベタイ', 'たべる', '自立'),
  ]
}

const CORE_WORDS: dictionary.RawWord[] = [
  [['私'], ['わたし'], [[['pronoun'], ['I', 'me'], []]], 1, 'N5'],
  [['寿司'], ['すし'], [[['noun'], ['sushi'], []]], 1, 'N5'],
  [['食べる'], ['たべる'], [[['ichidan verb'], ['to eat'], []]], 1, 'N5'],
  [['本'], ['ほん'], [[['noun'], ['book'], []]], 1, 'N5'],
  [['読む'], ['よむ'], [[['godan verb'], ['to read'], []]], 1, 'N5'],
  // English search fixtures: kana-first top match followed by a kanji match for "hello"
  [[], ['こんにちは'], [[['interjection'], ['hello'], []]], 1, 'N5'],
  [['挨拶'], ['あいさつ'], [[['noun'], ['hello', 'greeting'], []]], 2, 'N4'],
]

const CORE_KANJI = [
  ['私', ['private', 'I'], ['シ'], ['わたくし', 'わたし'], 7, 6, 'N5'],
  ['寿', ['longevity'], ['ジュ'], ['ことぶき'], 7, null, 'N1'],
  ['司', ['director'], ['シ'], [], 5, 4, 'N2'],
  ['食', ['eat', 'food'], ['ショク'], ['た.べる'], 9, 2, 'N5'],
  ['本', ['book', 'origin'], ['ホン'], ['もと'], 5, 1, 'N5'],
  ['読', ['read'], ['ドク'], ['よ.む'], 14, 2, 'N5'],
  ['挨', ['push open'], ['アイ'], [], 10, null, 'N1'],
  ['拶', ['be imminent'], ['サツ'], [], 9, null, 'N1'],
]

const META: dictionary.Meta = { words: 'test-words', kanji: 'test-kanji', restCount: 0 }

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
    if (url.endsWith('manifest.json')) return new Response(JSON.stringify({ hash: 'test-hash' }))
    if (url.endsWith('words-common.json')) return new Response(JSON.stringify(CORE_WORDS))
    if (url.endsWith('kanji.json')) return new Response(JSON.stringify(CORE_KANJI))
    if (url.endsWith('meta.json')) return new Response(JSON.stringify(META))
    if (url.endsWith('words-rest.json')) return new Response('[]')
    if (url.endsWith('strokes.json')) return new Response('{}')
    if (url.includes('/api/reader/languages')) {
      return new Response(JSON.stringify({ languages: [], detected: 'EN-US', configured: false }))
    }
    return new Response(JSON.stringify({ text: 'I want to eat sushi', provider: 'DeepL' }))
  }) as typeof fetch)
}

function getResultsGridFromElement(el: Element): HTMLElement {
  const grid = el.closest('.mt-8.grid')
  expect(grid).toBeTruthy()
  return grid as HTMLElement
}

describe('KanjiHint', () => {
  afterEach(() => {
    cleanup()
  })

  it('hides the right-pointing arrow on desktop when no kanji sidebar is open', () => {
    render(<KanjiHint wide={true} panelOpen={false} />, { wrapper: Wrapper })

    const hint = screen.getByText('Click a kanji to see it in the panel')
    expect(hint.querySelector('svg')).toBeNull()
  })

  it('shows the right-pointing arrow on desktop when the kanji sidebar is open', () => {
    render(<KanjiHint wide={true} panelOpen={true} />, { wrapper: Wrapper })

    const hint = screen.getByText('Click a kanji to see it in the panel')
    expect(hint.querySelector('svg')).not.toBeNull()
  })

  it('keeps the narrow mobile prompt without an arrow regardless of panelOpen', () => {
    const { rerender } = render(<KanjiHint wide={false} panelOpen={false} />, { wrapper: Wrapper })

    let hint = screen.getByText('Tap a kanji for its details')
    expect(hint.querySelector('svg')).toBeNull()

    rerender(<KanjiHint wide={false} panelOpen={true} />)
    hint = screen.getByText('Tap a kanji for its details')
    expect(hint.querySelector('svg')).toBeNull()
  })
})

describe('ReaderApp desktop kanji column collapse and hint gating', () => {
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

  it('collapses the 340px column and hides the hint arrow for the romaji example, then restores both when a kanji chip is clicked', async () => {
    createMatchMediaController(true)
    render(<ReaderApp title="Reader" />, { wrapper: Wrapper })

    const romajiExample = screen.getByRole('button', { name: 'watashi wa sushi ga tabetai desu' })
    await act(async () => {
      fireEvent.click(romajiExample)
    })

    const wordsHeading = await screen.findByRole('heading', { name: 'Words' })
    const resultsGrid = getResultsGridFromElement(wordsHeading)
    const hint = await screen.findByText('Click a kanji to see it in the panel')

    expect(screen.queryByRole('complementary', { name: 'Kanji' }) === null).toBe(true)
    expect(resultsGrid.className).not.toContain(SIDEBAR_GRID_CLASS)
    expect(hint.querySelector('svg')).toBeNull()

    // Clicking a kanji chip on a romaji/kana word card restores the 340px sidebar and arrow.
    const kanjiChip = await screen.findByRole('button', { name: '私 private, I' })
    await act(async () => {
      fireEvent.click(kanjiChip)
    })

    expect(await screen.findByRole('complementary', { name: 'Kanji' })).toBeInTheDocument()
    expect(resultsGrid.className).toContain(SIDEBAR_GRID_CLASS)
    expect(hint.querySelector('svg')).not.toBeNull()
  })

  it('collapses the 340px column for a kana-first English search and restores it when a later kanji chip is clicked', async () => {
    createMatchMediaController(true)
    window.history.replaceState(null, '', '/analyzer?q=hello&m=english')
    render(<ReaderApp title="Reader" />, { wrapper: Wrapper })

    // Wait for English results (kana-first top match "こんにちは" and second match "挨拶")
    await screen.findByText('こんにちは')
    const kanjiChip = await screen.findByRole('button', { name: '挨 push open' })
    const resultsGrid = getResultsGridFromElement(kanjiChip)

    expect(screen.queryByRole('complementary', { name: 'Kanji' }) === null).toBe(true)
    expect(resultsGrid.className).not.toContain(SIDEBAR_GRID_CLASS)

    await act(async () => {
      fireEvent.click(kanjiChip)
    })

    expect(await screen.findByRole('complementary', { name: 'Kanji' })).toBeInTheDocument()
    expect(resultsGrid.className).toContain(SIDEBAR_GRID_CLASS)
  })

  it('restores the two-column layout and hint arrow when a valid kanji deep link is opened with kana-only input', async () => {
    createMatchMediaController(true)
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('わたしはすしがたべたい')}&kanji=${encodeURIComponent('私')}`)
    render(<ReaderApp title="Reader" />, { wrapper: Wrapper })

    const wordsHeading = await screen.findByRole('heading', { name: 'Words' })
    const resultsGrid = getResultsGridFromElement(wordsHeading)
    const hint = await screen.findByText('Click a kanji to see it in the panel')

    expect(await screen.findByRole('complementary', { name: 'Kanji' })).toBeInTheDocument()
    expect(resultsGrid.className).toContain(SIDEBAR_GRID_CLASS)
    expect(hint.querySelector('svg')).not.toBeNull()
  })

  it('closes the sidebar, collapses the 340px column, and hides the arrow when switching from kanji input to kana-only input', async () => {
    createMatchMediaController(true)
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('本を読む')}`)
    render(<ReaderApp title="Reader" />, { wrapper: Wrapper })

    const wordsHeading = await screen.findByRole('heading', { name: 'Words' })
    const resultsGrid = getResultsGridFromElement(wordsHeading)
    const hint = await screen.findByText('Click a kanji to see it in the panel')

    expect(await screen.findByRole('complementary', { name: 'Kanji' })).toBeInTheDocument()
    expect(resultsGrid.className).toContain(SIDEBAR_GRID_CLASS)
    expect(hint.querySelector('svg')).not.toBeNull()

    const textarea = screen.getByLabelText('Text to read')
    await act(async () => {
      fireEvent.change(textarea, { target: { value: 'わたしはすしがたべたい' } })
    })

    await waitFor(
      () => {
        expect(screen.queryByRole('complementary', { name: 'Kanji' }) === null).toBe(true)
        expect(resultsGrid.className).not.toContain(SIDEBAR_GRID_CLASS)
        expect(hint.querySelector('svg') === null).toBe(true)
      },
      { timeout: 3000 },
    )
  })

  it('keeps the mobile prompt without an arrow and opens the kanji sheet only on explicit selection', async () => {
    createMatchMediaController(false)
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('本を読む')}`)
    render(<ReaderApp title="Reader" />, { wrapper: Wrapper })

    const hint = await screen.findByText('Tap a kanji for its details')
    expect(hint.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('complementary', { name: 'Kanji' }) === null).toBe(true)
    expect(screen.queryByRole('dialog') === null).toBe(true)

    const kanjiChip = await screen.findByRole('button', { name: '本 book, origin' })
    await act(async () => {
      fireEvent.click(kanjiChip)
    })

    expect(await screen.findByRole('dialog', { name: 'Kanji 本' })).toBeInTheDocument()
  })
})
