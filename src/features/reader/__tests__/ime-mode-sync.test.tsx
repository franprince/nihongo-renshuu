import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import en from '@/locales/reader/en.json'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { renderToString } from 'react-dom/server'
import { hydrateRoot, type Root } from 'react-dom/client'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import { READER_STORAGE_KEYS } from '../lib/storage'
import * as tokenizer from '../lib/tokenizer'
import ReaderApp from '../reader-app'
import { vi } from './vi'

function setUrl(url: string) {
  const win = window as unknown as { happyDOM?: { setURL: (next: string) => void } }
  win.happyDOM?.setURL(url)
}

function spyOnLocalStorageSetItem() {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const backing = globalThis.localStorage
  const calls: Array<[string, string]> = []
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      if (prop === 'setItem') {
        return (key: string, value: string) => {
          calls.push([String(key), String(value)])
          return target.setItem(key, value)
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  Object.defineProperty(globalThis, 'localStorage', {
    value: proxy,
    writable: true,
    enumerable: true,
    configurable: true,
  })
  return {
    calls,
    restore() {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor)
      }
    },
  }
}

function renderReader() {
  return render(
    <LiveAnnouncerProvider>
      <I18nProvider initialLang="en">
        <ReaderApp title={en['reader.title']} />
      </I18nProvider>
    </LiveAnnouncerProvider>,
  )
}

function mockReaderDependencies() {
  const loadCore = spyOn(dictionary, 'loadCore').mockResolvedValue({
    words: 'JMdict common',
    kanji: 'KANJIDIC2',
    restCount: 0,
  })
  const loadRest = spyOn(dictionary, 'loadRest').mockResolvedValue(0)
  const searchEnglish = spyOn(dictionary, 'searchEnglishAsync').mockResolvedValue([])
  const warmUp = spyOn(tokenizer, 'warmUp').mockResolvedValue(undefined)
  const prepareConversion = spyOn(tokenizer, 'prepareConversion').mockResolvedValue(undefined)
  const convertKana = spyOn(tokenizer, 'convertKana').mockResolvedValue([
    { reading: 'ねこ', candidates: ['猫', 'ねこ'] },
  ])
  const detectLanguages = spyOn(languages, 'detectLanguages').mockResolvedValue({
    languages: [],
    detected: 'EN-US',
    translationConfigured: false,
  })
  return {
    loadCore,
    loadRest,
    searchEnglish,
    warmUp,
    prepareConversion,
    convertKana,
    detectLanguages,
  }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setUrl('http://localhost:3000/analyzer')
  dictionary.resetDictionary()
  tokenizer.resetTokenizerForTests()
  languages.resetLanguageCacheForTests()
})

