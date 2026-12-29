import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { IpadicFeatures } from 'kuromoji'
import type { ReactNode } from 'react'
import { LiveAnnouncerProvider } from '@/components/ui/live-region'
import { I18nProvider } from '@/lib/i18n'
import * as dictionary from '../lib/dictionary'
import * as languages from '../lib/languages'
import { resetTokenizerForTests } from '../lib/tokenizer'
import * as translate from '../lib/translate'
import { assignWordCardKeys, isSamePassageEdit, WORD_CARD_BATCH_SIZE } from '../lib/word-cards'
import type { Segment } from '../lib/analyze'
import ReaderApp from '../reader-app'
import { vi } from './vi'

function TestWrapper({ children }: { children: ReactNode }) {
  return (
    <I18nProvider initialLang="en">
      <LiveAnnouncerProvider>{children}</LiveAnnouncerProvider>
    </I18nProvider>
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

function makeSegment(index: number, surface: string, base = surface): Segment {
  return {
    index,
    type: 'word',
    surface,
    base,
    reading: surface,
    romaji: surface,
    posLabel: 'noun',
    furigana: [{ text: surface }],
    entries: [],
    parts: [],
  }
}

// 28-char base sentence with 13 word tokens + 2 punctuation tokens.
const BASE_SENTENCE = '私は昨日、図書館で日本語の新しい本を静かに読んでいました。'
const PASSAGE_956 = (BASE_SENTENCE.repeat(34) + '私は本を読む。').slice(0, 956)
const PREPENDED_PREFIX = '今日、'

const SENTENCE_TOKENS: IpadicFeatures[] = [
  makeToken('私', '名詞', 'ワタシ', '私', '代名詞'),
  makeToken('は', '助詞', 'ハ', 'は', '係助詞'),
  makeToken('昨日', '名詞', 'キノウ', '昨日', '副詞可能'),
  makeToken('、', '記号', '、', '、', '読点'),
  makeToken('図書館', '名詞', 'トショカン', '図書館'),
  makeToken('で', '助詞', 'デ', 'で', '格助詞'),
  makeToken('日本語', '名詞', 'ニホンゴ', '日本語'),
  makeToken('の', '助詞', 'ノ', 'の', '連体化'),
  makeToken('新しい', '形容詞', 'アタラシイ', '新しい', '自立'),
  makeToken('本', '名詞', 'ホン', '本'),
  makeToken('を', '助詞', 'ヲ', 'を', '格助詞'),
  makeToken('静か', '名詞', 'シズカ', '静か', '形容動詞語幹'),
  makeToken('に', '助詞', 'ニ', 'に', '格助詞'),
  makeToken('読む', '動詞', 'ヨム', '読む', '自立'),
  makeToken('。', '記号', '。', '。', '句点'),
]

// Custom tokenizer callback per test so tests can drive arbitrary word counts (e.g. 30, 440, 880 words).
let customTokenize: ((text: string) => IpadicFeatures[]) | undefined

function defaultTokenize(text: string): IpadicFeatures[] {
  const out: IpadicFeatures[] = []
  let rest = text
  if (rest.startsWith(PREPENDED_PREFIX)) {
    out.push(makeToken('今日', '名詞', 'キョウ', '今日', '副詞可能'))
    out.push(makeToken('、', '記号', '、', '、', '読点'))
    rest = rest.slice(PREPENDED_PREFIX.length)
  }
  const repeats = Math.max(1, Math.round(rest.length / BASE_SENTENCE.length))
  for (let i = 0; i < repeats; i++) {
    out.push(...SENTENCE_TOKENS)
  }
  return out
}

const CORE_WORDS: dictionary.RawWord[] = [
  [['私'], ['わたし'], [[['pronoun'], ['I', 'me'], []]], 1, 'N5'],
  [['昨日'], ['きのう'], [[['noun'], ['yesterday'], []]], 1, 'N5'],
  [['今日'], ['きょう'], [[['noun'], ['today'], []]], 1, 'N5'],
  [['図書館'], ['としょかん'], [[['noun'], ['library'], []]], 1, 'N5'],
  [['日本語'], ['にほんご'], [[['noun'], ['Japanese (language)'], []]], 1, 'N5'],
  [['新しい'], ['あたらしい'], [[['i-adjective'], ['new', 'novel'], []]], 1, 'N5'],
  [
    ['本'],
    ['ほん'],
    [
      [['noun'], ['book'], []],
      [['noun'], ['main'], []],
      [['noun'], ['origin'], []],
      [['noun'], ['present'], []],
      [['noun'], ['real'], []],
      [['noun'], ['counter for long objects'], []],
    ],
    1,
    'N5',
  ],
  [['本'], ['もと'], [[['noun'], ['origin', 'source'], []]], 1, 'N5'],
  [['静か'], ['しずか'], [[['na-adjective'], ['quiet', 'silent'], []]], 1, 'N5'],
  [['読む'], ['よむ'], [[['godan verb'], ['to read'], []]], 1, 'N5'],
]

const CORE_KANJI = [
  ['私', ['private', 'I', 'me'], ['シ'], ['わたくし'], 7, 6, 'N4'],
  ['本', ['book', 'origin'], ['ホン'], ['もと'], 5, 1, 'N5'],
  ['今', ['now'], ['コン'], ['いま'], 4, 2, 'N5'],
  ['日', ['day', 'sun'], ['ニチ'], ['ひ'], 4, 1, 'N5'],
  ['読', ['read'], ['ドク'], ['よ.む'], 14, 2, 'N5'],
]

class MockWorker {
  onmessage: ((e: MessageEvent) => void) | null = null
  postMessage(msg: { id: number; text?: string }) {
    const tokens = msg.text ? (customTokenize ? customTokenize(msg.text) : defaultTokenize(msg.text)) : undefined
    queueMicrotask(() => {
      this.onmessage?.({ data: { id: msg.id, tokens } } as MessageEvent)
    })
  }
}

type ObserverCallback = (entries: IntersectionObserverEntry[], observer: IntersectionObserver) => void
let observerInstances: {
  callback: ObserverCallback
  elements: Set<Element>
  disconnected: boolean
}[] = []

class MockIntersectionObserver {
  private record: (typeof observerInstances)[number]
  constructor(callback: ObserverCallback) {
    this.record = { callback, elements: new Set(), disconnected: false }
    observerInstances.push(this.record)
  }
  observe(el: Element) {
    this.record.elements.add(el)
  }
  unobserve(el: Element) {
    this.record.elements.delete(el)
  }
  disconnect() {
    this.record.disconnected = true
    this.record.elements.clear()
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

function triggerLatestIntersection(isIntersecting = true) {
  const active = [...observerInstances].reverse().find((inst) => !inst.disconnected && inst.elements.size > 0)
  expect(active).toBeDefined()
  const target = Array.from(active!.elements)[0]!
  active!.callback(
    [{ isIntersecting, target } as IntersectionObserverEntry],
    {} as IntersectionObserver,
  )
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
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('words-common.json')) return new Response(JSON.stringify(CORE_WORDS))
    if (url.endsWith('kanji.json')) return new Response(JSON.stringify(CORE_KANJI))
    if (url.endsWith('meta.json')) return new Response(JSON.stringify({ words: 'test', kanji: 'test' }))
    if (url.endsWith('words-rest.json')) return new Response('[]')
    if (url.endsWith('strokes.json')) return new Response('{}')
    if (url.includes('/api/reader/languages')) {
      return new Response(JSON.stringify({ languages: [], detected: 'EN-US', configured: false }))
    }
    return new Response('{}')
  }) as typeof fetch)
}

