import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { resolveReaderDataDir } from '../lib/data-manifest.server'
import { resetReaderDataHashForTests, setReaderDataHash } from '../lib/data-url'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import * as lexicon from '../lib/lexicon'
import * as tokenizer from '../lib/tokenizer'
import { JapaneseTextarea } from '../components/JapaneseTextarea'
import ReaderApp from '../reader-app'
import { vi } from './vi'

function setUrl(url: string) {
  const win = window as unknown as { happyDOM?: { setURL: (next: string) => void } }
  win.happyDOM?.setURL(url)
}

class FakeWorker {
  static instances: FakeWorker[] = []
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: ErrorEvent) => void) | null = null
  onmessageerror: ((e: MessageEvent) => void) | null = null
  terminated = false
  messages: Array<Record<string, unknown>> = []

  constructor() {
    FakeWorker.instances.push(this)
  }

  postMessage(data: Record<string, unknown>) {
    this.messages.push(data)
  }

  terminate() {
    this.terminated = true
  }
}

beforeEach(() => {
  localStorage.clear()
  setUrl('http://localhost/analyzer')
  dictionary.resetDictionary()
  tokenizer.resetTokenizerForTests()
  FakeWorker.instances = []
})

afterEach(() => {
  cleanup()
  tokenizer.setTokenizerTimeoutForTests(undefined)
  tokenizer.resetTokenizerForTests()
  dictionary.resetDictionary()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mockLanguages() {
  return spyOn(languages, 'detectLanguages').mockResolvedValue({
    languages: [],
    detected: 'EN-US',
    translationConfigured: false,
  })
}

describe('ReaderApp lazy dictionary & Kuromoji bootstrap and restCount gating', () => {
  it('does not call loadCore, loadRest, or warmUp on idle mount and hides the loading progressbar', async () => {
    const loadCoreSpy = spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    const loadRestSpy = spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    mockLanguages()

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    expect(loadCoreSpy).not.toHaveBeenCalled()
    expect(loadRestSpy).not.toHaveBeenCalled()
    expect(warmUpSpy).not.toHaveBeenCalled()
    expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
  })

  it('triggers loadCore without warmUp in English mode or for English input', async () => {
    setUrl('http://localhost/analyzer?q=remember&m=english')
    const loadCoreSpy = spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    const loadRestSpy = spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([])
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    mockLanguages()

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(loadCoreSpy).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })
    expect(loadRestSpy).not.toHaveBeenCalled()
    expect(warmUpSpy).not.toHaveBeenCalled()
  })

  it('triggers loadKanji then background loadCore without warmUp when opened with a ?kanji= deep link', async () => {
    setUrl('http://localhost/analyzer?kanji=%E6%9C%AC')
    const loadKanjiSpy = spyOn(dictionary, 'loadKanji').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    const loadCoreSpy = spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    const loadRestSpy = spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    mockLanguages()

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(loadKanjiSpy).toHaveBeenCalledTimes(1)
      expect(loadCoreSpy).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })
    expect(loadRestSpy).not.toHaveBeenCalled()
    expect(warmUpSpy).not.toHaveBeenCalled()
  })

  it('calls loadRest when meta.restCount > 0 or restCount is omitted once dictionary is needed', async () => {
    setUrl('http://localhost/analyzer?q=remember&m=english')
    const loadRestSpy = spyOn(dictionary, 'loadRest').mockResolvedValue(10)
    spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([])
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    mockLanguages()

    const loadCoreWithRest = spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict full',
      kanji: 'KANJIDIC2',
      restCount: 10,
    })

    const first = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(loadRestSpy).toHaveBeenCalledTimes(1)
    })
    first.unmount()
    loadCoreWithRest.mockRestore()

    spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict legacy',
      kanji: 'KANJIDIC2',
    })

    render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(loadRestSpy).toHaveBeenCalledTimes(2)
    })
  })

  it('triggers loadCore and warmUp once on Japanese input, shows progressbar until ready, and analyzes text', async () => {
    const loadCoreSpy = spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    mockLanguages()

    let resolveWarmUp!: () => void
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockImplementation(
      () => new Promise<undefined>((resolve) => { resolveWarmUp = () => resolve(undefined) }),
    )
    const tokenizeSpy = spyOn(tokenizer, 'tokenize').mockResolvedValue([
      {
        word_id: 1,
        word_type: 'KNOWN',
        word_position: 1,
        surface_form: '猫',
        pos: '名詞',
        pos_detail_1: '一般',
        pos_detail_2: '*',
        pos_detail_3: '*',
        conjugated_type: '*',
        conjugated_form: '*',
        basic_form: '猫',
        reading: 'ネコ',
        pronunciation: 'ネコ',
      },
    ])

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    expect(loadCoreSpy).not.toHaveBeenCalled()
    expect(warmUpSpy).not.toHaveBeenCalled()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: '猫' } })

    await waitFor(() => {
      expect(loadCoreSpy).toHaveBeenCalledTimes(1)
      expect(warmUpSpy).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[role="progressbar"]') !== null).toBe(true)
    })

    // Typing more Japanese while warmUp is in flight should not re-trigger loadCore or warmUp.
    fireEvent.change(textarea, { target: { value: '猫を見る' } })
    expect(loadCoreSpy).toHaveBeenCalledTimes(1)
    expect(warmUpSpy).toHaveBeenCalledTimes(1)

    resolveWarmUp()

    await waitFor(() => {
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
      expect(tokenizeSpy).toHaveBeenCalled()
    })
  })

  it('triggers loadCore and warmUp when clicking a Japanese example chip', async () => {
    const loadCoreSpy = spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    spyOn(tokenizer, 'tokenize').mockResolvedValue([])
    mockLanguages()

    render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    expect(loadCoreSpy).not.toHaveBeenCalled()
    expect(warmUpSpy).not.toHaveBeenCalled()

    const exampleChip = screen.getByRole('button', { name: /私は昨日/ })
    fireEvent.click(exampleChip)

    await waitFor(() => {
      expect(loadCoreSpy).toHaveBeenCalledTimes(1)
      expect(warmUpSpy).toHaveBeenCalledTimes(1)
    })
  })

  it('triggers loadCore and warmUp when Japanese IME is enabled', async () => {
    const loadCoreSpy = spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    const prepareSpy = spyOn(tokenizer, 'prepareConversion').mockResolvedValue(undefined)
    mockLanguages()

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    expect(loadCoreSpy).not.toHaveBeenCalled()
    expect(warmUpSpy).not.toHaveBeenCalled()

    const imeButton = screen.getByRole('button', { name: /Kana IME/i })
    fireEvent.click(imeButton)

    await waitFor(() => {
      expect(loadCoreSpy).toHaveBeenCalledTimes(1)
      expect(warmUpSpy).toHaveBeenCalledTimes(1)
      expect(prepareSpy).toHaveBeenCalledTimes(1)
    })
    // Empty input must not show the results loading skeleton even when IME warms up the tokenizer.
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
  })

  it('shows corner spinner, LiveRegion, and skeleton card during deferred warm-up and tokenization, then transitions cleanly to SentenceView', async () => {
    spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    mockLanguages()

    let resolveWarmUp!: () => void
    spyOn(tokenizer, 'warmUp').mockImplementation(
      () => new Promise<undefined>((resolve) => { resolveWarmUp = () => resolve(undefined) }),
    )

    let resolveTokenize!: (tokens: Awaited<ReturnType<typeof tokenizer.tokenize>>) => void
    spyOn(tokenizer, 'tokenize').mockImplementation(
      () => new Promise((resolve) => { resolveTokenize = resolve }),
    )

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })
    // Idle visit has no results skeleton card.
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'watashi wa' } })

    await waitFor(() => {
      expect(container.querySelector('[role="progressbar"]') !== null).toBe(true)
      const liveRegion = container.querySelector('[role="status"][aria-live="polite"]')
      expect(liveRegion?.textContent).toBe('Loading the dictionary')
      const loadingCard = container.querySelector('section[aria-busy="true"]')
      expect(loadingCard !== null).toBe(true)
      expect(loadingCard?.textContent).toContain('Loading the dictionary')
      // Corner LoaderCircle spinner inside the input card's textarea container.
      expect(container.querySelector('.relative > svg.lucide-loader-circle') !== null).toBe(true)
    })

    // Warm-up finishes, then tokenize() starts and stays pending -> switches to "Working".
    resolveWarmUp()

    await waitFor(() => {
      const liveRegion = container.querySelector('[role="status"][aria-live="polite"]')
      expect(liveRegion?.textContent).toBe('Working')
      const loadingCard = container.querySelector('section[aria-busy="true"]')
      expect(loadingCard !== null).toBe(true)
      expect(loadingCard?.textContent).toContain('Working')
    })

    resolveTokenize([
      {
        word_id: 1,
        word_type: 'KNOWN',
        word_position: 1,
        surface_form: '私',
        pos: '名詞',
        pos_detail_1: '代名詞',
        pos_detail_2: '*',
        pos_detail_3: '*',
        conjugated_type: '*',
        conjugated_form: '*',
        basic_form: '私',
        reading: 'ワタシ',
        pronunciation: 'ワタシ',
      },
    ])

    await waitFor(() => {
      expect(container.querySelector('section[aria-busy="true"]') === null).toBe(true)
      expect(container.querySelector('[role="status"][aria-live="polite"]')?.textContent).toBe('')
      expect(screen.getByRole('button', { name: 'Furigana' })).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: /私/ }).length).toBeGreaterThanOrEqual(1)
    })
  })

  it('keeps the skeleton card mounted between warm-up finishing and the debounced analysis starting', async () => {
    spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    mockLanguages()

    let resolveWarmUp!: () => void
    spyOn(tokenizer, 'warmUp').mockImplementation(
      () => new Promise<undefined>((resolve) => { resolveWarmUp = () => resolve(undefined) }),
    )
    spyOn(tokenizer, 'tokenize').mockImplementation(() => new Promise(() => {}))

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )
    await waitFor(() => {
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })

    fireEvent.change(screen.getByLabelText('Text to read'), { target: { value: '猫' } })
    await waitFor(() => {
      expect(container.querySelector('section[aria-busy="true"]')?.textContent).toContain('Loading the dictionary')
    })

    await act(async () => {
      resolveWarmUp()
    })
    expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    expect(container.querySelector('section[aria-busy="true"]')?.textContent).toContain('Working')
  })

  it('keeps the skeleton card mounted for an English query between the dictionary loading and the debounced search starting', async () => {
    let resolveCore!: (meta: Awaited<ReturnType<typeof dictionary.loadCore>>) => void
    spyOn(dictionary, 'loadCore').mockImplementation(
      () => new Promise((resolve) => { resolveCore = resolve }),
    )
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    spyOn(dictionary, 'searchEnglishAsync').mockImplementation(() => new Promise(() => {}))
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    mockLanguages()

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    fireEvent.change(screen.getByLabelText('Text to read'), { target: { value: 'to remember' } })
    await waitFor(() => {
      expect(container.querySelector('section[aria-busy="true"]')?.textContent).toContain('Loading the dictionary')
    })

    await act(async () => {
      resolveCore({ words: 'JMdict common', kanji: 'KANJIDIC2', restCount: 0 })
    })
    expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    expect(container.querySelector('section[aria-busy="true"]')?.textContent).toContain('Working')
    expect(warmUpSpy).not.toHaveBeenCalled()
  })

  it('announces and displays localized loadingDictionary copy in Spanish and Japanese', async () => {
    spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    spyOn(tokenizer, 'warmUp').mockImplementation(() => new Promise(() => {}))
    mockLanguages()

    const esView = render(
      <I18nProvider initialLang="es">
        <ReaderApp title="Analizador de textos" />
      </I18nProvider>,
    )

    const esTextarea = await screen.findByLabelText('Texto para leer')
    await waitFor(() => {
      expect(esView.container.querySelector('[role="progressbar"]') === null).toBe(true)
    })
    fireEvent.change(esTextarea, { target: { value: '日本語' } })

    await waitFor(() => {
      expect(esView.container.querySelector('[role="status"][aria-live="polite"]')?.textContent).toBe('Cargando el diccionario')
      expect(esView.container.querySelector('section[aria-busy="true"]')?.textContent).toContain('Cargando el diccionario')
    })
    esView.unmount()

    const jaView = render(
      <I18nProvider initialLang="ja">
        <ReaderApp title="テキスト解析" />
      </I18nProvider>,
    )

    const jaTextarea = await screen.findByLabelText('解析するテキスト')
    await waitFor(() => {
      expect(jaView.container.querySelector('[role="progressbar"]') === null).toBe(true)
    })
    fireEvent.change(jaTextarea, { target: { value: '日本語' } })

    await waitFor(() => {
      expect(jaView.container.querySelector('[role="status"][aria-live="polite"]')?.textContent).toBe('辞書を読み込み中')
      expect(jaView.container.querySelector('section[aria-busy="true"]')?.textContent).toContain('辞書を読み込み中')
    })
  })

  it('unmounts the loading skeleton immediately when warm-up or analysis fails and shows the error card with Retry', async () => {
    spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    mockLanguages()

    let rejectWarmUp!: (err: Error) => void
    spyOn(tokenizer, 'warmUp').mockImplementationOnce(
      () => new Promise<undefined>((_resolve, reject) => { rejectWarmUp = reject }),
    ).mockResolvedValue(undefined)
    spyOn(tokenizer, 'tokenize').mockImplementationOnce(async () => {
      throw new Error('tokenize failed')
    })

    const { container } = render(
      <I18nProvider initialLang="en">
        <ReaderApp title="Text Analyzer" />
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })

    fireEvent.change(screen.getByLabelText('Text to read'), { target: { value: '猫' } })

    await waitFor(() => {
      expect(container.querySelector('section[aria-busy="true"]') !== null).toBe(true)
    })

    rejectWarmUp(new Error('warmUp failed'))

    await waitFor(() => {
      expect(container.querySelector('section[aria-busy="true"]') === null).toBe(true)
      expect(screen.getByText('The text analyzer could not be started. Please try again.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    })

    // Retrying resolves warmUp, then tokenize rejects -> skeleton unmounts and analysis error alert appears.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(container.querySelector('section[aria-busy="true"]') === null).toBe(true)
      expect(screen.queryByText('The text analyzer could not be started. Please try again.')).toBeNull()
      expect(screen.getByText('Could not analyze this text. Please try again.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    })
  })

  it('does not show the analysis loading skeleton for a Spotify link', async () => {
    spyOn(dictionary, 'loadCore').mockResolvedValue({
      words: 'JMdict common',
      kanji: 'KANJIDIC2',
      restCount: 0,
    })
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    mockLanguages()
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })

    fireEvent.change(screen.getByLabelText('Text to read'), {
      target: { value: 'https://open.spotify.com/track/2hoKhipu6bG2FpYDXLUk7v' },
    })

    await waitFor(() => {
      const polite = Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]')).map(
        (el) => el.textContent,
      )
      expect(polite).toContain('Loading Spotify track…')
    })
    expect(container.querySelector('section[aria-busy="true"]') === null).toBe(true)
    expect(warmUpSpy).not.toHaveBeenCalled()
  })
})

