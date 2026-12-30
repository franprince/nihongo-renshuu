import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { act, cleanup, render as mount, screen } from '@testing-library/react'
import { I18nProvider, type Language } from '@/lib/i18n'
import { KanjiDetails } from '../components/KanjiDetails'
import { KanjiChips } from '../components/WordCard'
import * as dictionary from '../lib/dictionary'
import { vi } from './vi'

const render = (node: ReactElement, lang: Language = 'en') =>
  mount(<I18nProvider initialLang={lang}>{node}</I18nProvider>)

const KNOWN_KANJI: Record<string, dictionary.Kanji> = {
  人: { char: '人', meanings: ['person'], onyomi: ['ジン'], kunyomi: ['ひと'], strokeCount: 2, grade: 1, jlpt: 'N5' },
  一: { char: '一', meanings: ['one'], onyomi: ['イチ'], kunyomi: ['ひと'], strokeCount: 1, grade: 1, jlpt: 'N5' },
  月: { char: '月', meanings: ['month', 'moon'], onyomi: ['ゲツ'], kunyomi: ['つき'], strokeCount: 4, grade: 1, jlpt: 'N5' },
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  dictionary.resetDictionary()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('KanjiChips filtering and reactivity', () => {
  it('omits non-dictionary characters like 々, ヶ, and non-Joyo kanji 嘘 while keeping known kanji', () => {
    const kanjiSpy = spyOn(dictionary, 'getKanji').mockImplementation((char) => KNOWN_KANJI[char])
    try {
      const { container } = render(
        <div>
          <KanjiChips text="人々" onKanji={() => {}} />
          <KanjiChips text="一ヶ月" onKanji={() => {}} />
          <KanjiChips text="嘘" onKanji={() => {}} />
        </div>,
      )

      expect(screen.getByRole('button', { name: '人 person' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '一 one' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '月 month, moon' })).toBeInTheDocument()

      expect(screen.queryByRole('button', { name: /々/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /ヶ/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /嘘/ })).toBeNull()

      expect(container.firstElementChild?.children).toHaveLength(2)
    } finally {
      kanjiSpy.mockRestore()
    }
  })

  it('returns null when text contains only unknown kanji or iteration marks', () => {
    const { container } = render(<KanjiChips text="々ヶ嘘" onKanji={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('reacts when loadKanji populates the dictionary and clears when resetDictionary runs', async () => {
    dictionary.resetDictionary()
    const rawKanji = [
      ['人', ['person'], ['ジン'], ['ひと'], 2, 1, 'N5'],
      ['月', ['month', 'moon'], ['ゲツ'], ['つき'], 4, 1, 'N5'],
    ]
    const meta: dictionary.Meta = { words: 'test-words', kanji: 'test-kanji' }

    vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return new Response(JSON.stringify(rawKanji))
      if (url.endsWith('meta.json')) return new Response(JSON.stringify(meta))
      return new Response('{}')
    }) as typeof fetch)

    const { container } = render(<KanjiChips text="人々・月・嘘" onKanji={() => {}} />)
    expect(container.firstChild).toBeNull()

    await act(async () => {
      await dictionary.loadKanji()
    })

    expect(screen.getByRole('button', { name: '人 person' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '月 month, moon' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /々/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /嘘/ })).toBeNull()

    act(() => {
      dictionary.resetDictionary()
    })

    expect(container.firstChild).toBeNull()
  })
})

describe('KanjiDetails unknown kanji fallback', () => {
  it('shows localized fallback notice in en, es, and ja for unknown kanji while keeping static glyph and controls', async () => {
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(undefined)
    const cases: Array<{ lang: Language; message: string; closeLabel: string }> = [
      { lang: 'en', message: 'Details are not available for this character.', closeLabel: 'Close' },
      { lang: 'es', message: 'No hay detalles disponibles para este carácter.', closeLabel: 'Cerrar' },
      { lang: 'ja', message: 'この文字の詳細は利用できません。', closeLabel: '閉じる' },
    ]

    try {
      for (const { lang, message, closeLabel } of cases) {
        cleanup()
        localStorage.clear()

        let container!: HTMLElement
        await act(async () => {
          ;({ container } = render(<KanjiDetails char="龘" onKanji={() => {}} onClose={() => {}} />, lang))
        })

        expect(await screen.findByText(message)).toBeInTheDocument()
        const glyph = container.querySelector('.font-hand.text-8xl')
        expect(glyph?.textContent).toBe('龘')
        expect(glyph).toHaveAttribute('lang', 'ja')
        expect(screen.getByRole('button', { name: closeLabel })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /Save to review|Guardar para repasar|復習に保存/ })).toBeNull()
      }
    } finally {
      strokesSpy.mockRestore()
    }
  })

  it('does not show the fallback notice when kanji details exist', async () => {
    const kanjiSpy = spyOn(dictionary, 'getKanji').mockImplementation((char) => KNOWN_KANJI[char])
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(undefined)
    try {
      await act(async () => {
        render(<KanjiDetails char="人" onKanji={() => {}} />)
      })

      expect(screen.getByText('person')).toBeInTheDocument()
      expect(screen.queryByText('Details are not available for this character.')).toBeNull()
    } finally {
      kanjiSpy.mockRestore()
      strokesSpy.mockRestore()
    }
  })

  it('replaces the fallback notice with kanji details when loadKanji finishes and restores it on resetDictionary', async () => {
    dictionary.resetDictionary()
    const strokesSpy = spyOn(dictionary, 'getStrokes').mockResolvedValue(undefined)
    const rawKanji = [
      ['人', ['person'], ['ジン'], ['ひと'], 2, 1, 'N5'],
    ]
    const meta: dictionary.Meta = { words: 'test-words', kanji: 'test-kanji' }

    vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return new Response(JSON.stringify(rawKanji))
      if (url.endsWith('meta.json')) return new Response(JSON.stringify(meta))
      return new Response('{}')
    }) as typeof fetch)

    try {
      await act(async () => {
        render(<KanjiDetails char="人" onKanji={() => {}} />)
      })

      expect(screen.getByText('Details are not available for this character.')).toBeInTheDocument()
      expect(screen.queryByText('person')).toBeNull()

      await act(async () => {
        await dictionary.loadKanji()
      })

      expect(screen.getByText('person')).toBeInTheDocument()
      expect(screen.getByText('JLPT N5')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Save to review/i })).toBeInTheDocument()
      expect(screen.queryByText('Details are not available for this character.')).toBeNull()

      act(() => {
        dictionary.resetDictionary()
      })

      expect(screen.getByText('Details are not available for this character.')).toBeInTheDocument()
      expect(screen.queryByText('person')).toBeNull()
    } finally {
      strokesSpy.mockRestore()
    }
  })
})
