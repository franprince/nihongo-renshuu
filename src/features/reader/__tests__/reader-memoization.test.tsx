import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { IpadicFeatures } from 'kuromoji'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { SpeakButton } from '@/components/ui/speak-button'
import { I18nProvider, useI18n, type Language as AppLanguage } from '@/lib/i18n'
import { KanjiDetails } from '../components/KanjiSheet'
import { LanguagePicker } from '../components/LanguagePicker'
import { LYRICS_ROW_BATCH_SIZE, LyricsRow, LyricsView } from '../components/LyricsView'
import {
  DictionaryFootnote,
  DisplayControls,
  ProviderBadge,
  Reading,
  TranslationContent,
  TranslationLinks,
  type Translation,
} from '../components/SentenceView'
import * as analyzeLib from '../lib/analyze'
import * as dictionary from '../lib/dictionary'
import * as japaneseLib from '../lib/japanese'
import * as languages from '../lib/languages'
import { resetTokenizerForTests } from '../lib/tokenizer'
import * as translate from '../lib/translate'
import ReaderApp from '../reader-app'
import { vi } from './vi'

const SENTENCE_TEXT = '本を読む'
const LYRICS_TEXT = '本を読む\n猫を見る'

function I18nWrapper({ children }: { children: ReactNode }) {
  return <I18nProvider initialLang="en">{children}</I18nProvider>
}

function LiveRegionWrapper({ children }: { children: ReactNode }) {
  return (
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>{children}</LiveAnnouncerProvider>
    </I18nProvider>
  )
}

