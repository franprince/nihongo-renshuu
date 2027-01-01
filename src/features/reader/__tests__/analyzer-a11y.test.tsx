import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import type { ReactElement } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { act, fireEvent, render as renderView, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { JapaneseTextarea } from '../components/JapaneseTextarea'
import { LanguagePicker, type LanguageChoice } from '../components/LanguagePicker'
import { DisplayControls, TranscriptionRows, type DisplayOptions } from '../components/SentenceView'
import { LYRICS_ROW_BATCH_SIZE, LyricsView } from '../components/LyricsView'
import { ActiveKanji, KanjiChips, SegmentCard } from '../components/WordCard'
import type { Segment } from '../lib/analyze'
const render = (view: ReactElement) =>
  renderView(
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>{view}</LiveAnnouncerProvider>
    </I18nProvider>,
  )

function politeSlots() {
  return Array.from(document.querySelectorAll('[data-live-announcer] [role="status"]')).map(
    (slot) => slot.textContent,
  )
}

import { resetTokenizerForTests } from '../lib/tokenizer'
import * as dictionary from '../lib/dictionary'
import type { Word } from '../lib/dictionary'
import type { Language } from '../lib/languages'
import { vi } from './vi'

type WorkerReply = { id: number; phrases?: { reading: string; candidates: string[] }[] }
type PendingConvert = { id: number; resolve: (phrases: { reading: string; candidates: string[] }[]) => void }

let pendingConverts: PendingConvert[] = []

class MockTokenizerWorker {
  onmessage: ((event: MessageEvent<WorkerReply>) => void) | null = null

  postMessage(message: { id: number; convert?: string }) {
    if (message.convert !== undefined) {
      pendingConverts.push({
        id: message.id,
        resolve: (phrases) => {
          this.onmessage?.({ data: { id: message.id, phrases } } as MessageEvent<WorkerReply>)
        },
      })
      return
    }
    queueMicrotask(() => {
      this.onmessage?.({ data: { id: message.id } } as MessageEvent<WorkerReply>)
    })
  }
}

function TextareaHarness({ ime }: { ime: boolean }) {
  const [value, setValue] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  return (
    <JapaneseTextarea
      aria-label="Japanese text"
      value={value}
      onValueChange={setValue}
      ime={ime}
      textareaRef={ref}
    />
  )
}

function LanguagePickerHarness({ languages, detected }: { languages: Language[]; detected?: string }) {
  const [choice, setChoice] = useState<LanguageChoice>({ mode: 'en' })
  return <LanguagePicker languages={languages} detected={detected} choice={choice} onChoice={setChoice} />
}

function DisplayControlsHarness() {
  const [options, setOptions] = useState<DisplayOptions>({ furigana: true, romaji: false })
  return <DisplayControls text="日本語" options={options} onOptions={setOptions} />
}

beforeAll(() => {
  const happyDOM = (window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM
  if (location.href === 'about:blank' && happyDOM) {
    happyDOM.setURL('http://localhost:3000/analyzer')
  }
  vi.stubGlobal('Worker', MockTokenizerWorker)
  resetTokenizerForTests()
  vi.spyOn(dictionary, 'getKanji').mockImplementation((char) => char === '日' ? {
    char, meanings: ['day', 'sun', 'Japan'], onyomi: ['ニチ'], kunyomi: ['ひ'], strokeCount: 4, grade: 1, jlpt: 'N5',
  } : undefined)
})

afterEach(() => {
  pendingConverts = []
  localStorage.clear()
})

afterAll(() => {
  resetTokenizerForTests()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('JapaneseTextarea accessibility', () => {
  it('omits combobox ARIA attributes when IME is disabled', () => {
    render(<TextareaHarness ime={false} />)
    const textarea = screen.getByRole('textbox', { name: 'Japanese text' })
    expect(textarea).not.toHaveAttribute('role')
    expect(textarea).not.toHaveAttribute('aria-haspopup')
    expect(textarea).not.toHaveAttribute('aria-autocomplete')
    expect(textarea).not.toHaveAttribute('aria-expanded')
    expect(textarea).not.toHaveAttribute('aria-controls')
    expect(textarea).not.toHaveAttribute('aria-activedescendant')
  })

  it('sets combobox semantics when IME is enabled and renders only options inside role="listbox"', async () => {
    const user = userEvent.setup()
    render(<TextareaHarness ime={true} />)
    const combobox = screen.getByRole('combobox', { name: 'Japanese text' })
    expect(combobox).toHaveAttribute('aria-haspopup', 'listbox')
    expect(combobox).toHaveAttribute('aria-autocomplete', 'list')
    expect(combobox).toHaveAttribute('aria-expanded', 'false')
    expect(combobox).not.toHaveAttribute('aria-controls')
    expect(combobox).not.toHaveAttribute('aria-activedescendant')

    // Type "ka" to enter hiragana composition ("か"), then Space to trigger conversion.
    await user.click(combobox)
    await user.type(combobox, 'ka')
    expect(combobox).toHaveValue('か')

    fireEvent.keyDown(combobox, { key: ' ' })

    await waitFor(() => {
      const converting = screen.getByText('Converting…', { selector: 'p' })
      expect(converting).not.toHaveAttribute('role')
      expect(converting).not.toHaveAttribute('aria-live')
      expect(politeSlots()).toEqual(['Converting…', ''])
    })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(combobox).toHaveAttribute('aria-expanded', 'false')
    expect(combobox).not.toHaveAttribute('aria-controls')

    // Resolve conversion candidates: listbox mounts with only role="option" children, pagination outside.
    expect(pendingConverts.length).toBeGreaterThan(0)
    act(() => {
      pendingConverts[0]!.resolve([{ reading: 'か', candidates: ['か', '蚊', '火'] }])
    })

    const listbox = await screen.findByRole('listbox', { name: 'Conversions' })
    expect(listbox).toHaveAttribute('id', 'ime-candidates')
    expect(combobox).toHaveAttribute('aria-expanded', 'true')
    expect(combobox).toHaveAttribute('aria-controls', 'ime-candidates')
    expect(combobox).toHaveAttribute('aria-activedescendant', 'ime-candidate-0')

    const directChildren = Array.from(listbox.children)
    expect(directChildren.length).toBe(3)
    for (const child of directChildren) {
      expect(child).toHaveAttribute('role', 'option')
    }

    const prevButton = screen.getByRole('button', { name: 'Previous' })
    const nextButton = screen.getByRole('button', { name: 'Next' })
    expect(listbox.contains(prevButton)).toBe(false)
    expect(listbox.contains(nextButton)).toBe(false)
    expect(listbox.closest('.ime-candidates')?.contains(prevButton)).toBe(true)
  })
})

describe('LanguagePicker accessibility and focus', () => {
  const languages: Language[] = [
    { code: 'FR', name: 'French' },
    { code: 'DE', name: 'German' },
    { code: 'ES', name: 'Spanish' },
  ]

  it('avoids dangling aria-controls when closed, names the listbox, retains focus on selection and Escape, and reopens on typing', async () => {
    const user = userEvent.setup()
    const { container } = render(<LanguagePickerHarness languages={languages} />)

    const input = screen.getByRole('combobox', { name: 'Other language' })
    expect(input).toHaveAttribute('aria-autocomplete', 'list')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).not.toHaveAttribute('aria-controls')
    expect(input).not.toHaveAttribute('aria-activedescendant')

    await user.click(input)
    const defaultListbox = screen.getByRole('listbox', { name: 'Translation languages' })
    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(input).toHaveAttribute('aria-controls', defaultListbox.id)
    expect(input).toHaveAttribute('aria-activedescendant', `${defaultListbox.id}-0`)
    expect(screen.getAllByRole('option')).toHaveLength(3)

    // Typing an unmatched query keeps the dropdown open with an empty-state message, announces politely, and clears listbox ARIA references.
    await user.type(input, 'zzz')
    expect(screen.queryByRole('listbox')).toBeNull()
    const emptyMessage = screen.getByText('No matching languages', { selector: 'p' })
    expect(emptyMessage).toBeInTheDocument()
    expect(emptyMessage).not.toHaveAttribute('role')
    expect(emptyMessage).not.toHaveAttribute('aria-live')
    const inlineStatuses = Array.from(container.querySelectorAll('[role="status"]')).filter(
      (el) => !el.closest('[data-live-announcer]'),
    )
    expect(inlineStatuses).toHaveLength(0)
    await waitFor(() => {
      expect(politeSlots()).toEqual(['No matching languages', ''])
    })
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).not.toHaveAttribute('aria-controls')
    expect(input).not.toHaveAttribute('aria-activedescendant')

    // Typing additional non-matching characters must not duplicate the announcement.
    await user.type(input, 'z')
    expect(politeSlots()).toEqual(['No matching languages', ''])

    // Recovering matches and re-entering a non-matching query re-announces once via the alternate polite slot.
    await user.clear(input)
    await user.type(input, 'fr')
    expect(screen.getByRole('listbox', { name: 'Translation languages' })).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'qqq')
    await waitFor(() => {
      expect(politeSlots()).toEqual(['', 'No matching languages'])
    })

    await user.clear(input)
    await user.type(input, 'fr')
    const listbox = screen.getByRole('listbox', { name: 'Translation languages' })
    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(input).toHaveAttribute('aria-controls', listbox.id)
    expect(input).toHaveAttribute('aria-activedescendant', `${listbox.id}-0`)

    // Selecting with Enter keeps focus on the combobox and closes the listbox.
    await user.keyboard('{Enter}')
    expect(input).toHaveFocus()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).not.toHaveAttribute('aria-controls')

    // Pressing Escape after reopening closes the listbox without blurring.
    await user.clear(input)
    await user.type(input, 'ger')
    expect(screen.getByRole('listbox', { name: 'Translation languages' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(input).toHaveFocus()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input).toHaveAttribute('aria-expanded', 'false')

    // Typing again while still focused reopens suggestions without requiring blur and refocus.
    await user.clear(input)
    await user.type(input, 'sp')
    expect(screen.getByRole('listbox', { name: 'Translation languages' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Spanish/i })).toBeInTheDocument()
  })

  it('cancels pointer selection when released outside an option and commits on a full click while keeping focus', async () => {
    const user = userEvent.setup()
    render(<LanguagePickerHarness languages={languages} />)

    const input = screen.getByRole('combobox', { name: 'Other language' })
    await user.click(input)
    await user.type(input, 'ger')

    const germanOption = screen.getByRole('option', { name: /German/i })

    // Pressing pointer down on an option and releasing outside must not commit or close the listbox.
    await user.pointer([
      { keys: '[MouseLeft>]', target: germanOption },
      { keys: '[/MouseLeft]', target: document.body },
    ])
    expect(screen.getByRole('listbox', { name: 'Translation languages' })).toBeInTheDocument()
    expect(input).toHaveFocus()
    expect(input).toHaveValue('ger')

    // Completing a full click on the option commits the selection, closes the listbox, and keeps focus on the combobox.
    await user.click(germanOption)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input).toHaveFocus()
    expect(input).toHaveValue('Deutsch')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).not.toHaveAttribute('aria-controls')
  })
})

