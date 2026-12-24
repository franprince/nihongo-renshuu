import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { IpadicFeatures } from 'kuromoji'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { I18nProvider } from '@/lib/i18n'
import { JapaneseTextarea } from '../components/JapaneseTextarea'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import { resetTokenizerForTests } from '../lib/tokenizer'
import * as translate from '../lib/translate'
import ReaderApp from '../reader-app'
import { vi } from './vi'

function I18nWrapper({ children }: { children: ReactNode }) {
  return <I18nProvider initialLang="en">{children}</I18nProvider>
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

class MockWorker {
  onmessage: ((e: MessageEvent) => void) | null = null
  postMessage(msg: { id: number; type?: string; text?: string }) {
    if (msg.type === 'tokenize' || msg.text) {
      const tokens = [
        makeToken('本', '名詞', 'ホン'),
        makeToken('を', '助詞', 'ヲ', 'を', '格助詞'),
        makeToken('読む', '動詞', 'ヨム', '読む', '自立'),
      ]
      queueMicrotask(() => {
        this.onmessage?.({ data: { id: msg.id, tokens } } as MessageEvent)
      })
      return
    }
    queueMicrotask(() => {
      this.onmessage?.({ data: { id: msg.id } } as MessageEvent)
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

function stubReaderFetch() {
  const coreWords: dictionary.RawWord[] = [
    [['本'], ['ほん'], [[['noun'], ['book'], []]], 1, 'N5'],
    [['読む'], ['よむ'], [[['godan verb'], ['to read'], []]], 1, 'N5'],
  ]
  const coreKanji = [
    ['本', ['book', 'origin'], ['ホン'], ['もと'], 5, 1, 'N5'],
    ['読', ['read'], ['ドク'], ['よ.む'], 14, 2, 'N5'],
  ]
  const meta: dictionary.Meta = { words: 'test-words', kanji: 'test-kanji' }

  vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('words-common.json')) return new Response(JSON.stringify(coreWords))
    if (url.endsWith('kanji.json')) return new Response(JSON.stringify(coreKanji))
    if (url.endsWith('meta.json')) return new Response(JSON.stringify(meta))
    if (url.endsWith('words-rest.json')) return new Response(JSON.stringify([]))
    if (url.endsWith('strokes.json')) return new Response('{}')
    if (url.includes('/api/reader/languages')) {
      return new Response(JSON.stringify({ languages: [], detected: 'EN-US' }))
    }
    return new Response(JSON.stringify({ text: 'Read a book', provider: 'DeepL' }))
  }) as typeof fetch)
}

function makeRect(left: number, bottom: number): DOMRect {
  return {
    left,
    top: bottom - 20,
    right: left + 40,
    bottom,
    width: 40,
    height: 20,
    x: left,
    y: bottom - 20,
    toJSON: () => ({}),
  } as DOMRect
}

function createManualRaf() {
  let nextId = 1
  const callbacks = new Map<number, FrameRequestCallback>()
  const requestSpy = vi.fn((cb: FrameRequestCallback) => {
    const id = nextId++
    callbacks.set(id, cb)
    return id
  })
  const cancelSpy = vi.fn((id: number) => {
    callbacks.delete(id)
  })
  vi.stubGlobal('requestAnimationFrame', requestSpy)
  vi.stubGlobal('cancelAnimationFrame', cancelSpy)
  return {
    requestSpy,
    cancelSpy,
    pendingCount: () => callbacks.size,
    flushAll: () => {
      const entries = Array.from(callbacks.entries())
      callbacks.clear()
      for (const [, cb] of entries) {
        cb(16)
      }
    },
  }
}

function TextareaHarness({
  initialIme = true,
  withContainers = false,
}: {
  initialIme?: boolean
  withContainers?: boolean
}) {
  const [value, setValue] = useState('')
  const [ime, setIme] = useState(initialIme)
  const [unrelatedCount, setUnrelatedCount] = useState(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const handleValueChange = useCallback((next: string) => setValue(next), [])

  const textarea = (
    <JapaneseTextarea
      aria-label="IME input"
      value={value}
      onValueChange={handleValueChange}
      ime={ime}
      textareaRef={textareaRef}
    />
  )

  return (
    <div>
      <button type="button" onClick={() => setUnrelatedCount((c) => c + 1)}>
        Unrelated ({unrelatedCount})
      </button>
      <button type="button" onClick={() => setIme((v) => !v)}>
        Toggle IME
      </button>
      {withContainers ? (
        <div>
          <div data-testid="ancestor-scroll">{textarea}</div>
          <aside data-testid="sibling-scroll">Kanji panel</aside>
        </div>
      ) : (
        textarea
      )}
    </div>
  )
}

describe('JapaneseTextarea scroll coalescing, syncScroll, and memoization', () => {
  beforeEach(() => {
    dictionary.resetDictionary()
    languages.resetLanguageCacheForTests()
    translate.resetTranslateCacheForTests()
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/analyzer')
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

  it('registers passive scroll/resize listeners once across N keystrokes and cleans up on close', async () => {
    const user = userEvent.setup()
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    render(<TextareaHarness />, { wrapper: I18nWrapper })
    const textarea = screen.getByRole('combobox', { name: 'IME input' })

    addSpy.mockClear()
    removeSpy.mockClear()

    // Type 10 kana (20 romaji keystrokes) while IME hint remains open
    await user.click(textarea)
    await user.type(textarea, 'kakikukekokakikukeko')

    expect(textarea).toHaveValue('かきくけこかきくけこ')

    const scrollAdds = addSpy.mock.calls.filter(([type]) => type === 'scroll')
    const resizeAdds = addSpy.mock.calls.filter(([type]) => type === 'resize')
    const scrollRemoves = removeSpy.mock.calls.filter(([type]) => type === 'scroll')
    const resizeRemoves = removeSpy.mock.calls.filter(([type]) => type === 'resize')

    // Single listener attachment across all 20 keystrokes (O(1) instead of O(N))
    expect(scrollAdds).toHaveLength(1)
    expect(resizeAdds).toHaveLength(1)
    expect(scrollRemoves).toHaveLength(0)
    expect(resizeRemoves).toHaveLength(0)

    // Verify passive listener options
    expect(scrollAdds[0]?.[2]).toEqual({ capture: true, passive: true })
    expect(resizeAdds[0]?.[2]).toEqual({ passive: true })

    // Committing with Enter closes the popup and detaches both listeners cleanly
    fireEvent.keyDown(textarea, { key: 'Enter' })

    const finalScrollRemoves = removeSpy.mock.calls.filter(([type]) => type === 'scroll')
    const finalResizeRemoves = removeSpy.mock.calls.filter(([type]) => type === 'resize')
    expect(finalScrollRemoves).toHaveLength(1)
    expect(finalScrollRemoves[0]?.[2]).toEqual({ capture: true })
    expect(finalResizeRemoves).toHaveLength(1)
  })

  it('coalesces burst scroll and resize events into one rAF and one getClientRects() read', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    let currentRect = makeRect(40, 100)
    const getClientRectsSpy = vi
      .spyOn(Element.prototype, 'getClientRects')
      .mockImplementation(() => [currentRect] as unknown as DOMRectList)

    render(<TextareaHarness />, { wrapper: I18nWrapper })
    const textarea = screen.getByRole('combobox', { name: 'IME input' })

    await user.click(textarea)
    await user.type(textarea, 'ka')

    const hintButton = document.querySelector('.ime-hint') as HTMLButtonElement | null
    expect(hintButton).not.toBeNull()
    expect(hintButton?.style.left).toBe('40px')
    expect(hintButton?.style.top).toBe('104px')

    // Clear initial placement counts before burst
    getClientRectsSpy.mockClear()
    raf.requestSpy.mockClear()
    currentRect = makeRect(88, 160)

    // Dispatch 20 scroll events and 5 resize events within one frame
    act(() => {
      for (let i = 0; i < 20; i++) {
        window.dispatchEvent(new Event('scroll'))
      }
      for (let i = 0; i < 5; i++) {
        window.dispatchEvent(new Event('resize'))
      }
    })

    // Zero synchronous layout reads during the burst; only 1 frame queued
    expect(raf.requestSpy).toHaveBeenCalledTimes(1)
    expect(getClientRectsSpy).toHaveBeenCalledTimes(0)

    // Flushing the single frame performs exactly 1 getClientRects() read and updates popup coordinates
    act(() => {
      raf.flushAll()
    })

    expect(getClientRectsSpy).toHaveBeenCalledTimes(1)
    expect(hintButton?.style.left).toBe('88px')
    expect(hintButton?.style.top).toBe('164px')
  })

  it('ignores sibling container scroll events and handles window, document, documentElement, ancestor, and textarea scrolls', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    const getClientRectsSpy = vi
      .spyOn(Element.prototype, 'getClientRects')
      .mockImplementation(() => [makeRect(32, 90)] as unknown as DOMRectList)

    render(<TextareaHarness withContainers />, { wrapper: I18nWrapper })
    const textarea = screen.getByRole('combobox', { name: 'IME input' })
    const ancestor = screen.getByTestId('ancestor-scroll')
    const sibling = screen.getByTestId('sibling-scroll')

    await user.click(textarea)
    await user.type(textarea, 'ka')

    getClientRectsSpy.mockClear()
    raf.requestSpy.mockClear()

    // Scrolling an unrelated sibling container (e.g. Kanji side panel) must be ignored
    act(() => {
      sibling.dispatchEvent(new Event('scroll', { bubbles: false }))
      sibling.dispatchEvent(new Event('scroll', { bubbles: false }))
    })
    expect(raf.requestSpy).toHaveBeenCalledTimes(0)
    expect(getClientRectsSpy).toHaveBeenCalledTimes(0)

    // Relevant targets each schedule a frame and measure on flush
    const relevantTargets: EventTarget[] = [
      window,
      document,
      document.documentElement,
      ancestor,
      textarea,
    ]
    for (const target of relevantTargets) {
      raf.requestSpy.mockClear()
      getClientRectsSpy.mockClear()

      act(() => {
        target.dispatchEvent(new Event('scroll', { bubbles: false }))
      })
      expect(raf.requestSpy).toHaveBeenCalledTimes(1)

      act(() => {
        raf.flushAll()
      })
      expect(getClientRectsSpy).toHaveBeenCalledTimes(1)
    }
  })

  it('cancels a pending requestAnimationFrame when IME closes or component unmounts', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()

    const { unmount } = render(<TextareaHarness />, { wrapper: I18nWrapper })
    const textarea = screen.getByRole('combobox', { name: 'IME input' })

    await user.click(textarea)
    await user.type(textarea, 'ka')

    // Queue a frame via scroll, then close IME by committing with Enter
    act(() => {
      window.dispatchEvent(new Event('scroll'))
    })
    expect(raf.pendingCount()).toBe(1)
    const firstFrameId = raf.requestSpy.mock.results[0]?.value as number

    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(raf.cancelSpy).toHaveBeenCalledWith(firstFrameId)
    expect(raf.pendingCount()).toBe(0)

    // Re-open IME, queue another frame, then unmount
    await user.type(textarea, 'ki')
    raf.cancelSpy.mockClear()
    act(() => {
      window.dispatchEvent(new Event('scroll'))
    })
    expect(raf.pendingCount()).toBe(1)

    unmount()
    expect(raf.cancelSpy).toHaveBeenCalledTimes(1)
    expect(raf.pendingCount()).toBe(0)
  })

  it('runs syncScroll before place() measures marked.current and skips redundant scrollTop writes', async () => {
    const user = userEvent.setup()
    const events: string[] = []
    let overlayScrollTop = 0
    let scrollTopWrites = 0

    const getClientRectsSpy = vi
      .spyOn(Element.prototype, 'getClientRects')
      .mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) {
          events.push('getClientRects')
        }
        return [makeRect(24, 72)] as unknown as DOMRectList
      })

    render(<TextareaHarness />, { wrapper: I18nWrapper })
    const textarea = screen.getByRole('combobox', { name: 'IME input' }) as HTMLTextAreaElement

    await user.click(textarea)
    await user.type(textarea, 'k')

    // Overlay is now mounted for pending romaji ('k'); instrument overlay.scrollTop
    const overlay = document.querySelector('.ime-overlay') as HTMLDivElement | null
    expect(overlay).not.toBeNull()
    Object.defineProperty(overlay!, 'scrollTop', {
      configurable: true,
      get: () => overlayScrollTop,
      set: (next: number) => {
        scrollTopWrites += 1
        overlayScrollTop = next
        events.push(`overlay.scrollTop=${next}`)
      },
    })

    // Simulate textarea scrolled to 42px before typing 'a' (which produces 'か' and opens the hint)
    textarea.scrollTop = 42
    events.length = 0
    scrollTopWrites = 0
    getClientRectsSpy.mockClear()

    await user.keyboard('a')

    // syncScroll must update overlay.scrollTop BEFORE place() calls getClientRects()
    expect(scrollTopWrites).toBe(1)
    expect(events).toEqual(['overlay.scrollTop=42', 'getClientRects'])

    // Typing another character while textarea.scrollTop stays at 42 must NOT write overlay.scrollTop again
    scrollTopWrites = 0
    await user.keyboard('ki')
    expect(scrollTopWrites).toBe(0)
    expect(overlayScrollTop).toBe(42)
  })

  it('memoizes JapaneseTextarea with displayName and skips re-renders on unrelated parent and ReaderApp state updates', async () => {
    expect(JapaneseTextarea.displayName).toBe('JapaneseTextarea')

    const textareaRenderSpy = vi.spyOn(
      JapaneseTextarea as unknown as { type: (...args: unknown[]) => unknown },
      'type',
    )

    // 1. Standalone parent harness: unrelated state updates skip JapaneseTextarea
    const { unmount } = render(<TextareaHarness />, { wrapper: I18nWrapper })
    expect(textareaRenderSpy).toHaveBeenCalledTimes(1)
    textareaRenderSpy.mockClear()

    const unrelatedBtn = screen.getByRole('button', { name: /Unrelated/ })
    for (let i = 0; i < 5; i++) {
      fireEvent.click(unrelatedBtn)
    }
    expect(unrelatedBtn).toHaveTextContent('Unrelated (5)')
    expect(textareaRenderSpy).toHaveBeenCalledTimes(0)

    // Changing ime prop does re-render JapaneseTextarea (including derived-state reset for wasOn)
    fireEvent.click(screen.getByRole('button', { name: 'Toggle IME' }))
    expect(textareaRenderSpy.mock.calls.length).toBeGreaterThanOrEqual(1)

    unmount()
    textareaRenderSpy.mockClear()

    // 2. Inside ReaderApp: selecting a word updates ReaderApp state without re-rendering JapaneseTextarea
    stubReaderFetch()
    window.history.replaceState(null, '', `/?q=${encodeURIComponent('本を読む')}`)
    render(<ReaderApp title="Reader" />, { wrapper: I18nWrapper })

    await screen.findByRole('heading', { name: 'Words' })
    await screen.findByRole('complementary', { name: 'Kanji' })

    textareaRenderSpy.mockClear()

    const wordButtons = screen
      .getAllByRole('button', { pressed: false })
      .filter((b) => b.textContent?.includes('yomu'))
    expect(wordButtons.length).toBeGreaterThan(0)

    await act(async () => {
      fireEvent.click(wordButtons[0]!)
    })

    expect(textareaRenderSpy).toHaveBeenCalledTimes(0)
  })
})
