import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import ts from 'typescript'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider, useI18n } from '@/lib/i18n'
import ReaderApp, { SpotifySource, type LyricsState, type SpotifyState } from '../reader-app'
import * as dictionary from '../lib/dictionary'
import { romajiToKana } from '../lib/japanese'
import * as languages from '../lib/languages'
import * as spotify from '../lib/spotify'
import * as tokenizer from '../lib/tokenizer'
import { vi } from './vi'

const withI18n = (ui: ReactNode) => (
  <I18nProvider initialLang="en">
    <LiveAnnouncerProvider>{ui}</LiveAnnouncerProvider>
  </I18nProvider>
)

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const link = { kind: 'track', url: 'https://open.spotify.com/track/2hoKhipu6bG2FpYDXLUk7v' }
const song = (lyrics?: LyricsState): SpotifyState => ({
  status: 'done',
  link,
  title: '花鬘',
  artist: '植田真梨恵',
  thumbnail: 'https://i.scdn.co/x',
  lyrics,
})

function SpotifySourceHarness({ state }: { state: SpotifyState }) {
  const initialText = state.status === 'done' && state.lyrics?.status === 'done' ? state.lyrics.text : ''
  const [text, setText] = useState(initialText)
  return (
    <div>
      <SpotifySource state={state} activeText={text} onSelectText={setText} />
      <output aria-label="Active reader text">{text}</output>
    </div>
  )
}

