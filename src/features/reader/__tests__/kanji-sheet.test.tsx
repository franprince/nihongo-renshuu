import { describe, expect, it, mock, spyOn } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { I18nProvider } from '@/lib/i18n'
import { KanjiDetails, KanjiSheet } from '../components/KanjiSheet'
import * as dictionary from '../lib/dictionary'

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
  it('loads example words asynchronously without calling synchronous wordsWithKanji during render, then renders warm selections immediately', async () => {
    dictionary.resetDictionary()
    dictionary.addWords([
      [['日本'], ['にほん'], [[['noun'], ['Japan'], []]], 1, 'N5'],
      [['本日'], ['ほんじつ'], [[['noun'], ['today'], []]], 1, 'N3'],
      [['学校'], ['がっこう'], [[['noun'], ['school'], []]], 1, 'N5'],
    ])

    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    const syncSpy = spyOn(dictionary, 'wordsWithKanji')
    const asyncSpy = spyOn(dictionary, 'wordsWithKanjiAsync')

    try {
      const { rerender } = render(
        <I18nProvider initialLang="en">
          <KanjiDetails char="日" dictVersion={1} onKanji={mock()} />
        </I18nProvider>,
      )

      // Synchronous wordsWithKanji is never called during cold render.
      expect(syncSpy).toHaveBeenCalledTimes(0)
      expect(asyncSpy).toHaveBeenCalledTimes(1)

      await waitFor(() => {
        expect(screen.getByText('にほん')).toBeInTheDocument()
      })
      expect(syncSpy).toHaveBeenCalledTimes(0)

      // Once the index is warm, switching to another kanji renders its examples immediately without flicker.
      rerender(
        <I18nProvider initialLang="en">
          <KanjiDetails char="学" dictVersion={1} onKanji={mock()} />
        </I18nProvider>,
      )
      expect(screen.getByText('がっこう')).toBeInTheDocument()
      expect(screen.queryByText('にほん')).toBeNull()
      expect(syncSpy).toHaveBeenCalledTimes(0)
    } finally {
      cleanup()
      fetcher.mockRestore()
      syncSpy.mockRestore()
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

  it('supports multi-step jump and Back restoration through KanjiSheet and clears history on close or external selection', async () => {
    dictionary.resetDictionary()
    const kanjiEntries: Record<string, dictionary.Kanji> = {
      '日': { char: '日', meanings: ['day', 'sun'], onyomi: ['ニチ'], kunyomi: ['ひ'], strokeCount: 4, grade: 1, jlpt: 'N5' },
      '月': { char: '月', meanings: ['month', 'moon'], onyomi: ['ゲツ'], kunyomi: ['つき'], strokeCount: 4, grade: 1, jlpt: 'N5' },
      '今': { char: '今', meanings: ['now'], onyomi: ['コン'], kunyomi: ['いま'], strokeCount: 4, grade: 2, jlpt: 'N5' },
      '本': { char: '本', meanings: ['book'], onyomi: ['ホン'], kunyomi: ['もと'], strokeCount: 5, grade: 1, jlpt: 'N5' },
    }
    const getKanjiSpy = spyOn(dictionary, 'getKanji').mockImplementation((c) => kanjiEntries[c])
    dictionary.addWords([
      [['月日'], ['つきひ'], [[['noun'], ['time, years, days'], []]], 1, 'N3'],
      [['今月'], ['こんげつ'], [[['noun'], ['this month'], []]], 1, 'N5'],
    ])

    const fetcher = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))

    function Harness() {
      const [char, setChar] = useState<string | undefined>()
      const [history, setHistory] = useState<string[]>([])

      const selectExternal = (next: string) => {
        setChar(next)
        setHistory([])
      }
      const close = () => {
        setChar(undefined)
        setHistory([])
      }
      const jumpTo = (next: string) => {
        if (next === char) return
        if (char) setHistory((prev) => [...prev, char].slice(-20))
        setChar(next)
      }
      const goBack = () => {
        const previous = history.at(-1)
        if (!previous) return
        setHistory((prev) => prev.slice(0, -1))
        setChar(previous)
      }

      const previousKanji = history.at(-1)
      return (
        <I18nProvider initialLang="en">
          <div>
            <button type="button" onClick={() => selectExternal('日')}>Open 日</button>
            <button type="button" onClick={() => selectExternal('本')}>Open 本</button>
            <KanjiSheet
              open={Boolean(char)}
              char={char}
              dictVersion={1}
              onClose={close}
              onKanji={jumpTo}
              previousKanji={previousKanji}
              onBack={previousKanji ? goBack : undefined}
            />
          </div>
        </I18nProvider>
      )
    }

    try {
      render(<Harness />)

      // Open 日 -> no Back button yet.
      fireEvent.click(screen.getByRole('button', { name: 'Open 日' }))
      expect(screen.getByRole('dialog', { name: 'Kanji 日' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()

      // Jump 日 -> 月 via companion kanji in example word 月日.
      const moonButton = await screen.findByRole('button', { name: '月' })
      fireEvent.click(moonButton)
      expect(screen.getByRole('dialog', { name: 'Kanji 月' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Back to 日' })).toBeInTheDocument()

      // Jump 月 -> 今 via companion kanji in example word 今月.
      const nowButton = await screen.findByRole('button', { name: '今' })
      fireEvent.click(nowButton)
      expect(screen.getByRole('dialog', { name: 'Kanji 今' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Back to 月' })).toBeInTheDocument()

      // Back: 今 -> 月 -> 日.
      fireEvent.click(screen.getByRole('button', { name: 'Back to 月' }))
      expect(screen.getByRole('dialog', { name: 'Kanji 月' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Back to 日' })).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Back to 日' }))
      expect(screen.getByRole('dialog', { name: 'Kanji 日' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()

      // Jump 日 -> 月, then close -> history is cleared when reopened.
      fireEvent.click(await screen.findByRole('button', { name: '月' }))
      expect(screen.getByRole('button', { name: 'Back to 日' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))
      expect(screen.queryByRole('dialog')).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'Open 日' }))
      expect(screen.getByRole('dialog', { name: 'Kanji 日' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()

      // Jump 日 -> 月, then external selection (Open 本) -> history is cleared.
      fireEvent.click(await screen.findByRole('button', { name: '月' }))
      expect(screen.getByRole('button', { name: 'Back to 日' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Open 本', hidden: true }))
      expect(screen.getByRole('dialog', { name: 'Kanji 本' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()
    } finally {
      cleanup()
      fetcher.mockRestore()
      getKanjiSpy.mockRestore()
      dictionary.resetDictionary()
    }
  })
})