describe('DisplayControls accessible names', () => {
  it('renders localized Furigana and Romaji toggle chips with matching accessible names in English', () => {
    render(<DisplayControlsHarness />)

    const furiganaChip = screen.getByRole('button', { name: 'Furigana' })
    expect(furiganaChip).toHaveTextContent('Furigana')
    expect(furiganaChip).not.toHaveAttribute('aria-label')
    expect(furiganaChip.querySelector('[lang="ja"]')).toBeNull()
    expect(furiganaChip.querySelector('.font-hand')).toBeNull()

    const romajiChip = screen.getByRole('button', { name: 'Romaji' })
    expect(romajiChip).toHaveTextContent('Romaji')
    expect(romajiChip).not.toHaveAttribute('aria-label')
  })

  it('renders localized Furigana, Romaji, transcription labels, and lyrics summary in Spanish', async () => {
    renderView(
      <I18nProvider initialLang="es">
        <LiveAnnouncerProvider>
          <div>
            <DisplayControlsHarness />
            <TranscriptionRows hiragana="みず" romaji="mizu" />
            <LyricsView
              text="水"
              lines={[{ text: '水', segments: [] }]}
              options={{ furigana: true, romaji: true }}
              onOptions={() => {}}
              language={{ languages: [], choice: { mode: 'auto' }, onChoice: () => {} }}
              onSelect={() => {}}
              onKanji={() => {}}
            />
          </div>
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    const furiganaButtons = await screen.findAllByRole('button', { name: 'Furigana' })
    expect(furiganaButtons.length).toBeGreaterThanOrEqual(1)
    for (const button of furiganaButtons) {
      expect(button).toHaveTextContent('Furigana')
      expect(button).not.toHaveAttribute('aria-label')
      expect(button.querySelector('[lang="ja"]')).toBeNull()
    }

    const romajiButtons = screen.getAllByRole('button', { name: 'Romaji' })
    expect(romajiButtons.length).toBeGreaterThanOrEqual(1)

    expect(screen.getByText('Hiragana')).toBeInTheDocument()
    expect(screen.getByText('Katakana')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copiar hiragana' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copiar katakana' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copiar romaji' })).toBeInTheDocument()

    const summary = screen.getByText((_content, element) => element?.tagName === 'SUMMARY' && element.textContent === 'Kana / Romaji')
    expect(summary).toBeInTheDocument()
    expect(summary.querySelector('[lang="ja"]')).toBeNull()
  })

  it('renders Japanese script labels, lang="ja" furigana styling, and localized lyrics summary in Japanese', async () => {
    renderView(
      <I18nProvider initialLang="ja">
        <LiveAnnouncerProvider>
          <div>
            <DisplayControlsHarness />
            <TranscriptionRows hiragana="みず" romaji="mizu" />
            <LyricsView
              text="水"
              lines={[{ text: '水', segments: [] }]}
              options={{ furigana: true, romaji: true }}
              onOptions={() => {}}
              language={{ languages: [], choice: { mode: 'auto' }, onChoice: () => {} }}
              onSelect={() => {}}
              onKanji={() => {}}
            />
          </div>
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    const romajiButtons = await screen.findAllByRole('button', { name: 'ローマ字' })
    expect(romajiButtons.length).toBeGreaterThanOrEqual(1)

    const furiganaButtons = screen.getAllByRole('button', { name: 'ふりがな' })
    expect(furiganaButtons.length).toBeGreaterThanOrEqual(1)
    for (const button of furiganaButtons) {
      expect(button).not.toHaveAttribute('aria-label')
      const span = button.querySelector('span')
      expect(span).toHaveAttribute('lang', 'ja')
      expect(span).toHaveClass('font-hand')
    }

    expect(screen.getByText('ひらがな')).toBeInTheDocument()
    expect(screen.getByText('カタカナ')).toBeInTheDocument()
    expect(screen.getByText((_content, element) => element?.tagName === 'SPAN' && element.textContent === 'ローマ字')).toBeInTheDocument()

    expect(screen.getByText((_content, element) => element?.tagName === 'SUMMARY' && element.textContent === 'かな / ローマ字')).toBeInTheDocument()
  })

  it('renders visible English script labels in TranscriptionRows and LyricsView disclosure', () => {
    render(
      <div>
        <TranscriptionRows hiragana="みず" romaji="mizu" />
        <LyricsView
          text="水"
          lines={[{ text: '水', segments: [] }]}
          options={{ furigana: true, romaji: true }}
          onOptions={() => {}}
          language={{ languages: [], choice: { mode: 'auto' }, onChoice: () => {} }}
          onSelect={() => {}}
          onKanji={() => {}}
        />
      </div>,
    )

    expect(screen.getByText('Hiragana')).toBeInTheDocument()
    expect(screen.getByText('Katakana')).toBeInTheDocument()
    expect(screen.getByText((_content, element) => element?.tagName === 'SPAN' && element.textContent === 'Romaji')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy hiragana' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy katakana' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy romaji' })).toBeInTheDocument()

    const summary = screen.getByText((_content, element) => element?.tagName === 'SUMMARY' && element.textContent === 'Kana / Romaji')
    expect(summary).toBeInTheDocument()
    expect(summary.querySelector('[lang="ja"]')).toBeNull()
  })
})

describe('WordCard accessible names', () => {
  const makeWord = (id: number, senseCount: number): Word => ({
    id,
    kanji: ['日'],
    kana: ['ひ'],
    senses: Array.from({ length: senseCount }, (_, i) => ({
      pos: ['noun'],
      glosses: [`meaning ${i + 1}`],
      notes: [],
    })),
    common: true,
    jlpt: 'N5',
  })

  it('renders visible localized labels on More toggles in both collapsed and expanded states', async () => {
    const user = userEvent.setup()
    const segment: Segment = {
      index: 0,
      type: 'word',
      surface: '日',
      base: '日',
      reading: 'ひ',
      romaji: 'hi',
      furigana: [{ text: '日', rt: 'ひ' }],
      posLabel: 'noun',
      parts: [],
      entries: [makeWord(1, 8), makeWord(2, 1), makeWord(3, 1)],
    }

    render(<SegmentCard segment={segment} onKanji={() => {}} />)

    const moreMeanings = screen.getByRole('button', { name: '+3 more meanings' })
    expect(moreMeanings).toHaveTextContent('+3 more meanings')
    expect(moreMeanings.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    await user.click(moreMeanings)
    const fewerMeanings = screen.getByRole('button', { name: 'Fewer meanings' })
    expect(fewerMeanings).toHaveTextContent('Fewer meanings')

    const moreMatches = screen.getByRole('button', { name: '+2 other dictionary matches' })
    expect(moreMatches).toHaveTextContent('+2 other dictionary matches')
    await user.click(moreMatches)
    const hideMatches = screen.getByRole('button', { name: 'Hide other dictionary matches' })
    expect(hideMatches).toHaveTextContent('Hide other dictionary matches')
    expect(screen.queryByText(/Showing \d+ of \d+ matches/)).not.toBeInTheDocument()
  })

  it('caps expanded dictionary matches at 6, updates collapsed label, and shows localized truncation note', async () => {
    const user = userEvent.setup()
    const segment: Segment = {
      index: 0,
      type: 'word',
      surface: 'の',
      base: 'の',
      reading: 'の',
      romaji: 'no',
      furigana: [{ text: 'の' }],
      posLabel: 'particle',
      parts: [],
      entries: Array.from({ length: 10 }, (_, i) => makeWord(i + 1, 1)),
    }

    const cases = [
      { lang: 'en' as const, collapsed: '+6 other dictionary matches', expanded: 'Hide other dictionary matches', note: 'Showing 6 of 9 matches' },
      { lang: 'es' as const, collapsed: '+6 otras coincidencias del diccionario', expanded: 'Ocultar otras coincidencias del diccionario', note: 'Mostrando 6 de 9 coincidencias' },
      { lang: 'ja' as const, collapsed: '他+6件の辞書候補', expanded: '他の辞書候補を隠す', note: '9件中6件の候補を表示中' },
    ]

    for (const { lang, collapsed, expanded, note } of cases) {
      const { unmount } = renderView(
        <I18nProvider initialLang={lang}>
          <LiveAnnouncerProvider>
            <SegmentCard segment={segment} onKanji={() => {}} />
          </LiveAnnouncerProvider>
        </I18nProvider>,
      )

      const toggle = await screen.findByRole('button', { name: collapsed })
      expect(toggle).toHaveTextContent(collapsed)
      await user.click(toggle)

      const expandedToggle = screen.getByRole('button', { name: expanded })
      expect(expandedToggle).toHaveTextContent(expanded)
      expect(screen.getAllByRole('listitem')).toHaveLength(7) // 1 main sense + 6 other matches
      expect(screen.getByText(note)).toBeInTheDocument()

      unmount()
    }
  })

  it('uses visible kanji and meanings as KanjiChips accessible name while keeping title tooltip', () => {
    render(
      <ActiveKanji value="日">
        <KanjiChips text="日" onKanji={() => {}} />
      </ActiveKanji>,
    )

    const chip = screen.getByRole('button', { name: '日 day, sun' })
    expect(chip).not.toHaveAttribute('aria-label')
    expect(chip).toHaveAttribute('title', 'Show 日 in the kanji panel')
    expect(chip).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('LyricsView live-region announcements', () => {
  it('announces translating once per pending transition without mounting per-group role="status" nodes', async () => {
    const lines = [
      { text: '猫を見た', segments: [] },
      { text: '犬も見た', segments: [] },
    ]
    const language = { languages: [], choice: { mode: 'auto' as const }, onChoice: () => {} }
    const viewProps = {
      text: '猫を見た\n犬も見た',
      lines,
      options: { furigana: true, romaji: true },
      onOptions: () => {},
      language,
      onSelect: () => {},
      onKanji: () => {},
    }

    const { container, rerender } = render(
      <LyricsView {...viewProps} translation={{ status: 'loading' }} />,
    )

    const inlineStatuses = Array.from(container.querySelectorAll('[role="status"]')).filter(
      (el) => !el.closest('[data-live-announcer]'),
    )
    expect(inlineStatuses).toHaveLength(0)

    await waitFor(() => {
      expect(politeSlots()).toEqual(['Translating', ''])
    })

    // Re-rendering while still pending must not duplicate the announcement.
    rerender(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <LyricsView {...viewProps} selected={0} translation={{ status: 'loading' }} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    expect(politeSlots()).toEqual(['Translating', ''])

    // Transitioning done -> loading announces once again via the alternate slot.
    rerender(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <LyricsView {...viewProps} translation={{ status: 'done', value: 'Saw a cat\nSaw a dog', provider: 'DeepL' }} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    rerender(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <LyricsView {...viewProps} translation={{ status: 'loading' }} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    await waitFor(() => {
      expect(politeSlots()).toEqual(['', 'Translating'])
    })
  })

  it('announces the updated line count when clicking "Show more lines"', async () => {
    const totalLines = LYRICS_ROW_BATCH_SIZE + 5
    const lines = Array.from({ length: totalLines }, (_, i) => ({
      text: `行${i + 1}`,
      segments: [],
    }))
    const language = { languages: [], choice: { mode: 'auto' as const }, onChoice: () => {} }

    const translatedLines = lines.map((_, i) => `Line ${i + 1}`)

    render(
      <LyricsView
        text={lines.map((line) => line.text).join('\n')}
        lines={lines}
        translation={{ status: 'done', value: translatedLines.join('\n'), lines: translatedLines, provider: 'DeepL' }}
        options={{ furigana: true, romaji: false }}
        onOptions={() => {}}
        language={language}
        onSelect={() => {}}
        onKanji={() => {}}
      />,
    )

    const showMoreButton = screen.getByRole('button', { name: 'Show more lines (5 remaining)' })
    expect(showMoreButton).toHaveClass('min-h-11')
    fireEvent.click(showMoreButton)

    await waitFor(() => {
      expect(politeSlots()).toEqual([`Showing ${totalLines} of ${totalLines} lines`, ''])
    })
    expect(screen.getAllByRole('listitem')).toHaveLength(totalLines)
    expect(screen.queryByRole('button', { name: /Show more lines/i })).toBeNull()
  })
})