function politeSlots() {
  return Array.from(document.querySelectorAll('[data-live-announcer] [role="status"]')).map(
    (slot) => slot.textContent,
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

function stubWideScreen() {
  const mm = ((query: string) => ({
    matches: query.includes('1024'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  vi.stubGlobal('matchMedia', mm)
  window.matchMedia = mm
}

function stubReaderFetch(restPromise?: Promise<dictionary.RawWord[]>, options?: { configured?: boolean }) {
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('words-common.json')) return new Response(JSON.stringify(CORE_WORDS))
    if (url.endsWith('kanji.json')) return new Response(JSON.stringify(CORE_KANJI))
    if (url.endsWith('meta.json')) return new Response(JSON.stringify(META))
    if (url.endsWith('words-rest.json')) {
      const words = restPromise ? await restPromise : []
      return new Response(JSON.stringify(words))
    }
    if (url.endsWith('strokes.json')) return new Response('{}')
    if (url.includes('/api/reader/languages')) {
      const payload = options?.configured === undefined
        ? { languages: [], detected: 'EN-US' }
        : { languages: [], detected: 'EN-US', configured: options.configured }
      return new Response(JSON.stringify(payload))
    }
    return new Response(JSON.stringify({ text: 'Read a book', provider: 'DeepL' }))
  }) as typeof fetch)
}

function makeLyricsLines(count: number, prefix = '本', wordsPerLine = 2): analyzeLib.ReadingLine[] {
  const lines: analyzeLib.ReadingLine[] = []
  let index = 0
  for (let i = 0; i < count; i++) {
    const segments: analyzeLib.Segment[] = []
    for (let w = 0; w < wordsPerLine; w++) {
      if (w % 2 === 0) {
        segments.push({
          type: 'word',
          index: index++,
          surface: `${prefix}${i}${w > 0 ? `_${w}` : ''}`,
          base: prefix,
          reading: 'ほん',
          romaji: 'hon',
          furigana: [{ text: prefix, rt: 'ほん' }, { text: `${i}${w > 0 ? `_${w}` : ''}` }],
          posLabel: 'noun',
          parts: [],
          entries: [],
        })
      } else {
        segments.push({
          type: 'word',
          index: index++,
          surface: `読む${i}${w > 1 ? `_${w}` : ''}`,
          base: '読む',
          reading: 'よむ',
          romaji: 'yomu',
          furigana: [{ text: '読', rt: 'よ' }, { text: `む${i}${w > 1 ? `_${w}` : ''}` }],
          posLabel: 'verb',
          parts: [],
          entries: [],
        })
      }
    }
    lines.push({
      text: segments.map((s) => s.surface).join(''),
      segments,
    })
  }
  return lines
}

function StatefulLyricsHarness({
  lines,
  translation,
  detected,
  target,
  initialSelected,
}: {
  lines: analyzeLib.ReadingLine[]
  translation?: Translation
  detected?: string
  target?: string
  initialSelected?: number
}) {
  const [selected, setSelected] = useState<number | undefined>(initialSelected)
  const [options, setOptions] = useState({ furigana: true, romaji: true })
  const text = useMemo(() => lines.map((line) => line.text).join('\n'), [lines])
  const language = useMemo(
    () => ({ languages: [], detected, target, choice: { mode: 'auto' as const }, onChoice: () => {} }),
    [detected, target],
  )
  const handleSelect = useCallback((idx: number) => setSelected((cur) => (cur === idx ? undefined : idx)), [])
  const handleKanji = useCallback(() => {}, [])
  return (
    <LyricsView
      text={text}
      lines={lines}
      translation={translation}
      options={options}
      onOptions={setOptions}
      language={language}
      selected={selected}
      onSelect={handleSelect}
      onKanji={handleKanji}
    />
  )
}

describe('Reader memoization and prop stability', () => {
  beforeEach(() => {
    dictionary.resetDictionary()
    languages.resetLanguageCacheForTests()
    translate.resetTranslateCacheForTests()
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/')
    localStorage.clear()
    sessionStorage.clear()
    stubWideScreen()
    resetTokenizerForTests()
    vi.stubGlobal('Worker', MockWorker)
  })

  afterEach(() => {
    cleanup()
    resetTokenizerForTests()
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/')
    localStorage.clear()
    sessionStorage.clear()
    languages.resetLanguageCacheForTests()
    translate.resetTranslateCacheForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  afterAll(() => {
    dictionary.resetDictionary()
  })

  it('skips wordsWithKanji, transcriptions while typing in sentence mode', async () => {
    stubReaderFetch()
    const wordsWithKanjiSpy = vi.spyOn(dictionary, 'wordsWithKanji')
    const wordsWithKanjiAsyncSpy = vi.spyOn(dictionary, 'wordsWithKanjiAsync')
    const transcriptionsSpy = vi.spyOn(analyzeLib, 'transcriptions')

    window.history.replaceState(null, '', `/?q=${encodeURIComponent(SENTENCE_TEXT)}`)
    render(<ReaderApp title="Reader" />, { wrapper: I18nWrapper })

    await screen.findByRole('heading', { name: 'Words' })
    await screen.findByRole('complementary', { name: 'Kanji' })

    // Reset counters after initial load and debounced analysis settle
    wordsWithKanjiSpy.mockClear()
    wordsWithKanjiAsyncSpy.mockClear()
    transcriptionsSpy.mockClear()

    const textarea = screen.getByLabelText('Text to read') as HTMLTextAreaElement

    // Type several keystrokes synchronously (before the 280ms debounce fires)
    await act(async () => {
      fireEvent.change(textarea, { target: { value: `${SENTENCE_TEXT}あ` } })
      fireEvent.change(textarea, { target: { value: `${SENTENCE_TEXT}あい` } })
      fireEvent.change(textarea, { target: { value: `${SENTENCE_TEXT}あいう` } })
    })

    expect(textarea.value).toBe(`${SENTENCE_TEXT}あいう`)
    expect(wordsWithKanjiSpy).toHaveBeenCalledTimes(0)
    expect(wordsWithKanjiAsyncSpy).toHaveBeenCalledTimes(0)
    expect(transcriptionsSpy).toHaveBeenCalledTimes(0)
  })

  it('skips wordsWithKanji, transcriptions while typing in lyrics mode', async () => {
    stubReaderFetch()
    const wordsWithKanjiSpy = vi.spyOn(dictionary, 'wordsWithKanji')
    const wordsWithKanjiAsyncSpy = vi.spyOn(dictionary, 'wordsWithKanjiAsync')
    const transcriptionsSpy = vi.spyOn(analyzeLib, 'transcriptions')

    window.history.replaceState(null, '', `/?q=${encodeURIComponent(LYRICS_TEXT)}`)
    render(<ReaderApp title="Reader" />, { wrapper: I18nWrapper })

    await screen.findByRole('list', { name: 'Lyrics' })
    await screen.findByRole('complementary', { name: 'Kanji' })

    wordsWithKanjiSpy.mockClear()
    wordsWithKanjiAsyncSpy.mockClear()
    transcriptionsSpy.mockClear()

    const textarea = screen.getByLabelText('Text to read') as HTMLTextAreaElement

    await act(async () => {
      fireEvent.change(textarea, { target: { value: `${LYRICS_TEXT}あ` } })
      fireEvent.change(textarea, { target: { value: `${LYRICS_TEXT}あい` } })
    })

    expect(wordsWithKanjiSpy).toHaveBeenCalledTimes(0)
    expect(wordsWithKanjiAsyncSpy).toHaveBeenCalledTimes(0)
    expect(transcriptionsSpy).toHaveBeenCalledTimes(0)
  })

  it('does not invoke wordsWithKanji when selecting words while panelKanji is unchanged', async () => {
    stubReaderFetch()
    const wordsWithKanjiSpy = vi.spyOn(dictionary, 'wordsWithKanji')
    const wordsWithKanjiAsyncSpy = vi.spyOn(dictionary, 'wordsWithKanjiAsync')

    window.history.replaceState(null, '', `/?q=${encodeURIComponent(SENTENCE_TEXT)}`)
    render(<ReaderApp title="Reader" />, { wrapper: I18nWrapper })

    await screen.findByRole('heading', { name: 'Words' })
    await screen.findByRole('complementary', { name: 'Kanji' })

    wordsWithKanjiSpy.mockClear()
    wordsWithKanjiAsyncSpy.mockClear()

    // Click a word button in SentenceView (読む renders with furigana/romaji as 読(よ)むyomu)
    const wordButtons = screen.getAllByRole('button', { pressed: false }).filter((b) => b.textContent?.includes('yomu'))
    expect(wordButtons.length).toBeGreaterThan(0)

    await act(async () => {
      fireEvent.click(wordButtons[0]!)
    })

    expect(wordsWithKanjiSpy).toHaveBeenCalledTimes(0)
    expect(wordsWithKanjiAsyncSpy).toHaveBeenCalledTimes(0)
  })

  it('does not invoke wordsWithKanji when selecting words in lyrics mode while panelKanji is unchanged', async () => {
    stubReaderFetch()
    const wordsWithKanjiSpy = vi.spyOn(dictionary, 'wordsWithKanji')
    const wordsWithKanjiAsyncSpy = vi.spyOn(dictionary, 'wordsWithKanjiAsync')

    window.history.replaceState(null, '', `/?q=${encodeURIComponent(LYRICS_TEXT)}`)
    render(<ReaderApp title="Reader" />, { wrapper: I18nWrapper })

    await screen.findByRole('list', { name: 'Lyrics' })
    await screen.findByRole('complementary', { name: 'Kanji' })

    wordsWithKanjiSpy.mockClear()
    wordsWithKanjiAsyncSpy.mockClear()

    // Click a word button in LyricsView (猫 renders with furigana as 猫(ねこ))
    const catButton = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('猫'))
    expect(catButton).toBeDefined()

    await act(async () => {
      fireEvent.click(catButton!)
    })

    expect(wordsWithKanjiSpy).toHaveBeenCalledTimes(0)
    expect(wordsWithKanjiAsyncSpy).toHaveBeenCalledTimes(0)
  })

  it('updates KanjiDetails example words when dictVersion increments after loadRest adds words', async () => {
    // Ensure core dictionary has loaded at least once
    stubReaderFetch()
    await dictionary.loadCore()

    const wordsWithKanjiSpy = vi.spyOn(dictionary, 'wordsWithKanji')
    const wordsWithKanjiAsyncSpy = vi.spyOn(dictionary, 'wordsWithKanjiAsync')
    const onKanji = vi.fn()

    let rerender!: ReturnType<typeof render>['rerender']
    await act(async () => {
      const rendered = render(<KanjiDetails char="本" dictVersion={1} onKanji={onKanji} />, { wrapper: I18nWrapper })
      rerender = rendered.rerender
    })

    expect(wordsWithKanjiSpy).toHaveBeenCalledTimes(0)
    expect(wordsWithKanjiAsyncSpy).toHaveBeenCalledTimes(1)

    // Re-rendering with unchanged props skips KanjiDetails completely
    await act(async () => {
      rerender(<KanjiDetails char="本" dictVersion={1} onKanji={onKanji} />)
    })
    expect(wordsWithKanjiAsyncSpy).toHaveBeenCalledTimes(1)

    // Simulate loadRest adding a new uncommon word containing 本, followed by dictVersion increment
    // A one-character headword ranks inside the 12-example limit even with the full common dictionary loaded.
    const uniqueReading = 'ほんテスト'
    dictionary.addWords([[['本'], [uniqueReading], [[['noun'], ['book test'], []]], 1, 'N5']])

    await act(async () => {
      rerender(<KanjiDetails char="本" dictVersion={2} onKanji={onKanji} />)
    })

    await waitFor(() => {
      expect(screen.getByText(uniqueReading)).toBeInTheDocument()
    })
    expect(wordsWithKanjiSpy).toHaveBeenCalledTimes(0)
    expect(wordsWithKanjiAsyncSpy).toHaveBeenCalledTimes(2)

    // Subsequent re-render with the same dictVersion remains memoized
    await act(async () => {
      rerender(<KanjiDetails char="本" dictVersion={2} onKanji={onKanji} />)
    })
    expect(wordsWithKanjiAsyncSpy).toHaveBeenCalledTimes(2)
  })

  it('re-renders only the affected Reading lines on word clicks in a 60-line song', async () => {
    const lines = makeLyricsLines(60)
    const readingSpy = vi.spyOn(Reading as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const hiraToKataSpy = vi.spyOn(japaneseLib, 'hiraToKata')

    render(<StatefulLyricsHarness lines={lines} />, { wrapper: I18nWrapper })

    expect(readingSpy).toHaveBeenCalledTimes(LYRICS_ROW_BATCH_SIZE)
    expect(hiraToKataSpy).toHaveBeenCalledTimes(0)

    readingSpy.mockClear()
    hiraToKataSpy.mockClear()

    // Click a word on line 0: only line 0 should re-render
    const line0Word = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('本(ほん)0'))
    expect(line0Word).toBeDefined()
    await act(async () => {
      fireEvent.click(line0Word!)
    })
    expect(readingSpy).toHaveBeenCalledTimes(1)
    expect(line0Word).toHaveAttribute('aria-pressed', 'true')
    expect(hiraToKataSpy).toHaveBeenCalledTimes(0)

    readingSpy.mockClear()

    // Click a word on line 1: only line 0 (deselected) and line 1 (selected) should re-render
    const line1Word = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('本(ほん)1'))
    expect(line1Word).toBeDefined()
    await act(async () => {
      fireEvent.click(line1Word!)
    })
    expect(readingSpy).toHaveBeenCalledTimes(2)
    expect(line0Word).toHaveAttribute('aria-pressed', 'false')
    expect(line1Word).toHaveAttribute('aria-pressed', 'true')
    expect(hiraToKataSpy).toHaveBeenCalledTimes(0)

    readingSpy.mockClear()

    // Click another word on line 1: only line 1 should re-render
    const line1SecondWord = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('読(よ)む1'))
    expect(line1SecondWord).toBeDefined()
    await act(async () => {
      fireEvent.click(line1SecondWord!)
    })
    expect(readingSpy).toHaveBeenCalledTimes(1)
    expect(line1SecondWord).toHaveAttribute('aria-pressed', 'true')

    readingSpy.mockClear()

    // Closing the word details card re-renders only line 1
    const closeButton = screen.getByRole('button', { name: 'Close word details' })
    await act(async () => {
      fireEvent.click(closeButton)
    })
    expect(readingSpy).toHaveBeenCalledTimes(1)
    expect(line1SecondWord).toHaveAttribute('aria-pressed', 'false')
  })

  it('re-renders at most 2 LyricsRow/Reading rows and 0 shared child components or persistent SpeakButtons on word clicks in a 50-line song', async () => {
    const lines = makeLyricsLines(50)
    const translatedLines = lines.map((_, i) => `Translation line ${i + 1}`)
    const translation: Translation = {
      status: 'done',
      value: translatedLines.join('\n'),
      provider: 'DeepL',
      lines: translatedLines,
    }

    const originalSpeechSynthesis = Object.getOwnPropertyDescriptor(window, 'speechSynthesis')
    const getVoicesSpy = vi.fn(() => [{ lang: 'ja-JP', name: 'Kyoko' } as SpeechSynthesisVoice])
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: getVoicesSpy,
        addEventListener: () => {},
        removeEventListener: () => {},
        cancel: () => {},
        speak: () => {},
      },
      writable: true,
      enumerable: true,
      configurable: true,
    })

    const lyricsRowSpy = vi.spyOn(LyricsRow as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const readingSpy = vi.spyOn(Reading as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const translationContentSpy = vi.spyOn(TranslationContent as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const speakButtonSpy = vi.spyOn(SpeakButton as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const languagePickerSpy = vi.spyOn(LanguagePicker as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const displayControlsSpy = vi.spyOn(DisplayControls as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const translationLinksSpy = vi.spyOn(TranslationLinks as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const providerBadgeSpy = vi.spyOn(ProviderBadge as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const dictionaryFootnoteSpy = vi.spyOn(DictionaryFootnote as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const encodeSpy = vi.spyOn(globalThis, 'encodeURIComponent')

    const clearAllSpies = () => {
      lyricsRowSpy.mockClear()
      readingSpy.mockClear()
      translationContentSpy.mockClear()
      speakButtonSpy.mockClear()
      languagePickerSpy.mockClear()
      displayControlsSpy.mockClear()
      translationLinksSpy.mockClear()
      providerBadgeSpy.mockClear()
      dictionaryFootnoteSpy.mockClear()
      encodeSpy.mockClear()
      getVoicesSpy.mockClear()
    }

    try {
      render(
        <StatefulLyricsHarness lines={lines} translation={translation} detected="ES" target="ES" />,
        { wrapper: I18nWrapper },
      )

      expect(lyricsRowSpy).toHaveBeenCalledTimes(LYRICS_ROW_BATCH_SIZE)
      expect(readingSpy).toHaveBeenCalledTimes(LYRICS_ROW_BATCH_SIZE)
      expect(translationContentSpy).toHaveBeenCalledTimes(LYRICS_ROW_BATCH_SIZE)
      expect(speakButtonSpy).toHaveBeenCalledTimes(LYRICS_ROW_BATCH_SIZE + 1)
      expect(languagePickerSpy).toHaveBeenCalledTimes(1)
      expect(displayControlsSpy).toHaveBeenCalledTimes(1)
      expect(translationLinksSpy).toHaveBeenCalledTimes(1)
      expect(providerBadgeSpy).toHaveBeenCalledTimes(1)
      expect(dictionaryFootnoteSpy).toHaveBeenCalledTimes(1)
      expect(encodeSpy).toHaveBeenCalledTimes(1)

      clearAllSpies()

      // Click a word on line 1 (index 0): only 1 LyricsRow, 1 Reading, and the newly mounted SegmentCard SpeakButton render
      const line1Word = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('本(ほん)0'))
      expect(line1Word).toBeDefined()
      await act(async () => {
        fireEvent.click(line1Word!)
      })

      expect(lyricsRowSpy).toHaveBeenCalledTimes(1)
      expect(readingSpy).toHaveBeenCalledTimes(1)
      expect(translationContentSpy).toHaveBeenCalledTimes(0)
      expect(speakButtonSpy).toHaveBeenCalledTimes(1)
      // Only the newly mounted SegmentCard SpeakButton invokes useSyncExternalStore (0 calls from persistent buttons)
      expect(getVoicesSpy.mock.calls.length).toBeLessThanOrEqual(3)
      expect(languagePickerSpy).toHaveBeenCalledTimes(0)
      expect(displayControlsSpy).toHaveBeenCalledTimes(0)
      expect(translationLinksSpy).toHaveBeenCalledTimes(0)
      expect(providerBadgeSpy).toHaveBeenCalledTimes(0)
      expect(dictionaryFootnoteSpy).toHaveBeenCalledTimes(0)
      expect(encodeSpy).toHaveBeenCalledTimes(0)

      // Expand to load line 25 (index 24), then clear spies to test switching selection across batches
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Show more lines (30 remaining)' }))
      })

      clearAllSpies()

      // Switch selection to line 25 (index 24): at most 2 LyricsRow/Reading rows, 0 shared children, only 1 newly mounted SegmentCard SpeakButton
      const line25Word = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('本(ほん)24'))
      expect(line25Word).toBeDefined()
      await act(async () => {
        fireEvent.click(line25Word!)
      })

      expect(lyricsRowSpy).toHaveBeenCalledTimes(2)
      expect(readingSpy).toHaveBeenCalledTimes(2)
      expect(translationContentSpy).toHaveBeenCalledTimes(0)
      expect(speakButtonSpy).toHaveBeenCalledTimes(1)
      expect(getVoicesSpy.mock.calls.length).toBeLessThanOrEqual(3)
      expect(languagePickerSpy).toHaveBeenCalledTimes(0)
      expect(displayControlsSpy).toHaveBeenCalledTimes(0)
      expect(translationLinksSpy).toHaveBeenCalledTimes(0)
      expect(providerBadgeSpy).toHaveBeenCalledTimes(0)
      expect(dictionaryFootnoteSpy).toHaveBeenCalledTimes(0)
      expect(encodeSpy).toHaveBeenCalledTimes(0)

      clearAllSpies()

      // Closing the word details card re-renders 1 LyricsRow, 1 Reading, 0 SpeakButtons, and 0 getVoices calls
      const closeButton = screen.getByRole('button', { name: 'Close word details' })
      await act(async () => {
        fireEvent.click(closeButton)
      })

      expect(lyricsRowSpy).toHaveBeenCalledTimes(1)
      expect(readingSpy).toHaveBeenCalledTimes(1)
      expect(translationContentSpy).toHaveBeenCalledTimes(0)
      expect(speakButtonSpy).toHaveBeenCalledTimes(0)
      expect(getVoicesSpy).toHaveBeenCalledTimes(0)
      expect(languagePickerSpy).toHaveBeenCalledTimes(0)
      expect(displayControlsSpy).toHaveBeenCalledTimes(0)
      expect(translationLinksSpy).toHaveBeenCalledTimes(0)
      expect(providerBadgeSpy).toHaveBeenCalledTimes(0)
      expect(dictionaryFootnoteSpy).toHaveBeenCalledTimes(0)
      expect(encodeSpy).toHaveBeenCalledTimes(0)
    } finally {
      if (originalSpeechSynthesis) {
        Object.defineProperty(window, 'speechSynthesis', originalSpeechSynthesis)
      } else {
        delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis
      }
    }
  })

  it('updates LyricsRow immediately when options, translation, language.target, lines, or locale change', async () => {
    const initialLines = makeLyricsLines(2)
    const updatedLines = makeLyricsLines(3)
    const originalSpeechSynthesis = Object.getOwnPropertyDescriptor(window, 'speechSynthesis')
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [{ lang: 'ja-JP', name: 'Kyoko' } as SpeechSynthesisVoice],
        addEventListener: () => {},
        removeEventListener: () => {},
        cancel: () => {},
        speak: () => {},
      },
      writable: true,
      enumerable: true,
      configurable: true,
    })

    function LocaleSwitchButton({ nextLang }: { nextLang: AppLanguage }) {
      const { setLang } = useI18n()
      return <button type="button" onClick={() => setLang(nextLang)}>Switch locale</button>
    }

    try {
      const { rerender } = render(
        <>
          <LocaleSwitchButton nextLang="es" />
          <StatefulLyricsHarness
            lines={initialLines}
            translation={{ status: 'done', value: 'First\nSecond', provider: 'DeepL', lines: ['First', 'Second'] }}
            target="ES"
            detected="ES"
          />
        </>,
        { wrapper: I18nWrapper },
      )

      expect(screen.getByText('First')).toBeInTheDocument()
      expect(screen.getAllByText('hon yomu')).toHaveLength(2)
      expect(screen.getByRole('button', { name: 'Listen to line 1' })).toBeInTheDocument()

      // Toggle romaji off via DisplayControls
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Romaji' }))
      })
      expect(screen.queryByText('hon yomu')).toBeNull()

      // Update translation, target, and lines
      await act(async () => {
        rerender(
          <>
            <LocaleSwitchButton nextLang="es" />
            <StatefulLyricsHarness
              lines={updatedLines}
              translation={{ status: 'done', value: 'Uno\nDos\nTres', provider: 'DeepL', lines: ['Uno', 'Dos', 'Tres'] }}
              target="EN-US"
              detected="EN-US"
            />
          </>,
        )
      })

      expect(screen.getByText('Tres')).toBeInTheDocument()
      expect(screen.getAllByRole('listitem')).toHaveLength(3)

      // Switch locale to Spanish and verify row SpeakButton label updates
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Switch locale' }))
      })
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Listen to line 1' })).toBeNull()
      })
    } finally {
      if (originalSpeechSynthesis) {
        Object.defineProperty(window, 'speechSynthesis', originalSpeechSynthesis)
      } else {
        delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis
      }
    }
  })

  it('defers TranscriptionRows until the details disclosure opens and memoizes it across word clicks', async () => {
    const lines = makeLyricsLines(3)
    const hiraToKataSpy = vi.spyOn(japaneseLib, 'hiraToKata')
    const writeText = vi.fn(() => Promise.resolve())
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    try {
      const { container } = render(<StatefulLyricsHarness lines={lines} />, { wrapper: I18nWrapper })

      // Closed by default: TranscriptionRows is not mounted and hiraToKata is not called
      expect(hiraToKataSpy).toHaveBeenCalledTimes(0)
      expect(screen.queryByRole('button', { name: 'Copy hiragana' })).toBeNull()

      // Clicking a word while closed triggers 0 hiraToKata calls
      const line0Word = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('本(ほん)0'))
      expect(line0Word).toBeDefined()
      await act(async () => {
        fireEvent.click(line0Word!)
      })
      expect(hiraToKataSpy).toHaveBeenCalledTimes(0)

      // Opening the <details> disclosure renders hiragana, katakana, and romaji rows with working copy buttons
      const details = container.querySelector('details') as HTMLDetailsElement
      expect(details).not.toBeNull()
      await act(async () => {
        details.open = true
        fireEvent(details, new Event('toggle'))
      })

      expect(hiraToKataSpy).toHaveBeenCalledTimes(1)
      const copyHiragana = screen.getByRole('button', { name: 'Copy hiragana' })
      const copyKatakana = screen.getByRole('button', { name: 'Copy katakana' })
      const copyRomaji = screen.getByRole('button', { name: 'Copy romaji' })

      await act(async () => {
        fireEvent.click(copyHiragana)
        fireEvent.click(copyKatakana)
        fireEvent.click(copyRomaji)
      })
      expect(writeText).toHaveBeenCalledWith('ほんよむ\nほんよむ\nほんよむ')
      expect(writeText).toHaveBeenCalledWith('ホンヨム\nホンヨム\nホンヨム')
      expect(writeText).toHaveBeenCalledWith('hon yomu\nhon yomu\nhon yomu')

      // Subsequent word clicks while open trigger 0 hiraToKata calls
      hiraToKataSpy.mockClear()
      const line1Word = screen.getAllByRole('button', { pressed: false }).find((b) => b.textContent?.includes('本(ほん)1'))
      expect(line1Word).toBeDefined()
      await act(async () => {
        fireEvent.click(line1Word!)
      })
      expect(hiraToKataSpy).toHaveBeenCalledTimes(0)
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard)
      } else {
        delete (navigator as unknown as { clipboard?: unknown }).clipboard
      }
    }
  })

  it('defers transcriptions in LyricsView until romaji is toggled on or the transcription disclosure opens', async () => {
    const lines = makeLyricsLines(4)
    const transcriptionsSpy = vi.spyOn(analyzeLib, 'transcriptions')

    function ClosedRomajiLyricsHarness() {
      const [options, setOptions] = useState({ furigana: true, romaji: false })
      const text = useMemo(() => lines.map((line) => line.text).join('\n'), [])
      const language = useMemo(
        () => ({ languages: [], choice: { mode: 'auto' as const }, onChoice: () => {} }),
        [],
      )
      const handleSelect = useCallback(() => {}, [])
      const handleKanji = useCallback(() => {}, [])
      return (
        <LyricsView
          text={text}
          lines={lines}
          options={options}
          onOptions={setOptions}
          language={language}
          onSelect={handleSelect}
          onKanji={handleKanji}
        />
      )
    }

    // 1. Initial render with romaji off and disclosure closed: 0 calls to transcriptions()
    const { container, unmount } = render(<ClosedRomajiLyricsHarness />, { wrapper: I18nWrapper })
    expect(transcriptionsSpy).toHaveBeenCalledTimes(0)
    expect(screen.queryByText('hon yomu')).toBeNull()

    // 2. Toggling romaji on computes exact per-line romaji
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Romaji' }))
    })
    expect(transcriptionsSpy).toHaveBeenCalledTimes(lines.length)
    expect(screen.getAllByText('hon yomu')).toHaveLength(lines.length)
    unmount()

    // 3. Separate mount with romaji off: opening the <details> disclosure computes exact transcriptions
    transcriptionsSpy.mockClear()
    const lyricsRowSpy = vi.spyOn(LyricsRow as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const rendered = render(<ClosedRomajiLyricsHarness />, { wrapper: I18nWrapper })
    expect(transcriptionsSpy).toHaveBeenCalledTimes(0)

    lyricsRowSpy.mockClear()
    const details = rendered.container.querySelector('details') as HTMLDetailsElement
    expect(details).not.toBeNull()
    await act(async () => {
      details.open = true
      fireEvent(details, new Event('toggle'))
    })
    expect(transcriptionsSpy).toHaveBeenCalledTimes(lines.length)
    // Opening the transcription panel with romaji off does not re-render LyricsRow items
    expect(lyricsRowSpy).toHaveBeenCalledTimes(0)
    expect(screen.getByRole('button', { name: 'Copy hiragana' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy romaji' })).toBeInTheDocument()
    expect(container).toBeDefined()
  })

  it('skips LyricsView and hiraToKata re-renders while typing when translation is unconfigured', async () => {
    stubReaderFetch(undefined, { configured: false })
    const lyricsViewSpy = vi.spyOn(LyricsView as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const hiraToKataSpy = vi.spyOn(japaneseLib, 'hiraToKata')

    window.history.replaceState(null, '', `/?q=${encodeURIComponent(LYRICS_TEXT)}`)
    render(<ReaderApp title="Reader" />, { wrapper: I18nWrapper })

    await screen.findByRole('list', { name: 'Lyrics' })
    await screen.findByText('Automatic translation is unavailable here.')

    lyricsViewSpy.mockClear()
    hiraToKataSpy.mockClear()

    const textarea = screen.getByLabelText('Text to read') as HTMLTextAreaElement
    await act(async () => {
      fireEvent.change(textarea, { target: { value: `${LYRICS_TEXT}あ` } })
      fireEvent.change(textarea, { target: { value: `${LYRICS_TEXT}あい` } })
      fireEvent.change(textarea, { target: { value: `${LYRICS_TEXT}あいう` } })
    })

    expect(textarea.value).toBe(`${LYRICS_TEXT}あいう`)
    expect(lyricsViewSpy).toHaveBeenCalledTimes(0)
    expect(hiraToKataSpy).toHaveBeenCalledTimes(0)
  })

  it('mounts at most 20 rows initially and stays under 2,400 DOM nodes for 60-line and 80-line 10-word songs', () => {
    const lines60 = makeLyricsLines(60, '本', 10)
    const translated60 = lines60.map((_, i) => `Translation line ${i + 1}`)
    const translation60: Translation = {
      status: 'done',
      value: translated60.join('\n'),
      provider: 'DeepL',
      lines: translated60,
    }

    const { container, unmount } = render(
      <StatefulLyricsHarness lines={lines60} translation={translation60} detected="EN-US" target="EN-US" />,
      { wrapper: I18nWrapper },
    )

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(LYRICS_ROW_BATCH_SIZE)
    expect(LYRICS_ROW_BATCH_SIZE).toBeLessThanOrEqual(20)
    expect(container.querySelectorAll('*').length).toBeLessThan(2400)
    expect(screen.getByText('Show more lines (40 remaining)').closest('button')).not.toBeNull()

    // Sticky toolbar avoids backdrop-blur-md compositing over the ruby list
    const stickyToolbar = container.querySelector('.sticky')
    expect(stickyToolbar).not.toBeNull()
    expect(stickyToolbar).toHaveClass('bg-card')
    expect(stickyToolbar).not.toHaveClass('backdrop-blur-md')

    unmount()

    const lines80 = makeLyricsLines(80, '猫', 10)
    const { container: container80 } = render(
      <StatefulLyricsHarness lines={lines80} />,
      { wrapper: I18nWrapper },
    )
    expect(container80.querySelectorAll('[role="listitem"]').length).toBe(LYRICS_ROW_BATCH_SIZE)
    expect(screen.getByText('Show more lines (60 remaining)').closest('button')).not.toBeNull()
  })

  it('appends batches via IntersectionObserver and Show more lines button, announces progress, and hands focus on completion', async () => {
    type ObserverCallback = (entries: IntersectionObserverEntry[], observer: IntersectionObserver) => void
    const observerInstances: {
      callback: ObserverCallback
      elements: Set<Element>
      disconnected: boolean
    }[] = []

    class MockIntersectionObserver {
      private record: (typeof observerInstances)[number]
      constructor(callback: ObserverCallback) {
        this.record = { callback, elements: new Set(), disconnected: false }
        observerInstances.push(this.record)
      }
      observe(el: Element) {
        this.record.elements.add(el)
      }
      unobserve(el: Element) {
        this.record.elements.delete(el)
      }
      disconnect() {
        this.record.disconnected = true
        this.record.elements.clear()
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }

    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)

    const lines50 = makeLyricsLines(50)
    const { container } = render(<StatefulLyricsHarness lines={lines50} />, { wrapper: LiveRegionWrapper })

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(20)
    expect(screen.getByRole('button', { name: 'Show more lines (30 remaining)' })).toBeInTheDocument()

    // 1. Trigger IntersectionObserver sentinel -> appends next batch (40 rows) and announces progress
    const active = [...observerInstances].reverse().find((inst) => !inst.disconnected && inst.elements.size > 0)
    expect(active).toBeDefined()
    const sentinelTarget = Array.from(active!.elements)[0]!
    await act(async () => {
      active!.callback(
        [{ isIntersecting: true, target: sentinelTarget } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
    })

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(40)
    await waitFor(() => {
      expect(politeSlots().some((text) => text === 'Showing 40 of 50 lines')).toBe(true)
    })

    // 2. Focus and click "Show more lines (10 remaining)" -> loads final batch, announces, and focuses first newly revealed row
    const showMoreBtn = screen.getByRole('button', { name: 'Show more lines (10 remaining)' })
    showMoreBtn.focus()
    expect(document.activeElement === showMoreBtn).toBe(true)

    await act(async () => {
      fireEvent.click(showMoreBtn)
    })

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(50)
    expect(screen.queryByRole('button', { name: /Show more lines/i })).toBeNull()
    await waitFor(() => {
      expect(politeSlots().some((text) => text === 'Showing 50 of 50 lines')).toBe(true)
    })

    const firstNewRow = container.querySelector<HTMLDivElement>('[data-lyrics-row-start="40"]')
    expect(firstNewRow).not.toBeNull()
    expect(document.activeElement === firstNewRow).toBe(true)
  })

  it('hands focus to the first newly revealed row when IntersectionObserver mounts the final batch while Show more lines has focus', async () => {
    type ObserverCallback = (entries: IntersectionObserverEntry[], observer: IntersectionObserver) => void
    const observerInstances: {
      callback: ObserverCallback
      elements: Set<Element>
      disconnected: boolean
    }[] = []

    class MockIntersectionObserver {
      private record: (typeof observerInstances)[number]
      constructor(callback: ObserverCallback) {
        this.record = { callback, elements: new Set(), disconnected: false }
        observerInstances.push(this.record)
      }
      observe(el: Element) {
        this.record.elements.add(el)
      }
      unobserve(el: Element) {
        this.record.elements.delete(el)
      }
      disconnect() {
        this.record.disconnected = true
        this.record.elements.clear()
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }

    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)

    const lines30 = makeLyricsLines(30)
    const { container } = render(<StatefulLyricsHarness lines={lines30} />, { wrapper: LiveRegionWrapper })

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(20)
    const showMoreBtn = screen.getByRole('button', { name: 'Show more lines (10 remaining)' })
    showMoreBtn.focus()
    expect(document.activeElement === showMoreBtn).toBe(true)

    const active = [...observerInstances].reverse().find((inst) => !inst.disconnected && inst.elements.size > 0)
    expect(active).toBeDefined()
    const sentinelTarget = Array.from(active!.elements)[0]!

    await act(async () => {
      active!.callback(
        [{ isIntersecting: true, target: sentinelTarget } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
    })

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(30)
    expect(screen.queryByRole('button', { name: /Show more lines/i })).toBeNull()
    await waitFor(() => {
      expect(politeSlots().some((text) => text === 'Showing 30 of 30 lines')).toBe(true)
    })

    const firstNewRow = container.querySelector<HTMLDivElement>('[data-lyrics-row-start="20"]')
    expect(firstNewRow).not.toBeNull()
    expect(document.activeElement === firstNewRow).toBe(true)
    expect(firstNewRow?.getAttribute('tabindex')).toBe('-1')

    await act(async () => {
      fireEvent.blur(firstNewRow!)
    })
    expect(firstNewRow?.hasAttribute('tabindex')).toBe(false)
  })

  it('resets visible batch count on a new song and auto-expands when selected falls beyond the current batch', async () => {
    const songA = makeLyricsLines(60, '本')
    const songB = makeLyricsLines(60, '猫')
    const language = { languages: [], choice: { mode: 'auto' as const }, onChoice: () => {} }
    const options = { furigana: true, romaji: true }
    const onOptions = () => {}
    const onSelect = () => {}
    const onKanji = () => {}

    const { container, rerender } = render(
      <LyricsView
        text={songA.map((l) => l.text).join('\n')}
        lines={songA}
        options={options}
        onOptions={onOptions}
        language={language}
        selected={undefined}
        onSelect={onSelect}
        onKanji={onKanji}
      />,
      { wrapper: I18nWrapper },
    )

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(20)

    // Expand song A to 40 rows
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show more lines (40 remaining)' }))
    })
    expect(container.querySelectorAll('[role="listitem"]').length).toBe(40)

    // Submit a new song B -> resets visible batch count back to 20
    await act(async () => {
      rerender(
        <LyricsView
          text={songB.map((l) => l.text).join('\n')}
          lines={songB}
          options={options}
          onOptions={onOptions}
          language={language}
          selected={undefined}
          onSelect={onSelect}
          onKanji={onKanji}
        />,
      )
    })
    expect(container.querySelectorAll('[role="listitem"]').length).toBe(20)

    // Select a word on row 45 (word index 90) -> auto-expands window to include row 45
    await act(async () => {
      rerender(
        <LyricsView
          text={songB.map((l) => l.text).join('\n')}
          lines={songB}
          options={options}
          onOptions={onOptions}
          language={language}
          selected={90}
          onSelect={onSelect}
          onKanji={onKanji}
        />,
      )
    })
    expect(container.querySelectorAll('[role="listitem"]').length).toBe(46)
    expect(document.getElementById('word-90')).not.toBeNull()

    // Deselecting keeps the expanded window mounted so closing a word never unmounts its row
    await act(async () => {
      rerender(
        <LyricsView
          text={songB.map((l) => l.text).join('\n')}
          lines={songB}
          options={options}
          onOptions={onOptions}
          language={language}
          selected={undefined}
          onSelect={onSelect}
          onKanji={onKanji}
        />,
      )
    })
    expect(container.querySelectorAll('[role="listitem"]').length).toBe(46)
    expect(container.querySelector('[data-lyrics-row-start="45"]')).not.toBeNull()
  })

  it('preserves visible lines across grouped-to-loading translation transitions and keeps closed word row mounted with focus restored', async () => {
    const lines = makeLyricsLines(60)
    const groups = Array.from({ length: 30 }, (_, i) => ({
      start: i * 2,
      end: i * 2 + 1,
      text: `Grouped lines ${i * 2 + 1}-${i * 2 + 2}`,
    }))
    const groupedTranslation: Translation = {
      status: 'done',
      value: groups.map((g) => g.text).join('\n'),
      provider: 'DeepL',
      groups,
    }

    const { container, rerender } = render(
      <StatefulLyricsHarness lines={lines} translation={groupedTranslation} detected="EN-US" target="EN-US" />,
      { wrapper: I18nWrapper },
    )

    // Initially 20 grouped rows are mounted (lines 0..39); expand to show all 30 grouped rows (lines 0..59)
    expect(container.querySelectorAll('[role="listitem"]').length).toBe(20)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show more lines (20 remaining)' }))
    })
    expect(container.querySelectorAll('[role="listitem"]').length).toBe(30)

    // Open a word on line 50 (word index 100)
    const word100Btn = container.querySelector<HTMLButtonElement>('button[data-word-index="100"]')
    expect(word100Btn).not.toBeNull()
    await act(async () => {
      fireEvent.click(word100Btn!)
    })
    expect(document.getElementById('word-100')).not.toBeNull()

    // Switch translation language -> enters loading state with 1 row per line (60 rows)
    await act(async () => {
      rerender(
        <StatefulLyricsHarness lines={lines} translation={{ status: 'loading' }} detected="EN-US" target="ES" />,
      )
    })

    // All 60 already-visible lines must stay mounted (lines 0..59, including the final line)
    expect(container.querySelectorAll('[role="listitem"]').length).toBe(60)
    expect(container.querySelector('[data-lyrics-row-start="59"]')).not.toBeNull()
    expect(document.getElementById('word-100')).not.toBeNull()

    // Close the open word details from inside the panel -> row 50 stays mounted and focus returns to word 100
    const closeBtn = screen.getByRole('button', { name: 'Close word details' })
    closeBtn.focus()
    await act(async () => {
      fireEvent.click(closeBtn)
    })

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(60)
    expect(container.querySelector('[data-lyrics-row-start="50"]')).not.toBeNull()
    expect(document.getElementById('word-100')).toBeNull()
    const restoredWord100Btn = container.querySelector<HTMLButtonElement>('button[data-word-index="100"]')
    expect(restoredWord100Btn).not.toBeNull()
    await waitFor(() => {
      expect(document.activeElement === restoredWord100Btn).toBe(true)
    })
  })

  it('counts source lines rather than grouped rows in the Show more lines button and live-region announcements', async () => {
    // 60 source lines grouped in pairs (30 rows): initial 20 rows show 40 lines -> 20 remaining; final batch announces 60 of 60
    const lines60 = makeLyricsLines(60)
    const groups30 = Array.from({ length: 30 }, (_, i) => ({
      start: i * 2,
      end: i * 2 + 1,
      text: `Pair ${i + 1}`,
    }))
    const grouped60: Translation = {
      status: 'done',
      value: groups30.map((g) => g.text).join('\n'),
      provider: 'DeepL',
      groups: groups30,
    }

    const { container, unmount } = render(
      <StatefulLyricsHarness lines={lines60} translation={grouped60} detected="EN-US" target="EN-US" />,
      { wrapper: LiveRegionWrapper },
    )

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(20)
    const showMore60 = screen.getByRole('button', { name: 'Show more lines (20 remaining)' })
    expect(showMore60).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(showMore60)
    })

    expect(container.querySelectorAll('[role="listitem"]').length).toBe(30)
    expect(screen.queryByRole('button', { name: /Show more lines/i })).toBeNull()
    await waitFor(() => {
      expect(politeSlots().some((text) => text === 'Showing 60 of 60 lines')).toBe(true)
    })

    unmount()

    // 90 source lines grouped in pairs (45 rows) with an extra blank separator line inside group 0 (still 90 non-blank lines):
    // batch 1: 20 rows (40 lines) -> 50 remaining; batch 2: 40 rows (80 lines) -> announces 80 of 90 & 10 remaining; batch 3: 45 rows -> announces 90 of 90
    const base90 = makeLyricsLines(90)
    const linesWithBlank: analyzeLib.ReadingLine[] = [
      base90[0]!,
      { text: '', segments: [] },
      ...base90.slice(1),
    ]
    const groups45 = [
      { start: 0, end: 2, text: 'Pair 1 with blank' },
      ...Array.from({ length: 44 }, (_, i) => ({
        start: 3 + i * 2,
        end: 3 + i * 2 + 1,
        text: `Pair ${i + 2}`,
      })),
    ]
    const grouped90: Translation = {
      status: 'done',
      value: groups45.map((g) => g.text).join('\n'),
      provider: 'DeepL',
      groups: groups45,
    }

    const { container: container90 } = render(
      <StatefulLyricsHarness lines={linesWithBlank} translation={grouped90} detected="EN-US" target="EN-US" />,
      { wrapper: LiveRegionWrapper },
    )

    expect(container90.querySelectorAll('[role="listitem"]').length).toBe(20)
    const firstShowMore = screen.getByRole('button', { name: 'Show more lines (50 remaining)' })
    await act(async () => {
      fireEvent.click(firstShowMore)
    })

    expect(container90.querySelectorAll('[role="listitem"]').length).toBe(40)
    await waitFor(() => {
      expect(politeSlots().some((text) => text === 'Showing 80 of 90 lines')).toBe(true)
    })

    const secondShowMore = screen.getByRole('button', { name: 'Show more lines (10 remaining)' })
    await act(async () => {
      fireEvent.click(secondShowMore)
    })

    expect(container90.querySelectorAll('[role="listitem"]').length).toBe(45)
    expect(screen.queryByRole('button', { name: /Show more lines/i })).toBeNull()
    await waitFor(() => {
      expect(politeSlots().some((text) => text === 'Showing 90 of 90 lines')).toBe(true)
    })
  }, 15000)

  it('applies .reader-lyrics-row to collapsed rows and omits it on any row showing an open SegmentCard', async () => {
    const lines = makeLyricsLines(25)
    const { container } = render(<StatefulLyricsHarness lines={lines} />, { wrapper: I18nWrapper })

    const initialItems = Array.from(container.querySelectorAll('[role="listitem"]'))
    expect(initialItems).toHaveLength(20)
    for (const item of initialItems) {
      expect(item).toHaveClass('reader-lyrics-row')
    }

    // Open SegmentCard on row 0
    const row0Word = container.querySelector<HTMLButtonElement>('button[data-word-index="0"]')!
    await act(async () => {
      fireEvent.click(row0Word)
    })

    const itemsAfterOpen = Array.from(container.querySelectorAll('[role="listitem"]'))
    expect(itemsAfterOpen[0]).not.toHaveClass('reader-lyrics-row')
    for (const item of itemsAfterOpen.slice(1)) {
      expect(item).toHaveClass('reader-lyrics-row')
    }

    // Close SegmentCard -> row 0 regains .reader-lyrics-row
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close word details' }))
    })
    expect(container.querySelectorAll('[role="listitem"]')[0]).toHaveClass('reader-lyrics-row')
  })

  it('invokes Reading, TranslationContent, and SpeakButton zero times when toggling options.romaji', async () => {
    const lines = makeLyricsLines(30)
    const translatedLines = lines.map((_, i) => `Translation ${i + 1}`)
    const translation: Translation = {
      status: 'done',
      value: translatedLines.join('\n'),
      provider: 'DeepL',
      lines: translatedLines,
    }

    const readingSpy = vi.spyOn(Reading as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const translationContentSpy = vi.spyOn(TranslationContent as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const speakButtonSpy = vi.spyOn(SpeakButton as unknown as { type: (...args: unknown[]) => unknown }, 'type')

    render(
      <StatefulLyricsHarness lines={lines} translation={translation} detected="EN-US" target="EN-US" />,
      { wrapper: I18nWrapper },
    )

    expect(screen.getAllByText('hon yomu')).toHaveLength(LYRICS_ROW_BATCH_SIZE)

    readingSpy.mockClear()
    translationContentSpy.mockClear()
    speakButtonSpy.mockClear()

    // Toggle romaji off
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Romaji' }))
    })
    expect(screen.queryByText('hon yomu')).toBeNull()
    expect(readingSpy).toHaveBeenCalledTimes(0)
    expect(translationContentSpy).toHaveBeenCalledTimes(0)
    expect(speakButtonSpy).toHaveBeenCalledTimes(0)

    // Toggle romaji back on
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Romaji' }))
    })
    expect(screen.getAllByText('hon yomu')).toHaveLength(LYRICS_ROW_BATCH_SIZE)
    expect(readingSpy).toHaveBeenCalledTimes(0)
    expect(translationContentSpy).toHaveBeenCalledTimes(0)
    expect(speakButtonSpy).toHaveBeenCalledTimes(0)
  })

  it('decouples stable row reading data from translation updates and skips unrelated rows', async () => {
    const lines = makeLyricsLines(30)
    const lyricsRowSpy = vi.spyOn(LyricsRow as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const readingSpy = vi.spyOn(Reading as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const translationContentSpy = vi.spyOn(TranslationContent as unknown as { type: (...args: unknown[]) => unknown }, 'type')
    const speakButtonSpy = vi.spyOn(SpeakButton as unknown as { type: (...args: unknown[]) => unknown }, 'type')

    const { rerender } = render(
      <StatefulLyricsHarness lines={lines} translation={undefined} detected="EN-US" target="EN-US" />,
      { wrapper: I18nWrapper },
    )

    lyricsRowSpy.mockClear()
    readingSpy.mockClear()
    translationContentSpy.mockClear()
    speakButtonSpy.mockClear()

    // 1. undefined -> loading: pending & row data are unchanged, so 0 rows re-render
    await act(async () => {
      rerender(
        <StatefulLyricsHarness lines={lines} translation={{ status: 'loading' }} detected="EN-US" target="EN-US" />,
      )
    })
    expect(lyricsRowSpy).toHaveBeenCalledTimes(0)
    expect(readingSpy).toHaveBeenCalledTimes(0)

    // 2. loading -> done: only mounted batch rows update for translations, with 0 Reading or SpeakButton re-renders
    const translatedLines = lines.map((_, i) => `Line ${i + 1}`)
    await act(async () => {
      rerender(
        <StatefulLyricsHarness
          lines={lines}
          translation={{ status: 'done', value: translatedLines.join('\n'), provider: 'DeepL', lines: translatedLines }}
          detected="EN-US"
          target="EN-US"
        />,
      )
    })
    expect(lyricsRowSpy).toHaveBeenCalledTimes(LYRICS_ROW_BATCH_SIZE)
    expect(readingSpy).toHaveBeenCalledTimes(0)
    expect(speakButtonSpy).toHaveBeenCalledTimes(0)
    expect(translationContentSpy).toHaveBeenCalledTimes(LYRICS_ROW_BATCH_SIZE)

    lyricsRowSpy.mockClear()
    readingSpy.mockClear()
    translationContentSpy.mockClear()
    speakButtonSpy.mockClear()

    // 3. Partial translation update affecting only row 1: only row 1 re-renders LyricsRow and TranslationContent
    const updatedLines = translatedLines.map((line, i) => (i === 1 ? 'Line 2 revised' : line))
    await act(async () => {
      rerender(
        <StatefulLyricsHarness
          lines={lines}
          translation={{ status: 'done', value: updatedLines.join('\n'), provider: 'DeepL', lines: updatedLines }}
          detected="EN-US"
          target="EN-US"
        />,
      )
    })
    expect(lyricsRowSpy).toHaveBeenCalledTimes(1)
    expect(translationContentSpy).toHaveBeenCalledTimes(1)
    expect(readingSpy).toHaveBeenCalledTimes(0)
    expect(speakButtonSpy).toHaveBeenCalledTimes(0)
    expect(screen.getByText('Line 2 revised')).toBeInTheDocument()
  })

  it('does not join fullTranscriptions hiragana or romaji strings while transcriptionsOpen is false', async () => {
    const lines = makeLyricsLines(60)
    let fullSongNewlineJoins = 0
    const origJoin = Array.prototype.join
    const joinSpy = vi.spyOn(Array.prototype, 'join').mockImplementation(function (this: unknown[], separator?: string) {
      if (separator === '\n' && this.length === 60 && (this[0] === 'ほんよむ' || this[0] === 'hon yomu')) {
        fullSongNewlineJoins++
      }
      return origJoin.call(this, separator)
    })

    try {
      const { container } = render(<StatefulLyricsHarness lines={lines} />, { wrapper: I18nWrapper })
      expect(fullSongNewlineJoins).toBe(0)

      const details = container.querySelector('details') as HTMLDetailsElement
      expect(details).not.toBeNull()
      await act(async () => {
        details.open = true
        fireEvent(details, new Event('toggle'))
      })
      expect(fullSongNewlineJoins).toBe(2)
    } finally {
      joinSpy.mockRestore()
    }
  })
})
