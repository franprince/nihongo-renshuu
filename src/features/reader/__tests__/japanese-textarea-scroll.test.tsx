import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { IpadicFeatures } from 'kuromoji'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import { JapaneseTextarea } from '../components/JapaneseTextarea'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import * as tokenizer from '../lib/tokenizer'
import { resetTokenizerForTests } from '../lib/tokenizer'
import * as translate from '../lib/translate'
import ReaderApp from '../reader-app'
import { vi } from './vi'

function I18nWrapper({ children }: { children: ReactNode }) {
  return (
    <LiveAnnouncerProvider>
      <I18nProvider initialLang="en">{children}</I18nProvider>
    </LiveAnnouncerProvider>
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

class MockWorker {
  onmessage: ((e: MessageEvent) => void) | null = null
  postMessage(msg: { id: number; type?: string; text?: string; convert?: string }) {
    if (msg.convert) {
      const phrases = [
        {
          reading: msg.convert,
          candidates: ['図書館', 'としょかん', '図書室', '図書', '都市間', '図書館員', '図書館学', '図書券', 'トショカン', '図書館長'],
        },
      ]
      queueMicrotask(() => {
        this.onmessage?.({ data: { id: msg.id, phrases } } as MessageEvent)
      })
      return
    }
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

function makeRect(left: number, bottom: number, width = 40, height = 20): DOMRect {
  return {
    left,
    top: bottom - height,
    right: left + width,
    bottom,
    width,
    height,
    x: left,
    y: bottom - height,
    toJSON: () => ({}),
  } as DOMRect
}

function createMockVisualViewport(initial: {
  width: number
  height: number
  offsetLeft?: number
  offsetTop?: number
}) {
  const target = new EventTarget()
  const addEventListener = vi.fn((type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions | boolean) => {
    target.addEventListener(type, listener, options)
  })
  const removeEventListener = vi.fn((type: string, listener: EventListenerOrEventListenerObject, options?: EventListenerOptions | boolean) => {
    target.removeEventListener(type, listener, options)
  })
  const vv = {
    width: initial.width,
    height: initial.height,
    offsetLeft: initial.offsetLeft ?? 0,
    offsetTop: initial.offsetTop ?? 0,
    scale: 1,
    pageLeft: initial.offsetLeft ?? 0,
    pageTop: initial.offsetTop ?? 0,
    addEventListener,
    removeEventListener,
    dispatchEvent: (event: Event) => target.dispatchEvent(event),
  }
  return { vv, addEventListener, removeEventListener }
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

  it('places candidate popup below caret when space allows and flips above when bottom space is too small', async () => {
    const user = userEvent.setup()
    const originalVisualViewport = window.visualViewport
    const { vv } = createMockVisualViewport({ width: 1024, height: 700 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      let caretRect = makeRect(120, 140) // top=120, bottom=140 -> plenty of space below
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('ime-candidates')) return makeRect(0, 320, 176, 320)
        if (this.classList.contains('ime-hint')) return makeRect(0, 28, 160, 28)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 680, 800, 600)
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'toshokan')
      await user.keyboard(' ')

      const listbox = await screen.findByRole('listbox')
      const popup = listbox.closest('.ime-candidates') as HTMLDivElement | null
      expect(popup).not.toBeNull()
      // Fits below: rect.bottom (140) + 4 = 144
      expect(popup?.style.left).toBe('120px')
      expect(popup?.style.top).toBe('144px')

      // Move caret near bottom (top=580, bottom=600) -> spaceBelow=88 < 320, spaceAbove=568 > 88 -> flips above
      caretRect = makeRect(120, 600)
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20))
      })

      // Flipped above: rect.top (580) - 320 - 4 = 256
      expect(popup?.style.top).toBe('256px')
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })

  it('clamps popup vertically inside 8px margins when neither above nor below fits completely', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    const originalVisualViewport = window.visualViewport
    const { vv } = createMockVisualViewport({ width: 800, height: 360 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      // Caret near bottom of a 360px viewport: top=260, bottom=280, popup height=300
      // spaceBelow = 360 - 8 - 284 = 68 < 300; spaceAbove = 260 - 4 - 8 = 248 > 68
      // aboveTop = 260 - 300 - 4 = -44 -> clamps to minTop = 8
      let caretRect = makeRect(80, 280)
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('ime-candidates')) return makeRect(0, 300, 176, 300)
        if (this.classList.contains('ime-hint')) return makeRect(0, 28, 160, 28)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 340, 700, 320)
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'toshokan')
      await user.keyboard(' ')

      const listbox = await screen.findByRole('listbox')
      const popup = listbox.closest('.ime-candidates') as HTMLDivElement | null
      expect(popup?.style.top).toBe('8px')

      // Caret near top of 360px viewport: top=40, bottom=60, popup height=300
      // spaceBelow = 360 - 8 - 64 = 288 < 300; spaceAbove = 40 - 4 - 8 = 28 < 288
      // stays below (rawTop = 64), clamped to maxTop = 360 - 300 - 8 = 52
      caretRect = makeRect(80, 60)
      act(() => {
        vv.dispatchEvent(new Event('resize'))
        raf.flushAll()
      })
      expect(popup?.style.top).toBe('52px')
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })

  it('tracks window.visualViewport resize and scroll with passive listeners and removes them on close', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    const originalVisualViewport = window.visualViewport
    const { vv, addEventListener, removeEventListener } = createMockVisualViewport({ width: 390, height: 600 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      const caretRect = makeRect(40, 320) // top=300, bottom=320
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('ime-hint')) return makeRect(0, 32, 160, 32)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 500, 360, 480)
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'ka')

      const hint = document.querySelector('.ime-hint') as HTMLButtonElement | null
      expect(hint).not.toBeNull()
      expect(hint?.style.top).toBe('324px')

      const vvResizeAdds = addEventListener.mock.calls.filter(([type]) => type === 'resize')
      const vvScrollAdds = addEventListener.mock.calls.filter(([type]) => type === 'scroll')
      expect(vvResizeAdds).toHaveLength(1)
      expect(vvScrollAdds).toHaveLength(1)
      expect(vvResizeAdds[0]?.[2]).toEqual({ passive: true })
      expect(vvScrollAdds[0]?.[2]).toEqual({ passive: true })

      // Simulate virtual keyboard shrinking visualViewport height to 340px
      vv.height = 340
      act(() => {
        vv.dispatchEvent(new Event('resize'))
        raf.flushAll()
      })
      // spaceBelow = 340 - 8 - 324 = 8 < 32, spaceAbove = 300 - 4 - 8 = 288 > 8 -> flips above: 300 - 32 - 4 = 264
      expect(hint?.style.top).toBe('264px')

      // Simulate visualViewport scroll offset change
      vv.offsetTop = 20
      act(() => {
        vv.dispatchEvent(new Event('scroll'))
        raf.flushAll()
      })
      expect(hint?.style.top).toBe('264px')

      // Commit closes IME and detaches both visualViewport listeners
      fireEvent.keyDown(textarea, { key: 'Enter' })
      expect(removeEventListener.mock.calls.filter(([type]) => type === 'resize')).toHaveLength(1)
      expect(removeEventListener.mock.calls.filter(([type]) => type === 'scroll')).toHaveLength(1)
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })

  it('clamps .ime-hint horizontally using its measured width instead of POPUP_WIDTH', async () => {
    const user = userEvent.setup()
    const originalVisualViewport = window.visualViewport
    const { vv } = createMockVisualViewport({ width: 320, height: 600 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      const caretRect = makeRect(200, 120)
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        // Wide localized hint (240px > POPUP_WIDTH 176px)
        if (this.classList.contains('ime-hint')) return makeRect(0, 28, 240, 28)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 300, 300, 280)
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'ka')

      const hint = document.querySelector('.ime-hint') as HTMLButtonElement | null
      expect(hint).not.toBeNull()
      // Clamped with measured 240px width: 320 - 240 - 8 = 72 (not 320 - 176 - 8 = 136)
      expect(hint?.style.left).toBe('72px')
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })

  it('hides the popup when the marked span scrolls completely outside a non-zero-height textarea', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    let caretRect = makeRect(40, 140) // inside textarea [80, 240]

    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
      return [] as unknown as DOMRectList
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('ime-hint')) return makeRect(0, 28, 160, 28)
      if (this.tagName === 'TEXTAREA') return makeRect(0, 240, 500, 160) // top=80, bottom=240
      return makeRect(0, 0, 0, 0)
    })

    render(<TextareaHarness />, { wrapper: I18nWrapper })
    const textarea = screen.getByRole('combobox', { name: 'IME input' })

    await user.click(textarea)
    await user.type(textarea, 'ka')

    expect(document.querySelector('.ime-hint')).not.toBeNull()

    // Scroll caret completely above textarea top (bottom=70 <= textarea.top=80)
    caretRect = makeRect(40, 70)
    act(() => {
      textarea.dispatchEvent(new Event('scroll', { bubbles: false }))
      raf.flushAll()
    })
    expect(document.querySelector('.ime-hint')).toBeNull()

    // Scroll caret back inside textarea bounds -> popup reappears
    caretRect = makeRect(40, 150)
    act(() => {
      textarea.dispatchEvent(new Event('scroll', { bubbles: false }))
      raf.flushAll()
    })
    expect(document.querySelector('.ime-hint')).not.toBeNull()
  })

  it('constrains candidate popup maxHeight to visualViewport height (220px in a 700px window) and keeps the last keyboard-selected option visible', async () => {
    const user = userEvent.setup()
    const originalVisualViewport = window.visualViewport
    const originalInnerHeight = window.innerHeight
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    const scrolledOptions: Array<{ id: string; arg: unknown }> = []
    const { vv } = createMockVisualViewport({ width: 390, height: 220 })

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) {
      scrolledOptions.push({ id: this.id, arg })
    }

    try {
      const caretRect = makeRect(24, 160)
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        // Natural list height (320px) exceeds the 220px visualViewport while fitting in the 700px layout window
        if (this.classList.contains('ime-candidates')) return makeRect(0, 320, 176, 320)
        if (this.classList.contains('ime-hint')) return makeRect(0, 28, 160, 28)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 200, 360, 180)
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'toshokan')
      await user.keyboard(' ')

      const listbox = await screen.findByRole('listbox')
      const popup = listbox.closest('.ime-candidates') as HTMLDivElement | null
      expect(popup).not.toBeNull()
      // 220px visual viewport minus 8px top + 8px bottom margins = 204px max-height, clamped to top=8px
      expect(popup?.style.maxHeight).toBe('204px')
      expect(popup?.style.top).toBe('8px')

      // Navigate to the last option on the 9-item page via keyboard (ArrowDown x8 -> index 8)
      scrolledOptions.length = 0
      for (let i = 0; i < 8; i++) {
        await user.keyboard('{ArrowDown}')
      }

      const lastPageOption = document.getElementById('ime-candidate-8')
      expect(lastPageOption).not.toBeNull()
      expect(lastPageOption).toHaveAttribute('aria-selected', 'true')
      expect(scrolledOptions.at(-1)).toEqual({ id: 'ime-candidate-8', arg: { block: 'nearest' } })

      // Navigate one more step to the very last candidate overall (index 9)
      await user.keyboard('{ArrowDown}')
      const lastOverallOption = document.getElementById('ime-candidate-9')
      expect(lastOverallOption).not.toBeNull()
      expect(lastOverallOption).toHaveAttribute('aria-selected', 'true')
      expect(scrolledOptions.at(-1)).toEqual({ id: 'ime-candidate-9', arg: { block: 'nearest' } })
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight })
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    }
  })

  it('re-measures and repositions candidate popup after visualViewport grows so the bottom edge stays within the 8px margin', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    const originalVisualViewport = window.visualViewport
    const originalInnerHeight = window.innerHeight
    const { vv } = createMockVisualViewport({ width: 390, height: 220 })

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      const caretRect = makeRect(24, 160) // top=140, bottom=160
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('ime-candidates')) {
          const naturalHeight = 320
          const appliedMaxHeight = Number.parseFloat((this as HTMLElement).style.maxHeight)
          const renderedHeight =
            Number.isFinite(appliedMaxHeight) && appliedMaxHeight > 0
              ? Math.min(naturalHeight, appliedMaxHeight)
              : naturalHeight
          return makeRect(0, renderedHeight, 176, renderedHeight)
        }
        if (this.classList.contains('ime-hint')) return makeRect(0, 28, 160, 28)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 240, 360, 220)
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'toshokan')
      await user.keyboard(' ')

      const listbox = await screen.findByRole('listbox')
      const popup = listbox.closest('.ime-candidates') as HTMLDivElement | null
      expect(popup).not.toBeNull()
      expect(popup?.style.maxHeight).toBe('204px')
      expect(popup?.style.top).toBe('8px')

      // Grow visualViewport from 220px to 400px (e.g. mobile keyboard dismissed).
      // Applying the new 384px maxHeight lets the 320px panel expand, so it must be re-measured
      // and clamped to top=72px (72 + 320 = 392 <= 400 - 8), not left below at top=164px (484px).
      vv.height = 400
      act(() => {
        vv.dispatchEvent(new Event('resize'))
        raf.flushAll()
      })

      expect(popup?.style.maxHeight).toBe('384px')
      expect(popup?.style.top).toBe('72px')
      const renderedTop = Number.parseFloat(popup!.style.top)
      const renderedHeight = popup!.getBoundingClientRect().height
      expect(renderedHeight).toBe(320)
      expect(renderedTop + renderedHeight).toBeLessThanOrEqual(vv.height - 8)
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight })
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })

  it('constrains .ime-hint and .ime-candidates width to visualViewport - 16px, re-measures, and keeps both horizontal margins when visualViewport narrows to 160px', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    const originalVisualViewport = window.visualViewport
    const originalInnerWidth = window.innerWidth
    const { vv } = createMockVisualViewport({ width: 390, height: 320 })

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      const caretRect = makeRect(120, 120) // top=100, bottom=120
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('ime-hint')) {
          const naturalWidth = 220
          const appliedMaxWidth = Number.parseFloat((this as HTMLElement).style.maxWidth)
          const renderedWidth =
            Number.isFinite(appliedMaxWidth) && appliedMaxWidth > 0
              ? Math.min(naturalWidth, appliedMaxWidth)
              : naturalWidth
          return makeRect(0, 28, renderedWidth, 28)
        }
        if (this.classList.contains('ime-candidates')) {
          const naturalWidth = 176
          const appliedMaxWidth = Number.parseFloat((this as HTMLElement).style.maxWidth)
          const renderedWidth =
            Number.isFinite(appliedMaxWidth) && appliedMaxWidth > 0
              ? Math.min(naturalWidth, appliedMaxWidth)
              : naturalWidth
          // Simulate candidate text wrapping taller when narrowed below 176px
          const naturalHeight = renderedWidth < naturalWidth ? 260 : 180
          const appliedMaxHeight = Number.parseFloat((this as HTMLElement).style.maxHeight)
          const renderedHeight =
            Number.isFinite(appliedMaxHeight) && appliedMaxHeight > 0
              ? Math.min(naturalHeight, appliedMaxHeight)
              : naturalHeight
          return makeRect(0, renderedHeight, renderedWidth, renderedHeight)
        }
        if (this.tagName === 'TEXTAREA') return makeRect(0, 300, 360, 280)
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'toshokan')

      const hint = document.querySelector('.ime-hint') as HTMLButtonElement | null
      expect(hint).not.toBeNull()

      // Narrow visualViewport to 160px while layout window.innerWidth stays 390px
      vv.width = 160
      act(() => {
        vv.dispatchEvent(new Event('resize'))
        raf.flushAll()
      })

      expect(hint?.style.maxWidth).toBe('144px')
      const hintLeft = Number.parseFloat(hint!.style.left)
      const hintWidth = hint!.getBoundingClientRect().width
      expect(hintWidth).toBe(144)
      expect(hintLeft).toBeGreaterThanOrEqual(vv.offsetLeft + 8)
      expect(hintLeft + hintWidth).toBeLessThanOrEqual(vv.offsetLeft + vv.width - 8)

      // Widen visualViewport to 260px: hint expands from 144px to 220px and must be re-measured
      // so left shifts to 32px (32 + 220 = 252 <= 260 - 8)
      vv.width = 260
      act(() => {
        vv.dispatchEvent(new Event('resize'))
        raf.flushAll()
      })
      const widenedHintLeft = Number.parseFloat(hint!.style.left)
      const widenedHintWidth = hint!.getBoundingClientRect().width
      expect(widenedHintWidth).toBe(220)
      expect(widenedHintLeft).toBeGreaterThanOrEqual(vv.offsetLeft + 8)
      expect(widenedHintLeft + widenedHintWidth).toBeLessThanOrEqual(vv.offsetLeft + vv.width - 8)

      // Reset visualViewport to 390px and open candidate listbox (176px wide)
      vv.width = 390
      act(() => {
        vv.dispatchEvent(new Event('resize'))
        raf.flushAll()
      })
      await user.keyboard(' ')

      const listbox = await screen.findByRole('listbox')
      const popup = listbox.closest('.ime-candidates') as HTMLDivElement | null
      expect(popup).not.toBeNull()
      expect(popup?.style.top).toBe('124px')

      // Narrow visualViewport to 160px while layout window.innerWidth stays 390px:
      // 176px panel must be constrained to 144px, stay inside both 8px horizontal margins,
      // and re-measure its wrapped 260px height so the bottom edge also stays inside 320 - 8 = 312px.
      vv.width = 160
      act(() => {
        vv.dispatchEvent(new Event('resize'))
        raf.flushAll()
      })

      expect(popup?.style.maxWidth).toBe('144px')
      const popupLeft = Number.parseFloat(popup!.style.left)
      const popupWidth = popup!.getBoundingClientRect().width
      expect(popupWidth).toBe(144)
      expect(popupLeft).toBeGreaterThanOrEqual(vv.offsetLeft + 8)
      expect(popupLeft + popupWidth).toBeLessThanOrEqual(vv.offsetLeft + vv.width - 8)

      const popupTop = Number.parseFloat(popup!.style.top)
      const popupHeight = popup!.getBoundingClientRect().height
      expect(popupHeight).toBe(260)
      expect(popupTop).toBeGreaterThanOrEqual(vv.offsetTop + 8)
      expect(popupTop + popupHeight).toBeLessThanOrEqual(vv.offsetTop + vv.height - 8)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })

  it('anchors the popup to a visible fragment when a wrapped marked span has its first fragment scrolled above the textarea', async () => {
    const user = userEvent.setup()
    const originalVisualViewport = window.visualViewport
    const { vv } = createMockVisualViewport({ width: 800, height: 600 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      // Fragment 0 is scrolled above textarea [80, 240]; fragment 1 is visible inside it
      const fragments = [
        makeRect(180, 70, 60, 20), // top=50, bottom=70 (outside above)
        makeRect(40, 110, 80, 20), // top=90, bottom=110 (visible inside)
      ]
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return fragments as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('ime-candidates')) return makeRect(0, 180, 176, 180)
        if (this.classList.contains('ime-hint')) return makeRect(0, 28, 160, 28)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 240, 500, 160) // top=80, bottom=240
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'toshokan')

      const hint = document.querySelector('.ime-hint') as HTMLButtonElement | null
      expect(hint).not.toBeNull()
      // Anchored to fragment 1: left=40, top=bottom(110)+4=114
      expect(hint?.style.left).toBe('40px')
      expect(hint?.style.top).toBe('114px')

      await user.keyboard(' ')

      const listbox = await screen.findByRole('listbox')
      const popup = listbox.closest('.ime-candidates') as HTMLDivElement | null
      expect(popup).not.toBeNull()
      expect(popup?.style.left).toBe('40px')
      expect(popup?.style.top).toBe('114px')
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })

  it('hides the popup when all fragments of a wrapped marked span are outside the textarea bounds', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    const originalVisualViewport = window.visualViewport
    const { vv } = createMockVisualViewport({ width: 800, height: 600 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      let fragments = [
        makeRect(180, 70, 60, 20), // outside above
        makeRect(40, 110, 80, 20), // visible inside [80, 240]
      ]
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return fragments as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('ime-hint')) return makeRect(0, 28, 160, 28)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 240, 500, 160) // top=80, bottom=240
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'ka')

      expect(document.querySelector('.ime-hint')).not.toBeNull()

      // Both fragments scrolled above textarea top (80)
      fragments = [
        makeRect(180, 50, 60, 20),
        makeRect(40, 75, 80, 20),
      ]
      act(() => {
        textarea.dispatchEvent(new Event('scroll', { bubbles: false }))
        raf.flushAll()
      })
      expect(document.querySelector('.ime-hint')).toBeNull()

      // Both fragments scrolled below textarea bottom (240)
      fragments = [
        makeRect(180, 270, 60, 20), // top=250
        makeRect(40, 300, 80, 20),  // top=280
      ]
      act(() => {
        textarea.dispatchEvent(new Event('scroll', { bubbles: false }))
        raf.flushAll()
      })
      expect(document.querySelector('.ime-hint')).toBeNull()
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })

  it('shows inline error with Retry and Dismiss, announces failure, preserves kana and focus, and recovers on Retry', async () => {
    const user = userEvent.setup()
    let shouldFail = true
    const convertSpy = vi.spyOn(tokenizer, 'convertKana').mockImplementation((kana: string) => {
      if (shouldFail) return Promise.reject(new Error('Dictionary fetch failed'))
      return Promise.resolve([{ reading: kana, candidates: ['図書館', 'としょかん'] }])
    })

    try {
      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' }) as HTMLTextAreaElement

      await user.click(textarea)
      await user.type(textarea, 'toshokan')
      expect(textarea.value).toBe('としょかn')

      // Trigger conversion while convertKana rejects
      await user.keyboard(' ')

      const retryButton = await screen.findByRole('button', { name: 'Retry' })
      const dismissButton = screen.getByRole('button', { name: 'Dismiss' })
      expect(retryButton.closest('.ime-candidates')).not.toBeNull()
      expect(dismissButton.closest('.ime-candidates')).not.toBeNull()
      expect(screen.getAllByText('Could not load kanji conversions.').length).toBeGreaterThanOrEqual(1)

      // Composed kana and composition overlay stay intact
      expect(textarea.value).toBe('としょかん')
      expect(document.querySelector('.ime-overlay [data-ime="compose"]')?.textContent).toBe('としょかん')

      // Assistive technology announcement is emitted in the live region
      const alerts = Array.from(document.querySelectorAll('[data-live-announcer] [role="alert"]'))
      expect(alerts.some((el) => el.textContent?.includes('Could not load kanji conversions.'))).toBe(true)

      // Pointer and mouse down on Retry and Dismiss call preventDefault so textarea stays focused
      for (const btn of [retryButton, dismissButton]) {
        const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        btn.dispatchEvent(md)
        expect(md.defaultPrevented).toBe(true)

        const pd = new Event('pointerdown', { bubbles: true, cancelable: true })
        btn.dispatchEvent(pd)
        expect(pd.defaultPrevented).toBe(true)
      }
      expect(document.activeElement === textarea).toBe(true)

      // Retry succeeds for the same kana range and opens candidates
      shouldFail = false
      await user.click(retryButton)

      const listbox = await screen.findByRole('listbox', { name: 'Conversions' })
      expect(listbox).toBeInTheDocument()
      expect(convertSpy).toHaveBeenCalledTimes(2)
      expect(convertSpy).toHaveBeenNthCalledWith(1, 'としょかん')
      expect(convertSpy).toHaveBeenNthCalledWith(2, 'としょかん')
      expect(textarea.value).toBe('図書館')
    } finally {
      convertSpy.mockRestore()
    }
  })

  it('clears inline conversion error on Dismiss, typing new characters, or turning IME off without deleting typed kana', async () => {
    const user = userEvent.setup()
    const convertSpy = vi
      .spyOn(tokenizer, 'convertKana')
      .mockImplementation(() => Promise.reject(new Error('Offline')))

    try {
      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' }) as HTMLTextAreaElement

      await user.click(textarea)
      await user.type(textarea, 'neko')
      expect(textarea.value).toBe('ねこ')

      // 1. Dismiss clears error panel without deleting kana and restores .ime-hint
      await user.keyboard(' ')
      const dismissButton = await screen.findByRole('button', { name: 'Dismiss' })
      await user.click(dismissButton)

      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(textarea.value).toBe('ねこ')
      expect(document.querySelector('.ime-hint')).not.toBeNull()

      // 2. Typing new characters clears the error without deleting typed kana
      await user.keyboard(' ')
      await screen.findByRole('button', { name: 'Retry' })
      await user.type(textarea, 'wo')

      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(textarea.value).toBe('ねこを')

      // 3. Turning IME off clears the error and preserves text
      await user.keyboard(' ')
      await screen.findByRole('button', { name: 'Retry' })
      await user.click(screen.getByRole('button', { name: 'Toggle IME' }))

      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(textarea.value).toBe('ねこを')
    } finally {
      convertSpy.mockRestore()
    }
  })

  it('clamps the widened 264px mobile popup and inline error panel inside visualViewport margins', async () => {
    const user = userEvent.setup()
    const raf = createManualRaf()
    const originalVisualViewport = window.visualViewport
    const originalInnerWidth = window.innerWidth
    const { vv } = createMockVisualViewport({ width: 390, height: 320 })
    const convertSpy = vi
      .spyOn(tokenizer, 'convertKana')
      .mockImplementation(() => Promise.reject(new Error('Timeout')))

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })

    try {
      const caretRect = makeRect(240, 120)
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-ime')) return [caretRect] as unknown as DOMRectList
        return [] as unknown as DOMRectList
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('ime-candidates')) {
          const naturalWidth = 264
          const appliedMaxWidth = Number.parseFloat((this as HTMLElement).style.maxWidth)
          const renderedWidth =
            Number.isFinite(appliedMaxWidth) && appliedMaxWidth > 0
              ? Math.min(naturalWidth, appliedMaxWidth)
              : naturalWidth
          return makeRect(0, 140, renderedWidth, 140)
        }
        if (this.classList.contains('ime-hint')) return makeRect(0, 44, 132, 44)
        if (this.tagName === 'TEXTAREA') return makeRect(0, 300, 360, 280)
        return makeRect(0, 0, 0, 0)
      })

      render(<TextareaHarness />, { wrapper: I18nWrapper })
      const textarea = screen.getByRole('combobox', { name: 'IME input' })

      await user.click(textarea)
      await user.type(textarea, 'hana')
      await user.keyboard(' ')

      const retryButton = await screen.findByRole('button', { name: 'Retry' })
      const popup = retryButton.closest('.ime-candidates') as HTMLDivElement | null
      expect(popup).not.toBeNull()
      // 390 - 264 - 8 = 118px so right edge is 382 <= 390 - 8
      expect(popup?.style.left).toBe('118px')
      expect(popup?.style.maxWidth).toBe('374px')

      // Narrow visualViewport to 240px: 264px popup shrinks to 224px and stays within [8, 232]
      vv.width = 240
      act(() => {
        vv.dispatchEvent(new Event('resize'))
        raf.flushAll()
      })
      expect(popup?.style.maxWidth).toBe('224px')
      const clampedLeft = Number.parseFloat(popup!.style.left)
      const clampedWidth = popup!.getBoundingClientRect().width
      expect(clampedWidth).toBe(224)
      expect(clampedLeft).toBeGreaterThanOrEqual(8)
      expect(clampedLeft + clampedWidth).toBeLessThanOrEqual(240 - 8)
    } finally {
      convertSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport })
    }
  })
})
