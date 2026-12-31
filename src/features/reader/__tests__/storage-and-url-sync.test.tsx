import { ErrorBoundary } from '@/components/error-boundary'
import { ErrorStateCard } from '@/components/error-state-card'
import { I18nProvider } from '@/lib/i18n'
import { isBoolean, readJson } from '@/lib/safe-storage'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import * as spotify from '../lib/spotify'
import {
  clearInvalidReaderStorage,
  DEFAULT_DISPLAY_OPTIONS,
  DEFAULT_HISTORY,
  DEFAULT_IME,
  DEFAULT_IME_PICKS,
  DEFAULT_KANJI_OPEN,
  DEFAULT_LANGUAGE_CHOICE,
  isDisplayOptions,
  isLanguageChoice,
  READER_STORAGE_KEYS,
  readImePicks,
  readReaderHistory,
} from '../lib/storage'
import * as tokenizer from '../lib/tokenizer'
import {
  buildReaderUrl,
  createDebouncedUrlSync,
  MAX_URL_QUERY_BYTES,
  parseMode,
  VALID_MODES,
} from '../lib/url-sync'
import ReaderApp, { formatHistoryPreview, MAX_HISTORY_ENTRY_CHARS } from '../reader-app'

function setUrl(url: string) {
  const win = window as unknown as { happyDOM?: { setURL: (next: string) => void } }
  win.happyDOM?.setURL(url)
}

let restoreReaderMocks: (() => void) | undefined

beforeEach(() => {
  localStorage.clear()
  setUrl('http://localhost/analyzer')
})

afterEach(() => {
  cleanup()
  restoreReaderMocks?.()
  restoreReaderMocks = undefined
  localStorage.clear()
})

function mockReaderDependencies() {
  const core = spyOn(dictionary, 'loadCore').mockResolvedValue({ words: 'test', kanji: 'test' } as never)
  const rest = spyOn(dictionary, 'loadRest').mockResolvedValue(0 as never)
  const searchEnglish = spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([])
  const warm = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
  const tokenize = spyOn(tokenizer, 'tokenize').mockImplementation(async (source: string) => [
    {
      word_id: 1,
      word_type: 'KNOWN',
      word_position: 1,
      surface_form: source,
      pos: '名詞',
      pos_detail_1: '一般',
      pos_detail_2: '*',
      pos_detail_3: '*',
      conjugated_type: '*',
      conjugated_form: '*',
      basic_form: source,
      reading: source,
      pronunciation: source,
    } as never,
  ])
  const langs = spyOn(languages, 'detectLanguages').mockResolvedValue({
    languages: [],
    translationConfigured: false,
    detected: 'en',
  })
  restoreReaderMocks = () => {
    core.mockRestore()
    rest.mockRestore()
    searchEnglish.mockRestore()
    warm.mockRestore()
    tokenize.mockRestore()
    langs.mockRestore()
  }
  return { core, rest, searchEnglish, warm, tokenize, langs }
}