function politeSlots() {
  return Array.from(document.querySelectorAll('[data-live-announcer] [role="status"]')).map(
    (slot) => slot.textContent,
  )
}

describe('word-cards pure helpers', () => {
  it('assigns occurrence-stable keys and reuses > 95% of keys after prepending a word to a 956-char passage', () => {
    const baseWords: Segment[] = Array.from({ length: 440 }, (_, i) => {
      const surface = `語${i % 40}`
      return makeSegment(i, surface, surface)
    })
    const prependedWords: Segment[] = [
      makeSegment(0, '今日', '今日'),
      ...baseWords.map((w, i) => ({ ...w, index: i + 1 })),
    ]

    const beforeKeys = assignWordCardKeys(baseWords).map((item) => item.key)
    const afterKeys = assignWordCardKeys(prependedWords).map((item) => item.key)

    expect(beforeKeys[0]).toBe('語0-語0-0')
    expect(beforeKeys[40]).toBe('語0-語0-1')
    expect(afterKeys[0]).toBe('今日-今日-0')

    const beforeSet = new Set(beforeKeys)
    const reused = afterKeys.filter((k) => beforeSet.has(k)).length
    expect(reused / beforeKeys.length).toBeGreaterThan(0.95)
  })

  it('distinguishes small typing edits from discrete new passage submissions', () => {
    expect(isSamePassageEdit(undefined, PASSAGE_956, 'typing')).toBe(false)
    expect(isSamePassageEdit(PASSAGE_956, PASSAGE_956, 'discrete')).toBe(true)
    expect(isSamePassageEdit(PASSAGE_956, PREPENDED_PREFIX + PASSAGE_956, 'typing')).toBe(true)
    expect(isSamePassageEdit(PASSAGE_956, PASSAGE_956 + 'ありがとう', 'typing')).toBe(true)
    expect(isSamePassageEdit(PASSAGE_956, PREPENDED_PREFIX + PASSAGE_956, 'discrete')).toBe(false)
    expect(isSamePassageEdit(PASSAGE_956, '全く別の文章を入力しました。', 'typing')).toBe(false)
  })
})