describe('SpotifySource', () => {
  it('offers a button that requests the lyrics instead of loading them up front', async () => {
    const user = userEvent.setup()
    const onRequestLyrics = vi.fn()
    render(withI18n(<SpotifySource state={song()} activeText="花鬘" onRequestLyrics={onRequestLyrics} />))

    expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show song lyrics' })).toBeNull()
    const loadButton = screen.getByRole('button', { name: 'Load lyrics' })
    expect(loadButton).not.toHaveAttribute('aria-label')
    await user.click(loadButton)
    expect(onRequestLyrics).toHaveBeenCalledTimes(1)
  })

  it('marks the button aria-disabled and suppresses clicks while the lyrics load', async () => {
    const user = userEvent.setup()
    const onRequestLyrics = vi.fn()
    render(withI18n(<SpotifySource state={song({ status: 'loading' })} onRequestLyrics={onRequestLyrics} />))
    const button = screen.getByRole('button', { name: 'Loading lyrics…' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).not.toBeDisabled()
    expect(button).not.toHaveAttribute('aria-label')
    await user.click(button)
    expect(onRequestLyrics).not.toHaveBeenCalled()
  })

  it('keeps focus on Load lyrics while loading and hands focus to Show song lyrics when resolved', async () => {
    function LyricsFocusHarness() {
      const [lyrics, setLyrics] = useState<LyricsState | undefined>(undefined)
      const [activeText, setActiveText] = useState('花鬘')
      return (
        <main id="main-content" tabIndex={-1}>
          <button type="button" onClick={() => setLyrics({ status: 'done', text: '手放した 花びらが' })}>
            Resolve lyrics
          </button>
          <SpotifySource
            state={song(lyrics)}
            activeText={activeText}
            onSelectText={setActiveText}
            onRequestLyrics={() => setLyrics({ status: 'loading' })}
            onDismiss={() => {}}
          />
        </main>
      )
    }

    render(withI18n(<LyricsFocusHarness />))
    const loadButton = screen.getByRole('button', { name: 'Load lyrics' })
    loadButton.focus()
    fireEvent.click(loadButton)

    const loadingButton = screen.getByRole('button', { name: 'Loading lyrics…' })
    expect(loadingButton).toHaveAttribute('aria-disabled', 'true')
    expect(document.activeElement === loadingButton).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Resolve lyrics' }))
    // Keep focus lost (simulate async response while focus remained on the unmounting button)
    loadingButton.blur()
    await waitFor(() => {
      expect(document.activeElement === screen.getByRole('button', { name: 'Show song lyrics' })).toBe(true)
    })
  })

  it('hands focus to Open in Spotify when lyrics settle as missing and does not steal focus if user tabbed away', async () => {
    const externalButton = document.createElement('button')
    externalButton.type = 'button'
    externalButton.textContent = 'External control'
    document.body.appendChild(externalButton)

    try {
      const { rerender } = render(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={song()} onRequestLyrics={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      const loadButton = screen.getByRole('button', { name: 'Load lyrics' })
      loadButton.focus()
      fireEvent.click(loadButton)

      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={song({ status: 'loading' })} onRequestLyrics={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )
      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={song({ status: 'missing' })} onRequestLyrics={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      await waitFor(() => {
        expect(document.activeElement === screen.getByRole('link', { name: 'Open in Spotify' })).toBe(true)
      })

      // Now verify non-stealing when focus moves elsewhere before lyrics settle.
      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={song()} onRequestLyrics={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )
      const loadAgain = screen.getByRole('button', { name: 'Load lyrics' })
      loadAgain.focus()
      fireEvent.click(loadAgain)
      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={song({ status: 'loading' })} onRequestLyrics={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )
      externalButton.focus()
      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={song({ status: 'missing' })} onRequestLyrics={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      expect(document.activeElement === externalButton).toBe(true)
    } finally {
      externalButton.remove()
    }
  })

  it('hands focus from metadata error Retry to loading Dismiss or fallback target', async () => {
    const { rerender } = render(
      withI18n(
        <main id="main-content" tabIndex={-1}>
          <SpotifySource state={{ status: 'error', link, code: 'load_failed' }} onRetry={() => {}} onDismiss={() => {}} />
        </main>,
      ),
    )

    const retryButton = screen.getByRole('button', { name: 'Retry' })
    retryButton.focus()
    fireEvent.click(retryButton)

    rerender(
      withI18n(
        <main id="main-content" tabIndex={-1}>
          <SpotifySource state={{ status: 'loading', link }} onRetry={() => {}} onDismiss={() => {}} />
        </main>,
      ),
    )

    await waitFor(() => {
      expect(document.activeElement === screen.getByRole('button', { name: 'Dismiss' })).toBe(true)
    })

    // Without onDismiss, falls back to #main-content.
    rerender(
      withI18n(
        <main id="main-content" tabIndex={-1}>
          <SpotifySource state={{ status: 'error', link, code: 'load_failed' }} onRetry={() => {}} />
        </main>,
      ),
    )
    const retryWithoutDismiss = screen.getByRole('button', { name: 'Retry' })
    retryWithoutDismiss.focus()
    fireEvent.click(retryWithoutDismiss)
    rerender(
      withI18n(
        <main id="main-content" tabIndex={-1}>
          <SpotifySource state={{ status: 'loading', link }} onRetry={() => {}} />
        </main>,
      ),
    )
    await waitFor(() => {
      expect(document.activeElement === document.getElementById('main-content')).toBe(true)
    })
  })

  it('preserves focus on the final Dismiss button after retry finishes loading and respects external focus', async () => {
    const externalButton = document.createElement('button')
    externalButton.type = 'button'
    externalButton.textContent = 'External control'
    document.body.appendChild(externalButton)

    try {
      const { rerender } = render(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={{ status: 'error', link, code: 'load_failed' }} onRetry={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      // 1. Complete transition: error -> Retry -> loading (temporary Dismiss) -> done (final Dismiss).
      const retryButton = screen.getByRole('button', { name: 'Retry' })
      retryButton.focus()
      fireEvent.click(retryButton)

      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={{ status: 'loading', link }} onRetry={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      const loadingDismiss = screen.getByRole('button', { name: 'Dismiss' })
      await waitFor(() => {
        expect(document.activeElement === loadingDismiss).toBe(true)
      })

      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={song()} onRetry={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      const finalDismiss = screen.getByRole('button', { name: 'Dismiss' })
      expect(finalDismiss === loadingDismiss).toBe(false)
      await waitFor(() => {
        expect(document.activeElement === finalDismiss).toBe(true)
      })

      // 2. Retry that fails again: error -> Retry -> loading -> error (final Dismiss keeps focus).
      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={{ status: 'error', link, code: 'load_failed' }} onRetry={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      const retryAgain = screen.getByRole('button', { name: 'Retry' })
      retryAgain.focus()
      fireEvent.click(retryAgain)

      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={{ status: 'loading', link }} onRetry={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      const loadingDismissAgain = screen.getByRole('button', { name: 'Dismiss' })
      await waitFor(() => {
        expect(document.activeElement === loadingDismissAgain).toBe(true)
      })

      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={{ status: 'error', link, code: 'load_failed' }} onRetry={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      const errorDismiss = screen.getByRole('button', { name: 'Dismiss' })
      expect(errorDismiss === loadingDismissAgain).toBe(false)
      await waitFor(() => {
        expect(document.activeElement === errorDismiss).toBe(true)
      })

      // 3. Respect external focus: if user moves focus away from temporary Dismiss before loading settles, do not steal it.
      const retryWithExternalFocus = screen.getByRole('button', { name: 'Retry' })
      retryWithExternalFocus.focus()
      fireEvent.click(retryWithExternalFocus)

      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={{ status: 'loading', link }} onRetry={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      const loadingDismissThird = screen.getByRole('button', { name: 'Dismiss' })
      await waitFor(() => {
        expect(document.activeElement === loadingDismissThird).toBe(true)
      })

      externalButton.focus()
      expect(document.activeElement === externalButton).toBe(true)

      rerender(
        withI18n(
          <main id="main-content" tabIndex={-1}>
            <SpotifySource state={song()} onRetry={() => {}} onDismiss={() => {}} />
          </main>,
        ),
      )

      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      expect(document.activeElement === externalButton).toBe(true)
    } finally {
      externalButton.remove()
    }
  })

  it('says when no lyrics were found and lets the user retry after an error', async () => {
    const { rerender } = render(withI18n(<SpotifySource state={song({ status: 'missing' })} onRequestLyrics={() => {}} />))
    expect(screen.getByText('No lyrics found', { selector: '.ink-card span' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load lyrics' })).toBeNull()

    const onRequestLyrics = vi.fn()
    rerender(withI18n(<SpotifySource state={song({ status: 'error', code: 'lyrics_failed' })} onRequestLyrics={onRequestLyrics} />))
    const lyricsError = screen.getByText('Could not load lyrics', { selector: '.ink-card span' })
    expect(lyricsError).toBeInTheDocument()
    expect(lyricsError).toHaveClass('text-destructive')
    const retryLyricsButton = screen.getByRole('button', { name: 'Retry' })
    expect(retryLyricsButton).not.toHaveAttribute('aria-label')
    expect(retryLyricsButton).toHaveAttribute('aria-describedby', lyricsError.id)
    expect(retryLyricsButton).toHaveAccessibleDescription('Could not load lyrics')
    await userEvent.setup().click(retryLyricsButton)
    expect(onRequestLyrics).toHaveBeenCalledTimes(1)
  })

  it('only offers lyrics for songs', () => {
    const album: SpotifyState = { status: 'done', link: { kind: 'album', url: 'https://open.spotify.com/album/2hoKhipu6bG2FpYDXLUk7v' }, title: 'Album' }
    render(withI18n(<SpotifySource state={album} onRequestLyrics={() => {}} />))
    expect(screen.queryByRole('button', { name: 'Load lyrics' })).toBeNull()
  })

  it('lets the user toggle between loaded lyrics and the title', async () => {
    const user = userEvent.setup()
    render(withI18n(<SpotifySourceHarness state={song({ status: 'done', text: '手放した 花びらが\n音も無く 流れてく' })} />))

    expect(screen.getByRole('button', { name: 'Show song lyrics' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Show song title' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: 'Load lyrics' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Show song title' }))
    expect(screen.getByRole('button', { name: 'Show song title' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Active reader text')).toHaveTextContent('花鬘')

    await user.click(screen.getByRole('button', { name: 'Show song lyrics' }))
    expect(screen.getByLabelText('Active reader text')).toHaveTextContent('手放した 花びらが')
  })

  it('announces Spotify metadata errors via LiveAnnouncerProvider and keeps Retry and Open in Spotify outside role=alert', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const { container } = render(withI18n(
      <SpotifySource
        state={{ status: 'error', link, code: 'parse_failed' }}
        onRetry={onRetry}
      />
    ))

    const inlineLive = Array.from(container.querySelectorAll('[role="alert"], [role="status"]')).filter(
      (el) => !el.closest('[data-live-announcer]'),
    )
    expect(inlineLive).toHaveLength(0)

    const assertive = Array.from(container.querySelectorAll('[data-live-announcer] [role="alert"]')).map((el) => el.textContent)
    expect(assertive).toContain('Spotify: Could not read Spotify details')
    const linkError = screen.getByText('Spotify: Could not read Spotify details', { selector: 'p' })
    expect(linkError).toHaveClass('text-destructive')

    const retryButton = screen.getByRole('button', { name: 'Retry' })
    expect(retryButton).not.toHaveAttribute('aria-label')
    expect(retryButton).toHaveAttribute('aria-describedby', linkError.id)
    expect(retryButton).toHaveAccessibleDescription('Spotify: Could not read Spotify details')
    const openLink = screen.getByRole('link', { name: 'Open in Spotify' })
    expect(retryButton.closest('[role="alert"]')).toBeNull()
    expect(retryButton.closest('[role="status"]')).toBeNull()
    expect(openLink.closest('[role="alert"]')).toBeNull()
    expect(openLink.closest('[role="status"]')).toBeNull()

    await user.click(retryButton)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('announces Spotify loading politely and lyrics transitions through LiveAnnouncerProvider', () => {
    const { container, rerender } = render(
      withI18n(<SpotifySource state={{ status: 'loading', link }} />),
    )

    const polite = () =>
      Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]')).map((el) => el.textContent)
    const assertive = () =>
      Array.from(container.querySelectorAll('[data-live-announcer] [role="alert"]')).map((el) => el.textContent)

    expect(polite()).toContain('Loading Spotify track…')

    rerender(withI18n(<SpotifySource state={song({ status: 'loading' })} onRequestLyrics={() => {}} />))
    expect(polite()).toContain('Loading lyrics…')

    rerender(withI18n(<SpotifySource state={song({ status: 'error', code: 'lyrics_failed' })} onRequestLyrics={() => {}} />))
    expect(assertive()).toContain('Could not load lyrics')
  })

  it('resets track and lyrics announcement state on done/idle so retries and missing lyrics re-announce', () => {
    const { container, rerender } = render(
      withI18n(<SpotifySource state={{ status: 'loading', link }} />),
    )

    const polite = () =>
      Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]')).map((el) => el.textContent)

    expect(polite()).toEqual(['Loading Spotify track…', ''])

    // Re-rendering in the same loading state does not duplicate the announcement.
    rerender(withI18n(<SpotifySource state={{ status: 'loading', link }} />))
    expect(polite()).toEqual(['Loading Spotify track…', ''])

    // Transitioning to done resets the track announcement ref without announcing.
    rerender(withI18n(<SpotifySource state={song()} onRequestLyrics={() => {}} />))
    expect(polite()).toEqual(['Loading Spotify track…', ''])

    // Retrying track load re-announces politely.
    rerender(withI18n(<SpotifySource state={{ status: 'loading', link }} />))
    expect(polite()).toEqual(['', 'Loading Spotify track…'])

    // Missing lyrics announces politely, deduplicates on re-render, and re-announces after returning to idle.
    rerender(withI18n(<SpotifySource state={song({ status: 'missing' })} onRequestLyrics={() => {}} />))
    expect(polite()).toEqual(['No lyrics found', 'Loading Spotify track…'])

    rerender(withI18n(<SpotifySource state={song({ status: 'missing' })} onRequestLyrics={() => {}} />))
    expect(polite()).toEqual(['No lyrics found', 'Loading Spotify track…'])

    rerender(withI18n(<SpotifySource state={song()} onRequestLyrics={() => {}} />))
    rerender(withI18n(<SpotifySource state={song({ status: 'missing' })} onRequestLyrics={() => {}} />))
    expect(polite()).toEqual(['', 'No lyrics found'])

    // Lyrics loading also re-announces after resetting through idle.
    rerender(withI18n(<SpotifySource state={song({ status: 'loading' })} onRequestLyrics={() => {}} />))
    expect(polite()).toEqual(['Loading lyrics…', 'No lyrics found'])

    rerender(withI18n(<SpotifySource state={song()} onRequestLyrics={() => {}} />))
    rerender(withI18n(<SpotifySource state={song({ status: 'loading' })} onRequestLyrics={() => {}} />))
    expect(polite()).toEqual(['', 'Loading lyrics…'])
  })

  it('updates localized Spotify and lyrics errors immediately when switching UI language', async () => {
    function SwitchableSpotifyErrors() {
      const { setLang } = useI18n()
      return (
        <div>
          <button type="button" onClick={() => setLang('es')}>ES</button>
          <button type="button" onClick={() => setLang('ja')}>JA</button>
          <SpotifySource state={{ status: 'error', link, code: 'rate_limited' }} />
          <SpotifySource state={song({ status: 'error', code: 'lyrics_unavailable' })} onRequestLyrics={() => {}} />
        </div>
      )
    }

    const user = userEvent.setup()
    render(withI18n(<SwitchableSpotifyErrors />))

    expect(screen.getByText('Spotify: Too many requests, please try again later', { selector: 'p' })).toBeInTheDocument()
    expect(screen.getByText('Lyrics are not available on this site', { selector: '.ink-card span' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'ES' }))
    await waitFor(() => {
      expect(screen.getByText('Spotify: Demasiadas solicitudes, intenta de nuevo más tarde', { selector: 'p' })).toBeInTheDocument()
      expect(screen.getByText('Las letras no están disponibles en este sitio', { selector: '.ink-card span' })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'JA' }))
    await waitFor(() => {
      expect(screen.getByText('Spotify: リクエストが多すぎます。しばらくしてからもう一度お試しください', { selector: 'p' })).toBeInTheDocument()
      expect(screen.getByText('このサイトでは歌詞を利用できません', { selector: '.ink-card span' })).toBeInTheDocument()
    })
  })

  it('renders a loading banner with localized status copy and a dismiss action while track metadata is pending', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    const { container } = render(withI18n(<SpotifySource state={{ status: 'loading', link }} onDismiss={onDismiss} />))

    const inlineLive = Array.from(container.querySelectorAll('[role="status"], [role="alert"], [aria-live]')).filter(
      (el) => !el.closest('[data-live-announcer]'),
    )
    expect(inlineLive).toHaveLength(0)

    const label = screen.getByText('Loading Spotify track…', { selector: '.ink-card span' })
    expect(label).toBeInTheDocument()
    expect(label.parentElement?.querySelector('svg')).not.toBeNull()

    const polite = Array.from(container.querySelectorAll('[data-live-announcer] [role="status"]')).map((el) => el.textContent)
    expect(polite).toContain('Loading Spotify track…')

    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('styles the Load lyrics button as a prominent bordered accent pill and shows the title status cue for tracks only', () => {
    const { rerender } = render(
      withI18n(<SpotifySource state={song()} activeText="花鬘" onRequestLyrics={() => {}} onDismiss={() => {}} />),
    )

    expect(screen.getByText('Analyzing title')).toBeInTheDocument()
    const loadButton = screen.getByRole('button', { name: 'Load lyrics' })
    expect(loadButton).toHaveTextContent('Load lyrics')
    expect(loadButton).toHaveClass('rounded-full', 'border', 'bg-primary-soft', 'text-primary-soft-foreground')
    expect(loadButton.querySelector('svg')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()

    const album: SpotifyState = {
      status: 'done',
      link: { kind: 'album', url: 'https://open.spotify.com/album/2hoKhipu6bG2FpYDXLUk7v' },
      title: 'Album',
    }
    rerender(withI18n(<SpotifySource state={album} activeText="Album" onRequestLyrics={() => {}} onDismiss={() => {}} />))
    expect(screen.queryByText('Analyzing title')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Load lyrics' })).toBeNull()
  })

  it('renders both Lyrics and Title chips unpressed when activeText is edited away from both and restores either on click', async () => {
    const user = userEvent.setup()
    const onSelectText = vi.fn()
    const lyricsText = '手放した 花びらが\n音も無く 流れてく'
    render(
      withI18n(
        <SpotifySource
          state={song({ status: 'done', text: lyricsText })}
          activeText="手放した 花びらが"
          onSelectText={onSelectText}
        />,
      ),
    )

    const lyricsChip = screen.getByRole('button', { name: 'Show song lyrics' })
    const titleChip = screen.getByRole('button', { name: 'Show song title' })
    expect(lyricsChip).toHaveAttribute('aria-pressed', 'false')
    expect(titleChip).toHaveAttribute('aria-pressed', 'false')

    await user.click(lyricsChip)
    expect(onSelectText).toHaveBeenCalledWith(lyricsText)

    await user.click(titleChip)
    expect(onSelectText).toHaveBeenCalledWith('花鬘')
  })

  it('localizes loading copy, title status hint, Load lyrics label, and Dismiss button across EN, ES, and JA', async () => {
    function SwitchableSpotifyBanner() {
      const { setLang } = useI18n()
      return (
        <div>
          <button type="button" onClick={() => setLang('es')}>ES</button>
          <button type="button" onClick={() => setLang('ja')}>JA</button>
          <SpotifySource state={{ status: 'loading', link }} onDismiss={() => {}} />
          <SpotifySource state={song()} activeText="花鬘" onRequestLyrics={() => {}} onDismiss={() => {}} />
        </div>
      )
    }

    const user = userEvent.setup()
    render(withI18n(<SwitchableSpotifyBanner />))

    expect(screen.getByText('Loading Spotify track…', { selector: '.ink-card span' })).toBeInTheDocument()
    expect(screen.getByText('Analyzing title')).toBeInTheDocument()
    expect(screen.getByText('Load lyrics')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: 'ES' }))
    await waitFor(() => {
      expect(screen.getByText('Cargando canción de Spotify…', { selector: '.ink-card span' })).toBeInTheDocument()
      expect(screen.getByText('Analizando título')).toBeInTheDocument()
      expect(screen.getByText('Cargar letra')).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: 'Descartar' })).toHaveLength(2)
    })

    await user.click(screen.getByRole('button', { name: 'JA' }))
    await waitFor(() => {
      expect(screen.getByText('Spotifyの曲を読み込み中…', { selector: '.ink-card span' })).toBeInTheDocument()
      expect(screen.getByText('曲名を解析中')).toBeInTheDocument()
      expect(screen.getByText('歌詞を読み込む')).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: '閉じる' })).toHaveLength(2)
    })
  })

  it('exposes visible localized text as accessible names for Spotify action buttons and links errors via aria-describedby across EN, ES, and JA', async () => {
    function SwitchableSpotifyActions() {
      const { setLang } = useI18n()
      return (
        <div>
          <button type="button" onClick={() => setLang('es')}>ES</button>
          <button type="button" onClick={() => setLang('ja')}>JA</button>
          <div data-testid="spotify-link-error">
            <SpotifySource state={{ status: 'error', link, code: 'load_failed' }} onRetry={() => {}} />
          </div>
          <div data-testid="spotify-load-lyrics">
            <SpotifySource state={song()} onRequestLyrics={() => {}} />
          </div>
          <div data-testid="spotify-lyrics-error">
            <SpotifySource state={song({ status: 'error', code: 'lyrics_failed' })} onRequestLyrics={() => {}} />
          </div>
        </div>
      )
    }

    const cases = [
      {
        switchButton: null,
        retry: 'Retry',
        loadLyrics: 'Load lyrics',
        linkError: 'Spotify: Could not load Spotify details',
        lyricsError: 'Could not load lyrics',
      },
      {
        switchButton: 'ES',
        retry: 'Reintentar',
        loadLyrics: 'Cargar letra',
        linkError: 'Spotify: No se pudieron cargar los detalles de Spotify',
        lyricsError: 'No se pudo cargar la letra',
      },
      {
        switchButton: 'JA',
        retry: '再試行',
        loadLyrics: '歌詞を読み込む',
        linkError: 'Spotify: Spotifyの情報を読み込めませんでした',
        lyricsError: '歌詞を読み込めませんでした',
      },
    ] as const

    const user = userEvent.setup()
    render(withI18n(<SwitchableSpotifyActions />))

    for (const expected of cases) {
      if (expected.switchButton) {
        await user.click(screen.getByRole('button', { name: expected.switchButton }))
      }

      await waitFor(() => {
        const linkRetry = screen.getByTestId('spotify-link-error').querySelector('button')!
        expect(linkRetry).not.toHaveAttribute('aria-label')
        expect(linkRetry).toHaveTextContent(expected.retry)
        expect(linkRetry).toHaveAccessibleName(expected.retry)
        expect(linkRetry).toHaveAccessibleDescription(expected.linkError)

        const loadButton = screen.getByTestId('spotify-load-lyrics').querySelector('button')!
        expect(loadButton).not.toHaveAttribute('aria-label')
        expect(loadButton).not.toHaveAttribute('aria-describedby')
        expect(loadButton).toHaveTextContent(expected.loadLyrics)
        expect(loadButton).toHaveAccessibleName(expected.loadLyrics)

        const lyricsRetry = screen.getByTestId('spotify-lyrics-error').querySelector('button')!
        expect(lyricsRetry).not.toHaveAttribute('aria-label')
        expect(lyricsRetry).toHaveTextContent(expected.retry)
        expect(lyricsRetry).toHaveAccessibleName(expected.retry)
        expect(lyricsRetry).toHaveAccessibleDescription(expected.lyricsError)
      })
    }
  })
})

describe('ReaderApp persistent Spotify track banner', () => {
  let restoreMocks: () => void
  let fetchSpotifyInfoSpy: ReturnType<typeof spyOn>
  let fetchSpotifyLyricsSpy: ReturnType<typeof spyOn>

  beforeEach(() => {
    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    win.happyDOM?.setURL('http://localhost/analyzer')
    const replaceState = spyOn(window.history, 'replaceState').mockImplementation(() => {})
    const core = spyOn(dictionary, 'loadCore').mockResolvedValue({ words: 'test', kanji: 'test' } as never)
    const rest = spyOn(dictionary, 'loadRest').mockResolvedValue(0 as never)
    const warm = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    const tokenize = spyOn(tokenizer, 'tokenize').mockResolvedValue([])
    const langs = spyOn(languages, 'detectLanguages').mockResolvedValue({
      languages: [],
      translationConfigured: false,
      detected: 'en',
    })
    fetchSpotifyInfoSpy = spyOn(spotify, 'fetchSpotifyInfo')
    fetchSpotifyLyricsSpy = spyOn(spotify, 'fetchSpotifyLyrics')

    restoreMocks = () => {
      replaceState.mockRestore()
      core.mockRestore()
      rest.mockRestore()
      warm.mockRestore()
      tokenize.mockRestore()
      langs.mockRestore()
      fetchSpotifyInfoSpy.mockRestore()
      fetchSpotifyLyricsSpy.mockRestore()
    }
  })

  afterEach(() => {
    restoreMocks()
  })

  function renderReader() {
    return render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
  }

  it('shows loading banner on paste, persists across edits, loads lyrics on demand, and unmounts on Dismiss', async () => {
    let resolveInfo!: (value: spotify.SpotifyInfo) => void
    fetchSpotifyInfoSpy.mockImplementation(
      () => new Promise<spotify.SpotifyInfo>((resolve) => { resolveInfo = resolve }),
    )
    const fullLyrics = '手放した 花びらが\n音も無く 流れてく'
    fetchSpotifyLyricsSpy.mockResolvedValue(fullLyrics)

    const user = userEvent.setup()
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })

    // Loading state renders immediately while fetchSpotifyInfo is pending.
    expect(screen.getByText('Loading Spotify track…', { selector: '.ink-card span' })).toBeInTheDocument()
    expect(fetchSpotifyLyricsSpy).not.toHaveBeenCalled()

    // Resolve track metadata once the lazy Spotify module invokes fetchSpotifyInfo.
    await waitFor(() => {
      expect(fetchSpotifyInfoSpy).toHaveBeenCalledTimes(1)
    })
    resolveInfo({ title: '花鬘', artist: '植田真梨恵' })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
      expect(screen.getByText('Analyzing title')).toBeInTheDocument()
    })
    expect(textarea).toHaveValue('花鬘')
    expect(fetchSpotifyLyricsSpy).not.toHaveBeenCalled()

    // Editing text keeps the track banner mounted and Load lyrics usable.
    fireEvent.change(textarea, { target: { value: '花鬘 2' } })
    expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Load lyrics' })).toBeInTheDocument()

    // Clicking Load lyrics fetches lyrics on demand and updates textarea.
    await user.click(screen.getByRole('button', { name: 'Load lyrics' }))
    await waitFor(() => {
      expect(textarea).toHaveValue(fullLyrics)
      expect(screen.getByRole('button', { name: 'Show song lyrics' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('button', { name: 'Show song title' })).toHaveAttribute('aria-pressed', 'false')
    })
    expect(fetchSpotifyLyricsSpy).toHaveBeenCalledTimes(1)

    // Editing away from loaded lyrics keeps banner visible with both chips unpressed.
    fireEvent.change(textarea, { target: { value: '手放した 花びらが' } })
    expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show song lyrics' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Show song title' })).toHaveAttribute('aria-pressed', 'false')

    // One click restores full lyrics.
    await user.click(screen.getByRole('button', { name: 'Show song lyrics' }))
    expect(textarea).toHaveValue(fullLyrics)

    // Clicking Dismiss unmounts the track banner while preserving the analyzed text.
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
    expect(textarea).toHaveValue(fullLyrics)
  })

  it('drops the previous track banner once a different Spotify link is entered, even if that link never resolves', async () => {
    const otherLink = 'https://open.spotify.com/track/0123456789abcdefghijkl'
    fetchSpotifyInfoSpy.mockImplementation((requested: { url: string }) =>
      requested.url === link.url
        ? Promise.resolve({ title: '花鬘', artist: '植田真梨恵' })
        : new Promise<spotify.SpotifyInfo>(() => {}),
    )
    fetchSpotifyLyricsSpy.mockImplementation(() => new Promise<string>(() => {}))

    const user = userEvent.setup()
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: 'Load lyrics' }))
    expect(screen.getByText('Loading lyrics…', { selector: '.ink-card span' })).toBeInTheDocument()

    fireEvent.change(textarea, { target: { value: otherLink } })
    expect(screen.getByText('Loading Spotify track…', { selector: '.ink-card span' })).toBeInTheDocument()

    fireEvent.change(textarea, { target: { value: '新しい日本語' } })
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
    expect(screen.queryByText('Loading lyrics…', { selector: '.ink-card span' })).toBeNull()
  })

  it('resets a pending lyrics request when the same Spotify link is entered again', async () => {
    let infoCalls = 0
    fetchSpotifyInfoSpy.mockImplementation(() => {
      infoCalls += 1
      return infoCalls === 1
        ? Promise.resolve({ title: '花鬘', artist: '植田真梨恵' })
        : new Promise<spotify.SpotifyInfo>(() => {})
    })
    let lyricsSignal: AbortSignal | undefined
    fetchSpotifyLyricsSpy.mockImplementation((_link: unknown, signal?: AbortSignal) => {
      lyricsSignal = signal
      return new Promise<string>(() => {})
    })

    const user = userEvent.setup()
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: 'Load lyrics' }))
    expect(screen.getByText('Loading lyrics…', { selector: '.ink-card span' })).toBeInTheDocument()
    await waitFor(() => {
      expect(lyricsSignal).toBeDefined()
    })

    fireEvent.change(textarea, { target: { value: `${link.url}?si=abc123` } })

    expect(lyricsSignal?.aborted).toBe(true)
    expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    expect(screen.queryByText('Loading lyrics…', { selector: '.ink-card span' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Load lyrics' })).toBeEnabled()
  })

  it('unmounts the track banner when pasting unrelated text via clipboard or direct paste', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })
    const user = userEvent.setup()
    const readTextSpy = spyOn(navigator.clipboard, 'readText').mockResolvedValue('新しい日本語')

    try {
      renderReader()

      const textarea = screen.getByLabelText('Text to read')
      fireEvent.change(textarea, { target: { value: link.url } })
      await waitFor(() => {
        expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
      })

      // Toolbar Paste button clears the Spotify banner.
      await user.click(screen.getByRole('button', { name: 'Paste' }))
      await waitFor(() => {
        expect(textarea).toHaveValue('新しい日本語')
      })
      expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()

      // Resolve the track again, then test direct paste into the textarea.
      fireEvent.change(textarea, { target: { value: link.url } })
      await waitFor(() => {
        expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
      })

      fireEvent.paste(textarea)
      fireEvent.change(textarea, { target: { value: '図書館で本を読む' } })
      expect(textarea).toHaveValue('図書館で本を読む')
      expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
    } finally {
      readTextSpy.mockRestore()
    }
  })

  it('clears the track banner on malformed or shortened Spotify links so later normal text cannot revive it', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })

    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })

    // Enter a malformed Spotify link.
    fireEvent.change(textarea, { target: { value: 'https://open.spotify.com/track/not-a-valid-id' } })
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()

    // Replacing the broken link with normal text (even matching the old title) does not revive the old banner.
    fireEvent.change(textarea, { target: { value: '花鬘' } })
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()

    // Repeat with a shortened Spotify link.
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })
    fireEvent.change(textarea, { target: { value: 'https://spotify.link/abc123' } })
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
    fireEvent.change(textarea, { target: { value: '新しい日本語' } })
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
  })

  it('clears the track banner when clicking the English empty-state example button', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: 'xyzzyq', artist: 'Test Artist' })
    const searchEnglishSpy = spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([])

    try {
      const user = userEvent.setup()
      renderReader()

      const textarea = screen.getByLabelText('Text to read')
      fireEvent.change(textarea, { target: { value: link.url } })
      await waitFor(() => {
        expect(screen.getByText('xyzzyq · Test Artist')).toBeInTheDocument()
      })

      const tryExampleButton = await screen.findByRole('button', { name: 'Try English example' })
      await user.click(tryExampleButton)

      expect(textarea).toHaveValue('to remember')
      expect(screen.queryByText('xyzzyq · Test Artist')).toBeNull()
    } finally {
      searchEnglishSpy.mockRestore()
    }
  })

  it('aborts an in-flight lyrics request and does not overwrite unrelated text when replacing a song', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })
    let resolveLyrics!: (value: string) => void
    let lyricsSignal: AbortSignal | undefined
    fetchSpotifyLyricsSpy.mockImplementation((_link: unknown, signal?: AbortSignal) => {
      lyricsSignal = signal
      return new Promise<string>((resolve) => {
        resolveLyrics = resolve
      })
    })

    const user = userEvent.setup()
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Load lyrics' }))
    await waitFor(() => {
      expect(lyricsSignal).toBeDefined()
    })

    // Replace the song title with unrelated text while lyrics are still loading.
    fireEvent.change(textarea, { target: { value: '新しい日本語' } })
    expect(lyricsSignal?.aborted).toBe(true)
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()

    // Even if the in-flight lyrics promise settles afterwards, it must not overwrite the unrelated text or revive the banner.
    resolveLyrics('手放した 花びらが\n音も無く 流れてく')
    await Promise.resolve()
    await Promise.resolve()

    expect(textarea).toHaveValue('新しい日本語')
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
  })

  it('preserves the track banner for minor title or lyrics edits and clears it on unrelated typed text', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })
    const fullLyrics = '手放した 花びらが\n音も無く 流れてく'
    fetchSpotifyLyricsSpy.mockResolvedValue(fullLyrics)

    const user = userEvent.setup()
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })

    // Minor character fix on a short title keeps the banner mounted.
    fireEvent.change(textarea, { target: { value: '花冠' } })
    expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()

    // Load lyrics, trim to one line and tweak a character: banner stays mounted.
    await user.click(screen.getByRole('button', { name: 'Load lyrics' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Show song lyrics' })).toBeInTheDocument()
    })
    fireEvent.change(textarea, { target: { value: '手放した 花びらを' } })
    expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()

    // Replacing with unrelated typed text clears the banner.
    fireEvent.change(textarea, { target: { value: '今日はいい天気ですね' } })
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
  })

  it('clears the track banner on unrelated text that incidentally contains a short title or lyric line while preserving minor edits', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '今日', artist: 'Test Artist' })
    fetchSpotifyLyricsSpy.mockResolvedValue('今日\n手放した 花びらが')

    const user = userEvent.setup()
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('今日 · Test Artist')).toBeInTheDocument()
    })

    // Minor edit to the short title keeps the banner mounted.
    fireEvent.change(textarea, { target: { value: '今日も' } })
    expect(screen.getByText('今日 · Test Artist')).toBeInTheDocument()

    // Unrelated sentence that incidentally contains the short title clears the banner.
    fireEvent.change(textarea, { target: { value: '今日はいい天気ですね' } })
    expect(screen.queryByText('今日 · Test Artist')).toBeNull()

    // Re-resolve the track and load lyrics containing a short line.
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('今日 · Test Artist')).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: 'Load lyrics' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Show song lyrics' })).toBeInTheDocument()
    })

    // Minor edit to a loaded lyric line keeps the banner mounted.
    fireEvent.change(textarea, { target: { value: '手放した 花びらを' } })
    expect(screen.getByText('今日 · Test Artist')).toBeInTheDocument()

    // Unrelated sentence containing the short lyric line clears the banner.
    fireEvent.change(textarea, { target: { value: '今日はいい天気ですね' } })
    expect(screen.queryByText('今日 · Test Artist')).toBeNull()
  })

  it('unmounts the track banner cleanly when clearing the textarea to empty', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })

    const user = userEvent.setup()
    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })

    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(textarea).toHaveValue('')
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()

    // Typing unrelated text afterwards does not bring back the old track card.
    fireEvent.change(textarea, { target: { value: '新しい日本語' } })
    expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
  })
})

