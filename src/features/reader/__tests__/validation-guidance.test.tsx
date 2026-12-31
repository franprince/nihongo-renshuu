import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider, type Language } from '@/lib/i18n'
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ReaderApp from '../reader-app'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import * as spotify from '../lib/spotify'
import * as tokenizer from '../lib/tokenizer'
import * as translateMod from '../lib/translate'

const REMEMBER_WORD: dictionary.Word = {
  id: 1,
  kanji: ['覚える'],
  kana: ['おぼえる'],
  senses: [{ pos: ['verb'], glosses: ['to remember', 'to memorize'], notes: [] }],
  common: true,
  jlpt: 'N5',
}

let restoreMocks: () => void
let loadCoreSpy: ReturnType<typeof spyOn>
let searchEnglishSpy: ReturnType<typeof spyOn>
let warmUpSpy: ReturnType<typeof spyOn>
let tokenizeSpy: ReturnType<typeof spyOn>
let detectLanguagesSpy: ReturnType<typeof spyOn>
let translateSpy: ReturnType<typeof spyOn>
let translateLinesSpy: ReturnType<typeof spyOn>
let fetchSpotifyInfoSpy: ReturnType<typeof spyOn>

beforeEach(() => {
  const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
  win.happyDOM?.setURL('http://localhost/analyzer')
  const replaceState = spyOn(window.history, 'replaceState').mockImplementation(() => {})
  loadCoreSpy = spyOn(dictionary, 'loadCore').mockResolvedValue({ words: 'test', kanji: 'test' } as never)
  const rest = spyOn(dictionary, 'loadRest').mockResolvedValue(0 as never)
  searchEnglishSpy = spyOn(dictionary, 'searchEnglishAsync').mockImplementation(async (query: string) =>
    query.trim().toLowerCase() === 'to remember' ? [REMEMBER_WORD] : [],
  )
  warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
  tokenizeSpy = spyOn(tokenizer, 'tokenize').mockImplementation(async (source: string) => [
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
  detectLanguagesSpy = spyOn(languages, 'detectLanguages').mockResolvedValue({
    languages: [],
    translationConfigured: false,
    detected: 'en',
  })
  translateSpy = spyOn(translateMod, 'translate').mockResolvedValue({
    text: 'Translated text',
    provider: 'DeepL',
  })
  translateLinesSpy = spyOn(translateMod, 'translateLines').mockResolvedValue({
    text: 'Translated line 1\nTranslated line 2',
    provider: 'DeepL',
    lines: ['Translated line 1', 'Translated line 2'],
  })
  fetchSpotifyInfoSpy = spyOn(spotify, 'fetchSpotifyInfo').mockResolvedValue({
    title: '花鬘',
    artist: '植田真梨恵',
  })

  restoreMocks = () => {
    replaceState.mockRestore()
    loadCoreSpy.mockRestore()
    rest.mockRestore()
    searchEnglishSpy.mockRestore()
    warmUpSpy.mockRestore()
    tokenizeSpy.mockRestore()
    detectLanguagesSpy.mockRestore()
    translateSpy.mockRestore()
    translateLinesSpy.mockRestore()
    fetchSpotifyInfoSpy.mockRestore()
  }
})

afterEach(() => {
  cleanup()
  restoreMocks()
  localStorage.clear()
})

function announced() {
  return Array.from(document.querySelectorAll('[data-live-announcer] [role="status"]'))
    .map((region) => region.textContent)
    .join(' ')
}

function politeSlots() {
  return Array.from(document.querySelectorAll('[data-live-announcer] [role="status"]')).map(
    (region) => region.textContent,
  )
}

function assertiveSlots() {
  return Array.from(document.querySelectorAll('[data-live-announcer] [role="alert"]')).map(
    (region) => region.textContent,
  )
}

function visibleText(text: string) {
  return screen.getAllByText(text).find((el) => !el.closest('[data-live-announcer]'))
}

function pageAlerts() {
  return Array.from(document.querySelectorAll('[role="alert"]')).filter((el) => !el.closest('[data-live-announcer]'))
}

function spotifyBanner(title: string) {
  const heading = screen.getByText(title)
  expect(heading.closest('[role="status"]')).toBeNull()
  expect(heading.closest('[aria-live]')).toBeNull()
  const banner = heading.parentElement
  expect(banner).not.toBeNull()
  return banner as HTMLElement
}

function renderReader(lang: Language) {
  return render(
    <I18nProvider initialLang={lang}>
      <LiveAnnouncerProvider>
        <ReaderApp title={lang === 'es' ? 'Analizador de textos' : 'Text Analyzer'} />
      </LiveAnnouncerProvider>
    </I18nProvider>,
  )
}

describe('Inline Spotify validation guidance', () => {
  it('shows an inline status card for malformed Spotify links in English without highlighting English or calling searchEnglishAsync', async () => {
    const user = userEvent.setup()
    renderReader('en')

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'https://open.spotify.com/track/notavalidtrackid999' } })

    const banner = spotifyBanner("This doesn't look like a valid Spotify link")
    expect(banner).toHaveTextContent('open.spotify.com/track/')
    expect(banner).toHaveTextContent('spotify:track:')
    expect(banner.querySelector('button')).toBeNull()
    expect(pageAlerts()).toEqual([])
    await waitFor(() => {
      expect(announced()).toContain("This doesn't look like a valid Spotify link")
      expect(announced()).toContain('open.spotify.com/track/')
    })
    expect(textarea).toHaveAttribute('aria-invalid', 'true')
    expect(textarea).toHaveAccessibleDescription(/open\.spotify\.com\/track\//)

    const englishRadio = screen.getByRole('radio', { name: 'English' })
    expect(englishRadio).not.toHaveAttribute('data-detected', 'true')
    expect(screen.queryByText('No matches')).toBeNull()

    // Wait past the 280ms analysis debounce to ensure searchEnglishAsync is never triggered.
    await new Promise((r) => setTimeout(r, 350))
    expect(searchEnglishSpy).not.toHaveBeenCalled()

    // Clicking "Try example song" loads the sample track and clears the warning.
    await user.click(screen.getByRole('button', { name: 'Try example song' }))
    await waitFor(() => {
      expect(screen.queryByText("This doesn't look like a valid Spotify link")).toBeNull()
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })
    expect(textarea).not.toHaveAttribute('aria-invalid')
    expect(textarea).not.toHaveAttribute('aria-describedby')
    expect(fetchSpotifyInfoSpy).toHaveBeenCalledWith(
      { kind: 'track', url: 'https://open.spotify.com/track/2hoKhipu6bG2FpYDXLUk7v' },
      expect.anything(),
    )
  })

  it('shows a localized status card for shortened spotify.link URLs in Spanish and supports Clear', async () => {
    const user = userEvent.setup()
    renderReader('es')

    const textarea = screen.getByLabelText('Texto para leer')
    fireEvent.change(textarea, { target: { value: 'https://spotify.link/abc123XYZ' } })

    const banner = spotifyBanner('No se admiten enlaces acortados de Spotify')
    expect(banner).toHaveTextContent('open.spotify.com/track/')
    expect(pageAlerts()).toEqual([])
    await waitFor(() => {
      expect(announced()).toContain('No se admiten enlaces acortados de Spotify')
      expect(announced()).toContain('open.spotify.com/track/')
    })
    expect(textarea).toHaveAttribute('aria-invalid', 'true')

    const englishRadio = screen.getByRole('radio', { name: 'Inglés' })
    expect(englishRadio).not.toHaveAttribute('data-detected', 'true')

    const clearButtons = screen.getAllByRole('button', { name: 'Limpiar' })
    await user.click(clearButtons[clearButtons.length - 1]!)
    expect(textarea).toHaveValue('')
    expect(screen.queryByText('No se admiten enlaces acortados de Spotify')).toBeNull()
  })
})