describe('reader storage validation', () => {
  const corruptPayloads = ['null', '{}', '[]', '[1, 2, 3]', '{"bad":1}', '{invalid-json', '"text"', '42']

  it('rejects "null", "{}", arrays, and malformed JSON for every reader-* key without throwing', () => {
    for (const raw of corruptPayloads) {
      localStorage.setItem(READER_STORAGE_KEYS.display, raw)
      expect(readJson(READER_STORAGE_KEYS.display, DEFAULT_DISPLAY_OPTIONS, isDisplayOptions)).toEqual(
        DEFAULT_DISPLAY_OPTIONS,
      )

      localStorage.setItem(READER_STORAGE_KEYS.translateTo, raw)
      expect(readJson(READER_STORAGE_KEYS.translateTo, DEFAULT_LANGUAGE_CHOICE, isLanguageChoice)).toEqual(
        DEFAULT_LANGUAGE_CHOICE,
      )

      localStorage.setItem(READER_STORAGE_KEYS.kanjiOpen, raw)
      expect(readJson(READER_STORAGE_KEYS.kanjiOpen, DEFAULT_KANJI_OPEN, isBoolean)).toBe(DEFAULT_KANJI_OPEN)

      localStorage.setItem(READER_STORAGE_KEYS.ime, raw)
      expect(readJson(READER_STORAGE_KEYS.ime, DEFAULT_IME, isBoolean)).toBe(DEFAULT_IME)
    }

    // reader-history expects valid history entries (so "[]" is valid, while "null", "{}", "[1, 2, 3]", malformed JSON yield DEFAULT_HISTORY)
    for (const raw of ['null', '{}', '[1, 2, 3]', '{"a":"b"}', '{invalid-json', '"text"', '42']) {
      localStorage.setItem(READER_STORAGE_KEYS.history, raw)
      expect(readReaderHistory()).toEqual(DEFAULT_HISTORY)
    }

    // reader-ime-picks expects plain object with string values (so "{}" is valid, while "null", arrays, non-string values, malformed JSON yield DEFAULT_IME_PICKS)
    for (const raw of ['null', '[]', '["a"]', '{"k":123}', '{"k":null}', '{invalid-json', '"text"', '42']) {
      localStorage.setItem(READER_STORAGE_KEYS.imePicks, raw)
      expect(readImePicks()).toEqual(DEFAULT_IME_PICKS)
    }
  })

  it('preserves valid reader-* values while removing corrupted ones in clearInvalidReaderStorage', () => {
    localStorage.setItem(READER_STORAGE_KEYS.history, JSON.stringify(['日本語', '猫']))
    localStorage.setItem(READER_STORAGE_KEYS.display, 'null')
    localStorage.setItem(READER_STORAGE_KEYS.translateTo, '{}')
    localStorage.setItem(READER_STORAGE_KEYS.kanjiOpen, '{bad')
    localStorage.setItem(READER_STORAGE_KEYS.ime, JSON.stringify(true))
    localStorage.setItem(READER_STORAGE_KEYS.imePicks, 'null')

    clearInvalidReaderStorage()

    expect(localStorage.getItem(READER_STORAGE_KEYS.history)).toBe(JSON.stringify(['日本語', '猫']))
    expect(localStorage.getItem(READER_STORAGE_KEYS.ime)).toBe('true')
    expect(localStorage.getItem(READER_STORAGE_KEYS.display)).toBeNull()
    expect(localStorage.getItem(READER_STORAGE_KEYS.translateTo)).toBeNull()
    expect(localStorage.getItem(READER_STORAGE_KEYS.kanjiOpen)).toBeNull()
    expect(localStorage.getItem(READER_STORAGE_KEYS.imePicks)).toBeNull()
  })
})