describe('ReaderApp Spotify input mode reset', () => {
  let restoreMocks: () => void
  let fetchSpotifyInfoSpy: ReturnType<typeof spyOn>
  let fetchSpotifyLyricsSpy: ReturnType<typeof spyOn>
  let tokenizeSpy: ReturnType<typeof spyOn>
  let searchEnglishSpy: ReturnType<typeof spyOn>
  let replaceStateSpy: ReturnType<typeof spyOn>

  beforeEach(() => {
    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    const prevHref = window.location.href
    win.happyDOM?.setURL('http://localhost/analyzer')
    replaceStateSpy = spyOn(window.history, 'replaceState').mockImplementation((_state, _title, url) => {
      if (typeof url === 'string') {
        win.happyDOM?.setURL(`http://localhost${url}`)
      }
    })
    const core = spyOn(dictionary, 'loadCore').mockResolvedValue({ words: 'test', kanji: 'test' } as never)
    const rest = spyOn(dictionary, 'loadRest').mockResolvedValue(0 as never)
    const warm = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
    tokenizeSpy = spyOn(tokenizer, 'tokenize').mockResolvedValue([])
    searchEnglishSpy = spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([])
    const langs = spyOn(languages, 'detectLanguages').mockResolvedValue({
      languages: [],
      translationConfigured: false,
      detected: 'en',
    })
    fetchSpotifyInfoSpy = spyOn(spotify, 'fetchSpotifyInfo')
    fetchSpotifyLyricsSpy = spyOn(spotify, 'fetchSpotifyLyrics')

    restoreMocks = () => {
      replaceStateSpy.mockRestore()
      core.mockRestore()
      rest.mockRestore()
      warm.mockRestore()
      tokenizeSpy.mockRestore()
      searchEnglishSpy.mockRestore()
      langs.mockRestore()
      fetchSpotifyInfoSpy.mockRestore()
      fetchSpotifyLyricsSpy.mockRestore()
      win.happyDOM?.setURL(prevHref)
    }
  })

  afterEach(() => {
    restoreMocks()
  })

  function renderReader() {
    return render(
      <I18nProvider initialLang="en">
        <LiveAnnouncerProvider>
          <ReaderApp title="Text Analyzer" />
        </LiveAnnouncerProvider>
      </I18nProvider>,
    )
  }

  for (const startMode of ['English', 'Romaji', 'Japanese'] as const) {
    it(`resets ${startMode} mode to Auto on valid Spotify link entry, drops ?m= from URL, and analyzes Japanese title`, async () => {
      fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })
      const user = userEvent.setup()
      renderReader()

      const startRadio = screen.getByRole('radio', { name: startMode })
      const autoRadio = screen.getByRole('radio', { name: 'Auto' })
      await user.click(startRadio)
      expect(startRadio).toHaveAttribute('aria-checked', 'true')

      // Wait for URL sync to write ?m=<mode> before pasting the Spotify link.
      await waitFor(
        () => {
          expect(window.location.search).toContain(`m=${startMode.toLowerCase()}`)
        },
        { timeout: 3000 },
      )

      const textarea = screen.getByLabelText('Text to read')
      fireEvent.paste(textarea)
      fireEvent.change(textarea, { target: { value: link.url } })

      // Mode resets to Auto immediately upon entering a valid Spotify link.
      expect(autoRadio).toHaveAttribute('aria-checked', 'true')
      expect(startRadio).toHaveAttribute('aria-checked', 'false')

      await waitFor(() => {
        expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
        expect(textarea).toHaveValue('花鬘')
      })

      // Auto detection routes the Japanese title to the Japanese tokenizer, never English lookup.
      await waitFor(() => {
        expect(tokenizeSpy).toHaveBeenCalledWith('花鬘')
      })
      expect(searchEnglishSpy).not.toHaveBeenCalled()
      expect(screen.queryByText('No matches in the English dictionary')).toBeNull()

      // URL sync drops the prior manual ?m= parameter.
      await waitFor(
        () => {
          expect(window.location.search).not.toContain('m=')
          expect(window.location.search).toContain(`q=${encodeURIComponent('花鬘')}`)
        },
        { timeout: 3000 },
      )
    })

    it(`resets ${startMode} mode to Auto when clicking "Try example song" on the invalid-Spotify banner`, async () => {
      fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })
      const user = userEvent.setup()
      renderReader()

      const startRadio = screen.getByRole('radio', { name: startMode })
      const autoRadio = screen.getByRole('radio', { name: 'Auto' })
      await user.click(startRadio)
      expect(startRadio).toHaveAttribute('aria-checked', 'true')

      await waitFor(
        () => {
          expect(window.location.search).toContain(`m=${startMode.toLowerCase()}`)
        },
        { timeout: 3000 },
      )

      const textarea = screen.getByLabelText('Text to read')
      fireEvent.change(textarea, { target: { value: 'https://spotify.link/abc123XYZ' } })

      // Entering an invalid Spotify link preserves the active manual mode.
      expect(startRadio).toHaveAttribute('aria-checked', 'true')
      expect(autoRadio).toHaveAttribute('aria-checked', 'false')

      await user.click(screen.getByRole('button', { name: 'Try example song' }))

      // Clicking "Try example song" switches back to Auto and analyzes the Japanese example track.
      expect(autoRadio).toHaveAttribute('aria-checked', 'true')
      expect(startRadio).toHaveAttribute('aria-checked', 'false')

      await waitFor(() => {
        expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
        expect(textarea).toHaveValue('花鬘')
        expect(tokenizeSpy).toHaveBeenCalledWith('花鬘')
      })
      expect(searchEnglishSpy).not.toHaveBeenCalled()
      expect(screen.queryByText('No matches in the English dictionary')).toBeNull()

      await waitFor(
        () => {
          expect(window.location.search).not.toContain('m=')
          expect(window.location.search).toContain(`q=${encodeURIComponent('花鬘')}`)
        },
        { timeout: 3000 },
      )
    })
  }

  it('routes English and Romaji Spotify track titles via Auto detection when pasted from Japanese mode', async () => {
    const englishLink = 'https://open.spotify.com/track/1111111111111111111111'
    const romajiLink = 'https://open.spotify.com/track/2222222222222222222222'
    fetchSpotifyInfoSpy.mockImplementation((requested: { url: string }) =>
      requested.url === englishLink
        ? Promise.resolve({ title: 'to remember', artist: 'English Artist' })
        : Promise.resolve({ title: 'watashi wa sushi ga tabetai desu', artist: 'Romaji Artist' }),
    )

    const user = userEvent.setup()
    renderReader()

    const japaneseRadio = screen.getByRole('radio', { name: 'Japanese' })
    const autoRadio = screen.getByRole('radio', { name: 'Auto' })
    const textarea = screen.getByLabelText('Text to read')

    // Paste an English-titled track while in Japanese mode.
    await user.click(japaneseRadio)
    fireEvent.change(textarea, { target: { value: englishLink } })
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')

    await waitFor(() => {
      expect(searchEnglishSpy).toHaveBeenCalledWith('to remember')
      expect(screen.getByRole('radio', { name: /English/ })).toHaveAttribute('data-detected', 'true')
    })
    expect(tokenizeSpy).not.toHaveBeenCalled()

    // Switch back to Japanese mode, then paste a Romaji-titled track.
    await user.click(japaneseRadio)
    fireEvent.change(textarea, { target: { value: romajiLink } })
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')

    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith(romajiToKana('watashi wa sushi ga tabetai desu'))
      expect(screen.getByRole('radio', { name: /Romaji/ })).toHaveAttribute('data-detected', 'true')
    })
  })

  it('keeps Auto active when entering a valid Spotify link while already in Auto mode', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })
    renderReader()

    const autoRadio = screen.getByRole('radio', { name: 'Auto' })
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })

    expect(autoRadio).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
      expect(tokenizeSpy).toHaveBeenCalledWith('花鬘')
    })
  })

  it('preserves manual mode for plain text, invalid Spotify links, and clicking Clear on the recovery banner', async () => {
    const user = userEvent.setup()
    renderReader()

    const englishRadio = screen.getByRole('radio', { name: 'English' })
    await user.click(englishRadio)
    expect(englishRadio).toHaveAttribute('aria-checked', 'true')

    const textarea = screen.getByLabelText('Text to read')

    // Plain text preserves manual mode.
    fireEvent.change(textarea, { target: { value: 'hello world' } })
    expect(englishRadio).toHaveAttribute('aria-checked', 'true')

    // Malformed Spotify link preserves manual mode.
    fireEvent.change(textarea, { target: { value: 'https://open.spotify.com/track/not-valid' } })
    expect(englishRadio).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText("This doesn't look like a valid Spotify link")).toBeInTheDocument()

    // Clicking Clear on the invalid-link banner preserves manual mode.
    const clearButtons = screen.getAllByRole('button', { name: 'Clear' })
    await user.click(clearButtons[clearButtons.length - 1]!)
    expect(textarea).toHaveValue('')
    expect(englishRadio).toHaveAttribute('aria-checked', 'true')
  })

  it('resets manual mode to Auto when loading lyrics, toggling Title/Lyrics, or entering another Spotify link', async () => {
    const otherLink = 'https://open.spotify.com/track/0123456789abcdefghijkl'
    const lyrics = '手放した 花びらが\n音も無く 流れてく'
    fetchSpotifyInfoSpy.mockImplementation((requested: { url: string }) =>
      requested.url === otherLink
        ? Promise.resolve({ title: '夜に駆ける', artist: 'YOASOBI' })
        : Promise.resolve({ title: '花鬘', artist: '植田真梨恵' }),
    )
    fetchSpotifyLyricsSpy.mockResolvedValue(lyrics)

    const user = userEvent.setup()
    renderReader()

    const autoRadio = screen.getByRole('radio', { name: 'Auto' })
    const englishRadio = screen.getByRole('radio', { name: 'English' })
    const textarea = screen.getByLabelText('Text to read')

    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')

    // User manually overrides mode after track loads, then clicks Load lyrics.
    await user.click(englishRadio)
    expect(englishRadio).toHaveAttribute('aria-checked', 'true')
    expect(autoRadio).toHaveAttribute('aria-checked', 'false')

    tokenizeSpy.mockClear()
    await user.click(screen.getByRole('button', { name: /^Load (?:song )?lyrics$/ }))
    await waitFor(() => {
      expect(fetchSpotifyLyricsSpy).toHaveBeenCalledTimes(1)
      expect(textarea).toHaveValue(lyrics)
      expect(screen.getByRole('button', { name: 'Show song title' })).toBeInTheDocument()
    })
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')
    expect(englishRadio).toHaveAttribute('aria-checked', 'false')
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith(lyrics)
    })

    // User switches to English again, then toggles back to Title — mode resets to Auto.
    await user.click(englishRadio)
    expect(englishRadio).toHaveAttribute('aria-checked', 'true')
    tokenizeSpy.mockClear()
    await user.click(screen.getByRole('button', { name: 'Show song title' }))
    expect(textarea).toHaveValue('花鬘')
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')
    expect(englishRadio).toHaveAttribute('aria-checked', 'false')
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith('花鬘')
    })

    // User switches to English again, then toggles back to Lyrics — mode resets to Auto.
    await user.click(englishRadio)
    expect(englishRadio).toHaveAttribute('aria-checked', 'true')
    tokenizeSpy.mockClear()
    await user.click(screen.getByRole('button', { name: 'Show song lyrics' }))
    expect(textarea).toHaveValue(lyrics)
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')
    expect(englishRadio).toHaveAttribute('aria-checked', 'false')
    await waitFor(() => {
      expect(tokenizeSpy).toHaveBeenCalledWith(lyrics)
    })

    // Entering another valid Spotify link resets mode back to Auto and analyzes the new Japanese title.
    await user.click(englishRadio)
    fireEvent.change(textarea, { target: { value: otherLink } })
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')
    expect(englishRadio).toHaveAttribute('aria-checked', 'false')
    await waitFor(() => {
      expect(fetchSpotifyInfoSpy).toHaveBeenCalledTimes(2)
      expect(screen.getByText('夜に駆ける · YOASOBI')).toBeInTheDocument()
      expect(textarea).toHaveValue('夜に駆ける')
      expect(tokenizeSpy).toHaveBeenCalledWith('夜に駆ける')
    })
  })

  it('resets ?m= mode parameter to Auto on initial page load when ?q= is a valid Spotify link', async () => {
    const win = window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    win.happyDOM?.setURL(`http://localhost/analyzer?q=${encodeURIComponent(link.url)}&m=english`)
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })

    renderReader()

    const autoRadio = screen.getByRole('radio', { name: 'Auto' })
    const englishRadio = screen.getByRole('radio', { name: 'English' })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
      expect(tokenizeSpy).toHaveBeenCalledWith('花鬘')
    })
    expect(autoRadio).toHaveAttribute('aria-checked', 'true')
    expect(englishRadio).toHaveAttribute('aria-checked', 'false')
    expect(searchEnglishSpy).not.toHaveBeenCalled()
  })

  it('keeps reader-memoization.test.tsx on the default test timeout without timeout overrides', () => {
    const memoTestPath = path.join(import.meta.dir, 'reader-memoization.test.tsx')
    const sourceText = readFileSync(memoTestPath, 'utf8')
    const sourceFile = ts.createSourceFile(memoTestPath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

    const targetTestName = 'counts source lines rather than grouped rows in the Show more lines button and live-region announcements'
    let foundTargetTest = false
    const timeoutOverrides: string[] = []

    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        const rootName = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
            ? callee.expression.text
            : null

        if (rootName === 'setDefaultTimeout') {
          timeoutOverrides.push(`setDefaultTimeout(${node.arguments.map((arg) => arg.getText(sourceFile)).join(', ')})`)
        } else if (rootName === 'it' || rootName === 'test') {
          const firstArg = node.arguments[0]
          const testName = firstArg && ts.isStringLiteralLike(firstArg) ? firstArg.text : firstArg?.getText(sourceFile) ?? '<unknown>'
          if (testName === targetTestName) {
            foundTargetTest = true
          }
          if (node.arguments.length > 2) {
            timeoutOverrides.push(`${testName}: ${node.arguments[2]!.getText(sourceFile)}`)
          }
        }
      }
      ts.forEachChild(node, visit)
    }

    visit(sourceFile)

    expect(foundTargetTest).toBe(true)
    expect(timeoutOverrides).toEqual([])
  })

  it('restores focus to the textarea when dismissing the Spotify banner while focused', async () => {
    fetchSpotifyInfoSpy.mockResolvedValue({ title: '花鬘', artist: '植田真梨恵' })

    renderReader()

    const textarea = screen.getByLabelText('Text to read')
    fireEvent.change(textarea, { target: { value: link.url } })
    await waitFor(() => {
      expect(screen.getByText('花鬘 · 植田真梨恵')).toBeInTheDocument()
    })

    const dismissButton = screen.getByRole('button', { name: 'Dismiss' })
    dismissButton.focus()
    fireEvent.click(dismissButton)

    await waitFor(() => {
      expect(screen.queryByText('花鬘 · 植田真梨恵')).toBeNull()
      expect(document.activeElement === textarea).toBe(true)
    })
  })
})
