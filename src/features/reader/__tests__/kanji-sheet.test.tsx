import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { IpadicFeatures } from 'kuromoji'
import { useState, type ReactNode } from 'react'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import { KanjiDetails, KanjiSheet } from '../components/KanjiSheet'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import { resetTokenizerForTests } from '../lib/tokenizer'
import * as translate from '../lib/translate'
import ReaderApp from '../reader-app'
import { vi } from './vi'

describe('KanjiSheet', () => {
  it('renders an accessible Radix dialog with a single Close button', () => {
    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    try {
      render(
        <I18nProvider initialLang="en">
          <KanjiSheet open={true} char="本" onClose={mock()} onKanji={mock()} />
        </I18nProvider>,
      )

      const dialog = screen.getByRole('dialog', { name: 'Kanji 本' })
      expect(dialog).toHaveAttribute('aria-modal', 'true')
      expect(dialog).toHaveAttribute('aria-labelledby')

      const closeButtons = screen.getAllByRole('button', { name: 'Close' })
      expect(closeButtons).toHaveLength(1)
    } finally {
      cleanup()
      fetcher.mockRestore()
    }
  })

  it('moves focus inside on open, closes on Escape, and restores focus to the trigger button', async () => {
    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    function Harness() {
      const [char, setChar] = useState<string | undefined>()
      return (
        <I18nProvider initialLang="en">
          <div>
            <button type="button" onClick={() => setChar('本')}>本</button>
            <KanjiSheet open={Boolean(char)} char={char} onClose={() => setChar(undefined)} onKanji={setChar} />
          </div>
        </I18nProvider>
      )
    }

    try {
      render(<Harness />)
      const trigger = screen.getByRole('button', { name: '本' })
      trigger.focus()
      fireEvent.click(trigger)

      const dialog = screen.getByRole('dialog', { name: 'Kanji 本' })
      expect(dialog.contains(document.activeElement)).toBe(true)

      fireEvent.keyDown(dialog, { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
      await waitFor(() => {
        expect(document.activeElement === trigger).toBe(true)
      })
    } finally {
      cleanup()
      fetcher.mockRestore()
    }
  })

  it('shows the scroll cue when content overflows, hides it at the bottom, and resets when char changes', async () => {
    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    try {
      const { rerender } = render(
        <I18nProvider initialLang="en">
          <KanjiSheet open={true} char="私" onClose={mock()} onKanji={mock()} />
        </I18nProvider>,
      )

      const dialog = screen.getByRole('dialog', { name: 'Kanji 私' })
      const scrollContainer = dialog.querySelector('.overflow-y-auto') as HTMLDivElement
      expect(scrollContainer).toBeTruthy()
      expect(scrollContainer.className).toContain('scroll-pb-16')

      Object.defineProperty(scrollContainer, 'scrollHeight', { value: 900, configurable: true })
      Object.defineProperty(scrollContainer, 'clientHeight', { value: 300, configurable: true })
      Object.defineProperty(scrollContainer, 'scrollTop', { value: 0, writable: true, configurable: true })

      await act(async () => {
        fireEvent.scroll(scrollContainer)
      })

      const scrollCue = screen.getByTestId('kanji-sheet-scroll-cue')
      expect(scrollCue).toBeTruthy()
      expect(scrollCue).toHaveAttribute('aria-hidden', 'true')
      expect(scrollCue.className).toContain('pointer-events-none')

      scrollContainer.scrollTop = 600
      await act(async () => {
        fireEvent.scroll(scrollContainer)
      })
      expect(screen.queryByTestId('kanji-sheet-scroll-cue')).toBeNull()

      rerender(
        <I18nProvider initialLang="en">
          <KanjiSheet open={true} char="日" onClose={mock()} onKanji={mock()} />
        </I18nProvider>,
      )

      await waitFor(() => {
        expect(scrollContainer.scrollTop).toBe(0)
        expect(screen.getByTestId('kanji-sheet-scroll-cue')).toBeTruthy()
      })
    } finally {
      cleanup()
      fetcher.mockRestore()
    }
  })

  it('does not show the scroll cue when content fits without overflowing', async () => {
    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    try {
      render(
        <I18nProvider initialLang="en">
          <KanjiSheet open={true} char="本" onClose={mock()} onKanji={mock()} />
        </I18nProvider>,
      )

      const dialog = screen.getByRole('dialog', { name: 'Kanji 本' })
      const scrollContainer = dialog.querySelector('.overflow-y-auto') as HTMLDivElement
      expect(scrollContainer).toBeTruthy()

      Object.defineProperty(scrollContainer, 'scrollHeight', { value: 300, configurable: true })
      Object.defineProperty(scrollContainer, 'clientHeight', { value: 300, configurable: true })
      Object.defineProperty(scrollContainer, 'scrollTop', { value: 0, writable: true, configurable: true })

      await act(async () => {
        fireEvent.scroll(scrollContainer)
      })

      expect(screen.queryByTestId('kanji-sheet-scroll-cue')).toBeNull()
    } finally {
      cleanup()
      fetcher.mockRestore()
    }
  })

  it('nudges scrollTop on focus when a descendant overlaps the bottom 64px band while the scroll cue is visible', async () => {
    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    try {
      render(
        <I18nProvider initialLang="en">
          <KanjiSheet open={true} char="私" onClose={mock()} onKanji={mock()} />
        </I18nProvider>,
      )

      const dialog = screen.getByRole('dialog', { name: 'Kanji 私' })
      const scrollContainer = dialog.querySelector('.overflow-y-auto') as HTMLDivElement
      const closeButton = screen.getByRole('button', { name: 'Close' })

      Object.defineProperty(scrollContainer, 'scrollHeight', { value: 900, configurable: true })
      Object.defineProperty(scrollContainer, 'clientHeight', { value: 300, configurable: true })
      Object.defineProperty(scrollContainer, 'scrollTop', { value: 100, writable: true, configurable: true })

      await act(async () => {
        fireEvent.scroll(scrollContainer)
      })
      expect(screen.getByTestId('kanji-sheet-scroll-cue')).toBeTruthy()

      const rectSpy = spyOn(scrollContainer, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, 100, 360, 300),
      )
      const buttonRectSpy = spyOn(closeButton, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(16, 352, 28, 28),
      )

      try {
        // Button bottom (380) overlaps bottom 64px band (safe bottom = 400 - 64 = 336) by 44px.
        await act(async () => {
          fireEvent.focus(closeButton)
        })
        expect(scrollContainer.scrollTop).toBe(144)

        // When button is already above the safe bottom (bottom = 320 <= 336), scrollTop is unchanged.
        buttonRectSpy.mockReturnValue(new DOMRect(16, 292, 28, 28))
        await act(async () => {
          fireEvent.focus(closeButton)
        })
        expect(scrollContainer.scrollTop).toBe(144)
      } finally {
        rectSpy.mockRestore()
        buttonRectSpy.mockRestore()
      }
    } finally {
      cleanup()
      fetcher.mockRestore()
    }
  })
})

describe('KanjiDetails async example words', () => {
  it('loads example words asynchronously on cold render, then renders warm selections immediately', async () => {
    dictionary.resetDictionary()
    dictionary.addWords([
      [['日本'], ['にほん'], [[['noun'], ['Japan'], []]], 1, 'N5'],
      [['本日'], ['ほんじつ'], [[['noun'], ['today'], []]], 1, 'N3'],
      [['学校'], ['がっこう'], [[['noun'], ['school'], []]], 1, 'N5'],
    ])

    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    const asyncSpy = spyOn(dictionary, 'wordsWithKanjiAsync')

    try {
      const { rerender } = render(
        <I18nProvider initialLang="en">
          <KanjiDetails char="日" dictVersion={1} onKanji={mock()} />
        </I18nProvider>,
      )

      expect(asyncSpy).toHaveBeenCalledTimes(1)

      await waitFor(() => {
        expect(screen.getByText('にほん')).toBeInTheDocument()
      })

      // Once the index is warm, switching to another kanji renders its examples immediately without flicker.
      rerender(
        <I18nProvider initialLang="en">
          <KanjiDetails char="学" dictVersion={1} onKanji={mock()} />
        </I18nProvider>,
      )
      expect(screen.getByText('がっこう')).toBeInTheDocument()
      expect(screen.queryByText('にほん')).toBeNull()
    } finally {
      cleanup()
      fetcher.mockRestore()
      asyncSpy.mockRestore()
      dictionary.resetDictionary()
    }
  })

  it('ignores stale async responses on rapid kanji switching', async () => {
    dictionary.resetDictionary()
    dictionary.addWords([
      [['日本'], ['にほん'], [[['noun'], ['Japan'], []]], 1, 'N5'],
      [['学校'], ['がっこう'], [[['noun'], ['school'], []]], 1, 'N5'],
    ])

    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    let resolveFirst!: (words: dictionary.Word[]) => void
    let resolveSecond!: (words: dictionary.Word[]) => void
    const firstPromise = new Promise<dictionary.Word[]>((resolve) => {
      resolveFirst = resolve
    })
    const secondPromise = new Promise<dictionary.Word[]>((resolve) => {
      resolveSecond = resolve
    })

    const firstWord: dictionary.Word = {
      id: 100,
      kanji: ['日本'],
      kana: ['にほん'],
      senses: [{ pos: ['noun'], glosses: ['Japan'], notes: [] }],
      common: true,
      jlpt: 'N5',
    }
    const secondWord: dictionary.Word = {
      id: 101,
      kanji: ['学校'],
      kana: ['がっこう'],
      senses: [{ pos: ['noun'], glosses: ['school'], notes: [] }],
      common: true,
      jlpt: 'N5',
    }

    const asyncSpy = spyOn(dictionary, 'wordsWithKanjiAsync').mockImplementation((char) =>
      char === '日' ? firstPromise : secondPromise,
    )

    try {
      const { rerender } = render(
        <I18nProvider initialLang="en">
          <KanjiDetails char="日" dictVersion={1} onKanji={mock()} />
        </I18nProvider>,
      )

      // Rapidly switch to '学' before '日' resolves.
      rerender(
        <I18nProvider initialLang="en">
          <KanjiDetails char="学" dictVersion={1} onKanji={mock()} />
        </I18nProvider>,
      )

      // Resolve the newer request first, then the stale older request.
      await act(async () => {
        resolveSecond([secondWord])
        await secondPromise
      })
      expect(screen.getByText('がっこう')).toBeInTheDocument()

      await act(async () => {
        resolveFirst([firstWord])
        await firstPromise
      })
      // Stale response for '日' must not overwrite '学'.
      expect(screen.getByText('がっこう')).toBeInTheDocument()
      expect(screen.queryByText('にほん')).toBeNull()
    } finally {
      cleanup()
      fetcher.mockRestore()
      asyncSpy.mockRestore()
      dictionary.resetDictionary()
    }
  })
})

describe('KanjiDetails and KanjiSheet Back navigation', () => {
  it('renders the Back button only when both previousKanji and onBack are provided and localizes its aria-label', async () => {
    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    const onBack = mock()
    try {
      const { rerender } = render(
        <I18nProvider initialLang="en">
          <KanjiDetails char="月" onKanji={mock()} />
        </I18nProvider>,
      )
      expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()

      rerender(
        <I18nProvider initialLang="en">
          <KanjiDetails char="月" onKanji={mock()} previousKanji="日" />
        </I18nProvider>,
      )
      expect(screen.queryByRole('button', { name: 'Back to 日' })).toBeNull()

      rerender(
        <I18nProvider initialLang="en">
          <KanjiDetails char="月" onKanji={mock()} onBack={onBack} />
        </I18nProvider>,
      )
      expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()

      rerender(
        <I18nProvider initialLang="en">
          <KanjiDetails char="月" onKanji={mock()} previousKanji="日" onBack={onBack} />
        </I18nProvider>,
      )
      const backButton = screen.getByRole('button', { name: 'Back to 日' })
      expect(backButton).toHaveTextContent('日')
      fireEvent.click(backButton)
      expect(onBack).toHaveBeenCalledTimes(1)

      cleanup()
      localStorage.clear()
      render(
        <I18nProvider initialLang="es">
          <KanjiDetails char="月" onKanji={mock()} previousKanji="日" onBack={onBack} />
        </I18nProvider>,
      )
      expect(await screen.findByRole('button', { name: 'Volver a 日' })).toBeInTheDocument()

      cleanup()
      localStorage.clear()
      render(
        <I18nProvider initialLang="ja">
          <KanjiDetails char="月" onKanji={mock()} previousKanji="日" onBack={onBack} />
        </I18nProvider>,
      )
      expect(await screen.findByRole('button', { name: '「日」に戻る' })).toBeInTheDocument()
    } finally {
      cleanup()
      localStorage.clear()
      fetcher.mockRestore()
    }
  })

})

const KANJI_CHAIN = [
  '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
  '百', '千', '万', '日', '月', '火', '水', '木', '金', '土',
  '山', '川', '田',
] as const

const EXTERNAL_KANJI = '本'

const CHAIN_KANJI_DATA = [
  ...KANJI_CHAIN.map((char, index) => [char, [`chain-${index}`], ['オン'], ['くん'], 4, 1, 'N5']),
  [EXTERNAL_KANJI, ['book'], ['ホン'], ['もと'], 5, 1, 'N5'],
]

const CHAIN_WORDS_DATA: dictionary.RawWord[] = [
  [['一'], ['いち'], [[['noun'], ['one'], []]], 1, 'N5'],
  [['本'], ['ほん'], [[['noun'], ['book'], []]], 1, 'N5'],
  ...KANJI_CHAIN.slice(0, -1).map(
    (char, index): dictionary.RawWord => [
      [`${char}${KANJI_CHAIN[index + 1]}`],
      [`よみ${index}`],
      [[['noun'], [`pair ${index}`], []]],
      1,
      'N5',
    ],
  ),
]

const READER_META: dictionary.Meta = { words: 'test-words', kanji: 'test-kanji' }

function makeToken(surface: string, reading: string): IpadicFeatures {
  return {
    word_id: 1,
    word_type: 'KNOWN',
    word_position: 1,
    surface_form: surface,
    pos: '名詞',
    pos_detail_1: '一般',
    pos_detail_2: '*',
    pos_detail_3: '*',
    conjugated_type: '*',
    conjugated_form: '*',
    basic_form: surface,
    reading,
    pronunciation: reading,
  }
}

class KanjiHistoryMockWorker {
  onmessage: ((e: MessageEvent) => void) | null = null
  postMessage(msg: { id: number; text?: string }) {
    const tokens = msg.text
      ? [makeToken('一', 'イチ'), makeToken('本', 'ホン')]
      : undefined
    queueMicrotask(() => {
      this.onmessage?.({ data: { id: msg.id, tokens } } as MessageEvent)
    })
  }
}

function ReaderWrapper({ children }: { children: ReactNode }) {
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

function stubWideMatchMedia(initialWide: boolean) {
  let isWide = initialWide
  const listeners = new Set<() => void>()
  const mm = ((query: string) => ({
    get matches() {
      return query.includes('1024') ? isWide : false
    },
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (_event: string, listener: () => void) => {
      if (query.includes('1024')) listeners.add(listener)
    },
    removeEventListener: (_event: string, listener: () => void) => {
      if (query.includes('1024')) listeners.delete(listener)
    },
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  vi.stubGlobal('matchMedia', mm)
  window.matchMedia = mm
  return {
    setWide(next: boolean) {
      isWide = next
      for (const listener of listeners) listener()
    },
  }
}

function stubChainReaderFetch() {
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('words-common.json')) return new Response(JSON.stringify(CHAIN_WORDS_DATA))
    if (url.endsWith('kanji.json')) return new Response(JSON.stringify(CHAIN_KANJI_DATA))
    if (url.endsWith('meta.json')) return new Response(JSON.stringify(READER_META))
    if (url.endsWith('words-rest.json')) return new Response('[]')
    if (url.endsWith('strokes.json')) return new Response('{}')
    if (url.includes('/api/reader/languages')) {
      return new Response(JSON.stringify({ languages: [], detected: 'EN-US', configured: false }))
    }
    return new Response(JSON.stringify({ text: 'one book', provider: 'DeepL' }))
  }) as typeof fetch)
}

describe('ReaderApp kanji history navigation', () => {
  beforeEach(() => {
    resetTokenizerForTests()
    dictionary.resetDictionary()
    languages.resetLanguageCacheForTests()
    translate.resetTranslateCacheForTests()
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/analyzer')
    localStorage.clear()
    sessionStorage.clear()
    vi.stubGlobal('Worker', KanjiHistoryMockWorker)
    stubChainReaderFetch()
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

  it('caps kanji history at 20 entries across >20 jumps in ReaderApp KanjiSheet and clears history on close', async () => {
    const viewport = stubWideMatchMedia(false)
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('一本')}`)

    render(<ReaderApp title="Reader" />, { wrapper: ReaderWrapper })

    const firstChip = await screen.findByRole('button', { name: '一 chain-0' })
    fireEvent.click(firstChip)

    const dialog = await screen.findByRole('dialog', { name: 'Kanji 一' })
    expect(within(dialog).queryByRole('button', { name: /Back to/ })?.getAttribute('aria-label') ?? null).toBeNull()

    // Perform 22 consecutive jumps (KANJI_CHAIN[0] -> ... -> KANJI_CHAIN[22]).
    for (let i = 0; i < KANJI_CHAIN.length - 1; i++) {
      const prevChar = KANJI_CHAIN[i]!
      const nextChar = KANJI_CHAIN[i + 1]!
      const nextButton = await within(dialog).findByRole('button', { name: nextChar })
      fireEvent.click(nextButton)
      expect(screen.getByRole('dialog', { name: `Kanji ${nextChar}` })).toBeInTheDocument()
      expect(within(dialog).getByRole('button', { name: `Back to ${prevChar}` })).toBeInTheDocument()
    }

    // Only 20 Back steps are retained (KANJI_CHAIN[21] down to KANJI_CHAIN[2]); the oldest 2 entries were evicted.
    for (let step = 0; step < 20; step++) {
      const targetChar = KANJI_CHAIN[KANJI_CHAIN.length - 2 - step]!
      const backButton = within(dialog).getByRole('button', { name: `Back to ${targetChar}` })
      fireEvent.click(backButton)
      expect(screen.getByRole('dialog', { name: `Kanji ${targetChar}` })).toBeInTheDocument()
    }
    expect(screen.getByRole('dialog', { name: `Kanji ${KANJI_CHAIN[2]}` })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /Back to/ })?.getAttribute('aria-label') ?? null).toBeNull()

    // Jump again, then close the sheet: verify closeKanji itself cleared history without invoking selectKanji/openKanji.
    fireEvent.click(await within(dialog).findByRole('button', { name: KANJI_CHAIN[3]! }))
    expect(within(dialog).getByRole('button', { name: `Back to ${KANJI_CHAIN[2]}` })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // Switching to a wide viewport renders the desktop aside from auto-populated firstKanji without an external selection.
    act(() => {
      viewport.setWide(true)
    })
    const aside = await screen.findByRole('complementary', { name: 'Kanji' })
    expect(within(aside).getByText('chain-0')).toBeInTheDocument()
    expect(within(aside).queryByRole('button', { name: /Back to/ })?.getAttribute('aria-label') ?? null).toBeNull()
  })

  it('tracks desktop side-panel history from auto-populated firstKanji and clears history on external SegmentCard selection', async () => {
    stubWideMatchMedia(true)
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('一本')}`)

    render(<ReaderApp title="Reader" />, { wrapper: ReaderWrapper })

    const aside = await screen.findByRole('complementary', { name: 'Kanji' })
    const secondKanjiButton = await within(aside).findByRole('button', { name: '二' })
    expect(within(aside).queryByRole('button', { name: /Back to/ })?.getAttribute('aria-label') ?? null).toBeNull()

    // Jump 一 (auto-populated firstKanji) -> 二 -> 三.
    fireEvent.click(secondKanjiButton)
    expect(within(aside).getByRole('button', { name: 'Back to 一' })).toBeInTheDocument()
    expect(within(aside).getByText('chain-1')).toBeInTheDocument()

    fireEvent.click(await within(aside).findByRole('button', { name: '三' }))
    expect(within(aside).getByRole('button', { name: 'Back to 二' })).toBeInTheDocument()
    expect(within(aside).getByText('chain-2')).toBeInTheDocument()

    // Step back once (三 -> 二) to verify desktop Back restoration.
    fireEvent.click(within(aside).getByRole('button', { name: 'Back to 二' }))
    expect(within(aside).getByText('chain-1')).toBeInTheDocument()
    expect(within(aside).getByRole('button', { name: 'Back to 一' })).toBeInTheDocument()

    // External selection from a word card clears the inspector history trail.
    const externalChip = screen.getByRole('button', { name: '本 book' })
    fireEvent.click(externalChip)
    expect(within(aside).getByRole('list', { name: 'Words with 本' })).toBeInTheDocument()
    expect(within(aside).queryByRole('button', { name: /Back to/ })?.getAttribute('aria-label') ?? null).toBeNull()
  })

  it('preserves keyboard focus across desktop side-panel jumps and Back without stealing focus on initial load, external selection, or resize', async () => {
    const viewport = stubWideMatchMedia(true)
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('一本')}`)

    render(<ReaderApp title="Reader" />, { wrapper: ReaderWrapper })

    const aside = await screen.findByRole('complementary', { name: 'Kanji' })
    const detailsRoot = aside.querySelector('[tabindex="-1"]') as HTMLElement | null
    expect(detailsRoot).not.toBeNull()
    expect(aside.contains(document.activeElement)).toBe(false)

    // Forward jump 一 -> 二: focus moves to Back to 一.
    const secondButton = await within(aside).findByRole('button', { name: '二' })
    secondButton.focus()
    fireEvent.click(secondButton)
    expect(document.activeElement === within(aside).getByRole('button', { name: 'Back to 一' })).toBe(true)

    // Forward jump 二 -> 三: focus moves to Back to 二.
    const thirdButton = await within(aside).findByRole('button', { name: '三' })
    thirdButton.focus()
    fireEvent.click(thirdButton)
    const backToSecond = within(aside).getByRole('button', { name: 'Back to 二' })
    expect(document.activeElement === backToSecond).toBe(true)

    // Back jump 三 -> 二: focus stays on Back to 一 while history remains.
    fireEvent.click(backToSecond)
    const backToFirst = within(aside).getByRole('button', { name: 'Back to 一' })
    expect(document.activeElement === backToFirst).toBe(true)

    // Final Back jump 二 -> 一: history empties, focus falls back to KanjiDetails root (not BODY).
    fireEvent.click(backToFirst)
    expect(within(aside).queryByRole('button', { name: /Back to/ })).toBeNull()
    expect(document.activeElement === detailsRoot).toBe(true)
    expect(document.activeElement === document.body).toBe(false)

    // External selectKanji from a word card must not steal focus into KanjiDetails.
    const externalChip = screen.getByRole('button', { name: '本 book' })
    externalChip.focus()
    fireEvent.click(externalChip)
    expect(within(aside).getByRole('list', { name: 'Words with 本' })).toBeInTheDocument()
    expect(document.activeElement === externalChip).toBe(true)

    // Viewport resize must not steal focus into KanjiDetails.
    const textarea = screen.getByLabelText('Text to read')
    textarea.focus()
    await act(async () => {
      viewport.setWide(false)
    })
    await act(async () => {
      viewport.setWide(true)
    })
    await waitFor(() => {
      expect(document.activeElement === textarea).toBe(true)
    })
  })

  it('preserves keyboard focus inside mobile KanjiSheet without dropping to the outer dialog container', async () => {
    stubWideMatchMedia(false)
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('一本')}`)

    render(<ReaderApp title="Reader" />, { wrapper: ReaderWrapper })

    const firstChip = await screen.findByRole('button', { name: '一 chain-0' })
    fireEvent.click(firstChip)

    const dialog = await screen.findByRole('dialog', { name: 'Kanji 一' })
    const detailsRoot = dialog.querySelector('.overflow-y-auto [tabindex="-1"]') as HTMLElement | null
    expect(detailsRoot).not.toBeNull()

    // Forward jump 一 -> 二 -> 三.
    const secondButton = await within(dialog).findByRole('button', { name: '二' })
    secondButton.focus()
    fireEvent.click(secondButton)
    expect(document.activeElement === within(dialog).getByRole('button', { name: 'Back to 一' })).toBe(true)

    const thirdButton = await within(dialog).findByRole('button', { name: '三' })
    thirdButton.focus()
    fireEvent.click(thirdButton)
    const backToSecond = within(dialog).getByRole('button', { name: 'Back to 二' })
    expect(document.activeElement === backToSecond).toBe(true)

    // Step back 三 -> 二 -> 一.
    fireEvent.click(backToSecond)
    const backToFirst = within(dialog).getByRole('button', { name: 'Back to 一' })
    expect(document.activeElement === backToFirst).toBe(true)

    fireEvent.click(backToFirst)
    expect(within(dialog).queryByRole('button', { name: /Back to/ })).toBeNull()
    expect(document.activeElement === detailsRoot).toBe(true)
    expect(document.activeElement === dialog).toBe(false)
    expect(document.activeElement === document.body).toBe(false)
  })

  it('preserves keyboard focus inside the standalone desktop kanji card across forward and Back navigation', async () => {
    stubWideMatchMedia(true)
    window.history.replaceState(null, '', `/analyzer?kanji=${encodeURIComponent('一')}`)

    render(<ReaderApp title="Reader" />, { wrapper: ReaderWrapper })

    const heading = await screen.findByRole('heading', { name: 'Kanji' })
    const card = heading.closest('section') as HTMLElement | null
    expect(card).not.toBeNull()
    const detailsRoot = card!.querySelector('[tabindex="-1"]') as HTMLElement | null
    expect(detailsRoot).not.toBeNull()

    const secondButton = await within(card!).findByRole('button', { name: '二' })
    secondButton.focus()
    fireEvent.click(secondButton)

    const backButton = within(card!).getByRole('button', { name: 'Back to 一' })
    expect(document.activeElement === backButton).toBe(true)

    fireEvent.click(backButton)
    expect(within(card!).queryByRole('button', { name: /Back to/ })).toBeNull()
    expect(document.activeElement === detailsRoot).toBe(true)
    expect(document.activeElement === document.body).toBe(false)
  })
})
