import { useState, type ReactElement } from 'react'
import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { act, cleanup, fireEvent, render as mount, screen } from '@testing-library/react'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import { KanjiDetails } from '../components/KanjiDetails'
import * as dictionary from '../lib/dictionary'

const SAMPLE_STROKES = [
  'M31.5,24.5c0.44,1,0.88,1.5,0.88,2.83c0,1.33-0.29,39.5,0,40.83',
  'M33.1,26.15c2.48-0.17,21.37-2.42,23.64-2.62c1.89-0.17,3.1,1.85,2.95,2.83c-0.3,2-0.58,39.17-0.58,40.17',
  'M33.54,45.65c3.35,0,21.52-1.92,25.31-1.92',
  'M33.1,65.9c6.83-0.71,18.23-1.67,25.75-1.67',
]

const render = (node: ReactElement) => mount(<I18nProvider initialLang="en">{node}</I18nProvider>)

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('KanjiDetails StrokeOrder accessibility', () => {
  it('exposes the stroke order SVG with role="img", localized aria-label, and aria-hidden geometry', async () => {
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(SAMPLE_STROKES)
    try {
      render(<KanjiDetails char="日" onKanji={() => {}} />)

      const svg = await screen.findByRole('img', { name: 'Stroke order of 日' })
      expect(svg.tagName.toLowerCase()).toBe('svg')
      expect(screen.getByRole('img', { name: 'Stroke order of 日' })).toBe(svg)

      const geometryGroup = svg.querySelector(':scope > g')
      expect(geometryGroup).not.toBeNull()
      expect(geometryGroup).toHaveAttribute('aria-hidden', 'true')
    } finally {
      strokesSpy.mockRestore()
    }
  })

  it('preserves role="img" and accessible name after clicking the replay button', async () => {
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(SAMPLE_STROKES)
    try {
      const { container } = render(<KanjiDetails char="日" onKanji={() => {}} />)

      const svg = await screen.findByRole('img', { name: 'Stroke order of 日' })
      const initialAnimGroup = svg.querySelector('.stroke-anim')
      expect(initialAnimGroup).not.toBeNull()

      const replayButton = screen.getByRole('button', { name: 'Replay stroke order' })
      const genkoCell = container.querySelector('.genko-cell')
      expect(genkoCell).not.toBeNull()
      expect(genkoCell?.contains(replayButton)).toBe(false)
      expect(replayButton.closest('.absolute')).toBeNull()
      expect(replayButton.closest('[class*="-right-"], [class*="-bottom-"]')).toBeNull()

      fireEvent.click(replayButton)

      const updatedSvg = screen.getByRole('img', { name: 'Stroke order of 日' })
      expect(updatedSvg).toBe(svg)
      expect(updatedSvg.querySelector(':scope > g')).toHaveAttribute('aria-hidden', 'true')
      expect(updatedSvg.querySelector('.stroke-anim')).not.toBe(initialAnimGroup)
    } finally {
      strokesSpy.mockRestore()
    }
  })

  it('does not render an img role or replay button when getStrokes returns undefined', async () => {
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(undefined)
    try {
      let container!: HTMLElement
      await act(async () => {
        ;({ container } = render(<KanjiDetails char="日" onKanji={() => {}} />))
      })

      expect(screen.queryByRole('img')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Replay stroke order' })).toBeNull()
      const fallback = container.querySelector('.font-hand.text-8xl')
      expect(fallback).not.toBeNull()
      expect(fallback?.textContent).toBe('日')
    } finally {
      strokesSpy.mockRestore()
    }
  })
})

function getPoliteAnnouncements(): string[] {
  return Array.from(document.querySelectorAll('[data-live-announcer] [role="status"]'))
    .map((el) => el.textContent?.trim() ?? '')
    .filter(Boolean)
}

function KanjiDetailsNavigationHarness() {
  const [char, setChar] = useState('日')
  const [history, setHistory] = useState<string[]>([])
  const previousKanji = history.at(-1)

  return (
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>
        <main id="main-content" tabIndex={-1}>
          <button
            type="button"
            onClick={() => {
              setChar('語')
              setHistory([])
            }}
          >
            External select 語
          </button>
          <KanjiDetails
            char={char}
            dictVersion={1}
            previousKanji={previousKanji}
            onKanji={(next) => {
              setHistory((prev) => [...prev, char])
              setChar(next)
            }}
            onBack={
              previousKanji
                ? () => {
                    setHistory((prev) => prev.slice(0, -1))
                    setChar(previousKanji)
                  }
                : undefined
            }
          />
        </main>
      </LiveAnnouncerProvider>
    </I18nProvider>
  )
}

const SAMPLE_KANJI: Record<string, dictionary.Kanji> = {
  日: { char: '日', meanings: ['day', 'sun'], onyomi: ['ニチ'], kunyomi: ['ひ'], strokeCount: 4, grade: 1, jlpt: 'N5' },
  本: { char: '本', meanings: ['book', 'origin'], onyomi: ['ホン'], kunyomi: ['もと'], strokeCount: 5, grade: 1, jlpt: 'N5' },
  語: { char: '語', meanings: ['word', 'language'], onyomi: ['ゴ'], kunyomi: ['かた.る'], strokeCount: 14, grade: 2, jlpt: 'N5' },
}

describe('KanjiDetails navigation focus handoff', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    dictionary.resetDictionary()
  })

  it('moves focus to Back on forward navigation, keeps focus on Back while history remains, falls back to root when history empties, and announces each kanji', async () => {
    dictionary.resetDictionary()
    dictionary.addWords([
      [['日本'], ['にほん'], [[['noun'], ['Japan'], []]], 1, 'N5'],
      [['本語'], ['ほんご'], [[['noun'], ['sample compound'], []]], 1, 'N5'],
    ])

    const kanjiSpy = spyOn(dictionary, 'getKanji').mockImplementation((c) => SAMPLE_KANJI[c])
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(undefined)
    try {
      const { container } = mount(<KanjiDetailsNavigationHarness />)

      // Initial mount must not steal focus or announce.
      const detailsRoot = container.querySelector('main > [tabindex="-1"]') as HTMLElement | null
      expect(detailsRoot).not.toBeNull()
      expect(document.activeElement === detailsRoot).toBe(false)
      expect(getPoliteAnnouncements()).toEqual([])

      // Forward jump 日 -> 本: focus moves to Back button and announces Kanji 本.
      const honButton = await screen.findByRole('button', { name: '本' })
      honButton.focus()
      fireEvent.click(honButton)

      const backToNichi = screen.getByRole('button', { name: 'Back to 日' })
      expect(document.activeElement === backToNichi).toBe(true)
      expect(getPoliteAnnouncements()).toContain('Kanji 本')

      // Forward jump 本 -> 語: focus moves to Back button and announces Kanji 語.
      const goButton = await screen.findByRole('button', { name: '語' })
      goButton.focus()
      fireEvent.click(goButton)

      const backToHon = screen.getByRole('button', { name: 'Back to 本' })
      expect(document.activeElement === backToHon).toBe(true)
      expect(getPoliteAnnouncements()).toContain('Kanji 語')

      // Back jump 語 -> 本 (history still remains): focus stays on Back button.
      fireEvent.click(backToHon)

      const remainingBack = screen.getByRole('button', { name: 'Back to 日' })
      expect(document.activeElement === remainingBack).toBe(true)
      expect(getPoliteAnnouncements()).toContain('Kanji 本')

      // Final Back jump 本 -> 日 (history empties): focus falls back to KanjiDetails root.
      fireEvent.click(remainingBack)

      expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()
      expect(document.activeElement === detailsRoot).toBe(true)
      expect(document.activeElement === document.body).toBe(false)
      expect(getPoliteAnnouncements()).toContain('Kanji 日')
    } finally {
      kanjiSpy.mockRestore()
      strokesSpy.mockRestore()
    }
  })

  it('does not steal focus or emit announcements on external char changes', async () => {
    dictionary.resetDictionary()
    dictionary.addWords([
      [['日本'], ['にほん'], [[['noun'], ['Japan'], []]], 1, 'N5'],
    ])

    const kanjiSpy = spyOn(dictionary, 'getKanji').mockImplementation((c) => SAMPLE_KANJI[c])
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(undefined)
    try {
      mount(<KanjiDetailsNavigationHarness />)
      await screen.findByRole('button', { name: '本' })

      const externalButton = screen.getByRole('button', { name: 'External select 語' })
      externalButton.focus()
      fireEvent.click(externalButton)

      expect(await screen.findByText('word, language')).toBeInTheDocument()
      expect(document.activeElement === externalButton).toBe(true)
      expect(getPoliteAnnouncements()).toEqual([])
    } finally {
      kanjiSpy.mockRestore()
      strokesSpy.mockRestore()
    }
  })

  it('renders visible localized headings linked via aria-labelledby and resting cues on clickable example kanji', async () => {
    dictionary.resetDictionary()
    dictionary.addWords([
      [['日本'], ['にほん'], [[['noun'], ['Japan'], []]], 1, 'N5'],
    ])

    const kanjiSpy = spyOn(dictionary, 'getKanji').mockImplementation((c) => SAMPLE_KANJI[c])
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(undefined)
    try {
      const cases = [
        { lang: 'en' as const, onyomi: "On'yomi", kunyomi: "Kun'yomi", wordsWith: 'Words with 日', kanjiTitle: 'Kanji 本' },
        { lang: 'es' as const, onyomi: "On'yomi", kunyomi: "Kun'yomi", wordsWith: 'Palabras con 日', kanjiTitle: 'Kanji 本' },
        { lang: 'ja' as const, onyomi: '音読み', kunyomi: '訓読み', wordsWith: '「日」を含む単語', kanjiTitle: '漢字「本」' },
      ]

      for (const { lang, onyomi, kunyomi, wordsWith, kanjiTitle } of cases) {
        const { unmount } = mount(
          <I18nProvider initialLang={lang}>
            <LiveAnnouncerProvider>
              <KanjiDetails char="日" dictVersion={1} onKanji={() => {}} />
            </LiveAnnouncerProvider>
          </I18nProvider>,
        )

        const onyomiHeading = await screen.findByRole('heading', { name: onyomi })
        const kunyomiHeading = screen.getByRole('heading', { name: kunyomi })
        const wordsHeading = screen.getByRole('heading', { name: wordsWith })

        const onyomiGroup = screen.getByRole('group', { name: onyomi })
        const kunyomiGroup = screen.getByRole('group', { name: kunyomi })
        const wordsList = screen.getByRole('list', { name: wordsWith })

        expect(onyomiGroup).toHaveAttribute('aria-labelledby', onyomiHeading.id)
        expect(kunyomiGroup).toHaveAttribute('aria-labelledby', kunyomiHeading.id)
        expect(wordsList).toHaveAttribute('aria-labelledby', wordsHeading.id)

        const honButton = await screen.findByRole('button', { name: '本' })
        expect(honButton).toHaveAttribute('title', kanjiTitle)
        expect(honButton).toHaveClass('border', 'underline')

        unmount()
      }
    } finally {
      kanjiSpy.mockRestore()
      strokesSpy.mockRestore()
    }
  })
})