describe('list-like reader keys', () => {
  it('drops only invalid reader-history entries and keeps the rest', () => {
    localStorage.setItem(
      READER_STORAGE_KEYS.history,
      JSON.stringify(['日本語', 1, null, '猫', { a: 1 }, { text: 'home', mode: 'english' }, { text: 'bad', mode: 'invalid' }]),
    )

    expect(readReaderHistory()).toEqual([{ text: '日本語' }, { text: '猫' }, { text: 'home', mode: 'english' }])
    expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.history) ?? 'null')).toEqual([
      '日本語',
      '猫',
      { text: 'home', mode: 'english' },
    ])
  })

  it('migrates legacy string[] history on read without rewriting localStorage and accepts valid structured entries', () => {
    const legacy = JSON.stringify(['日本語', '猫'])
    localStorage.setItem(READER_STORAGE_KEYS.history, legacy)

    expect(readReaderHistory()).toEqual([{ text: '日本語' }, { text: '猫' }])
    // Valid legacy payload is left intact on read (no unnecessary write on mount).
    expect(localStorage.getItem(READER_STORAGE_KEYS.history)).toBe(legacy)

    localStorage.setItem(
      READER_STORAGE_KEYS.history,
      JSON.stringify(['日本語', { text: 'time', mode: 'auto' }, { text: 'home', mode: 'english' }]),
    )
    expect(readReaderHistory()).toEqual([
      { text: '日本語' },
      { text: 'time' },
      { text: 'home', mode: 'english' },
    ])

    localStorage.setItem(READER_STORAGE_KEYS.history, JSON.stringify([{ text: 'home', mode: 'bogus' }]))
    expect(readReaderHistory()).toEqual([])

    const structured = JSON.stringify([{ text: 'home', mode: 'english' }, { text: '猫' }])
    localStorage.setItem(READER_STORAGE_KEYS.history, structured)
    clearInvalidReaderStorage()
    expect(localStorage.getItem(READER_STORAGE_KEYS.history)).toBe(structured)
    expect(readReaderHistory()).toEqual([{ text: 'home', mode: 'english' }, { text: '猫' }])
  })

  it('drops only invalid reader-ime-picks entries and keeps the rest', () => {
    localStorage.setItem(READER_STORAGE_KEYS.imePicks, JSON.stringify({ かみ: '紙', はし: 3, くも: null, あめ: '雨' }))

    expect(readImePicks()).toEqual({ かみ: '紙', あめ: '雨' })
    expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.imePicks) ?? 'null')).toEqual({ かみ: '紙', あめ: '雨' })
  })

  it('still removes list keys whose container type is wrong', () => {
    localStorage.setItem(READER_STORAGE_KEYS.history, '{"a":"b"}')
    localStorage.setItem(READER_STORAGE_KEYS.imePicks, '["a"]')

    expect(readReaderHistory()).toEqual(DEFAULT_HISTORY)
    expect(readImePicks()).toEqual(DEFAULT_IME_PICKS)
    expect(localStorage.getItem(READER_STORAGE_KEYS.history)).toBeNull()
    expect(localStorage.getItem(READER_STORAGE_KEYS.imePicks)).toBeNull()
  })

  it('keeps valid entries of partially corrupted lists in clearInvalidReaderStorage', () => {
    localStorage.setItem(READER_STORAGE_KEYS.history, JSON.stringify(['図書館', 42]))
    localStorage.setItem(READER_STORAGE_KEYS.imePicks, JSON.stringify({ ほん: '本', bad: false }))

    clearInvalidReaderStorage()

    expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.history) ?? 'null')).toEqual(['図書館'])
    expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.imePicks) ?? 'null')).toEqual({ ほん: '本' })
  })
})

describe('parseMode', () => {
  it('resolves invalid ?m= values to auto while preserving valid modes', () => {
    expect(parseMode('invalid-mode')).toBe('auto')
    expect(parseMode('')).toBe('auto')
    expect(parseMode(null)).toBe('auto')
    expect(parseMode(undefined)).toBe('auto')
    expect(parseMode('JAPANESE')).toBe('auto')

    for (const mode of VALID_MODES) {
      expect(parseMode(mode)).toBe(mode)
    }
  })
})