describe('English lookup empty-state guidance', () => {
  it('shows localized Spanish guidance for Spanish queries with Try English example and Open in DeepL actions', async () => {
    const user = userEvent.setup()
    renderReader('es')

    const textarea = screen.getByLabelText('Texto para leer')
    fireEvent.change(textarea, { target: { value: 'quiero recordar' } })

    const heading = await screen.findByText('Sin resultados en el diccionario en inglés')
    expect(heading.closest('[role="status"]')).toBeNull()
    expect(screen.getByText(/solo busca significados en inglés/, { selector: 'p' })).toBeInTheDocument()
    await waitFor(() => expect(announced()).toContain('Sin resultados en el diccionario en inglés'))
    expect(searchEnglishSpy).toHaveBeenCalledWith('quiero recordar')

    const deepl = screen.getByRole('link', { name: 'Abrir en DeepL' })
    expect(deepl).toHaveAttribute('href', 'https://www.deepl.com/translator#es/ja/quiero%20recordar')
    expect(deepl).toHaveAttribute('target', '_blank')

    await user.click(screen.getByRole('button', { name: 'Probar ejemplo en inglés' }))
    expect(textarea).toHaveValue('to remember')
    await waitFor(() => {
      expect(screen.getByText('to remember; to memorize')).toBeInTheDocument()
      expect(screen.queryByText('Sin resultados en el diccionario en inglés')).toBeNull()
    })
  })

  it('shows English guidance card with working recovery actions in English locale', async () => {
    const user = userEvent.setup()
    renderReader('en')

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'quiero recordar' } })

    const heading = await screen.findByText('No matches in the English dictionary')
    expect(heading.closest('[role="status"]')).toBeNull()
    expect(screen.getByText(/Dictionary lookup searches English meanings only/, { selector: 'p' })).toBeInTheDocument()
    await waitFor(() => expect(announced()).toContain('No matches in the English dictionary'))
    expect(searchEnglishSpy).toHaveBeenCalledWith('quiero recordar')

    const deepl = screen.getByRole('link', { name: 'Open in DeepL' })
    expect(deepl).toHaveAttribute('href', 'https://www.deepl.com/translator#en/ja/quiero%20recordar')
    expect(deepl).toHaveAttribute('target', '_blank')

    await user.click(screen.getByRole('button', { name: 'Try English example' }))
    expect(textarea).toHaveValue('to remember')
    await waitFor(() => {
      expect(screen.getByText('to remember; to memorize')).toBeInTheDocument()
      expect(screen.queryByText('No matches in the English dictionary')).toBeNull()
    })
  })

  it('shows locked-mode recovery for Japanese input in English mode, fixes DeepL URL, and preserves text on Switch to Auto', async () => {
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'English' }))
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: '私は本を読みます' } })

    const heading = await screen.findByText('English mode is active')
    expect(heading.closest('[role="status"]')).toBeNull()
    expect(screen.getByText(/Switch to Auto mode to analyze this text/, { selector: 'p' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try English example' })).toBeNull()
    expect(screen.getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => {
      expect(announced()).toContain('English mode is active')
      expect(announced()).not.toContain('No matches in the English dictionary')
    })

    const deepl = screen.getByRole('link', { name: 'Open in DeepL' })
    expect(deepl).toHaveAttribute(
      'href',
      `https://www.deepl.com/translator#ja/en-us/${encodeURIComponent('私は本を読みます')}`,
    )

    await user.click(screen.getByRole('button', { name: 'Switch to Auto' }))
    expect(textarea).toHaveValue('私は本を読みます')
    expect(screen.getByRole('radio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('私は本を読みます')
      expect(screen.queryByText('English mode is active')).toBeNull()
    })
    expect(announced()).not.toContain('No matches in the English dictionary')
  })

  it('shows Spanish locked-mode recovery for romaji input in English mode and converts romaji for DeepL', async () => {
    const user = userEvent.setup()
    renderReader('es')

    await user.click(screen.getByRole('radio', { name: 'Inglés' }))
    const textarea = screen.getByLabelText('Texto para leer')
    fireEvent.change(textarea, { target: { value: 'watashi wa sushi ga tabetai' } })

    await screen.findByText('El modo Inglés está activo')
    expect(screen.queryByRole('button', { name: 'Probar ejemplo en inglés' })).toBeNull()
    await waitFor(() => expect(announced()).toContain('El modo Inglés está activo'))

    const deepl = screen.getByRole('link', { name: 'Abrir en DeepL' })
    expect(deepl).toHaveAttribute(
      'href',
      `https://www.deepl.com/translator#ja/es/${encodeURIComponent('わたしはすしがたべたい')}`,
    )

    await user.click(screen.getByRole('button', { name: 'Cambiar a Automático' }))
    expect(textarea).toHaveValue('watashi wa sushi ga tabetai')
    expect(screen.getByRole('radio', { name: 'Automático' })).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('わたしはすしがたべたい')
      expect(screen.queryByText('El modo Inglés está activo')).toBeNull()
    })
  })

  it('retains standard English empty card, Try English example, and en/ja DeepL link for unmatched English phrases in English mode', async () => {
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'English' }))
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'xyzzy nonexistent phrase' } })

    await screen.findByText('No matches in the English dictionary')
    expect(screen.queryByRole('button', { name: 'Switch to Auto' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Try English example' })).toBeInTheDocument()
    const deepl = screen.getByRole('link', { name: 'Open in DeepL' })
    expect(deepl).toHaveAttribute(
      'href',
      'https://www.deepl.com/translator#en/ja/xyzzy%20nonexistent%20phrase',
    )
  })

  it('preserves ?m=english deep-link mode and renders Japanese locked-mode recovery copy in ja locale', async () => {
    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    win.happyDOM?.setURL(`http://localhost/analyzer?m=english&q=${encodeURIComponent('tabetai')}`)
    renderReader('ja')

    await screen.findByText('英語モードが選択されています')
    expect(screen.getByRole('radio', { name: '英語' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('button', { name: '自動モードに切り替え' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '英語の例を試す' })).toBeNull()
    const deepl = screen.getByRole('link', { name: 'DeepLで開く' })
    expect(deepl).toHaveAttribute(
      'href',
      `https://www.deepl.com/translator#ja/en/${encodeURIComponent('たべたい')}`,
    )
  })
})

describe('Symmetric locked-mode mismatch recovery for Japanese and Romaji modes', () => {
  it('shows inline recovery banner for English text in locked Japanese mode, suppresses analysis and translation, and re-analyzes on Switch to Auto', async () => {
    detectLanguagesSpy.mockResolvedValue({
      languages: [{ code: 'EN-US', name: 'English' }],
      translationConfigured: true,
      detected: 'EN-US',
    })
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'Japanese' }))
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'to remember' } })

    const heading = await screen.findByText('Japanese mode is active')
    expect(heading.closest('[role="status"]')).toBeNull()
    expect(heading.closest('[aria-live]')).toBeNull()
    expect(screen.getByText(/Japanese mode expects Japanese script/, { selector: 'p' })).toBeInTheDocument()
    await waitFor(() => {
      expect(announced()).toContain('Japanese mode is active')
    })

    // Wait past analysis debounce (280ms) and verify tokenization, translation, bootstrap, and result cards stay suppressed.
    await new Promise((r) => setTimeout(r, 350))
    expect(loadCoreSpy).not.toHaveBeenCalled()
    expect(warmUpSpy).not.toHaveBeenCalled()
    expect(tokenizeSpy).not.toHaveBeenCalled()
    expect(translateSpy).not.toHaveBeenCalled()
    expect(translateLinesSpy).not.toHaveBeenCalled()
    expect(document.getElementById('reader-words')).toBeNull()
    expect(document.getElementById('word-0')).toBeNull()
    expect(document.querySelector('[aria-busy="true"]')).toBeNull()

    const switchButton = screen.getByRole('button', { name: 'Switch to Auto' })
    expect(switchButton.closest('[role="status"]')).toBeNull()
    expect(switchButton.closest('[aria-live]')).toBeNull()

    await user.click(switchButton)
    expect(textarea).toHaveValue('to remember')
    expect(screen.getByRole('radio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => {
      expect(searchEnglishSpy).toHaveBeenCalledWith('to remember')
      expect(screen.getByText('to remember; to memorize')).toBeInTheDocument()
      expect(screen.queryByText('Japanese mode is active')).toBeNull()
    })
  })

  it('shows inline recovery banner for Romaji input in locked Japanese mode, suppresses analysis and translation, and switches to Auto without clearing text', async () => {
    detectLanguagesSpy.mockResolvedValue({
      languages: [{ code: 'ES', name: 'Spanish' }],
      translationConfigured: true,
      detected: 'ES',
    })
    const user = userEvent.setup()
    renderReader('es')

    await user.click(screen.getByRole('radio', { name: 'Japonés' }))
    const textarea = screen.getByLabelText('Texto para leer')
    fireEvent.change(textarea, { target: { value: 'watashi wa sushi ga tabetai' } })

    await screen.findByText('El modo Japonés está activo')
    await waitFor(() => expect(announced()).toContain('El modo Japonés está activo'))

    await new Promise((r) => setTimeout(r, 350))
    expect(tokenizeSpy).not.toHaveBeenCalled()
    expect(translateSpy).not.toHaveBeenCalled()
    expect(translateLinesSpy).not.toHaveBeenCalled()
    expect(document.getElementById('reader-words')).toBeNull()
    expect(document.getElementById('word-0')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Cambiar a Automático' }))
    expect(textarea).toHaveValue('watashi wa sushi ga tabetai')
    expect(screen.getByRole('radio', { name: 'Automático' })).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('わたしはすしがたべたい')
      expect(translateSpy).toHaveBeenCalledWith('わたしはすしがたべたい', 'ES', expect.anything())
      expect(screen.queryByText('El modo Japonés está activo')).toBeNull()
    })
  })

  it('shows inline recovery banner for English prose in locked Romaji mode, suppresses tokenization and DeepL translation, and re-analyzes in Auto mode', async () => {
    detectLanguagesSpy.mockResolvedValue({
      languages: [{ code: 'EN-US', name: 'English' }],
      translationConfigured: true,
      detected: 'EN-US',
    })
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'Romaji' }))
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'to remember' } })

    const heading = await screen.findByText('Romaji mode is active')
    expect(heading.closest('[role="status"]')).toBeNull()
    expect(heading.closest('[aria-live]')).toBeNull()
    expect(screen.getByText(/Romaji mode converts Latin syllables into kana/, { selector: 'p' })).toBeInTheDocument()
    await waitFor(() => {
      expect(announced()).toContain('Romaji mode is active')
    })

    // Wait past both the 280ms analysis debounce and 900ms translation debounce to prove neither runs.
    await new Promise((r) => setTimeout(r, 950))
    expect(loadCoreSpy).not.toHaveBeenCalled()
    expect(warmUpSpy).not.toHaveBeenCalled()
    expect(tokenizeSpy).not.toHaveBeenCalled()
    expect(translateSpy).not.toHaveBeenCalled()
    expect(translateLinesSpy).not.toHaveBeenCalled()
    expect(document.getElementById('reader-words')).toBeNull()
    expect(document.getElementById('word-0')).toBeNull()
    expect(document.querySelector('[aria-busy="true"]')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Switch to Auto' }))
    expect(textarea).toHaveValue('to remember')
    expect(screen.getByRole('radio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => {
      expect(searchEnglishSpy).toHaveBeenCalledWith('to remember')
      expect(screen.getByText('to remember; to memorize')).toBeInTheDocument()
      expect(screen.queryByText('Romaji mode is active')).toBeNull()
    })
  })

  it('shows localized Japanese mismatch banner for Japanese script in locked Romaji mode and suppresses analysis and translation', async () => {
    detectLanguagesSpy.mockResolvedValue({
      languages: [{ code: 'EN-US', name: 'English' }],
      translationConfigured: true,
      detected: 'EN-US',
    })
    const user = userEvent.setup()
    renderReader('ja')

    await user.click(screen.getByRole('radio', { name: 'ローマ字' }))
    const textarea = screen.getByLabelText('解析するテキスト')
    fireEvent.change(textarea, { target: { value: '私は本を読みます' } })

    await screen.findByText('ローマ字モードが選択されています')
    await waitFor(() => expect(announced()).toContain('ローマ字モードが選択されています'))

    await new Promise((r) => setTimeout(r, 350))
    expect(tokenizeSpy).not.toHaveBeenCalled()
    expect(translateSpy).not.toHaveBeenCalled()
    expect(translateLinesSpy).not.toHaveBeenCalled()
    expect(document.getElementById('reader-words')).toBeNull()
    expect(document.getElementById('word-0')).toBeNull()

    await user.click(screen.getByRole('button', { name: '自動モードに切り替え' }))
    expect(textarea).toHaveValue('私は本を読みます')
    expect(screen.getByRole('radio', { name: '自動' })).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('私は本を読みます')
      expect(translateSpy).toHaveBeenCalledWith('私は本を読みます', 'EN-US', expect.anything())
      expect(screen.queryByText('ローマ字モードが選択されています')).toBeNull()
    })
  })

  it('clears prior results and aborts in-flight translation when switching from valid analysis into a mismatched locked mode', async () => {
    detectLanguagesSpy.mockResolvedValue({
      languages: [{ code: 'EN-US', name: 'English' }],
      translationConfigured: true,
      detected: 'EN-US',
    })
    let capturedSignal: AbortSignal | undefined
    let resolveInFlightTranslation: ((value: translateMod.Translated) => void) | undefined
    translateSpy.mockImplementationOnce(
      (_text: string, _target: string, signal?: AbortSignal) =>
        new Promise<translateMod.Translated>((resolve) => {
          capturedSignal = signal
          resolveInFlightTranslation = resolve
        }),
    )

    const user = userEvent.setup()
    renderReader('en')

    // Start with a valid Japanese analysis via discrete mode switch after typing.
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: '私は本を読みます' } })
    await user.click(screen.getByRole('radio', { name: /^Japanese/ }))

    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('私は本を読みます')
      expect(document.getElementById('reader-words')).not.toBeNull()
      expect(translateSpy).toHaveBeenCalledTimes(1)
    })
    expect(capturedSignal?.aborted).toBe(false)

    tokenizeSpy.mockClear()
    translateSpy.mockClear()
    translateLinesSpy.mockClear()

    // Switch into locked Romaji mode: prior cards disappear immediately and in-flight translation aborts.
    await user.click(screen.getByRole('radio', { name: 'Romaji' }))

    expect(screen.getByText('Romaji mode is active')).toBeInTheDocument()
    expect(document.getElementById('reader-words')).toBeNull()
    expect(document.getElementById('word-0')).toBeNull()
    expect(document.querySelector('[aria-busy="true"]')).toBeNull()
    expect(capturedSignal?.aborted).toBe(true)

    // Resolving the aborted translation must not populate stale state.
    resolveInFlightTranslation?.({ text: 'Stale late translation', provider: 'DeepL' })
    await new Promise((r) => setTimeout(r, 350))
    expect(screen.queryByText('Stale late translation')).toBeNull()
    expect(tokenizeSpy).not.toHaveBeenCalled()
    expect(translateSpy).not.toHaveBeenCalled()
    expect(translateLinesSpy).not.toHaveBeenCalled()

    // Recover via Switch to Auto: keeps input and re-runs analysis and translation cleanly.
    await user.click(screen.getByRole('button', { name: 'Switch to Auto' }))
    expect(textarea).toHaveValue('私は本を読みます')
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('私は本を読みます')
      expect(translateSpy).toHaveBeenCalledWith('私は本を読みます', 'EN-US', expect.anything())
      expect(document.getElementById('reader-words')).not.toBeNull()
      expect(screen.queryByText('Romaji mode is active')).toBeNull()
    })
  })

  it('clears prior Romaji results immediately when switching to locked Japanese mode', async () => {
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'Romaji' }))
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'watashi wa sushi ga tabetai' } })

    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('わたしはすしがたべたい')
      expect(document.getElementById('reader-words')).not.toBeNull()
    })

    tokenizeSpy.mockClear()
    translateSpy.mockClear()

    await user.click(screen.getByRole('radio', { name: 'Japanese' }))
    expect(screen.getByText('Japanese mode is active')).toBeInTheDocument()
    expect(document.getElementById('reader-words')).toBeNull()
    expect(document.getElementById('word-0')).toBeNull()

    await new Promise((r) => setTimeout(r, 350))
    expect(tokenizeSpy).not.toHaveBeenCalled()
    expect(translateSpy).not.toHaveBeenCalled()
  })

  it('does not show a mismatch banner when input matches locked Japanese or Romaji mode', async () => {
    const user = userEvent.setup()
    renderReader('en')

    const textarea = screen.getByLabelText('Text to read')

    await user.click(screen.getByRole('radio', { name: 'Japanese' }))
    fireEvent.change(textarea, { target: { value: '私は本を読みます' } })
    expect(screen.queryByText('Japanese mode is active')).toBeNull()

    await user.click(screen.getByRole('radio', { name: 'Romaji' }))
    fireEvent.change(textarea, { target: { value: 'watashi wa sushi ga tabetai' } })
    expect(screen.queryByText('Romaji mode is active')).toBeNull()
  })

  it('analyzes valid Hepburn romaji like matcha in locked Romaji mode without showing a mismatch banner', async () => {
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'Romaji' }))
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'matcha' } })

    expect(screen.queryByText('Romaji mode is active')).toBeNull()
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalled()
      expect(document.getElementById('reader-words')).not.toBeNull()
    })
    expect(screen.queryByText('Romaji mode is active')).toBeNull()
  })

  it('analyzes Romaji sentences containing digits or foreign names in locked Romaji mode without suppression', async () => {
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'Romaji' }))
    const textarea = screen.getByLabelText('Text to read')

    fireEvent.change(textarea, { target: { value: 'watashi wa 3 ji ni ikimasu' } })
    expect(screen.queryByText('Romaji mode is active')).toBeNull()
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('わたしは3じにいきます')
      expect(document.getElementById('reader-words')).not.toBeNull()
    })
    expect(screen.queryByText('Romaji mode is active')).toBeNull()

    tokenizeSpy.mockClear()
    fireEvent.change(textarea, { target: { value: 'Alice wa gakusei desu' } })
    expect(screen.queryByText('Romaji mode is active')).toBeNull()
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalled()
      expect(document.getElementById('reader-words')).not.toBeNull()
    })
    expect(screen.queryByText('Romaji mode is active')).toBeNull()
  })

  it('preserves existing result cards during partial consonant typing in locked Romaji mode while still suppressing clear English', async () => {
    detectLanguagesSpy.mockResolvedValue({
      languages: [{ code: 'EN-US', name: 'English' }],
      translationConfigured: true,
      detected: 'EN-US',
    })
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'Romaji' }))
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'watashi wa sushi' } })

    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('わたしはすし')
      expect(document.getElementById('reader-words')).not.toBeNull()
      expect(document.getElementById('word-0')).not.toBeNull()
    })

    // Mid-word trailing consonants while typing must not clear existing cards or flash the mismatch banner.
    for (const partial of ['watashi wa sush', 'watashi wa sushi o t', 'watashi wa sushi o tabem']) {
      fireEvent.change(textarea, { target: { value: partial } })
      expect(screen.queryByText('Romaji mode is active')).toBeNull()
      expect(document.getElementById('reader-words')).not.toBeNull()
      expect(document.getElementById('word-0')).not.toBeNull()
    }

    fireEvent.change(textarea, { target: { value: 'watashi wa sushi o tabemasu' } })
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('わたしはすしをたべます')
      expect(document.getElementById('reader-words')).not.toBeNull()
    })

    // Clear English prose must still be suppressed and clear cards in locked Romaji mode.
    tokenizeSpy.mockClear()
    translateSpy.mockClear()
    translateLinesSpy.mockClear()
    fireEvent.change(textarea, { target: { value: 'I love you' } })
    expect(screen.getByText('Romaji mode is active')).toBeInTheDocument()
    expect(document.getElementById('reader-words')).toBeNull()
    expect(document.getElementById('word-0')).toBeNull()

    await new Promise((r) => setTimeout(r, 350))
    expect(tokenizeSpy).not.toHaveBeenCalled()
    expect(translateSpy).not.toHaveBeenCalled()
    expect(translateLinesSpy).not.toHaveBeenCalled()
  })

  it('preserves cards when typing standalone partial romaji words like sus and sush while still suppressing English phrases like my dog and good book', async () => {
    detectLanguagesSpy.mockResolvedValue({
      languages: [{ code: 'EN-US', name: 'English' }],
      translationConfigured: true,
      detected: 'EN-US',
    })
    const user = userEvent.setup()
    renderReader('en')

    await user.click(screen.getByRole('radio', { name: 'Romaji' }))
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'su' } })

    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('す')
      expect(document.getElementById('reader-words')).not.toBeNull()
      expect(document.getElementById('word-0')).not.toBeNull()
    })

    // Standalone partial words ("sus", "sush") must keep existing result cards without showing the mismatch banner.
    for (const partial of ['sus', 'sush']) {
      fireEvent.change(textarea, { target: { value: partial } })
      expect(screen.queryByText('Romaji mode is active')).toBeNull()
      expect(document.getElementById('reader-words')).not.toBeNull()
      expect(document.getElementById('word-0')).not.toBeNull()
    }

    fireEvent.change(textarea, { target: { value: 'sushi' } })
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('すし')
      expect(document.getElementById('reader-words')).not.toBeNull()
    })

    // Short English phrases whose final word ends in a valid romaji onset ("dog" -> do+g, "book" -> bo+o+k)
    // must not treat the partial word as positive romaji evidence and must stay suppressed.
    for (const englishPhrase of ['my dog', 'good book']) {
      tokenizeSpy.mockClear()
      translateSpy.mockClear()
      translateLinesSpy.mockClear()
      fireEvent.change(textarea, { target: { value: englishPhrase } })
      expect(screen.getByText('Romaji mode is active')).toBeInTheDocument()
      expect(document.getElementById('reader-words')).toBeNull()
      expect(document.getElementById('word-0')).toBeNull()

      await new Promise((r) => setTimeout(r, 350))
      expect(tokenizeSpy).not.toHaveBeenCalled()
      expect(translateSpy).not.toHaveBeenCalled()
      expect(translateLinesSpy).not.toHaveBeenCalled()
    }
  })
})

