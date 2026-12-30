import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { scheduleFocusRestore } from '@/lib/a11y/focus'
import { I18nProvider } from '@/lib/i18n'
import { LyricsView } from '../components/LyricsView'
import { TranslationContent, type Translation } from '../components/SentenceView'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import * as spotify from '../lib/spotify'
import { writeReaderHistory } from '../lib/storage'
import * as tokenizer from '../lib/tokenizer'
import ReaderApp from '../reader-app'
import { vi } from './vi'

function Wrapper({ children }: { children: ReactNode }) {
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

describe('scheduleFocusRestore', () => {
  afterEach(() => {
    cleanup()
  })

  it('falls back to #main-content only when focus is lost and supports cancellation', async () => {
    render(
      <Wrapper>
        <button type="button">Target</button>
        <button type="button">Other</button>
      </Wrapper>,
    )

    const target = screen.getByRole('button', { name: 'Target' })
    const other = screen.getByRole('button', { name: 'Other' })

    // When another control holds focus, onlyIfFocusLost prevents stealing focus.
    other.focus()
    scheduleFocusRestore(() => target)
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(document.activeElement === other).toBe(true)

    // Cancellation prevents scheduled focus restoration.
    other.blur()
    const cancel = scheduleFocusRestore(() => target)
    cancel()
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(document.activeElement === target).toBe(false)

    // Missing target falls back to #main-content by default when focus is lost.
    scheduleFocusRestore(() => null)
    await waitFor(() => {
      expect(document.activeElement === document.getElementById('main-content')).toBe(true)
    })

    // allowActiveElement restores when focus stays on the original trigger, but does not steal if focus moved away.
    other.focus()
    scheduleFocusRestore(() => target, { allowActiveElement: other })
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(document.activeElement === target).toBe(true)

    const another = document.createElement('button')
    document.body.appendChild(another)
    try {
      other.focus()
      scheduleFocusRestore(() => target, { allowActiveElement: other })
      another.focus()
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      expect(document.activeElement === another).toBe(true)
    } finally {
      another.remove()
    }
  })
})

describe('TranslationContent retry focus handoff', () => {
  afterEach(() => {
    cleanup()
  })

  function TranslationRetryHarness() {
    const [translation, setTranslation] = useState<Translation>({
      status: 'error',
      code: 'timeout',
      retryable: true,
    })
    return (
      <Wrapper>
        <button type="button">External control</button>
        <TranslationContent
          translation={translation}
          text="本を読む"
          target="EN-US"
          onRetry={() => setTranslation({ status: 'loading' })}
        />
      </Wrapper>
    )
  }

  it('moves focus to the persistent wrapper with temporary tabindex=-1 cleared on blur', async () => {
    render(<TranslationRetryHarness />)

    const retryButton = screen.getByRole('button', { name: 'Retry' })
    const wrapper = retryButton.closest('.min-h-7') as HTMLDivElement | null
    expect(wrapper).not.toBeNull()

    retryButton.focus()
    fireEvent.click(retryButton)

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(document.activeElement === wrapper).toBe(true)
    })
    expect(wrapper).toHaveAttribute('tabindex', '-1')

    const external = screen.getByRole('button', { name: 'External control' })
    external.focus()
    expect(wrapper).not.toHaveAttribute('tabindex')
  })

  it('does not steal focus when Retry is activated while focus is elsewhere', async () => {
    render(<TranslationRetryHarness />)

    const external = screen.getByRole('button', { name: 'External control' })
    external.focus()

    const retryButton = screen.getByRole('button', { name: 'Retry' })
    const wrapper = retryButton.closest('.min-h-7') as HTMLDivElement | null
    fireEvent.click(retryButton)

    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(document.activeElement === external).toBe(true)
    expect(wrapper).not.toHaveAttribute('tabindex')
  })

  it('keeps focus in the lyrics card when Retry unmounts the whole translation error block', async () => {
    const lines = [{ text: '本を読む', segments: [] }]
    const options = { furigana: true, romaji: false }
    const language = { languages: [], choice: { mode: 'auto' as const }, onChoice: () => {} }

    function LyricsRetryHarness() {
      const [translation, setTranslation] = useState<Translation | undefined>({
        status: 'error',
        code: 'timeout',
        retryable: true,
      })
      return (
        <Wrapper>
          <button type="button">External control</button>
          <LyricsView
            text="本を読む"
            lines={lines}
            translation={translation}
            options={options}
            onOptions={() => {}}
            language={language}
            onSelect={() => {}}
            onKanji={() => {}}
            onRetryTranslation={() => setTranslation(undefined)}
          />
        </Wrapper>
      )
    }

    render(<LyricsRetryHarness />)

    const retryButton = screen.getByRole('button', { name: 'Retry' })
    const card = retryButton.closest('section')
    expect(card).not.toBeNull()

    retryButton.focus()
    fireEvent.click(retryButton)

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(document.activeElement === card).toBe(true)
    })

    screen.getByRole('button', { name: 'External control' }).focus()
    expect(card).not.toHaveAttribute('tabindex')
  })
})