describe('buildReaderUrl and createDebouncedUrlSync', () => {
  it('keeps valid short ?q= and ?m= shareable links intact', () => {
    expect(buildReaderUrl('/analyzer', '猫', 'auto')).toBe('/analyzer?q=%E7%8C%AB')
    expect(buildReaderUrl('/analyzer', 'watashi', 'romaji')).toBe('/analyzer?q=watashi&m=romaji')
    expect(buildReaderUrl('/analyzer', '', 'english')).toBe('/analyzer?m=english')
    expect(buildReaderUrl('/analyzer', '', 'auto')).toBe('/analyzer')
  })

  it('carries the study-bridge kanji and source page, keeping them when ?q= is dropped', () => {
    expect(buildReaderUrl('/analyzer', '月', 'auto', MAX_URL_QUERY_BYTES, { kanji: '月', from: 'kanji' })).toBe(
      '/analyzer?q=%E6%9C%88&kanji=%E6%9C%88&from=kanji',
    )
    expect(buildReaderUrl('/analyzer', '花'.repeat(2000), 'auto', MAX_URL_QUERY_BYTES, { from: 'words' })).toBe('/analyzer?from=words')
  })

  it('keeps ?q= for a long Japanese passage that fits the byte cap', () => {
    const passage = '花'.repeat(600) // 600 Japanese chars -> 5,402 encoded bytes
    const url = buildReaderUrl('/analyzer', passage, 'japanese')
    const params = new URLSearchParams(url.split('?')[1] ?? '')
    expect(params.get('q')).toBe(passage)
    expect(params.get('m')).toBe('japanese')
  })

  it('omits ?q= when encoded query bytes exceed the cap while keeping ?m=', () => {
    const longLyrics = '花'.repeat(2000) // 2,000 Japanese chars -> ~18,002 encoded bytes
    const urlAuto = buildReaderUrl('/analyzer', longLyrics, 'auto')
    expect(urlAuto).toBe('/analyzer')

    const urlJapanese = buildReaderUrl('/analyzer', longLyrics, 'japanese')
    expect(urlJapanese).toBe('/analyzer?m=japanese')
    const qs = urlJapanese.split('?')[1] ?? ''
    expect(new TextEncoder().encode(qs).byteLength).toBeLessThanOrEqual(MAX_URL_QUERY_BYTES)
  })

  it('debounces rapid updates and skips unchanged URLs', async () => {
    const calls: string[] = []
    let currentSearch = ''
    const manager = createDebouncedUrlSync({
      delayMs: 25,
      getLocation: () => ({ pathname: '/analyzer', search: currentSearch }),
      replaceState: (url) => {
        calls.push(url)
        const idx = url.indexOf('?')
        currentSearch = idx >= 0 ? url.slice(idx) : ''
      },
    })

    // Simulate 160 rapid keystrokes
    let text = ''
    for (let i = 0; i < 160; i++) {
      text += 'a'
      manager.schedule(text, 'auto')
    }
    expect(calls).toHaveLength(0)

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toBe(`/analyzer?q=${text}`)

    // Scheduling the exact same state again should skip replaceState
    manager.schedule(text, 'auto')
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(calls).toHaveLength(1)

    manager.cancel()
  })

  it('ignores SecurityError thrown by window.history.replaceState', () => {
    const replaceState = () => {
      throw new DOMException('Attempt to use history.replaceState() more than 100 times per 30 seconds', 'SecurityError')
    }
    const manager = createDebouncedUrlSync({
      delayMs: 10,
      getLocation: () => ({ pathname: '/analyzer', search: '' }),
      replaceState,
    })

    manager.schedule('hello', 'auto')
    expect(() => manager.flush()).not.toThrow()
  })
})

