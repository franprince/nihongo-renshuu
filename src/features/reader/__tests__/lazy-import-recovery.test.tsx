import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { IpadicFeatures } from 'kuromoji'
import { lazy, Suspense, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { ErrorBoundary } from '@/components/error-boundary'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import { setJapaneseTextareaImeLoaderForTests } from '../components/JapaneseTextarea'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import * as romajiLib from '../lib/romaji'
import * as spotify from '../lib/spotify'
import * as tokenizer from '../lib/tokenizer'
import * as translateLib from '../lib/translate'
import { vi } from './vi'

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>{children}</LiveAnnouncerProvider>
    </I18nProvider>
  )
}

function setUrl(url: string) {
  const win = window as unknown as { happyDOM?: { setURL: (next: string) => void } }
  win.happyDOM?.setURL(url)
}

function makeToken(surface: string, pos: string, reading: string, basic = surface): IpadicFeatures {
  return {
    word_id: 1,
    word_type: 'KNOWN',
    word_position: 1,
    surface_form: surface,
    pos,
    pos_detail_1: '一般',
    pos_detail_2: '*',
    pos_detail_3: '*',
    conjugated_type: '*',
    conjugated_form: '*',
    basic_form: basic,
    reading,
    pronunciation: reading,
  }
}

let freshModuleCounter = 0
async function importFreshReaderApp() {
  freshModuleCounter += 1
  return import(`../reader-app.tsx?lazy-import-recovery=${freshModuleCounter}`) as Promise<
    typeof import('../reader-app')
  >
}

let freshTextareaCounter = 0
async function importFreshJapaneseTextarea() {
  freshTextareaCounter += 1
  return import(`../components/JapaneseTextarea.tsx?lazy-import-recovery=${freshTextareaCounter}`) as Promise<
    typeof import('../components/JapaneseTextarea')
  >
}