describe('Reader transient status and error announcements', () => {
  it('announces repeated paste failures through LiveAnnouncerProvider without mounting an inline live span', async () => {
    const user = userEvent.setup()
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: async () => { throw new Error('Permission denied') } },
      configurable: true,
      writable: true,
      enumerable: true,
    })

    try {
      renderReader('en')
      const pasteButton = screen.getByRole('button', { name: 'Paste' })

      await user.click(pasteButton)
      await waitFor(() => {
        const feedback = visibleText('Clipboard blocked — use Ctrl/Cmd+V')
        expect(feedback).toBeDefined()
        expect(feedback).not.toHaveAttribute('role')
        expect(feedback).not.toHaveAttribute('aria-live')
        expect(politeSlots()).toEqual(['Clipboard blocked — use Ctrl/Cmd+V', ''])
      })

      await user.click(pasteButton)
      await waitFor(() => {
        expect(politeSlots()).toEqual(['', 'Clipboard blocked — use Ctrl/Cmd+V'])
      })
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('announces dictionary load failure assertively without mounting an inline role="alert"', async () => {
    const failCore = spyOn(dictionary, 'loadCore').mockImplementationOnce(async () => {
      throw new Error('network error')
    })

    try {
      const user = userEvent.setup()
      renderReader('en')
      await user.type(screen.getByLabelText('Text to read'), 'water')
      await waitFor(() => {
        const cardText = visibleText('The dictionary could not be loaded. Please try again.')
        expect(cardText).toBeDefined()
        expect(cardText?.closest('[role="alert"]')).toBeNull()
        expect(pageAlerts()).toEqual([])
        expect(assertiveSlots()).toContain('The dictionary could not be loaded. Please try again.')
      })
    } finally {
      failCore.mockRestore()
    }
  })

  it('announces analysis failure assertively without mounting an inline role="alert"', async () => {
    searchEnglishSpy.mockImplementationOnce(async () => {
      throw new Error('boom')
    })

    renderReader('en')
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'hello world' } })

    await waitFor(() => {
      const cardText = visibleText('Could not analyze this text. Please try again.')
      expect(cardText).toBeDefined()
      expect(cardText?.closest('[role="alert"]')).toBeNull()
      expect(pageAlerts()).toEqual([])
      expect(assertiveSlots()).toContain('Could not analyze this text. Please try again.')
    })
  })

  it('renders and announces localized Spanish analysis failure without mounting an inline role="alert"', async () => {
    searchEnglishSpy.mockImplementationOnce(async () => {
      throw new Error('boom')
    })

    renderReader('es')
    const textarea = screen.getByLabelText('Texto para leer')
    fireEvent.change(textarea, { target: { value: 'hello world' } })

    await waitFor(() => {
      const cardText = visibleText('No se pudo analizar el texto. Vuelve a intentarlo.')
      expect(cardText).toBeDefined()
      expect(cardText?.closest('[role="alert"]')).toBeNull()
      expect(pageAlerts()).toEqual([])
      expect(assertiveSlots()).toContain('No se pudo analizar el texto. Vuelve a intentarlo.')
    })
  })
})