describe('ReaderApp resilience and ErrorBoundary retry recovery', () => {
  it('mounts cleanly with corrupted reader-* values and ?m=invalid-mode', () => {
    mockReaderDependencies()
    setUrl('http://localhost/analyzer?q=%E7%8C%AB&m=invalid-mode')
    localStorage.setItem(READER_STORAGE_KEYS.display, 'null')
    localStorage.setItem(READER_STORAGE_KEYS.history, '{}')
    localStorage.setItem(READER_STORAGE_KEYS.translateTo, 'null')
    localStorage.setItem(READER_STORAGE_KEYS.kanjiOpen, '{bad')
    localStorage.setItem(READER_STORAGE_KEYS.ime, '[]')
    localStorage.setItem(READER_STORAGE_KEYS.imePicks, 'null')

    render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    expect(screen.getByLabelText('Text to read')).toHaveValue('猫')
    const radios = screen.getAllByRole('radio')
    expect(radios[0]).toHaveAttribute('aria-checked', 'true')
  })

  it('clears corrupted reader-* storage on ErrorBoundary retry and recovers', async () => {
    mockReaderDependencies()
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(READER_STORAGE_KEYS.display, 'null')
    localStorage.setItem(READER_STORAGE_KEYS.history, JSON.stringify(['図書館']))

    function FlakyReader() {
      if (localStorage.getItem(READER_STORAGE_KEYS.display) === 'null') {
        throw new TypeError("Cannot read properties of null (reading 'furigana')")
      }
      return <ReaderApp title="Text Analyzer" />
    }

    try {
      render(
        <I18nProvider initialLang="en">
          <ErrorBoundary
            onReset={clearInvalidReaderStorage}
            fallback={({ reset }) => (
              <ErrorStateCard
                isError
                showHeader={false}
                kickerJa="エラー"
                kicker="Error"
                title="Something went wrong"
                description="Try again"
                retryLabel="Try again"
                onRetry={reset}
                homeLabel="Home"
                homeHref="/"
              />
            )}
          >
            <FlakyReader />
          </ErrorBoundary>
        </I18nProvider>,
      )

      const retryButton = screen.getByRole('button', { name: 'Try again' })
      fireEvent.click(retryButton)

      await waitFor(() => {
        expect(screen.getByLabelText('Text to read')).toBeInTheDocument()
      })
      // Valid history was preserved while corrupted display was cleared without writing defaults back on mount.
      expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.history) ?? '[]')).toEqual(['図書館'])
      expect(localStorage.getItem(READER_STORAGE_KEYS.display)).toBeNull()
    } finally {
      errorSpy.mockRestore()
    }
  })
})