describe('ReaderApp lazy dynamic import failure recovery', () => {
  beforeEach(() => {
    setUrl('http://localhost:3000/analyzer')
    localStorage.clear()
    sessionStorage.clear()
    languages.resetLanguageCacheForTests()
    dictionary.resetDictionary()
    tokenizer.resetTokenizerForTests()
    spotify.resetSpotifyCacheForTests()
    translateLib.resetTranslateCacheForTests()
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    setUrl('http://localhost:3000/analyzer')
    localStorage.clear()
    sessionStorage.clear()
    languages.resetLanguageCacheForTests()
    dictionary.resetDictionary()
    tokenizer.resetTokenizerForTests()
    spotify.resetSpotifyCacheForTests()
    translateLib.resetTranslateCacheForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('publishes a retryable translation error keyed to the original input when the lazy romaji import fails and avoids infinite loading after retrying analysis', async () => {
    const readerMod = await importFreshReaderApp()
    const ReaderApp = readerMod.default

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(languages, 'detectLanguages').mockResolvedValue({
      languages: [{ code: 'EN-US', name: 'English (American)' }],
      detected: 'EN-US',
      translationConfigured: true,
    })
    vi.spyOn(dictionary, 'loadCore').mockResolvedValue({ words: 'test', kanji: 'test', restCount: 0 })
    vi.spyOn(dictionary, 'loadRest').mockResolvedValue(0)
    vi.spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    const tokenizeSpy = vi.spyOn(tokenizer, 'tokenize').mockResolvedValue([
      makeToken('わたし', '名詞', 'ワタシ'),
    ])
    const translateSpy = vi.spyOn(translateLib, 'translate').mockResolvedValue({
      text: 'I want to eat sushi.',
      provider: 'DeepL',
    })

    let shouldFailRomajiImport = true
    readerMod.setReaderModuleLoadersForTests({
      romaji: () =>
        shouldFailRomajiImport
          ? Promise.reject(new Error('ChunkLoadError: romaji chunk failed'))
          : Promise.resolve(romajiLib),
    })

    try {
      render(<ReaderApp title="Text Analyzer" />, { wrapper: Wrapper })

      // Click the romaji example chip (discrete -> 0 ms delay for both analysis and translation).
      fireEvent.click(screen.getByRole('button', { name: /watashi wa sushi ga tabetai desu/i }))

      // Analysis fails because the romaji chunk failed to load.
      await screen.findByText('Could not analyze this text. Please try again.', { selector: 'section span' })
      // Allow any rejection handlers in the translation effect to settle.
      await new Promise((resolve) => setTimeout(resolve, 30))

      expect(translateSpy).not.toHaveBeenCalled()

      // Now the romaji chunk becomes available and the user retries analysis.
      shouldFailRomajiImport = false
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

      await waitFor(() => {
        expect(tokenizeSpy).toHaveBeenCalledWith('わたしはすしがたべたいです')
      })

      // The translation card must show a retryable error instead of staying stuck on "Translating".
      const translationError = await screen.findByText('The translation service returned an error. Please try again.', {
        selector: '.text-destructive > span',
      })
      expect(translationError).toBeInTheDocument()
      expect(screen.queryByText('Translating')).toBeNull()

      // Clicking Retry on the translation error recovers and displays the translation.
      const retryTranslationButton = screen.getByRole('button', { name: 'Retry' })
      fireEvent.click(retryTranslationButton)

      await waitFor(() => {
        expect(translateSpy).toHaveBeenCalledWith('わたしはすしがたべたいです', 'EN-US', expect.any(AbortSignal))
      })
      expect(await screen.findByText('I want to eat sushi.')).toBeInTheDocument()
      expect(consoleErrorSpy).toHaveBeenCalled()
    } finally {
      readerMod.setReaderModuleLoadersForTests()
    }
  })

  it('omits the optional StudyBridgeBar instead of tripping the page ErrorBoundary when its lazy import rejects', async () => {
    const readerMod = await importFreshReaderApp()
    const ReaderApp = readerMod.default

    setUrl('http://localhost:3000/analyzer?from=words')
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(languages, 'detectLanguages').mockResolvedValue({
      languages: [],
      detected: 'EN-US',
      translationConfigured: false,
    })

    const onBoundaryError = vi.fn()
    readerMod.setReaderModuleLoadersForTests({
      studyBridgeBar: () => Promise.reject(new Error('ChunkLoadError: StudyBridgeBar failed')),
    })

    try {
      // 1. Verify Next.js App Router React.lazy behavior directly: loadStudyBridgeBar() must
      // resolve to a no-op component rather than rejecting into the parent ErrorBoundary.
      const LazyBridge = lazy(async () => ({
        default: (await readerMod.loadStudyBridgeBar()) as ComponentType,
      }))
      const { unmount } = render(
        <ErrorBoundary onError={onBoundaryError}>
          <Suspense fallback={null}>
            <LazyBridge />
          </Suspense>
        </ErrorBoundary>,
        { wrapper: Wrapper },
      )

      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled()
      })
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(onBoundaryError).not.toHaveBeenCalled()
      expect(screen.queryByTestId('study-bridge-bar')).toBeNull()
      unmount()

      // 2. Verify full ReaderApp inside the page-level ErrorBoundary omits the bar and stays usable
      // both when the StudyBridgeBar import rejects and if StudyBridgeBar throws during render.
      consoleErrorSpy.mockClear()
      render(
        <ErrorBoundary onError={onBoundaryError}>
          <ReaderApp title="Text Analyzer" />
        </ErrorBoundary>,
        { wrapper: Wrapper },
      )

      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled()
      })
      await new Promise((resolve) => setTimeout(resolve, 30))

      expect(onBoundaryError).not.toHaveBeenCalled()
      expect(screen.getByRole('heading', { name: 'Text Analyzer' })).toBeInTheDocument()
      expect(screen.getByLabelText('Text to read')).toBeInTheDocument()
      expect(screen.queryByTestId('study-bridge-bar')).toBeNull()
    } finally {
      readerMod.setReaderModuleLoadersForTests()
    }
  })

  it('omits StudyBridgeBar via its local ErrorBoundary if the optional bar throws during render', async () => {
    const readerMod = await importFreshReaderApp()
    const ReaderApp = readerMod.default

    setUrl('http://localhost:3000/analyzer?from=words')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(languages, 'detectLanguages').mockResolvedValue({
      languages: [],
      detected: 'EN-US',
      translationConfigured: false,
    })

    const onPageBoundaryError = vi.fn()
    readerMod.setReaderModuleLoadersForTests({
      studyBridgeBar: () =>
        Promise.resolve({
          StudyBridgeBar: () => {
            throw new Error('StudyBridgeBar render crash')
          },
        } as unknown as typeof import('../components/StudyBridgeBar')),
    })

    try {
      render(
        <ErrorBoundary onError={onPageBoundaryError}>
          <ReaderApp title="Text Analyzer" />
        </ErrorBoundary>,
        { wrapper: Wrapper },
      )

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: 'Text Analyzer' })).toBeInTheDocument()
      })
      await new Promise((resolve) => setTimeout(resolve, 40))

      expect(onPageBoundaryError).not.toHaveBeenCalled()
      expect(screen.getByRole('heading', { name: 'Text Analyzer' })).toBeInTheDocument()
      expect(screen.getByLabelText('Text to read')).toBeInTheDocument()
      expect(screen.queryByTestId('study-bridge-bar')).toBeNull()
    } finally {
      readerMod.setReaderModuleLoadersForTests()
    }
  })

  it('keeps JapaneseTextarea operational and preserves content when the lazy IME import rejects', async () => {
    const user = userEvent.setup()
    const textareaMod = await importFreshJapaneseTextarea()
    const FreshJapaneseTextarea = textareaMod.JapaneseTextarea

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onPageBoundaryError = vi.fn()
    textareaMod.setJapaneseTextareaImeLoaderForTests(() =>
      Promise.reject(new Error('ChunkLoadError: JapaneseTextareaIme failed')),
    )

    function TextareaHarness() {
      const [value, setValue] = useState('元の文章')
      const [ime, setIme] = useState(false)
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <FreshJapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button type="button" onClick={() => setIme(true)}>
            Enable IME
          </button>
        </>
      )
    }

    try {
      // 1. Verify React.lazy directly: loadJapaneseTextareaIme() must resolve to a no-op
      // component instead of rejecting into the page ErrorBoundary.
      const LazyIme = lazy(async () => ({
        default: (await textareaMod.loadJapaneseTextareaIme()) as ComponentType,
      }))
      const { unmount } = render(
        <ErrorBoundary onError={onPageBoundaryError}>
          <Suspense fallback={null}>
            <LazyIme />
          </Suspense>
        </ErrorBoundary>,
        { wrapper: Wrapper },
      )

      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled()
      })
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(onPageBoundaryError).not.toHaveBeenCalled()
      unmount()

      // 2. Verify JapaneseTextarea inside the page-level ErrorBoundary stays mounted with
      // existing text intact and allows continued typing when the IME chunk fails to load.
      consoleErrorSpy.mockClear()
      render(
        <ErrorBoundary onError={onPageBoundaryError}>
          <TextareaHarness />
        </ErrorBoundary>,
        { wrapper: Wrapper },
      )

      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      expect(textarea).toHaveValue('元の文章')

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))

      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled()
      })
      await new Promise((resolve) => setTimeout(resolve, 30))

      expect(onPageBoundaryError).not.toHaveBeenCalled()
      expect(textarea).toBeInTheDocument()
      expect(textarea).toHaveValue('元の文章')

      await user.click(textarea)
      await user.type(textarea, ' neko')
      expect(textarea).toHaveValue('元の文章 neko')
    } finally {
      textareaMod.setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('allows Enter to insert a newline and advance the cursor after typing ASCII when the lazy IME import rejects', async () => {
    const user = userEvent.setup()
    const textareaMod = await importFreshJapaneseTextarea()
    const FreshJapaneseTextarea = textareaMod.JapaneseTextarea

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    textareaMod.setJapaneseTextareaImeLoaderForTests(() =>
      Promise.reject(new Error('ChunkLoadError: JapaneseTextareaIme failed')),
    )

    function TextareaHarness() {
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <FreshJapaneseTextarea
          aria-label="Japanese text"
          value={value}
          onValueChange={setValue}
          ime={true}
          textareaRef={ref}
        />
      )
    }

    try {
      render(<TextareaHarness />, { wrapper: Wrapper })

      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled()
      })

      const textarea = screen.getByLabelText('Japanese text') as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.keyboard('neko')
      expect(textarea.value).toBe('前neko後')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)

      await user.keyboard('{Enter}')
      expect(textarea.value).toBe('前neko\n後')
      expect(textarea.selectionStart).toBe(6)
      expect(textarea.selectionEnd).toBe(6)

      await user.keyboard('ki')
      expect(textarea.value).toBe('前neko\nki後')
      expect(textarea.selectionStart).toBe(8)
      expect(textarea.selectionEnd).toBe(8)
    } finally {
      textareaMod.setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('allows Enter to insert a newline when ASCII was typed while IME load was pending and the import then rejects', async () => {
    const user = userEvent.setup()
    const textareaMod = await importFreshJapaneseTextarea()
    const FreshJapaneseTextarea = textareaMod.JapaneseTextarea

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let rejectImeLoad!: (err: Error) => void
    textareaMod.setJapaneseTextareaImeLoaderForTests(
      () =>
        new Promise((_resolve, reject) => {
          rejectImeLoad = reject
        }),
    )

    function TextareaHarness() {
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <FreshJapaneseTextarea
          aria-label="Japanese text"
          value={value}
          onValueChange={setValue}
          ime={true}
          textareaRef={ref}
        />
      )
    }

    try {
      render(<TextareaHarness />, { wrapper: Wrapper })

      const textarea = screen.getByLabelText('Japanese text') as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.keyboard('neko')
      expect(textarea.value).toBe('前neko後')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)

      rejectImeLoad(new Error('ChunkLoadError: delayed IME failure'))
      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled()
      })

      await user.keyboard('{Enter}')
      expect(textarea.value).toBe('前neko\n後')
      expect(textarea.selectionStart).toBe(6)
      expect(textarea.selectionEnd).toBe(6)
    } finally {
      textareaMod.setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('isolates a JapaneseTextareaIme render crash inside its local ErrorBoundary so typing continues without losing content', async () => {
    const user = userEvent.setup()
    const textareaMod = await importFreshJapaneseTextarea()
    const FreshJapaneseTextarea = textareaMod.JapaneseTextarea

    vi.spyOn(console, 'error').mockImplementation(() => {})
    const onPageBoundaryError = vi.fn()
    textareaMod.setJapaneseTextareaImeLoaderForTests(() =>
      Promise.resolve({
        JapaneseTextareaIme: () => {
          throw new Error('JapaneseTextareaIme render crash')
        },
      } as unknown as typeof import('../components/JapaneseTextareaIme')),
    )

    function TextareaHarness() {
      const [value, setValue] = useState('日本語')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <FreshJapaneseTextarea
          aria-label="Japanese text"
          value={value}
          onValueChange={setValue}
          ime={true}
          textareaRef={ref}
        />
      )
    }

    try {
      render(
        <ErrorBoundary onError={onPageBoundaryError}>
          <TextareaHarness />
        </ErrorBoundary>,
        { wrapper: Wrapper },
      )

      await new Promise((resolve) => setTimeout(resolve, 40))

      expect(onPageBoundaryError).not.toHaveBeenCalled()
      const textarea = screen.getByLabelText('Japanese text') as HTMLTextAreaElement
      expect(textarea).toHaveValue('日本語')

      await user.click(textarea)
      await user.type(textarea, 'neko')
      expect(textarea.value).toBe('日本語neko')
      await user.keyboard('{Enter}')
      expect(textarea.value).toBe('日本語neko\n')
      expect(textarea.selectionStart).toBe(8)
      expect(textarea.selectionEnd).toBe(8)
    } finally {
      textareaMod.setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('keeps the full ReaderApp analyzer mounted and editable when enabling IME fails to load the IME chunk', async () => {
    const user = userEvent.setup()
    const readerMod = await importFreshReaderApp()
    const ReaderApp = readerMod.default

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(languages, 'detectLanguages').mockResolvedValue({
      languages: [],
      detected: 'EN-US',
      translationConfigured: false,
    })
    vi.spyOn(dictionary, 'loadCore').mockResolvedValue({ words: 'test', kanji: 'test', restCount: 0 })
    vi.spyOn(dictionary, 'loadRest').mockResolvedValue(0)

    const onPageBoundaryError = vi.fn()
    setJapaneseTextareaImeLoaderForTests(() =>
      Promise.reject(new Error('ChunkLoadError: JapaneseTextareaIme failed in ReaderApp')),
    )

    try {
      render(
        <ErrorBoundary onError={onPageBoundaryError}>
          <ReaderApp title="Text Analyzer" />
        </ErrorBoundary>,
        { wrapper: Wrapper },
      )

      const textarea = screen.getByLabelText('Text to read') as HTMLTextAreaElement
      await user.click(textarea)
      await user.type(textarea, 'hello')
      expect(textarea).toHaveValue('hello')

      const imeToggle = screen.getByRole('button', { name: /Kana IME/i })
      await user.click(imeToggle)

      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled()
      })
      await new Promise((resolve) => setTimeout(resolve, 30))

      expect(onPageBoundaryError).not.toHaveBeenCalled()
      expect(screen.getByRole('heading', { name: 'Text Analyzer' })).toBeInTheDocument()
      expect(textarea).toBeInTheDocument()
      expect(textarea).toHaveValue('hello')

      await user.click(textarea)
      await user.type(textarea, ' world')
      expect(textarea).toHaveValue('hello world')
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })
})