afterEach(() => {
  cleanup()
  dictionary.resetDictionary()
  tokenizer.resetTokenizerForTests()
  languages.resetLanguageCacheForTests()
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Kana IME behavior in English and Romaji modes', () => {
  for (const targetMode of ['English', 'Romaji'] as const) {
    it(`suspends Kana IME, hides the inline hint, preserves saved preference, leaves Latin keystrokes unconverted in ${targetMode}, and restores IME in Auto and Japanese modes`, async () => {
      mockReaderDependencies()
      const user = userEvent.setup()

      renderReader()

      const imeButton = screen.getByRole('button', { name: en['reader.ime.label'] })
      const textarea = screen.getByLabelText(en['reader.inputLabel']) as HTMLTextAreaElement

      await user.click(imeButton)
      expect(imeButton).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByText(en['reader.ime.instructions'])).toBeInTheDocument()

      // Verify Kana IME converts Latin keystrokes while active.
      await user.type(textarea, 'neko')
      expect(textarea.value).toBe('ねこ')

      // Switch to English or Romaji mode.
      await user.click(screen.getByRole('radio', { name: new RegExp(`^${targetMode}$`, 'i') }))

      expect(imeButton).toHaveAttribute('aria-pressed', 'false')
      expect(screen.queryByText(en['reader.ime.instructions'])).toBeNull()
      // Saved preference must remain intact instead of being overwritten with false.
      expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(true)
      // Existing text stays intact.
      expect(textarea.value).toBe('ねこ')

      // Subsequent Latin keystrokes must not convert to kana.
      await user.click(textarea)
      await user.type(textarea, ' cat')
      expect(textarea.value).toBe('ねこ cat')

      // Returning to Japanese mode restores Kana IME automatically.
      await user.click(screen.getByRole('radio', { name: /^Japanese$/i }))
      expect(imeButton).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByText(en['reader.ime.instructions'])).toBeInTheDocument()

      // Suspend again and verify returning to Auto mode also restores Kana IME.
      await user.click(screen.getByRole('radio', { name: new RegExp(`^${targetMode}$`, 'i') }))
      expect(imeButton).toHaveAttribute('aria-pressed', 'false')

      await user.click(screen.getByRole('radio', { name: /^Auto$/i }))
      expect(imeButton).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByText(en['reader.ime.instructions'])).toBeInTheDocument()
      await user.click(textarea)
      await user.type(textarea, 'inu')
      expect(textarea.value).toBe('ねこ catいぬ')
    })
  }

  it('dismisses an active candidate popup and keeps entered text intact when switching to English or Romaji', async () => {
    mockReaderDependencies()
    const user = userEvent.setup()

    renderReader()

    const imeButton = screen.getByRole('button', { name: en['reader.ime.label'] })
    const textarea = screen.getByLabelText(en['reader.inputLabel']) as HTMLTextAreaElement

    await user.click(imeButton)
    await user.type(textarea, 'neko')
    expect(textarea.value).toBe('ねこ')

    // Trigger conversion popup with Space.
    await user.keyboard(' ')
    await waitFor(() => {
      expect(screen.getByRole('listbox', { name: en['reader.ime.conversions'] })).toBeInTheDocument()
    })
    expect(textarea.value).toBe('猫')

    // Switch to English mode without manually committing first (fireEvent.click avoids blur-only masking).
    fireEvent.click(screen.getByRole('radio', { name: /^English$/i }))

    expect(imeButton).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('listbox', { name: en['reader.ime.conversions'] })).toBeNull()
    expect(textarea.value).toBe('猫')
  })

  it('invalidates an in-flight conversion when switching to English so a late resolution does not overwrite edited text or reopen candidates after re-enabling IME', async () => {
    const deps = mockReaderDependencies()
    let resolveConversion: ((phrases: Array<{ reading: string; candidates: string[] }>) => void) | undefined
    deps.convertKana.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConversion = resolve
        }),
    )
    const user = userEvent.setup()

    renderReader()

    const imeButton = screen.getByRole('button', { name: en['reader.ime.label'] })
    const textarea = screen.getByLabelText(en['reader.inputLabel']) as HTMLTextAreaElement

    await user.click(imeButton)
    await user.type(textarea, 'neko')
    expect(textarea.value).toBe('ねこ')

    // Start an in-flight conversion that stays pending.
    await user.keyboard(' ')
    expect(deps.convertKana).toHaveBeenCalledWith('ねこ')
    expect(resolveConversion).toBeDefined()

    // Switch to English without triggering blur on the textarea.
    fireEvent.click(screen.getByRole('radio', { name: /^English$/i }))
    expect(imeButton).toHaveAttribute('aria-pressed', 'false')

    // Edit the text while IME is off in English mode.
    await user.type(textarea, ' cat')
    expect(textarea.value).toBe('ねこ cat')

    // Re-enable Kana IME before the stale conversion resolves.
    await user.click(imeButton)
    expect(imeButton).toHaveAttribute('aria-pressed', 'true')

    // Resolve the stale conversion promise; it must be ignored.
    await act(async () => {
      resolveConversion?.([{ reading: 'ねこ', candidates: ['猫', 'ねこ'] }])
      await Promise.resolve()
    })

    expect(textarea.value).toBe('ねこ cat')
    expect(screen.queryByRole('listbox', { name: en['reader.ime.conversions'] })).toBeNull()
  })

  it('preserves saved Kana IME preference across reload after switching to English or Romaji, while explicit off toggles persist', async () => {
    mockReaderDependencies()
    const user = userEvent.setup()

    const first = renderReader()

    await user.click(screen.getByRole('button', { name: en['reader.ime.label'] }))
    expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(true)

    await user.click(screen.getByRole('radio', { name: /^Romaji$/i }))
    expect(screen.getByRole('button', { name: en['reader.ime.label'] })).toHaveAttribute('aria-pressed', 'false')
    expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(true)

    first.unmount()

    // Remount on default /analyzer route (simulating reload) -> saved preference restores IME.
    const second = renderReader()
    const secondImeButton = screen.getByRole('button', { name: en['reader.ime.label'] })
    expect(secondImeButton).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(en['reader.ime.instructions'])).toBeInTheDocument()

    // Explicitly toggling Kana IME off persists false across reload.
    await user.click(secondImeButton)
    expect(secondImeButton).toHaveAttribute('aria-pressed', 'false')
    expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(false)

    second.unmount()

    renderReader()
    expect(screen.getByRole('button', { name: en['reader.ime.label'] })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByText(en['reader.ime.instructions'])).toBeNull()
  })

  for (const modeParam of ['english', 'romaji'] as const) {
    it(`loads /analyzer?m=${modeParam} with Kana IME off and performs 0 localStorage writes even when saved preference is true`, async () => {
      const deps = mockReaderDependencies()
      localStorage.setItem(READER_STORAGE_KEYS.ime, JSON.stringify(true))
      sessionStorage.setItem(
        'reader-cache-languages',
        JSON.stringify({ configured: true, languages: languages.FALLBACK_LANGUAGES }),
      )
      sessionStorage.setItem('reader-cache-locale', JSON.stringify({ country: 'US' }))

      const ui = (
        <LiveAnnouncerProvider>
          <I18nProvider initialLang="en">
            <ReaderApp title={en['reader.title']} />
          </I18nProvider>
        </LiveAnnouncerProvider>
      )

      const ssrHtml = renderToString(ui)
      window.history.replaceState(null, '', `/analyzer?m=${modeParam}`)

      const container = document.createElement('div')
      container.innerHTML = ssrHtml
      document.body.appendChild(container)

      const storageSpy = spyOnLocalStorageSetItem()
      const errors: unknown[] = []
      let root!: Root
      try {
        await act(async () => {
          root = hydrateRoot(container, ui, {
            onRecoverableError: (err) => errors.push(err),
          })
        })

        const imeButton = Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes(en['reader.ime.label']),
        )
        expect(imeButton?.getAttribute('aria-pressed')).toBe('false')
        expect(container.textContent).not.toContain(en['reader.ime.instructions'])
        expect(errors).toEqual([])
        expect(storageSpy.calls).toEqual([])
        // Saved storage remains untouched during initial load.
        expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(true)

        if (modeParam === 'english') {
          expect(deps.warmUp).not.toHaveBeenCalled()
          expect(deps.prepareConversion).not.toHaveBeenCalled()
        }

        // Latin keystrokes stay unconverted.
        const textarea = container.querySelector('textarea') as HTMLTextAreaElement
        const user = userEvent.setup()
        await user.click(textarea)
        await user.type(textarea, 'neko')
        expect(textarea.value).toBe('neko')
      } finally {
        storageSpy.restore()
        act(() => root?.unmount())
        container.remove()
      }
    })
  }

  it('does not preload Japanese tokenizer or IME conversion assets on a direct English query URL with saved Kana IME on', async () => {
    localStorage.setItem(READER_STORAGE_KEYS.ime, JSON.stringify(true))
    setUrl('http://localhost:3000/analyzer?q=remember&m=english')
    const deps = mockReaderDependencies()

    renderReader()

    await waitFor(() => {
      expect(deps.loadCore).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByRole('button', { name: en['reader.ime.label'] })).toHaveAttribute('aria-pressed', 'false')
    expect(deps.warmUp).not.toHaveBeenCalled()
    expect(deps.prepareConversion).not.toHaveBeenCalled()
  })

  for (const modeName of ['English', 'Romaji'] as const) {
    it(`re-enables Kana IME, switches mode back to Auto, and saves preference when clicking Kana IME in ${modeName} mode`, async () => {
      mockReaderDependencies()
      const user = userEvent.setup()

      renderReader()

      const autoRadio = screen.getByRole('radio', { name: /^Auto$/i })
      const modeRadio = screen.getByRole('radio', { name: new RegExp(`^${modeName}$`, 'i') })
      const imeButton = screen.getByRole('button', { name: en['reader.ime.label'] })

      await user.click(modeRadio)
      expect(modeRadio).toHaveAttribute('aria-checked', 'true')
      expect(imeButton).toHaveAttribute('aria-pressed', 'false')

      await user.click(imeButton)
      expect(imeButton).toHaveAttribute('aria-pressed', 'true')
      expect(autoRadio).toHaveAttribute('aria-checked', 'true')
      expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(true)
    })

    it(`activates Kana IME and switches to Auto instead of disabling preference when clicking Kana IME while suspended in ${modeName} mode`, async () => {
      mockReaderDependencies()
      const user = userEvent.setup()

      renderReader()

      const autoRadio = screen.getByRole('radio', { name: /^Auto$/i })
      const modeRadio = screen.getByRole('radio', { name: new RegExp(`^${modeName}$`, 'i') })
      const imeButton = screen.getByRole('button', { name: en['reader.ime.label'] })

      // Turn Kana IME on, then suspend it via English or Romaji mode.
      await user.click(imeButton)
      expect(imeButton).toHaveAttribute('aria-pressed', 'true')
      await user.click(modeRadio)
      expect(modeRadio).toHaveAttribute('aria-checked', 'true')
      expect(imeButton).toHaveAttribute('aria-pressed', 'false')
      expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(true)

      // Clicking Kana IME while suspended should switch to Auto and activate IME rather than toggling preference off.
      await user.click(imeButton)
      expect(imeButton).toHaveAttribute('aria-pressed', 'true')
      expect(autoRadio).toHaveAttribute('aria-checked', 'true')
      expect(JSON.parse(localStorage.getItem(READER_STORAGE_KEYS.ime) ?? 'null')).toBe(true)
    })
  }
})