describe('recent history pills and persistence guards', () => {
  it('normalizes multi-line and leading-blank-line history entries into bounded single-line previews', () => {
    const multiLine = '\n\n   手放した\t\t花びらが  \n音も無く   流れてく\n'
    expect(formatHistoryPreview(multiLine)).toEqual({
      label: '手放した 花びらが',
      title: '手放した 花びらが 音も無く 流れてく',
    })

    const longSingleLine = '図書館で日本語の本を読んでいました。'.repeat(20)
    const longPreview = formatHistoryPreview(longSingleLine)
    expect(Array.from(longPreview.label).length).toBeLessThanOrEqual(80)
    expect(longPreview.label.endsWith('…')).toBe(true)
    expect(Array.from(longPreview.title).length).toBeLessThanOrEqual(240)
    expect(longPreview.title.endsWith('…')).toBe(true)
  })

  it('renders bounded recent pills with first-line labels, single-line titles, and restores full text on click', async () => {
    mockReaderDependencies()
    const multiLineEntry = '\n  手放した   花びらが\n音も無く 流れてく'
    const longEntry = '私は昨日、図書館で日本語の本を読んでいました。とても面白かったです。'
    localStorage.setItem(READER_STORAGE_KEYS.history, JSON.stringify([multiLineEntry, longEntry]))

    render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    const multiLineChip = await screen.findByRole('button', { name: '手放した 花びらが' })
    expect(multiLineChip).toHaveClass('max-w-[14rem]', 'sm:max-w-[16rem]')
    expect(multiLineChip).not.toHaveClass('max-w-full')
    expect(multiLineChip).toHaveAttribute('title', '手放した 花びらが 音も無く 流れてく')
    expect(multiLineChip.querySelector('span.truncate')).toHaveTextContent('手放した 花びらが')

    const longChip = screen.getByRole('button', { name: longEntry })
    expect(longChip).toHaveClass('max-w-[14rem]', 'sm:max-w-[16rem]')
    expect(longChip).toHaveAttribute('title', longEntry)

    fireEvent.click(multiLineChip)
    expect(screen.getByLabelText('Text to read')).toHaveValue(multiLineEntry)
  })

  it('skips persisting oversized inputs and raw loaded Spotify lyrics to reader-history', async () => {
    mockReaderDependencies()
    const trackUrl = 'https://open.spotify.com/track/2hoKhipu6bG2FpYDXLUk7v'
    const rawLyrics = '手放した 花びらが\n音も無く 流れてく'
    const infoSpy = spyOn(spotify, 'fetchSpotifyInfo').mockResolvedValue({
      title: '花鬘',
      artist: '植田真梨恵',
    })
    const lyricsSpy = spyOn(spotify, 'fetchSpotifyLyrics').mockResolvedValue(rawLyrics)

    const originalSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      originalSetTimeout(fn, delay === 2500 ? 10 : delay, ...args)) as typeof setTimeout

    try {
      render(
        <I18nProvider initialLang="en">
          <ReaderApp title="Text Analyzer" />
        </I18nProvider>,
      )

      const textarea = screen.getByLabelText('Text to read')

      // Oversized passage should not be persisted
      const oversized = '花'.repeat(MAX_HISTORY_ENTRY_CHARS + 1)
      fireEvent.change(textarea, { target: { value: oversized } })
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([])

      // Spotify track resolution persists the song title, then loading raw lyrics does not persist raw lyrics
      fireEvent.change(textarea, { target: { value: trackUrl } })
      await waitFor(() => {
        expect(textarea).toHaveValue('花鬘')
      })
      await waitFor(() => {
        expect(readReaderHistory()).toEqual([{ text: '花鬘' }])
      })

      const loadLyricsButton = screen.getByRole('button', { name: 'Load lyrics' })
      fireEvent.click(loadLyricsButton)
      await waitFor(() => {
        expect(textarea).toHaveValue(rawLyrics)
      })
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([{ text: '花鬘' }])
    } finally {
      globalThis.setTimeout = originalSetTimeout
      infoSpy.mockRestore()
      lyricsSpy.mockRestore()
    }
  })

  it('persists explicit mode in recent history, renders a localized mode badge and tooltip suffix, restores mode, disables Kana IME, and syncs URL on click', async () => {
    const deps = mockReaderDependencies()
    deps.searchEnglish.mockResolvedValue([
      {
        id: 1,
        kanji: ['家'],
        kana: ['いえ'],
        senses: [{ pos: ['noun'], glosses: ['home', 'house'], notes: [] }],
        common: true,
        jlpt: 'N5',
      },
    ])

    const originalSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      originalSetTimeout(fn, delay === 2500 || delay === 400 ? 10 : delay, ...args)) as typeof setTimeout

    try {
      render(
        <I18nProvider initialLang="en">
          <ReaderApp title="Text Analyzer" />
        </I18nProvider>,
      )

      const textarea = screen.getByLabelText('Text to read')
      const englishRadio = screen.getByRole('radio', { name: /^English$/i })
      const autoRadio = screen.getByRole('radio', { name: /^Auto$/i })
      const imeButton = screen.getByRole('button', { name: 'Kana IME' })

      fireEvent.click(englishRadio)
      fireEvent.change(textarea, { target: { value: 'home' } })

      await waitFor(() => {
        expect(readReaderHistory()).toEqual([{ text: 'home', mode: 'english' }])
      })

      // Clear input, turn Kana IME on (which switches back to Auto), and inspect the Recent chip.
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      fireEvent.click(imeButton)
      expect(imeButton).toHaveAttribute('aria-pressed', 'true')
      expect(autoRadio).toHaveAttribute('aria-checked', 'true')

      const homeChip = await screen.findByRole('button', { name: /home\s+English/i })
      expect(homeChip).toHaveClass('max-w-[14rem]', 'sm:max-w-[16rem]')
      expect(homeChip).toHaveAttribute('title', 'home (English)')

      deps.searchEnglish.mockClear()
      fireEvent.click(homeChip)

      expect(textarea).toHaveValue('home')
      expect(englishRadio).toHaveAttribute('aria-checked', 'true')
      expect(imeButton).toHaveAttribute('aria-pressed', 'false')
      expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(true)

      await waitFor(() => {
        expect(deps.searchEnglish).toHaveBeenCalledWith('home')
      })
      await waitFor(() => {
        expect(screen.getByText('home; house')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(window.location.search).toBe('?q=home&m=english')
      })

      // Clicking a curated Example chip resets mode back to Auto and restores Kana IME.
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      fireEvent.click(screen.getByRole('button', { name: 'Examples' }))
      fireEvent.click(screen.getByRole('button', { name: 'to remember' }))
      expect(autoRadio).toHaveAttribute('aria-checked', 'true')
      expect(imeButton).toHaveAttribute('aria-pressed', 'true')
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }
  })

  it('updates an existing recent history entry in place without duplicates when mode changes after debounce', async () => {
    const deps = mockReaderDependencies()
    deps.searchEnglish.mockResolvedValue([
      {
        id: 2,
        kanji: ['時間'],
        kana: ['じかん'],
        senses: [{ pos: ['noun'], glosses: ['time'], notes: [] }],
        common: true,
        jlpt: 'N5',
      },
    ])

    const originalSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      originalSetTimeout(fn, delay === 2500 ? 10 : delay, ...args)) as typeof setTimeout

    try {
      render(
        <I18nProvider initialLang="en">
          <ReaderApp title="Text Analyzer" />
        </I18nProvider>,
      )

      const textarea = screen.getByLabelText('Text to read')
      fireEvent.change(textarea, { target: { value: 'time' } })

      await waitFor(() => {
        expect(readReaderHistory()).toEqual([{ text: 'time' }])
      })

      fireEvent.click(screen.getByRole('radio', { name: /^English$/i }))

      await waitFor(() => {
        expect(readReaderHistory()).toEqual([{ text: 'time', mode: 'english' }])
      })
      expect(readReaderHistory()).toHaveLength(1)
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }
  })

  it('preserves existing legacy string entries in localStorage when saving a new query', async () => {
    const deps = mockReaderDependencies()
    deps.searchEnglish.mockResolvedValue([
      {
        id: 1,
        kanji: ['家'],
        kana: ['いえ'],
        senses: [{ pos: ['noun'], glosses: ['home', 'house'], notes: [] }],
        common: true,
        jlpt: 'N5',
      },
    ])
    localStorage.setItem(READER_STORAGE_KEYS.history, JSON.stringify(['日本語', '猫']))

    const originalSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      originalSetTimeout(fn, delay === 2500 ? 10 : delay, ...args)) as typeof setTimeout

    try {
      render(
        <I18nProvider initialLang="en">
          <ReaderApp title="Text Analyzer" />
        </I18nProvider>,
      )

      const textarea = screen.getByLabelText('Text to read')
      fireEvent.click(screen.getByRole('radio', { name: /^English$/i }))
      fireEvent.change(textarea, { target: { value: 'home' } })

      await waitFor(() => {
        expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.history) ?? 'null')).toEqual([
          { text: 'home', mode: 'english' },
          '日本語',
          '猫',
        ])
      })

      fireEvent.click(screen.getByRole('radio', { name: /^Auto$/i }))
      fireEvent.change(textarea, { target: { value: '学校' } })

      await waitFor(() => {
        expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.history) ?? 'null')).toEqual([
          '学校',
          { text: 'home', mode: 'english' },
          '日本語',
          '猫',
        ])
      })
      expect(readReaderHistory()).toEqual([
        { text: '学校' },
        { text: 'home', mode: 'english' },
        { text: '日本語' },
        { text: '猫' },
      ])
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }
  })

  it('skips persisting 0-result English queries, locked-mode mismatches, and analysis errors into reader-history', async () => {
    const deps = mockReaderDependencies()
    deps.searchEnglish.mockResolvedValue([])

    const originalSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      originalSetTimeout(fn, delay === 2500 ? 10 : delay, ...args)) as typeof setTimeout

    try {
      render(
        <I18nProvider initialLang="en">
          <ReaderApp title="Text Analyzer" />
        </I18nProvider>,
      )

      const textarea = screen.getByLabelText('Text to read')
      const englishRadio = screen.getByRole('radio', { name: /^English$/i })
      const japaneseRadio = screen.getByRole('radio', { name: /^Japanese$/i })
      const romajiRadio = screen.getByRole('radio', { name: /^Romaji$/i })

      // 1. 0-result English query in Auto mode
      fireEvent.change(textarea, { target: { value: 'xyzzy nonexistent' } })
      await waitFor(() => {
        expect(screen.getByText('No matches in the English dictionary')).toBeInTheDocument()
      })
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([])

      // 2. Japanese text in locked English mode (lockedEnglishMismatch)
      fireEvent.click(englishRadio)
      fireEvent.change(textarea, { target: { value: '私は本を読みます' } })
      await waitFor(() => {
        expect(screen.getByText('English mode is active')).toBeInTheDocument()
      })
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([])

      // 3. English text in locked Japanese mode
      fireEvent.click(japaneseRadio)
      fireEvent.change(textarea, { target: { value: 'to remember' } })
      await waitFor(() => {
        expect(screen.getByText('Japanese mode is active')).toBeInTheDocument()
      })
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([])

      // 4. English prose in locked Romaji mode
      fireEvent.click(romajiRadio)
      fireEvent.change(textarea, { target: { value: 'I love you' } })
      await waitFor(() => {
        expect(screen.getByText('Romaji mode is active')).toBeInTheDocument()
      })
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([])

      // 5. Analysis error in valid Japanese mode
      deps.tokenize.mockImplementationOnce(async () => {
        throw new Error('tokenizer failed')
      })
      fireEvent.click(japaneseRadio)
      fireEvent.change(textarea, { target: { value: '図書館' } })
      await waitFor(() => {
        expect(screen.getByText('Could not analyze this text. Please try again.')).toBeInTheDocument()
      })
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([])
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }
  })

  it('does not persist a new query using a stale previous result while the second analysis is pending, then persists once it completes', async () => {
    const deps = mockReaderDependencies()
    let resolveSecondAnalysis: ((tokens: never[]) => void) | undefined
    const makeToken = (source: string) =>
      ({
        word_id: 1,
        word_type: 'KNOWN',
        word_position: 1,
        surface_form: source,
        pos: '名詞',
        pos_detail_1: '一般',
        pos_detail_2: '*',
        pos_detail_3: '*',
        conjugated_type: '*',
        conjugated_form: '*',
        basic_form: source,
        reading: source,
        pronunciation: source,
      }) as never

    deps.tokenize.mockImplementation((source: string) => {
      if (source === '図書館') {
        return new Promise((resolve) => {
          resolveSecondAnalysis = resolve
        })
      }
      return Promise.resolve([makeToken(source)])
    })

    const originalSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      originalSetTimeout(fn, delay === 2500 ? 10 : delay, ...args)) as typeof setTimeout

    try {
      render(
        <I18nProvider initialLang="en">
          <ReaderApp title="Text Analyzer" />
        </I18nProvider>,
      )

      const textarea = screen.getByLabelText('Text to read')

      // 1. Complete a valid first query and confirm it is saved to history.
      fireEvent.change(textarea, { target: { value: '猫' } })
      await waitFor(() => {
        expect(readReaderHistory()).toEqual([{ text: '猫' }])
      })

      // 2. Change text to a new query whose analysis remains pending.
      fireEvent.change(textarea, { target: { value: '図書館' } })

      // Even before the 280ms analysis debounce sets busy=true, the stale '猫' result must not persist '図書館'.
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([{ text: '猫' }])

      // Once the second analysis is actively in flight (pending), '図書館' must still not be persisted.
      await waitFor(() => {
        expect(deps.tokenize).toHaveBeenCalledWith('図書館')
      })
      await new Promise((resolve) => originalSetTimeout(resolve, 40))
      expect(readReaderHistory()).toEqual([{ text: '猫' }])

      // 3. Complete the second analysis with a valid result and confirm '図書館' is now persisted.
      expect(resolveSecondAnalysis).toBeDefined()
      resolveSecondAnalysis?.([makeToken('図書館')])
      await waitFor(() => {
        expect(readReaderHistory()).toEqual([{ text: '図書館' }, { text: '猫' }])
      })
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }
  })
})