describe('ReaderApp progressive chunked word-card rendering', () => {
  beforeEach(() => {
    customTokenize = undefined
    observerInstances = []
    dictionary.resetDictionary()
    languages.resetLanguageCacheForTests()
    translate.resetTranslateCacheForTests()
    resetTokenizerForTests()
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/analyzer')
    localStorage.clear()
    sessionStorage.clear()
    stubWideScreen()
    stubReaderFetch()
    vi.stubGlobal('Worker', MockWorker)
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  afterEach(() => {
    cleanup()
    resetTokenizerForTests()
    ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL('http://localhost:3000/analyzer')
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

  it('mounts only the initial batch (<= 30 cards, < 1,500 DOM elements) for a 956-character passage', async () => {
    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent(PASSAGE_956)}`)
    const { container } = render(<ReaderApp title="Text Analyzer" />, { wrapper: TestWrapper })

    await screen.findByRole('heading', { name: 'Words' })
    await waitFor(() => {
      expect(container.querySelectorAll('[id^="word-"]').length).toBe(WORD_CARD_BATCH_SIZE)
    })

    const wordWrappers = Array.from(container.querySelectorAll('[id^="word-"]'))
    expect(wordWrappers.length).toBe(WORD_CARD_BATCH_SIZE)
    expect(wordWrappers.length).toBeLessThanOrEqual(30)

    // Guardrail: fail if synchronous unbounded rendering returns.
    const wordSection = screen.getByRole('heading', { name: 'Words' }).closest('section')!
    expect(wordSection.querySelectorAll('*').length).toBeLessThan(1500)

    // Verify wrapper preserves id, scroll-mt-20, and content-visibility class.
    expect(wordWrappers[0]).toHaveClass('scroll-mt-20')
    expect(wordWrappers[0]).toHaveClass('reader-word-card')

    // Show more button shows exact remaining count (442 - 24 = 418).
    const totalWords = defaultTokenize(PASSAGE_956).filter((t) => t.pos !== '記号').length
    const expectedRemaining = totalWords - WORD_CARD_BATCH_SIZE
    expect(screen.getByRole('button', { name: `Show more (${expectedRemaining} remaining)` })).toBeInTheDocument()
  })

  it('appends batches via IntersectionObserver and Show more button, announces updates, and manages focus on completion', async () => {
    // 60 words -> 3 batches (24, 48, 60)
    customTokenize = () =>
      Array.from({ length: 60 }, (_, i) => makeToken(`語${i}`, '名詞', `ゴ${i}`, `語${i}`))

    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('テスト文章')}`)
    const { container } = render(<ReaderApp title="Text Analyzer" />, { wrapper: TestWrapper })

    await screen.findByRole('heading', { name: 'Words' })
    await waitFor(() => {
      expect(container.querySelectorAll('[id^="word-"]').length).toBe(24)
    })

    // 1. Trigger IntersectionObserver sentinel -> expands to 48
    await act(async () => {
      triggerLatestIntersection(true)
    })
    expect(container.querySelectorAll('[id^="word-"]').length).toBe(48)
    const showMoreBtn = screen.getByRole('button', { name: 'Show more (12 remaining)' })
    expect(showMoreBtn).toBeInTheDocument()

    // 2. Focus and click "Show more" to load the final 12 cards -> button unmounts, focus moves to first newly revealed card
    showMoreBtn.focus()
    expect(document.activeElement).toBe(showMoreBtn)

    await act(async () => {
      fireEvent.click(showMoreBtn)
    })

    expect(container.querySelectorAll('[id^="word-"]').length).toBe(60)
    expect(screen.queryByRole('button', { name: /Show more/i })).toBeNull()

    await waitFor(() => {
      expect(politeSlots().some((text) => text === 'Showing 60 of 60 words')).toBe(true)
    })

    // Focus moved to the first newly revealed card wrapper (index 48) instead of document.body
    const firstNewCard = document.getElementById('word-48')
    expect(firstNewCard).not.toBeNull()
    expect(document.activeElement).toBe(firstNewCard)
  }, 20_000)

  it('expands rendered cards, scrolls to #word-{index}, and highlights the card when clicking the final token in an 880-word passage', async () => {
    const WORD_COUNT = 880
    customTokenize = () =>
      Array.from({ length: WORD_COUNT }, (_, i) => makeToken(`単語${i}`, '名詞', `タンゴ${i}`, `単語${i}`))

    const scrollIntoViewMock = vi.fn()
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock

    try {
      window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent('長い文章')}`)
      const { container } = render(<ReaderApp title="Text Analyzer" />, { wrapper: TestWrapper })

      await screen.findByRole('heading', { name: 'Words' })
      await waitFor(() => {
        expect(container.querySelectorAll('[id^="word-"]').length).toBe(WORD_CARD_BATCH_SIZE)
      })

      // Last word token in SentenceView is not yet mounted as a SegmentCard
      const lastIndex = WORD_COUNT - 1
      expect(document.getElementById(`word-${lastIndex}`)).toBeNull()

      const tokenButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-pressed="false"]'))
      const lastTokenBtn = tokenButtons.find(
        (btn) => btn.textContent?.includes(`tango${lastIndex}`) || btn.textContent?.includes(`${lastIndex}`),
      )
      expect(lastTokenBtn).toBeDefined()

      await act(async () => {
        fireEvent.click(lastTokenBtn!)
      })

      await waitFor(() => {
        expect(document.getElementById(`word-${lastIndex}`)).not.toBeNull()
      })

      const targetWrapper = document.getElementById(`word-${lastIndex}`)!
      expect(container.querySelectorAll('[id^="word-"]').length).toBe(WORD_COUNT)
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
      expect(targetWrapper.innerHTML).toContain('ring-primary')
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView
    }
  }, 20_000)

  it('preserves mounted card instances, expanded Senses/others, and ReviewDeckSaveButton state across prefix edits, and resets window on discrete new passage', async () => {
    // Build a 35-word passage so it has a "Show more" button and includes 本 (which has 6 senses + 1 other match).
    const makeWordList = (prefix: boolean): IpadicFeatures[] => {
      const tokens: IpadicFeatures[] = []
      if (prefix) {
        tokens.push(makeToken('今日', '名詞', 'キョウ', '今日', '副詞可能'))
      }
      tokens.push(makeToken('本', '名詞', 'ホン', '本'))
      for (let i = 0; i < 34; i++) {
        tokens.push(makeToken(`語${i}`, '名詞', `ゴ${i}`, `語${i}`))
      }
      return tokens
    }
    const baseText = '本を読む長い文章のテストです。これは同じ文章の編集テストです。'
    const editedText = `${PREPENDED_PREFIX}${baseText}`
    const brandNewText = '全く別の新しい文章をここに貼り付けました。'

    customTokenize = (text) => {
      if (text === brandNewText) {
        return Array.from({ length: 35 }, (_, i) => makeToken(`新${i}`, '名詞', `シン${i}`, `新${i}`))
      }
      return makeWordList(text.startsWith(PREPENDED_PREFIX))
    }

    window.history.replaceState(null, '', `/analyzer?q=${encodeURIComponent(baseText)}`)
    const { container } = render(<ReaderApp title="Text Analyzer" />, { wrapper: TestWrapper })

    await screen.findByRole('heading', { name: 'Words' })
    await waitFor(() => {
      expect(container.querySelectorAll('[id^="word-"]').length).toBe(WORD_CARD_BATCH_SIZE)
    })

    // Expand to all 35 words first so we can verify window preservation on small edit
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Show more/i }))
    })
    expect(container.querySelectorAll('[id^="word-"]').length).toBe(35)

    // Expand Senses and others on the 本 card, and capture its DOM node identity
    const bookCardBefore = document.getElementById('word-0')!
    expect(bookCardBefore).not.toBeNull()
    const moreMeaningsBtn = await screen.findByRole('button', { name: '+1 more meanings' })
    const moreMatchesBtn = screen.getByRole('button', { name: '+1 other dictionary match' })
    await act(async () => {
      fireEvent.click(moreMeaningsBtn)
      fireEvent.click(moreMatchesBtn)
    })
    expect(screen.getByRole('button', { name: 'Fewer meanings' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hide other dictionary matches' })).toBeInTheDocument()

    // Also save 本 to review deck
    const reviewSaveBtn = within(bookCardBefore).getByRole('button', { name: 'Save to review' })
    expect(reviewSaveBtn).not.toHaveAttribute('aria-pressed')
    await act(async () => {
      fireEvent.click(reviewSaveBtn)
    })
    expect(within(bookCardBefore).getByRole('button', { name: 'Remove from review' })).toBe(reviewSaveBtn)
    expect(reviewSaveBtn).not.toHaveAttribute('aria-pressed')

    // Capture all trailing wrapper DOM nodes before prefix edit
    const wrappersBefore = new Set(Array.from(container.querySelectorAll('[id^="word-"]')))

    // Prepend 今日、 via typing edit (small edit to same passage)
    const textarea = screen.getByLabelText('Text to read') as HTMLTextAreaElement
    await act(async () => {
      fireEvent.change(textarea, { target: { value: editedText } })
      await new Promise((r) => setTimeout(r, 340))
    })

    await waitFor(() => {
      expect(document.getElementById('word-0')?.textContent).toContain('今日')
    })

    // The expanded window (35) is preserved during the small edit (now 35 of 36 shown)
    expect(container.querySelectorAll('[id^="word-"]').length).toBe(35)

    // 本 shifted from index 0 -> index 1, yet kept its exact DOM node, expanded Senses/others, and saved state!
    const bookCardAfter = document.getElementById('word-1')!
    expect(bookCardAfter).toBe(bookCardBefore)
    expect(screen.getByRole('button', { name: 'Fewer meanings' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hide other dictionary matches' })).toBeInTheDocument()

    // > 95% of previously mounted card wrappers were reused without remounting
    const wrappersAfter = Array.from(container.querySelectorAll('[id^="word-"]'))
    const reusedCount = wrappersAfter.filter((el) => wrappersBefore.has(el)).length
    expect(reusedCount).toBe(34)

    // Now submit an unrelated new passage -> visible batch count resets to WORD_CARD_BATCH_SIZE (24)
    await act(async () => {
      fireEvent.change(textarea, { target: { value: brandNewText } })
      await new Promise((r) => setTimeout(r, 340))
    })

    await waitFor(() => {
      expect(document.getElementById('word-0')?.textContent).toContain('shin0')
    })
    expect(container.querySelectorAll('[id^="word-"]').length).toBe(WORD_CARD_BATCH_SIZE)
  })
})