describe('ReaderApp unmounting action focus restoration', () => {
  let restoreMocks: () => void
  let loadCoreSpy: ReturnType<typeof spyOn>
  let tokenizeSpy: ReturnType<typeof spyOn>
  let searchEnglishSpy: ReturnType<typeof spyOn>

  beforeEach(() => {
    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    win.happyDOM?.setURL('http://localhost:3000/analyzer')
    localStorage.clear()
    sessionStorage.clear()

    const replaceState = spyOn(window.history, 'replaceState').mockImplementation(() => {})
    loadCoreSpy = spyOn(dictionary, 'loadCore').mockResolvedValue({ words: 'test', kanji: 'test' } as never)
    const rest = spyOn(dictionary, 'loadRest').mockResolvedValue(0 as never)
    const warm = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    tokenizeSpy = spyOn(tokenizer, 'tokenize').mockResolvedValue([])
    searchEnglishSpy = spyOn(dictionary, 'searchEnglishAsync').mockImplementation(async (query: string) =>
      query.trim().toLowerCase() === 'to remember'
        ? [
            {
              id: 1,
              kanji: ['覚える'],
              kana: ['おぼえる'],
              senses: [{ pos: ['verb'], glosses: ['to remember'], notes: [] }],
              common: true,
              jlpt: 'N5',
            },
          ]
        : [],
    )
    const langs = spyOn(languages, 'detectLanguages').mockResolvedValue({
      languages: [],
      translationConfigured: false,
      detected: 'en',
    })
    const spotifyInfo = spyOn(spotify, 'fetchSpotifyInfo').mockResolvedValue({
      title: '花鬘',
      artist: '植田真梨恵',
    })

    restoreMocks = () => {
      replaceState.mockRestore()
      loadCoreSpy.mockRestore()
      rest.mockRestore()
      warm.mockRestore()
      tokenizeSpy.mockRestore()
      searchEnglishSpy.mockRestore()
      langs.mockRestore()
      spotifyInfo.mockRestore()
    }
  })

  afterEach(() => {
    cleanup()
    restoreMocks()
    localStorage.clear()
    sessionStorage.clear()
  })

  function renderReader() {
    return render(
      <Wrapper>
        <button type="button">Outside button</button>
        <ReaderApp title="Text Analyzer" />
      </Wrapper>,
    )
  }

  it('restores focus to textarea on toolbar Clear, example chips, Clear history, and invalid-Spotify actions', async () => {
    writeReaderHistory([{ text: '猫を見る' }])
    renderReader()

    const textarea = screen.getByLabelText('Text to read')

    // Clear history button unmounts -> focus returns to textarea.
    const clearHistoryBtn = await screen.findByTitle('Clear recent history')
    clearHistoryBtn.focus()
    fireEvent.click(clearHistoryBtn)
    await waitFor(() => {
      expect(screen.queryByTitle('Clear recent history')).toBeNull()
      expect(document.activeElement === textarea).toBe(true)
    })

    // Example chip unmounts when selected -> focus returns to textarea.
    const exampleChip = screen.getByRole('button', { name: 'watashi wa sushi ga tabetai desu' })
    exampleChip.focus()
    fireEvent.click(exampleChip)
    await waitFor(() => {
      expect(textarea).toHaveValue('watashi wa sushi ga tabetai desu')
      expect(document.activeElement === textarea).toBe(true)
    })

    // Toolbar Clear button unmounts -> focus returns to textarea.
    const toolbarClear = screen.getByRole('button', { name: 'Clear' })
    toolbarClear.focus()
    fireEvent.click(toolbarClear)
    await waitFor(() => {
      expect(textarea).toHaveValue('')
      expect(document.activeElement === textarea).toBe(true)
    })

    // Invalid Spotify "Try example song" unmounts -> focus returns to textarea.
    fireEvent.change(textarea, { target: { value: 'https://spotify.link/abc123' } })
    const trySongBtn = await screen.findByRole('button', { name: 'Try example song' })
    trySongBtn.focus()
    fireEvent.click(trySongBtn)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Try example song' })).toBeNull()
      expect(document.activeElement === textarea).toBe(true)
    })

    // Invalid Spotify "Clear" unmounts -> focus returns to textarea.
    fireEvent.change(textarea, { target: { value: 'https://spotify.link/abc123' } })
    const bannerClearBtn = screen.getAllByRole('button', { name: 'Clear' }).find((btn) => !btn.hasAttribute('aria-label'))
    expect(bannerClearBtn).toBeDefined()
    bannerClearBtn!.focus()
    fireEvent.click(bannerClearBtn!)
    await waitFor(() => {
      expect(textarea).toHaveValue('')
      expect(document.activeElement === textarea).toBe(true)
    })
  })

  it('focuses the textarea on invalid-Spotify Clear even when the click did not focus the button', async () => {
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: 'https://spotify.link/abc123' } })
    const bannerClearBtn = screen.getAllByRole('button', { name: 'Clear' }).find((btn) => !btn.hasAttribute('aria-label'))
    expect(bannerClearBtn).toBeDefined()

    // Safari does not focus buttons on pointer clicks.
    expect(document.activeElement === bannerClearBtn).toBe(false)
    fireEvent.click(bannerClearBtn!)

    expect(textarea).toHaveValue('')
    expect(document.activeElement === textarea).toBe(true)
  })

  it('does not steal focus when an unmounting button is clicked while focus is outside it', async () => {
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    const outsideButton = screen.getByRole('button', { name: 'Outside button' })

    fireEvent.change(textarea, { target: { value: '日本語' } })
    outsideButton.focus()

    const toolbarClear = screen.getByRole('button', { name: 'Clear' })
    fireEvent.click(toolbarClear)

    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(textarea).toHaveValue('')
    expect(document.activeElement === outsideButton).toBe(true)
  })

  it('restores focus to textarea on loadError Retry and visibleAnalysisError Retry', async () => {
    loadCoreSpy.mockImplementationOnce(async () => {
      throw new Error('network failed')
    })

    renderReader()
    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: '日本語' } })

    const loadRetry = await screen.findByRole('button', { name: 'Retry' })
    loadRetry.focus()
    fireEvent.click(loadRetry)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(document.activeElement === textarea).toBe(true)
    })

    // Now trigger analysis error and retry.
    tokenizeSpy.mockImplementationOnce(async () => {
      throw new Error('tokenize failed')
    })
    fireEvent.change(textarea, { target: { value: '本を読む' } })
    const analysisRetry = await screen.findByRole('button', { name: 'Retry' })
    analysisRetry.focus()
    fireEvent.click(analysisRetry)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(document.activeElement === textarea).toBe(true)
    })
  })

  it('restores focus to textarea on English empty-state Switch to Auto and Try example buttons', async () => {
    renderReader()

    const textarea = screen.getByLabelText('Text to read')

    // Locked English mode with Japanese input -> Switch to Auto button.
    fireEvent.click(screen.getByRole('radio', { name: 'English' }))
    fireEvent.change(textarea, { target: { value: '本を読む' } })

    const switchToAuto = await screen.findByRole('button', { name: 'Switch to Auto' })
    switchToAuto.focus()
    fireEvent.click(switchToAuto)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Switch to Auto' })).toBeNull()
      expect(document.activeElement === textarea).toBe(true)
    })

    // Unmatched English query -> Try English example button.
    fireEvent.change(textarea, { target: { value: 'xyzzyq' } })
    const tryExample = await screen.findByRole('button', { name: 'Try English example' })
    tryExample.focus()
    fireEvent.click(tryExample)
    await waitFor(() => {
      expect(textarea).toHaveValue('to remember')
      expect(document.activeElement === textarea).toBe(true)
    })
  })

  it('preserves focus on another control if focus moves before Try English example deferred restore runs', async () => {
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    const outsideButton = screen.getByRole('button', { name: 'Outside button' })

    fireEvent.change(textarea, { target: { value: 'xyzzyq' } })
    const tryExample = await screen.findByRole('button', { name: 'Try English example' })
    tryExample.focus()
    fireEvent.click(tryExample)

    // User moves focus to another control before the scheduled restoration frame executes.
    outsideButton.focus()
    expect(document.activeElement === outsideButton).toBe(true)

    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    await waitFor(() => {
      expect(textarea).toHaveValue('to remember')
      expect(screen.queryByRole('button', { name: 'Try English example' }) === null).toBe(true)
    })
    expect(document.activeElement === outsideButton).toBe(true)
  })
})