describe('prebuilt IME lexicon URL handoff and worker recovery', () => {
  const SAMPLE_DATA_HASH = 'd5c9ddf26297121a'
  const EXPECTED_IME_URL = `http://localhost/reader/data/${SAMPLE_DATA_HASH}/ime-common.json`

  beforeEach(() => {
    setReaderDataHash(SAMPLE_DATA_HASH)
  })

  it('sends imeCommonUrl without main-thread extraction or commonWords payload, and recovers after crash or timeout', async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error('Main thread should not fetch IME data')))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker)

    // First IME call sends imeCommonUrl directly without extracting tuples on the main thread.
    const prep = tokenizer.prepareConversion()
    await waitFor(() => {
      expect(FakeWorker.instances).toHaveLength(1)
      expect(FakeWorker.instances[0]!.messages).toHaveLength(1)
    })
    const firstWorker = FakeWorker.instances[0]!
    const firstMsg = firstWorker.messages[0]!
    expect(firstMsg.commonUrl).toBeUndefined()
    expect(firstMsg.commonWords).toBeUndefined()
    expect(firstMsg.lexicon).toBe(true)
    expect(firstMsg.imeCommonUrl).toBe(EXPECTED_IME_URL)
    expect(fetchMock).not.toHaveBeenCalled()
    firstWorker.onmessage?.({ data: { id: firstMsg.id, phrases: [] } } as MessageEvent)
    await prep

    // Second IME call on the same worker also avoids main-thread extraction and commonWords cloning.
    const conv1 = tokenizer.convertKana('かんじ')
    await waitFor(() => {
      expect(firstWorker.messages).toHaveLength(2)
    })
    const secondMsg = firstWorker.messages[1]!
    expect(secondMsg.commonUrl).toBeUndefined()
    expect(secondMsg.commonWords).toBeUndefined()
    expect(secondMsg.imeCommonUrl).toBe(EXPECTED_IME_URL)
    expect(secondMsg.convert).toBe('かんじ')
    firstWorker.onmessage?.({
      data: { id: secondMsg.id, phrases: [{ reading: 'かんじ', candidates: ['漢字', 'かんじ'] }] },
    } as MessageEvent)
    await expect(conv1).resolves.toEqual([{ reading: 'かんじ', candidates: ['漢字', 'かんじ'] }])

    // Crash the worker: next IME call spawns a fresh worker and sends imeCommonUrl again.
    const convFail = tokenizer.convertKana('たべる').then(() => undefined, (e: Error) => e)
    await waitFor(() => {
      expect(firstWorker.messages).toHaveLength(3)
    })
    firstWorker.onerror?.({ message: 'worker crashed', preventDefault() {} } as unknown as ErrorEvent)
    expect((await convFail)?.message).toBe('worker crashed')
    expect(firstWorker.terminated).toBe(true)

    const convRecovered = tokenizer.convertKana('たべる')
    await waitFor(() => {
      expect(FakeWorker.instances).toHaveLength(2)
      expect(FakeWorker.instances[1]!.messages).toHaveLength(1)
    })
    const secondWorker = FakeWorker.instances[1]!
    const recoveredMsg = secondWorker.messages[0]!
    expect(recoveredMsg.commonWords).toBeUndefined()
    expect(recoveredMsg.imeCommonUrl).toBe(EXPECTED_IME_URL)
    secondWorker.onmessage?.({
      data: { id: recoveredMsg.id, phrases: [{ reading: 'たべる', candidates: ['食べる', 'たべる'] }] },
    } as MessageEvent)
    await expect(convRecovered).resolves.toEqual([{ reading: 'たべる', candidates: ['食べる', 'たべる'] }])

    // Timeout the worker: next IME call spawns a third worker and sends imeCommonUrl again.
    tokenizer.setTokenizerTimeoutForTests(20)
    const timedOut = tokenizer.convertKana('かんじ').then(() => undefined, (e: Error) => e)
    expect((await timedOut)?.message).toMatch(/timed out/i)
    expect(secondWorker.terminated).toBe(true)

    tokenizer.setTokenizerTimeoutForTests(undefined)
    const afterTimeout = tokenizer.convertKana('かんじ')
    await waitFor(() => {
      expect(FakeWorker.instances).toHaveLength(3)
      expect(FakeWorker.instances[2]!.messages).toHaveLength(1)
    })
    const thirdWorker = FakeWorker.instances[2]!
    const thirdMsg = thirdWorker.messages[0]!
    expect(thirdMsg.commonWords).toBeUndefined()
    expect(thirdMsg.imeCommonUrl).toBe(EXPECTED_IME_URL)
    thirdWorker.onmessage?.({
      data: { id: thirdMsg.id, phrases: [{ reading: 'かんじ', candidates: ['漢字', 'かんじ'] }] },
    } as MessageEvent)
    await expect(afterTimeout).resolves.toEqual([{ reading: 'かんじ', candidates: ['漢字', 'かんじ'] }])

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('toggling IME on in JapaneseTextarea sends imeCommonUrl without cloning commonWords', async () => {
    vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker)
    const textareaRef = { current: null }

    const { rerender } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <JapaneseTextarea value="" onValueChange={() => undefined} ime={false} textareaRef={textareaRef} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
    expect(FakeWorker.instances).toHaveLength(0)

    rerender(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <JapaneseTextarea value="" onValueChange={() => undefined} ime textareaRef={textareaRef} />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(FakeWorker.instances).toHaveLength(1)
      expect(FakeWorker.instances[0]!.messages).toHaveLength(1)
    })
    const msg = FakeWorker.instances[0]!.messages[0]!
    expect(msg.lexicon).toBe(true)
    expect(msg.imeCommonUrl).toBe(EXPECTED_IME_URL)
    expect(msg.commonWords).toBeUndefined()
  })

  it('retries cleanly with imeCommonUrl after the worker reports a failed conversion', async () => {
    vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker)

    const prep = tokenizer.prepareConversion()
    await waitFor(() => {
      expect(FakeWorker.instances[0]?.messages).toHaveLength(1)
    })
    const worker = FakeWorker.instances[0]!
    worker.onmessage?.({ data: { id: worker.messages[0]!.id, phrases: [] } } as MessageEvent)
    await prep

    const failed = tokenizer.convertKana('かんじ').then(() => undefined, (e: Error) => e)
    await waitFor(() => {
      expect(worker.messages).toHaveLength(2)
    })
    expect(worker.messages[1]!.commonWords).toBeUndefined()
    expect(worker.messages[1]!.imeCommonUrl).toBe(EXPECTED_IME_URL)
    worker.onmessage?.({ data: { id: worker.messages[1]!.id, error: 'Error: conversion failed' } } as MessageEvent)
    expect((await failed)?.message).toBe('Error: conversion failed')

    const retried = tokenizer.convertKana('かんじ')
    await waitFor(() => {
      expect(worker.messages).toHaveLength(3)
    })
    const retryMsg = worker.messages[2]!
    expect(retryMsg.commonWords).toBeUndefined()
    expect(retryMsg.imeCommonUrl).toBe(EXPECTED_IME_URL)
    worker.onmessage?.({ data: { id: retryMsg.id, phrases: [] } } as MessageEvent)
    await expect(retried).resolves.toEqual([])
  })

  it('falls back to /reader/data/manifest.json when dataHash is not hydrated before sending imeCommonUrl', async () => {
    resetReaderDataHashForTests()
    const manifestHash = 'abcdef0123456789'
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/reader/data/manifest.json')) {
        return new Response(
          JSON.stringify({ schemaVersion: 1, hash: manifestHash, basePath: `/reader/data/${manifestHash}/` }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker)

    const prep = tokenizer.prepareConversion()
    await waitFor(() => {
      expect(FakeWorker.instances).toHaveLength(1)
      expect(FakeWorker.instances[0]!.messages).toHaveLength(1)
    })
    const worker = FakeWorker.instances[0]!
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(worker.messages[0]!.imeCommonUrl).toBe(`http://localhost/reader/data/${manifestHash}/ime-common.json`)
    worker.onmessage?.({ data: { id: worker.messages[0]!.id, phrases: [] } } as MessageEvent)
    await prep

    // Subsequent conversion reuses cached manifest hash without re-fetching manifest.json.
    const conv = tokenizer.convertKana('かんじ')
    await waitFor(() => {
      expect(worker.messages).toHaveLength(2)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(worker.messages[1]!.imeCommonUrl).toBe(`http://localhost/reader/data/${manifestHash}/ime-common.json`)
    worker.onmessage?.({ data: { id: worker.messages[1]!.id, phrases: [] } } as MessageEvent)
    await expect(conv).resolves.toEqual([])
  })

  it('prebuilt ime-common.json matches commonWordTuples across words-common.json', () => {
    const readerDataDir = resolveReaderDataDir()
    const rawCommon = JSON.parse(readFileSync(join(readerDataDir, 'words-common.json'), 'utf8')) as dictionary.RawWord[]
    const prebuilt = JSON.parse(readFileSync(join(readerDataDir, 'ime-common.json'), 'utf8')) as lexicon.CommonWordTuple[]
    const expected = lexicon.commonWordTuples(rawCommon)
    expect(prebuilt).toEqual(expected)
    expect(prebuilt).toHaveLength(18_477)
  })
})

describe('split loadKanji and ?kanji= deep-link fast path', () => {
  const sampleKanji = [
    ['本', ['book', 'present', 'main', 'origin'], ['ホン'], ['もと'], 5, 1, 'N5'],
  ]
  const sampleWords: dictionary.RawWord[] = [
    [['日本'], ['にほん'], [[['noun'], ['Japan'], []]], 1, 'N5'],
    [['本屋'], ['ほんや'], [[['noun'], ['bookstore'], []]], 1, 'N5'],
  ]
  const sampleMeta: dictionary.Meta = { words: 'JMdict common', kanji: 'KANJIDIC2', restCount: 0 }

  function stubViewport(wide: boolean) {
    const mm = ((query: string) => ({
      matches: wide,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    vi.stubGlobal('matchMedia', mm)
    window.matchMedia = mm
  }

  function stubNarrowViewport() {
    stubViewport(false)
  }

  function stubWideViewport() {
    stubViewport(true)
  }

  it('fetches only kanji.json and meta.json in loadKanji, reuses the cached promise in loadCore, and resets on failure or resetDictionary', async () => {
    let failKanji = true
    const fetched: string[] = []
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      fetched.push(url)
      if (failKanji && url.endsWith('kanji.json')) return Promise.resolve(new Response('', { status: 503 }))
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(sampleKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) return Promise.resolve(Response.json(sampleWords))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    // First attempt fails and clears kanjiReady so a retry can succeed.
    await expect(dictionary.loadKanji()).rejects.toThrow()
    expect(dictionary.getKanji('本')).toBeUndefined()
    expect(fetched.some((u) => u.endsWith('words-common.json'))).toBe(false)

    failKanji = false
    fetched.length = 0

    const meta = await dictionary.loadKanji()
    expect(meta).toEqual(sampleMeta)
    expect(dictionary.getKanji('本')?.meanings).toEqual(['book', 'present', 'main', 'origin'])
    expect(fetched.filter((u) => u.endsWith('kanji.json'))).toHaveLength(1)
    expect(fetched.filter((u) => u.endsWith('meta.json'))).toHaveLength(1)
    expect(fetched.some((u) => u.endsWith('words-common.json'))).toBe(false)

    // Subsequent loadCore() reuses kanjiReady and fetches only words-common.json.
    const coreMeta = await dictionary.loadCore()
    expect(coreMeta).toEqual(sampleMeta)
    expect(fetched.filter((u) => u.endsWith('kanji.json'))).toHaveLength(1)
    expect(fetched.filter((u) => u.endsWith('meta.json'))).toHaveLength(1)
    expect(fetched.filter((u) => u.endsWith('words-common.json'))).toHaveLength(1)

    // resetDictionary() clears kanjiReady so loadKanji() fetches again.
    dictionary.resetDictionary()
    expect(dictionary.getKanji('本')).toBeUndefined()
    await dictionary.loadKanji()
    expect(fetched.filter((u) => u.endsWith('kanji.json'))).toHaveLength(2)
    expect(dictionary.getKanji('本')?.char).toBe('本')
  })

  it('renders KanjiDetails for ?kanji= while loadCore is pending, then populates example words once loadCore resolves', async () => {
    stubNarrowViewport()
    setUrl('http://localhost/analyzer?kanji=%E6%9C%AC')
    mockLanguages()
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    const loadRestSpy = spyOn(dictionary, 'loadRest').mockResolvedValue(0)

    let resolveWords!: (res: Response) => void
    const fetched: string[] = []
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      fetched.push(url)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(sampleKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) {
        return new Promise<Response>((resolve) => { resolveWords = resolve })
      }
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    // Kanji metadata renders and progressbar clears before words-common.json resolves.
    await waitFor(() => {
      expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })
    expect(screen.getByText('JLPT N5')).toBeInTheDocument()
    expect(screen.queryByText('bookstore')).toBeNull()
    expect(warmUpSpy).not.toHaveBeenCalled()
    expect(loadRestSpy).not.toHaveBeenCalled()

    // Background loadCore starts after kanjiReady, reusing kanji.json and meta.json.
    await waitFor(() => {
      expect(fetched.filter((u) => u.endsWith('words-common.json'))).toHaveLength(1)
    })
    expect(fetched.filter((u) => u.endsWith('kanji.json'))).toHaveLength(1)
    expect(fetched.filter((u) => u.endsWith('meta.json'))).toHaveLength(1)

    // Resolving words-common.json populates example words in KanjiDetails.
    await act(async () => {
      resolveWords(Response.json(sampleWords))
    })

    await waitFor(() => {
      expect(screen.getByText('Japan')).toBeInTheDocument()
      expect(screen.getByText('bookstore')).toBeInTheDocument()
    })
  })

  it('keeps rendered kanji metadata visible without loadError if background loadCore fails on a kanji-only link', async () => {
    stubNarrowViewport()
    setUrl('http://localhost/analyzer?kanji=%E6%9C%AC')
    mockLanguages()
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(sampleKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) return Promise.resolve(new Response('', { status: 503 }))
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 30))
    expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
    expect(screen.queryByText(/dictionary could not be loaded/i)).toBeNull()
  })

  it('still waits for loadCore before running ?q= analysis even when ?kanji= is also present', async () => {
    stubNarrowViewport()
    setUrl('http://localhost/analyzer?q=%E6%9C%AC&kanji=%E6%9C%AC')
    mockLanguages()
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    const tokenizeSpy = spyOn(tokenizer, 'tokenize').mockResolvedValue([
      {
        word_id: 1,
        word_type: 'KNOWN',
        word_position: 1,
        surface_form: '本',
        pos: '名詞',
        pos_detail_1: '一般',
        pos_detail_2: '*',
        pos_detail_3: '*',
        conjugated_type: '*',
        conjugated_form: '*',
        basic_form: '本',
        reading: 'ホン',
        pronunciation: 'ホン',
      },
    ])

    let resolveWords!: (res: Response) => void
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(sampleKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) {
        return new Promise<Response>((resolve) => { resolveWords = resolve })
      }
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    // Kanji metadata renders, but progressbar stays visible and tokenize does not run until loadCore finishes.
    await waitFor(() => {
      expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 30))
    expect(container.querySelector('[role="progressbar"]') !== null).toBe(true)
    expect(tokenizeSpy).not.toHaveBeenCalled()

    await act(async () => {
      resolveWords(Response.json(sampleWords))
    })

    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalled()
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })
  })

  it('renders standalone desktop kanji card on wide viewports for ?kanji= before loadCore resolves, updates on compound kanji click, and dismisses cleanly', async () => {
    stubWideViewport()
    setUrl('http://localhost/analyzer?kanji=%E6%9C%AC')
    mockLanguages()
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    const loadRestSpy = spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    const twoKanji = [
      ...sampleKanji,
      ['日', ['day', 'sun', 'Japan'], ['ニチ', 'ジツ'], ['ひ'], 4, 1, 'N5'],
    ]

    let resolveWords!: (res: Response) => void
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(twoKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) {
        return new Promise<Response>((resolve) => { resolveWords = resolve })
      }
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    // Standalone card renders inline without mounting KanjiSheet dialog before loadCore resolves.
    await waitFor(() => {
      expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
      expect(container.querySelector('[role="progressbar"]') === null).toBe(true)
    })
    expect(screen.getByRole('heading', { name: 'Kanji' })).toBeInTheDocument()
    expect(screen.getByText('JLPT N5')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(container.querySelector('aside')).toBeNull()
    expect(screen.queryByText('bookstore')).toBeNull()
    expect(warmUpSpy).not.toHaveBeenCalled()
    expect(loadRestSpy).not.toHaveBeenCalled()

    // Resolving background loadCore populates compound words.
    await act(async () => {
      resolveWords(Response.json(sampleWords))
    })
    await waitFor(() => {
      expect(screen.getByText('Japan')).toBeInTheDocument()
      expect(screen.getByText('bookstore')).toBeInTheDocument()
    })

    // Clicking another kanji inside compound words updates the standalone card and syncs ?kanji=.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '日' }))
    })
    await waitFor(() => {
      expect(screen.getByText('day, sun, Japan')).toBeInTheDocument()
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('kanji')).toBe('日')
    })

    // Clicking Close removes the standalone card and strips ?kanji= from the URL.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    })
    await waitFor(() => {
      expect(screen.queryByText('day, sun, Japan')).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Kanji' })).toBeNull()
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).has('kanji')).toBe(false)
    })
  })

  it('restores focus to the reader textarea when closing the standalone desktop kanji card via keyboard', async () => {
    stubWideViewport()
    setUrl('http://localhost/analyzer?kanji=%E6%9C%AC')
    mockLanguages()
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(sampleKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) return Promise.resolve(Response.json(sampleWords))
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
    })

    const user = userEvent.setup()
    const closeButton = screen.getByRole('button', { name: 'Close' })
    const textarea = screen.getByRole('textbox')

    closeButton.focus()
    expect(document.activeElement === closeButton).toBe(true)

    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Kanji' })).toBeNull()
    })
    expect(document.activeElement === textarea).toBe(true)
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).has('kanji')).toBe(false)
    })
  })

  it('keeps standalone desktop kanji card visible without loadError if background loadCore fails', async () => {
    stubWideViewport()
    setUrl('http://localhost/analyzer?kanji=%E6%9C%AC')
    mockLanguages()
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(sampleKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) return Promise.resolve(new Response('', { status: 503 }))
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 30))
    expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/dictionary could not be loaded/i)).toBeNull()
  })

  it('transitions from standalone desktop kanji card to split-pane aside without duplicating the kanji panel when text is analyzed', async () => {
    stubWideViewport()
    setUrl('http://localhost/analyzer?kanji=%E6%9C%AC')
    mockLanguages()
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    spyOn(tokenizer, 'tokenize').mockResolvedValue([
      {
        word_id: 1,
        word_type: 'KNOWN',
        word_position: 1,
        surface_form: '本',
        pos: '名詞',
        pos_detail_1: '一般',
        pos_detail_2: '*',
        pos_detail_3: '*',
        conjugated_type: '*',
        conjugated_form: '*',
        basic_form: '本',
        reading: 'ホン',
        pronunciation: 'ホン',
      },
    ])

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(sampleKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) return Promise.resolve(Response.json(sampleWords))
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    // Starts as a standalone card with no aside.
    await waitFor(() => {
      expect(screen.getByText('book, present, main, origin')).toBeInTheDocument()
    })
    expect(container.querySelector('aside')).toBeNull()
    expect(screen.getAllByRole('heading', { name: 'Kanji' })).toHaveLength(1)

    // Clicking a sample sentence transitions to the split-pane aside with only one kanji panel.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '私は昨日、図書館で日本語の本を読んでいました。' }))
    })

    await waitFor(() => {
      expect(container.querySelector('aside[aria-label="Kanji"]')).not.toBeNull()
    })
    expect(screen.getAllByRole('heading', { name: 'Kanji' })).toHaveLength(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('clears clicked kanji on new sentence input, kanji-free romaji input, and Clear without mounting the standalone card', async () => {
    stubWideViewport()
    setUrl('http://localhost/analyzer?q=%E6%9C%AC%E3%81%A8%E6%97%A5')
    mockLanguages()
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    spyOn(tokenizer, 'tokenize').mockImplementation(async (text: string) => {
      if (text.includes('本')) {
        return [
          {
            word_id: 1,
            word_type: 'KNOWN',
            word_position: 1,
            surface_form: '本',
            pos: '名詞',
            pos_detail_1: '一般',
            pos_detail_2: '*',
            pos_detail_3: '*',
            conjugated_type: '*',
            conjugated_form: '*',
            basic_form: '本',
            reading: 'ホン',
            pronunciation: 'ホン',
          },
          {
            word_id: 2,
            word_type: 'KNOWN',
            word_position: 2,
            surface_form: '日',
            pos: '名詞',
            pos_detail_1: '一般',
            pos_detail_2: '*',
            pos_detail_3: '*',
            conjugated_type: '*',
            conjugated_form: '*',
            basic_form: '日',
            reading: 'ヒ',
            pronunciation: 'ヒ',
          },
        ]
      }
      if (text.includes('猫')) {
        return [
          {
            word_id: 3,
            word_type: 'KNOWN',
            word_position: 1,
            surface_form: '猫',
            pos: '名詞',
            pos_detail_1: '一般',
            pos_detail_2: '*',
            pos_detail_3: '*',
            conjugated_type: '*',
            conjugated_form: '*',
            basic_form: '猫',
            reading: 'ネコ',
            pronunciation: 'ネコ',
          },
        ]
      }
      return [
        {
          word_id: 4,
          word_type: 'KNOWN',
          word_position: 1,
          surface_form: 'すし',
          pos: '名詞',
          pos_detail_1: '一般',
          pos_detail_2: '*',
          pos_detail_3: '*',
          conjugated_type: '*',
          conjugated_form: '*',
          basic_form: 'すし',
          reading: 'スシ',
          pronunciation: 'スシ',
        },
      ]
    })

    const threeKanji = [
      ...sampleKanji,
      ['日', ['day', 'sun', 'Japan'], ['ニチ', 'ジツ'], ['ひ'], 4, 1, 'N5'],
      ['猫', ['cat'], ['ビョウ'], ['ねこ'], 11, null, 'N3'],
    ]
    const wordsWithCat = [
      ...sampleWords,
      [['猫'], ['ねこ'], [[['noun'], ['cat'], []]], 1, 'N5'],
    ]

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(threeKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) return Promise.resolve(Response.json(wordsWithCat))
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    // Initial analysis shows firstKanji (本) in the desktop aside.
    await waitFor(() => {
      const aside = container.querySelector('aside[aria-label="Kanji"]')
      expect(aside !== null).toBe(true)
      expect(aside?.textContent?.includes('book, present, main, origin')).toBe(true)
    })

    // Click 日 to pin it in the side panel and sync ?kanji=日.
    let dayBtn: Element | undefined
    await waitFor(() => {
      const buttons = Array.from(container.querySelectorAll('section[aria-labelledby="reader-words"] button'))
      dayBtn = buttons.find((b) => b.querySelector('span[lang="ja"]')?.textContent?.trim() === '日')
      expect(dayBtn !== undefined).toBe(true)
    })
    await act(async () => {
      fireEvent.click(dayBtn!)
    })
    await waitFor(() => {
      const aside = container.querySelector('aside[aria-label="Kanji"]')
      expect(aside?.textContent?.includes('day, sun, Japan')).toBe(true)
      expect(new URLSearchParams(window.location.search).get('kanji')).toBe('日')
    })

    // Replacing input with a new Japanese sentence clears stale 日 and shows 猫.
    const textarea = screen.getByRole('textbox')
    await act(async () => {
      fireEvent.change(textarea, { target: { value: '猫' } })
    })
    await waitFor(() => {
      const aside = container.querySelector('aside[aria-label="Kanji"]')
      expect(aside?.textContent?.includes('cat')).toBe(true)
      expect(aside?.textContent?.includes('day, sun, Japan')).toBe(false)
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).has('kanji')).toBe(false)
    })

    // Pin 猫, then replace with kanji-free romaji: side panel disappears and ?kanji= is cleared.
    let catBtn: Element | undefined
    await waitFor(() => {
      const buttons = Array.from(container.querySelectorAll('section[aria-labelledby="reader-words"] button'))
      catBtn = buttons.find((b) => b.querySelector('span[lang="ja"]')?.textContent?.trim() === '猫')
      expect(catBtn !== undefined).toBe(true)
    })
    await act(async () => {
      fireEvent.click(catBtn!)
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('kanji')).toBe('猫')
    })
    await act(async () => {
      fireEvent.change(textarea, { target: { value: 'sushi' } })
    })
    await waitFor(() => {
      expect(container.querySelector('aside[aria-label="Kanji"]') === null).toBe(true)
      expect(screen.queryByRole('heading', { name: 'Kanji' }) === null).toBe(true)
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).has('kanji')).toBe(false)
    })

    // Analyze 猫 again, click 猫, then click Clear: no standalone kanji card appears and ?kanji= is cleared.
    await act(async () => {
      fireEvent.change(textarea, { target: { value: '猫' } })
    })
    let secondCatBtn: Element | undefined
    await waitFor(() => {
      expect(container.querySelector('aside[aria-label="Kanji"]') !== null).toBe(true)
      const buttons = Array.from(container.querySelectorAll('section[aria-labelledby="reader-words"] button'))
      secondCatBtn = buttons.find((b) => b.querySelector('span[lang="ja"]')?.textContent?.trim() === '猫')
      expect(secondCatBtn !== undefined).toBe(true)
    })
    await act(async () => {
      fireEvent.click(secondCatBtn!)
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('kanji')).toBe('猫')
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    })
    await waitFor(() => {
      expect(container.querySelector('aside[aria-label="Kanji"]') === null).toBe(true)
      expect(screen.queryByRole('heading', { name: 'Kanji' }) === null).toBe(true)
      expect(screen.queryByText('cat') === null).toBe(true)
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).has('kanji')).toBe(false)
    })
  })

  it('does not resurrect cleared results or kanji when typing a new character after Clear', async () => {
    stubWideViewport()
    setUrl('http://localhost/analyzer?q=%E7%8C%AB')
    mockLanguages()
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    spyOn(tokenizer, 'tokenize').mockImplementation(async (input: string) => {
      if (input.includes('猫')) {
        return [
          {
            word_id: 1,
            word_type: 'KNOWN',
            word_position: 1,
            surface_form: '猫',
            pos: '名詞',
            pos_detail_1: '一般',
            pos_detail_2: '*',
            pos_detail_3: '*',
            conjugated_type: '*',
            conjugated_form: '*',
            basic_form: '猫',
            reading: 'ネコ',
            pronunciation: 'ネコ',
          },
        ]
      }
      return [
        {
          word_id: 2,
          word_type: 'KNOWN',
          word_position: 1,
          surface_form: 'すし',
          pos: '名詞',
          pos_detail_1: '一般',
          pos_detail_2: '*',
          pos_detail_3: '*',
          conjugated_type: '*',
          conjugated_form: '*',
          basic_form: 'すし',
          reading: 'スシ',
          pronunciation: 'スシ',
        },
      ]
    })

    const kanjiWithCat = [
      ...sampleKanji,
      ['猫', ['cat'], ['ビョウ'], ['ねこ'], 11, null, 'N3'],
    ]
    const wordsWithCatAndSushi = [
      ...sampleWords,
      [['猫'], ['ねこ'], [[['noun'], ['cat'], []]], 1, 'N5'],
      [['すし'], ['すし'], [[['noun'], ['sushi'], []]], 1, 'N5'],
    ]

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(kanjiWithCat))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) return Promise.resolve(Response.json(wordsWithCatAndSushi))
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(container.querySelector('aside[aria-label="Kanji"]')?.textContent?.includes('cat')).toBe(true)
      expect(screen.getAllByText('cat').length).toBeGreaterThan(0)
    })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    })
    await waitFor(() => {
      expect(container.querySelector('aside[aria-label="Kanji"]') === null).toBe(true)
      expect(screen.queryByText('cat') === null).toBe(true)
    })

    // Typing a new character starts the 280ms debounce; cleared results must stay hidden and loading card must appear.
    const textarea = screen.getByRole('textbox')
    await act(async () => {
      fireEvent.change(textarea, { target: { value: 'す' } })
    })
    expect(screen.queryByText('cat') === null).toBe(true)
    expect(container.querySelector('aside[aria-label="Kanji"]') === null).toBe(true)
    expect(container.querySelector('section[aria-busy="true"]') !== null).toBe(true)

    await waitFor(() => {
      expect(screen.getAllByText('sushi').length).toBeGreaterThan(0)
      expect(screen.queryByText('cat') === null).toBe(true)
    })
  })

  it('clears stale English results and shows AnalysisLoadingCard when switching to matching Romaji or Japanese while warmUp is pending', async () => {
    setUrl('http://localhost/analyzer?q=sushi&m=english')
    mockLanguages()
    spyOn(dictionary, 'loadCore').mockResolvedValue(sampleMeta)
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([
      {
        id: 1,
        kanji: ['寿司'],
        kana: ['すし'],
        senses: [{ pos: ['noun'], glosses: ['vinegared rice dish'], notes: [] }],
        common: true,
        jlpt: 'N5',
      },
    ])

    let resolveWarmUp!: () => void
    const warmUpSpy = spyOn(tokenizer, 'warmUp').mockImplementation(
      () => new Promise<undefined>((resolve) => { resolveWarmUp = () => resolve(undefined) }),
    )
    spyOn(tokenizer, 'tokenize').mockResolvedValue([
      {
        word_id: 1,
        word_type: 'KNOWN',
        word_position: 1,
        surface_form: 'すし',
        pos: '名詞',
        pos_detail_1: '一般',
        pos_detail_2: '*',
        pos_detail_3: '*',
        conjugated_type: '*',
        conjugated_form: '*',
        basic_form: 'すし',
        reading: 'スシ',
        pronunciation: 'スシ',
      },
    ])

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(screen.getByText('vinegared rice dish')).toBeInTheDocument()
    })
    expect(warmUpSpy).not.toHaveBeenCalled()

    // Switch to Romaji while Kuromoji warmUp is still pending: stale English card clears and skeleton renders.
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Romaji' }))
    })
    await waitFor(() => {
      expect(warmUpSpy).toHaveBeenCalledTimes(1)
      expect(screen.queryByText('vinegared rice dish') === null).toBe(true)
      expect(container.querySelector('section[aria-busy="true"]')?.textContent).toContain('Loading the dictionary')
    })

    // Switching to Japanese with Japanese script while warmUp is still pending keeps stale English hidden and skeleton visible.
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Text to read'), { target: { value: 'すし' } })
      fireEvent.click(screen.getByRole('radio', { name: 'Japanese' }))
    })
    expect(screen.queryByText('vinegared rice dish') === null).toBe(true)
    expect(container.querySelector('section[aria-busy="true"]')?.textContent).toContain('Loading the dictionary')

    await act(async () => {
      resolveWarmUp()
    })
    await waitFor(() => {
      expect(container.querySelector('section[aria-busy="true"]') === null).toBe(true)
      expect(screen.queryByText('vinegared rice dish') === null).toBe(true)
    })
  })

  it('keeps stale English results hidden when warmUp fails after an English lookup', async () => {
    setUrl('http://localhost/analyzer?q=sushi&m=english')
    mockLanguages()
    spyOn(dictionary, 'loadCore').mockResolvedValue(sampleMeta)
    spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([
      {
        id: 1,
        kanji: ['寿司'],
        kana: ['すし'],
        senses: [{ pos: ['noun'], glosses: ['vinegared rice dish'], notes: [] }],
        common: true,
        jlpt: 'N5',
      },
    ])
    spyOn(tokenizer, 'warmUp').mockImplementation(() => Promise.reject(new Error('warmUp failed')))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(screen.getByText('vinegared rice dish')).toBeInTheDocument()
    })

    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Romaji' }))
    })

    await waitFor(() => {
      expect(screen.getAllByText('The text analyzer could not be started. Please try again.').length).toBeGreaterThan(0)
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    })
    expect(container.querySelector('section[aria-busy="true"]') === null).toBe(true)
    expect(screen.queryByText('vinegared rice dish') === null).toBe(true)
  })

  it('preserves ?q=&kanji= deep-linked kanji after analysis completes and clears it on mode switch with active text', async () => {
    stubWideViewport()
    setUrl('http://localhost/analyzer?q=%E6%9C%AC%E3%81%A8%E6%97%A5&kanji=%E6%97%A5')
    mockLanguages()
    spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    spyOn(tokenizer, 'tokenize').mockResolvedValue([
      {
        word_id: 1,
        word_type: 'KNOWN',
        word_position: 1,
        surface_form: '本',
        pos: '名詞',
        pos_detail_1: '一般',
        pos_detail_2: '*',
        pos_detail_3: '*',
        conjugated_type: '*',
        conjugated_form: '*',
        basic_form: '本',
        reading: 'ホン',
        pronunciation: 'ホン',
      },
      {
        word_id: 2,
        word_type: 'KNOWN',
        word_position: 2,
        surface_form: '日',
        pos: '名詞',
        pos_detail_1: '一般',
        pos_detail_2: '*',
        pos_detail_3: '*',
        conjugated_type: '*',
        conjugated_form: '*',
        basic_form: '日',
        reading: 'ヒ',
        pronunciation: 'ヒ',
      },
    ])
    spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([])

    const twoKanji = [
      ...sampleKanji,
      ['日', ['day', 'sun', 'Japan'], ['ニチ', 'ジツ'], ['ひ'], 4, 1, 'N5'],
    ]

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('kanji.json')) return Promise.resolve(Response.json(twoKanji))
      if (url.endsWith('meta.json')) return Promise.resolve(Response.json(sampleMeta))
      if (url.endsWith('words-common.json')) return Promise.resolve(Response.json(sampleWords))
      if (url.includes('/strokes/')) return Promise.resolve(Response.json({}))
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    }))

    const { container } = render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )

    // Analysis completes, yet the deep-linked 日 stays active instead of falling back to firstKanji (本).
    await waitFor(() => {
      const aside = container.querySelector('aside[aria-label="Kanji"]')
      expect(aside !== null).toBe(true)
      expect(aside?.textContent?.includes('day, sun, Japan')).toBe(true)
    })
    expect(screen.queryByText('book, present, main, origin') === null).toBe(true)
    expect(new URLSearchParams(window.location.search).get('kanji')).toBe('日')

    // Switching mode to English while text is non-empty clears the stale kanji and ?kanji=.
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'English' }))
    })
    await waitFor(() => {
      expect(container.querySelector('aside[aria-label="Kanji"]') === null).toBe(true)
      expect(screen.queryByText('day, sun, Japan') === null).toBe(true)
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).has('kanji')).toBe(false)
    })
  })

  it('reduces gzipped payload required before first kanji render from ~810 KB to ~71 KB', async () => {
    const readerDataDir = resolveReaderDataDir()
    const kanjiBytes = readFileSync(join(readerDataDir, 'kanji.json'))
    const metaBytes = readFileSync(join(readerDataDir, 'meta.json'))
    const wordsBytes = readFileSync(join(readerDataDir, 'words-common.json'))

    const kanjiGzip = gzipSync(kanjiBytes).byteLength
    const metaGzip = gzipSync(metaBytes).byteLength
    const wordsGzip = gzipSync(wordsBytes).byteLength

    const beforeSplitGzip = wordsGzip + kanjiGzip + metaGzip
    const afterSplitGzip = kanjiGzip + metaGzip

    expect(afterSplitGzip).toBeLessThan(100 * 1024)
    expect(beforeSplitGzip).toBeGreaterThan(700 * 1024)
    expect(beforeSplitGzip - afterSplitGzip).toBe(wordsGzip)
  })
})
