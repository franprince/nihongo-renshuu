import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import type { ReactElement } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { act, fireEvent, render as renderView, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { JapaneseTextarea, setJapaneseTextareaImeLoaderForTests } from '../components/JapaneseTextarea'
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
type PendingConvert = { id: number; convert: string; resolve: (phrases: { reading: string; candidates: string[] }[]) => void }

let pendingConverts: PendingConvert[] = []

class MockTokenizerWorker {
  onmessage: ((event: MessageEvent<WorkerReply>) => void) | null = null

  postMessage(message: { id: number; convert?: string }) {
    if (message.convert !== undefined) {
      pendingConverts.push({
        id: message.id,
        convert: message.convert,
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

  it('preserves textarea element, focus, caret position, and typed text when toggling IME on and off', async () => {
    const user = userEvent.setup()
    function ToggleHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('abc')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme((prev) => !prev)
              ref.current?.focus()
            }}
          >
            Toggle IME
          </button>
        </>
      )
    }

    render(<ToggleHarness />)
    const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
    textarea.focus()
    textarea.setSelectionRange(3, 3)
    expect(document.activeElement).toBe(textarea)

    await user.click(screen.getByRole('button', { name: 'Toggle IME' }))
    const combobox = screen.getByRole('combobox', { name: 'Japanese text' }) as HTMLTextAreaElement
    expect(combobox).toBe(textarea)
    expect(document.activeElement).toBe(textarea)
    expect(textarea.selectionStart).toBe(3)
    expect(textarea.selectionEnd).toBe(3)

    await user.type(textarea, 'ka')
    expect(textarea).toHaveValue('abcか')

    await user.click(screen.getByRole('button', { name: 'Toggle IME' }))
    const plain = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
    expect(plain).toBe(textarea)
    expect(document.activeElement).toBe(textarea)
    expect(plain).toHaveValue('abcか')
    expect(plain).not.toHaveAttribute('role')
    expect(plain).not.toHaveAttribute('aria-expanded')
  })

  it('restores caret position after converting text typed in the middle while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji in the middle of existing text before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      // Resolve the lazy IME module: preloaded "ka" converts to "か" and caret must stay before "後".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前か後')
      })
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      // Continuing to type must insert at the restored caret position rather than jumping to the end.
      await user.keyboard('ki')
      expect(textarea).toHaveValue('前かき後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('converts remaining preloaded romaji and preserves caret after deleting a letter while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeBackspaceHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeBackspaceHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type a complete syllable ("ka") plus an extra letter ("x"), then delete "x" before the lazy IME chunk resolves.
      await user.keyboard('kax')
      expect(textarea).toHaveValue('前kax後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Backspace}')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      // Resolve the lazy IME module: remaining "ka" must still convert to "か" with caret right before "後".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前か後')
      })
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      // Continuing to type must insert at the restored caret position.
      await user.keyboard('ki')
      expect(textarea).toHaveValue('前かき後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('commits preloaded romaji without inserting a newline and preserves caret when Enter is pressed while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeEnterHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeEnterHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji with a trailing "n" and press Enter to commit before the lazy IME chunk resolves.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      // Resolve the lazy IME module: pending "kan" must convert and commit to "かん" with no newline and caret before "後".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前かん後')
      })
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Since the composition was committed, a subsequent Enter inserts a newline at the restored caret position.
      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前かん\n後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves pending Enter commit and inserts a single newline with restored caret when Enter is pressed twice while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeDoubleEnterHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeDoubleEnterHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji with a trailing "n" and press Enter twice before the lazy IME chunk resolves:
      // first Enter commits the pending romaji without inserting a newline; second Enter inserts a single newline.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan\n後')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)

      // Resolve the lazy IME module: "kan" must convert to "かん", preserving the single newline and restoring the caret after it.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前かん\n後')
      })
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type must insert on the new line at the restored caret position.
      await user.keyboard('ki')
      expect(textarea).toHaveValue('前かん\nき後')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('converts both a committed preloaded range and a subsequent preloaded range after double Enter while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeMultiRangeHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeMultiRangeHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type "kan", press Enter twice (commit + single newline), then type "ki" before the lazy IME chunk resolves.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan\n後')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)

      await user.keyboard('ki')
      expect(textarea).toHaveValue('前kan\nki後')
      expect(textarea.selectionStart).toBe(7)
      expect(textarea.selectionEnd).toBe(7)

      // Resolve the lazy IME module: both "kan" -> "かん" and "ki" -> "き" must convert,
      // preserving the single newline and restoring the final caret position right after "き".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前かん\nき後')
      })
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)
      expect(document.querySelector('[data-ime="compose"]')?.textContent).toBe('き')

      // Continuing to type must append at the restored caret position on the second line.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前かん\nきか後')
      expect(textarea.selectionStart).toBe(6)
      expect(textarea.selectionEnd).toBe(6)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('ends pending composition on Escape and inserts a newline with restored caret on Enter while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeEscapeHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeEscapeHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji with a trailing "n", cancel composition with Escape, then press Enter before the lazy IME chunk resolves.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Escape}')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan\n後')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)

      // Resolve the lazy IME module: "ka" converts to "か" while trailing "n" is not finished (matching loaded Escape),
      // the inserted newline is preserved, composition is cleared, and caret is restored after the newline.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前かn\n後')
      })
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type with the loaded controller must insert on the new line and match Escape + Enter behavior.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前かn\nかn後')
      expect(textarea.selectionStart).toBe(6)
      expect(textarea.selectionEnd).toBe(6)

      await user.keyboard('{Escape}{Enter}')
      expect(textarea).toHaveValue('前かn\nかn\n後')
      expect(textarea.selectionStart).toBe(7)
      expect(textarea.selectionEnd).toBe(7)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('ends pending composition on End and inserts a newline with restored caret on Enter while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeEndHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeEndHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji at the end of the text, end composition with End, then press Enter before the lazy IME chunk resolves.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前kan')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{End}')
      expect(textarea).toHaveValue('前kan')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan\n')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)

      // Resolve the lazy IME module: "ka" converts to "か" while trailing "n" is not finished (matching loaded End),
      // the inserted newline is preserved, composition is cleared, and caret is restored after the newline.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前かn\n')
      })
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type with the loaded controller must insert on the new line and match End + Enter behavior.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前かn\nかn')
      expect(textarea.selectionStart).toBe(6)
      expect(textarea.selectionEnd).toBe(6)

      await user.keyboard('{End}{Enter}')
      expect(textarea).toHaveValue('前かn\nかn\n')
      expect(textarea.selectionStart).toBe(7)
      expect(textarea.selectionEnd).toBe(7)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('ends pending composition on mousedown at the end of romaji and inserts a newline with restored caret on Enter while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeMouseDownHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeMouseDownHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji in the middle, click at the end of the romaji, then press Enter before the lazy IME chunk resolves.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.click(textarea)
      textarea.setSelectionRange(4, 4)
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan\n後')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)

      // Resolve the lazy IME module: "ka" converts to "か" while trailing "n" is not finished (matching loaded mousedown),
      // the inserted newline is preserved, composition is cleared, and caret is restored after the newline.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前かn\n後')
      })
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type with the loaded controller must match mousedown + Enter behavior.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前かn\nかn後')
      expect(textarea.selectionStart).toBe(6)
      expect(textarea.selectionEnd).toBe(6)

      await user.click(textarea)
      textarea.setSelectionRange(6, 6)
      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前かn\nかn\n後')
      expect(textarea.selectionStart).toBe(7)
      expect(textarea.selectionEnd).toBe(7)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('ends pending composition on blur and refocus and inserts a newline with restored caret on Enter while the lazy IME chunk is still loading', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeBlurHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
          <button type="button">Outside</button>
        </>
      )
    }

    try {
      render(<DelayedImeBlurHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      const outside = screen.getByRole('button', { name: 'Outside' })
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji in the middle, blur and refocus at the end of the romaji, then press Enter before the lazy IME chunk resolves.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.click(outside)
      expect(document.activeElement).toBe(outside)

      textarea.focus()
      textarea.setSelectionRange(4, 4)
      expect(document.activeElement).toBe(textarea)
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前kan\n後')
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(5)

      // Resolve the lazy IME module: "ka" converts to "か" while trailing "n" is not finished (matching loaded blur),
      // the inserted newline is preserved, composition is cleared, and caret is restored after the newline.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前かn\n後')
      })
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type with the loaded controller must match blur + refocus + Enter behavior.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前かn\nかn後')
      expect(textarea.selectionStart).toBe(6)
      expect(textarea.selectionEnd).toBe(6)

      await user.click(outside)
      expect(document.activeElement).toBe(outside)
      textarea.focus()
      textarea.setSelectionRange(6, 6)
      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('前かn\nかn\n後')
      expect(textarea.selectionStart).toBe(7)
      expect(textarea.selectionEnd).toBe(7)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves a Space kanji conversion request during delayed IME load without inserting a space and opens candidates with restored caret', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeSpaceConvertHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeSpaceConvertHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji with a trailing "n" and press Space before the lazy IME chunk resolves.
      await user.keyboard('kan')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      await user.keyboard(' ')
      expect(textarea).toHaveValue('前kan後')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      // Resolve the lazy IME module: "kan" finishes to "かん" and immediately requests kanji conversion.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前かん後')
        expect(pendingConverts).toHaveLength(1)
      })
      expect(pendingConverts[0]!.convert).toBe('かん')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      act(() => {
        pendingConverts[0]!.resolve([{ reading: 'かん', candidates: ['漢', '感', 'かん'] }])
      })

      const listbox = await screen.findByRole('listbox', { name: 'Conversions' })
      expect(textarea).toHaveValue('前漢後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
      expect(textarea).toHaveAttribute('aria-expanded', 'true')
      expect(textarea).toHaveAttribute('aria-controls', 'ime-candidates')
      expect(textarea).toHaveAttribute('aria-activedescendant', 'ime-candidate-0')
      const options = Array.from(listbox.querySelectorAll('[role="option"]'))
      expect(options.map((o) => o.textContent)).toEqual(['1.漢', '2.感', '3.かん'])
      expect(options[0]).toHaveAttribute('aria-selected', 'true')

      // Stepping to the next candidate with Space and committing with Enter preserves the caret.
      await user.keyboard(' ')
      expect(textarea).toHaveValue('前感後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
      expect(textarea).toHaveAttribute('aria-activedescendant', 'ime-candidate-1')

      await user.keyboard('{Enter}')
      expect(screen.queryByRole('listbox')).toBeNull()
      expect(textarea).toHaveValue('前感後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves an ArrowDown kanji conversion request during delayed IME load without moving the caret and opens candidates with restored caret', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeArrowDownConvertHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前\n後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeArrowDownConvertHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type romaji on line 1 and press ArrowDown before the lazy IME chunk resolves.
      // ArrowDown must be prevented so the caret does not move to line 2.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka\n後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      const arrowDownNotPrevented = fireEvent.keyDown(textarea, { key: 'ArrowDown' })
      expect(arrowDownNotPrevented).toBe(false)
      expect(textarea).toHaveValue('前ka\n後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      // Resolve the lazy IME module: "ka" converts to "か" and immediately requests kanji conversion.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前か\n後')
        expect(pendingConverts).toHaveLength(1)
      })
      expect(pendingConverts[0]!.convert).toBe('か')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      act(() => {
        pendingConverts[0]!.resolve([{ reading: 'か', candidates: ['火', '蚊', 'か'] }])
      })

      const listbox = await screen.findByRole('listbox', { name: 'Conversions' })
      expect(textarea).toHaveValue('前火\n後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
      expect(textarea).toHaveAttribute('aria-expanded', 'true')
      expect(textarea).toHaveAttribute('aria-controls', 'ime-candidates')
      expect(textarea).toHaveAttribute('aria-activedescendant', 'ime-candidate-0')
      const options = Array.from(listbox.querySelectorAll('[role="option"]'))
      expect(options.map((o) => o.textContent)).toEqual(['1.火', '2.蚊', '3.か'])
      expect(options[0]).toHaveAttribute('aria-selected', 'true')

      // Stepping to the next candidate with ArrowDown and committing with Enter keeps the caret on line 1.
      await user.keyboard('{ArrowDown}')
      expect(textarea).toHaveValue('前蚊\n後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
      expect(textarea).toHaveAttribute('aria-activedescendant', 'ime-candidate-1')

      await user.keyboard('{Enter}')
      expect(screen.queryByRole('listbox')).toBeNull()
      expect(textarea).toHaveValue('前蚊\n後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('converts cancelled preloaded romaji to kana and keeps the caret at the start when Home is pressed during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeHomeHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeHomeHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type "ka" and press Home before the lazy IME chunk resolves so the caret moves before the cancelled range.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      const homeNotPrevented = fireEvent.keyDown(textarea, { key: 'Home' })
      expect(homeNotPrevented).toBe(true)
      textarea.setSelectionRange(0, 0)
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)

      // Resolve the lazy IME module: "ka" must still convert to "か" while keeping the caret at 0.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('前か後')
      })
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type must insert kana at the start of the text.
      await user.keyboard('ki')
      expect(textarea).toHaveValue('き前か後')
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves cancelled preloaded romaji and shifts its range when typing before it after Home during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeHomeThenTypeHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeHomeThenTypeHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type "ka", press Home, and type "ki" before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      const homeNotPrevented = fireEvent.keyDown(textarea, { key: 'Home' })
      expect(homeNotPrevented).toBe(true)
      textarea.setSelectionRange(0, 0)
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)

      await user.keyboard('ki')
      expect(textarea).toHaveValue('ki前ka後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      // Resolve the lazy IME module: both "ki" and the shifted cancelled "ka" must convert,
      // leaving the caret right after "き" with active composition on "き".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('き前か後')
      })
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)
      expect(document.querySelector('[data-ime="compose"]')?.textContent).toBe('き')

      // Continuing to type must insert kana immediately after "き".
      await user.keyboard('ka')
      expect(textarea).toHaveValue('きか前か後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves and shifts non-intersecting preloaded romaji ranges when Delete is pressed after Home during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeHomeThenDeleteHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeHomeThenDeleteHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type "ka" between 前 and 後, press Home, and press Delete before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      const homeNotPrevented = fireEvent.keyDown(textarea, { key: 'Home' })
      expect(homeNotPrevented).toBe(true)
      textarea.setSelectionRange(0, 0)
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)

      await user.keyboard('{Delete}')
      expect(textarea).toHaveValue('ka後')
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)

      // Resolve the lazy IME module: the shifted "ka" range must still convert to "か" with the caret at 0.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('か後')
      })
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type must insert kana at the start of the text.
      await user.keyboard('ki')
      expect(textarea).toHaveValue('きか後')
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves and shifts non-intersecting preloaded romaji ranges when pasting before them after Home during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeHomeThenPasteHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeHomeThenPasteHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type "ka" between 前 and 後, press Home, and paste "文" before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      const homeNotPrevented = fireEvent.keyDown(textarea, { key: 'Home' })
      expect(homeNotPrevented).toBe(true)
      textarea.setSelectionRange(0, 0)
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)

      await user.paste('文')
      expect(textarea).toHaveValue('文前ka後')
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Resolve the lazy IME module: the shifted "ka" range must still convert to "か" with the caret after "文".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('文前か後')
      })
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type must insert kana immediately after "文".
      await user.keyboard('ki')
      expect(textarea).toHaveValue('文き前か後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves and shifts non-intersecting preloaded romaji ranges when replacing a selection with romaji during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeSelectionReplaceHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeSelectionReplaceHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type "ka" between 前 and 後, select 前, and replace it with "ki" before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      textarea.setSelectionRange(0, 1)
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(1)

      await user.keyboard('ki')
      expect(textarea).toHaveValue('kika後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      // Resolve the lazy IME module: both "ki" and the preserved "ka" range must convert,
      // yielding "きか後" with the caret right after "き".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('きか後')
      })
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)
      expect(document.querySelector('[data-ime="compose"]')?.textContent).toBe('き')

      // Continuing to type must insert kana immediately after "き".
      await user.keyboard('ku')
      expect(textarea).toHaveValue('きくか後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves and shifts non-intersecting preloaded romaji ranges when replacing a selection with Enter during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeSelectionEnterHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeSelectionEnterHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type "ka" between 前 and 後, select 前, and press Enter before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      textarea.setSelectionRange(0, 1)
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(1)

      await user.keyboard('{Enter}')
      expect(textarea).toHaveValue('\nka後')
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Resolve the lazy IME module: the preserved "ka" range must convert to "か"
      // after the newline, keeping the caret right before "か".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('\nか後')
      })
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type must insert kana immediately before "か".
      await user.keyboard('ki')
      expect(textarea).toHaveValue('\nきか後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves and shifts non-intersecting preloaded romaji ranges when cutting a selection during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeCutHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeCutHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)

      // Type "ka" between 前 and 後, select 前, and cut it before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)

      textarea.setSelectionRange(0, 1)
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(1)

      await user.cut()
      expect(textarea).toHaveValue('ka後')
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)

      // Resolve the lazy IME module: the shifted "ka" range must still convert to "か" with the caret at 0.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('か後')
      })
      expect(textarea.selectionStart).toBe(0)
      expect(textarea.selectionEnd).toBe(0)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type must insert kana at the start of the text.
      await user.keyboard('ki')
      expect(textarea).toHaveValue('きか後')
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('preserves both preceding and shifted following preloaded romaji ranges across cuts during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeMultiRangeCutHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('前後')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeMultiRangeCutHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(1, 1)

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))

      // Type "ka" between 前 and 後, move to start, and type "ki" before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('前ka後')

      fireEvent.keyDown(textarea, { key: 'Home' })
      textarea.setSelectionRange(0, 0)
      await user.keyboard('ki')
      expect(textarea).toHaveValue('ki前ka後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      // Cut 前 between "ki" and "ka", then cut trailing 後 before the lazy IME chunk resolves.
      textarea.setSelectionRange(2, 3)
      await user.cut()
      expect(textarea).toHaveValue('kika後')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      textarea.setSelectionRange(4, 5)
      await user.cut()
      expect(textarea).toHaveValue('kika')
      expect(textarea.selectionStart).toBe(4)
      expect(textarea.selectionEnd).toBe(4)

      // Resolve the lazy IME module: both "ki" and shifted "ka" must convert to "きか" with the caret at 2.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('きか')
      })
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Continuing to type must append kana at the restored caret.
      await user.keyboard('ku')
      expect(textarea).toHaveValue('きかく')
      expect(textarea.selectionStart).toBe(3)
      expect(textarea.selectionEnd).toBe(3)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('discards preloaded romaji ranges when value is replaced externally during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeExternalReplaceHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
          <button
            type="button"
            onClick={() => {
              setValue('watashi')
            }}
          >
            Paste external
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeExternalReplaceHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)

      // Type "ka" while the lazy IME chunk is still loading, then replace the value externally.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('ka')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      await user.click(screen.getByRole('button', { name: 'Paste external' }))
      expect(textarea).toHaveValue('watashi')

      // Resolve the lazy IME module: stale ranges from "ka" must be discarded so "watashi" stays intact.
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      expect(textarea).toHaveValue('watashi')
      expect(document.querySelector('[data-ime="compose"]')).toBeNull()

      // Verify IME mounted and is active without having converted any prefix of "watashi".
      textarea.focus()
      textarea.setSelectionRange(7, 7)
      await user.keyboard('ki')
      expect(textarea).toHaveValue('watashiき')
      expect(textarea.selectionStart).toBe(8)
      expect(textarea.selectionEnd).toBe(8)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
  })

  it('discards stale preloaded ranges when cleared externally and converts newly typed romaji during delayed IME load', async () => {
    const user = userEvent.setup()
    type ImeModule = typeof import('../components/JapaneseTextareaIme')
    let resolveImeModule!: (mod: ImeModule) => void
    const deferredImeModule = new Promise<ImeModule>((resolve) => {
      resolveImeModule = resolve
    })

    setJapaneseTextareaImeLoaderForTests(() => deferredImeModule)

    function DelayedImeExternalClearHarness() {
      const [ime, setIme] = useState(false)
      const [value, setValue] = useState('')
      const ref = useRef<HTMLTextAreaElement>(null)
      return (
        <>
          <JapaneseTextarea
            aria-label="Japanese text"
            value={value}
            onValueChange={setValue}
            ime={ime}
            textareaRef={ref}
          />
          <button
            type="button"
            onClick={() => {
              setIme(true)
              ref.current?.focus()
            }}
          >
            Enable IME
          </button>
          <button
            type="button"
            onClick={() => {
              setValue('')
              ref.current?.focus()
            }}
          >
            Clear external
          </button>
        </>
      )
    }

    try {
      render(<DelayedImeExternalClearHarness />)
      const textarea = screen.getByRole('textbox', { name: 'Japanese text' }) as HTMLTextAreaElement

      await user.click(screen.getByRole('button', { name: 'Enable IME' }))
      expect(document.activeElement).toBe(textarea)

      // Type "ka", clear externally, and type "ki" before the lazy IME chunk resolves.
      await user.keyboard('ka')
      expect(textarea).toHaveValue('ka')

      await user.click(screen.getByRole('button', { name: 'Clear external' }))
      expect(textarea).toHaveValue('')
      expect(document.activeElement).toBe(textarea)

      await user.keyboard('ki')
      expect(textarea).toHaveValue('ki')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)

      // Resolve the lazy IME module: stale "ka" range must be gone so "ki" converts to "き".
      const imeMod = await import('../components/JapaneseTextareaIme')
      await act(async () => {
        resolveImeModule(imeMod)
        await deferredImeModule
      })

      await waitFor(() => {
        expect(textarea).toHaveValue('き')
      })
      expect(textarea.selectionStart).toBe(1)
      expect(textarea.selectionEnd).toBe(1)
      expect(document.querySelector('[data-ime="compose"]')?.textContent).toBe('き')

      await user.keyboard('ku')
      expect(textarea).toHaveValue('きく')
      expect(textarea.selectionStart).toBe(2)
      expect(textarea.selectionEnd).toBe(2)
    } finally {
      setJapaneseTextareaImeLoaderForTests()
    }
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

  it('prefixes collapsed More buttons with +{count} and preserves descriptive expanded labels', async () => {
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
    expect(moreMeanings).toHaveTextContent('+3')
    expect(moreMeanings.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    await user.click(moreMeanings)
    expect(screen.getByRole('button', { name: 'Fewer meanings' })).toBeInTheDocument()

    const moreMatches = screen.getByRole('button', { name: '+2 other dictionary matches' })
    expect(moreMatches).toHaveTextContent('+2')
    await user.click(moreMatches)
    expect(screen.getByRole('button', { name: 'Hide other dictionary matches' })).toBeInTheDocument()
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
