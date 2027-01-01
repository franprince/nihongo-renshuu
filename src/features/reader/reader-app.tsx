'use client'
// Nihongo Rubi's reader, ported from github.com/franprince/nihongo-traductor and restyled for the notebook themes.
import dynamic from 'next/dynamic'
import { ErrorBoundary } from "@/components/error-boundary"
import { LiveRegion, useAnnounce, useAnnounceStatus } from "@/components/ui/live-region"
import { RadioOptionGroup } from "@/components/ui/radio-option-group"
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container"
import { useReviewDeckCounts } from "@/hooks/use-review-deck"
import { focusFirstAvailableTarget, scheduleFocusRestore, type FocusTarget } from "@/lib/a11y/focus"
import { BookOpen, ChevronDown, ClipboardPaste, Clock, ExternalLink, LoaderCircle, Music, PanelRightClose, RotateCcw, X } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type Ref } from 'react'
import { useReaderI18n, type ReaderTranslationKey } from './i18n'
import { writeJson } from '@/lib/safe-storage'
import { JapaneseTextarea, type TextChangeSource } from './components/JapaneseTextarea'
import { ActiveKanji } from './components/active-kanji'
import { targetOf, type LanguageChoice } from './components/LanguagePicker'
import type { DisplayOptions, Translation } from './components/SentenceView'
import type { StudyBridgeSource } from './components/StudyBridgeBar'
import {
  EntryCardSkeleton,
  KanjiDetailsSkeleton,
  KanjiHintSkeleton,
  KanjiSheetSkeleton,
  LyricsViewSkeleton,
  SegmentCardSkeleton,
  SentenceViewSkeleton,
  TranscriptionsSkeleton,
} from './components/ResultSkeletons'
import { ActionButton, actionButtonClassName, Card, ICON_BUTTON_CLASS, IconButton, Skeleton, ToggleChip } from './components/ui'
import type { ReadingLine, Segment } from './lib/analyze'
import type { Meta, Word } from './lib/dictionary'
import { hasJapanese, looksLikeRomaji } from './lib/japanese-script'
import { detectLanguages, hasCachedLanguages, readCachedLanguages, toTag, type DetectedLanguages } from './lib/languages'
import {
  classifySpotifyInput,
  parseSpotifyLink,
  type SpotifyErrorCode,
  type SpotifyInfo,
  type SpotifyLink,
} from './lib/spotify-link'
import {
  DEFAULT_DISPLAY_OPTIONS,
  DEFAULT_HISTORY,
  DEFAULT_IME,
  DEFAULT_KANJI_OPEN,
  DEFAULT_LANGUAGE_CHOICE,
  READER_STORAGE_KEYS,
  readDisplayOptions,
  readIme,
  readKanjiOpen,
  readLanguageChoice,
  readReaderHistory,
  toHistoryEntry,
  writeReaderHistory,
  type ReaderHistoryEntry,
} from './lib/storage'
import type { TranslationErrorCode } from './lib/translationTypes'
import { createDebouncedUrlSync, parseMode, type Mode } from './lib/url-sync'
import { assignWordCardKeys, isSamePassageEdit, WORD_CARD_BATCH_SIZE } from './lib/word-cards'

const KanjiSheet = dynamic(
  () => import('./components/KanjiSheet').then((m) => m.KanjiSheet),
  { ssr: false, loading: () => <KanjiSheetSkeleton /> },
)
const KanjiDetails = dynamic(
  () => import('./components/KanjiDetails').then((m) => m.KanjiDetails),
  { ssr: false, loading: () => <KanjiDetailsSkeleton /> },
)
const LyricsView = dynamic(
  () => import('./components/LyricsView').then((m) => m.LyricsView),
  { ssr: false, loading: () => <LyricsViewSkeleton /> },
)
const SentenceView = dynamic(
  () => import('./components/SentenceView').then((m) => m.SentenceView),
  { ssr: false, loading: () => <SentenceViewSkeleton /> },
)
const Transcriptions = dynamic(
  () => import('./components/SentenceView').then((m) => m.Transcriptions),
  { ssr: false, loading: () => <TranscriptionsSkeleton /> },
)
const EntryCard = dynamic(
  () => import('./components/WordCard').then((m) => m.EntryCard),
  { ssr: false, loading: () => <EntryCardSkeleton /> },
)
const KanjiHint = dynamic(
  () => import('./components/WordCard').then((m) => m.KanjiHint),
  { ssr: false, loading: () => <KanjiHintSkeleton /> },
)
const SegmentCard = dynamic(
  () => import('./components/WordCard').then((m) => m.SegmentCard),
  { ssr: false, loading: () => <SegmentCardSkeleton /> },
)
function MissingStudyBridgeBar(): null {
  return null
}

export function loadStudyBridgeBar() {
  return studyBridgeBarImporter()
    .then((m) => m.StudyBridgeBar)
    .catch((err) => {
      console.error('Failed to load StudyBridgeBar module', err)
      return MissingStudyBridgeBar
    })
}

const StudyBridgeBar = dynamic(loadStudyBridgeBar, { ssr: false })

type DictionaryModule = typeof import('./lib/dictionary')
type TokenizerModule = typeof import('./lib/tokenizer')
type RomajiModule = typeof import('./lib/romaji')
type StudyBridgeBarModule = typeof import('./components/StudyBridgeBar')

const defaultRomajiImporter = () => import('./lib/romaji')
const defaultStudyBridgeBarImporter = () => import('./components/StudyBridgeBar')

let dictionaryModule: DictionaryModule | undefined
let dictionaryPromise: Promise<DictionaryModule> | undefined
let tokenizerPromise: Promise<TokenizerModule> | undefined
let romajiPromise: Promise<RomajiModule> | undefined
let romajiImporter: () => Promise<RomajiModule> = defaultRomajiImporter
let studyBridgeBarImporter: () => Promise<StudyBridgeBarModule> = defaultStudyBridgeBarImporter

export function setReaderModuleLoadersForTests(overrides?: {
  romaji?: () => Promise<RomajiModule>
  studyBridgeBar?: () => Promise<StudyBridgeBarModule>
}) {
  romajiPromise = undefined
  romajiImporter = overrides?.romaji ?? defaultRomajiImporter
  studyBridgeBarImporter = overrides?.studyBridgeBar ?? defaultStudyBridgeBarImporter
}

function loadDictionaryModule(): Promise<DictionaryModule> {
  if (dictionaryModule) return Promise.resolve(dictionaryModule)
  if (!dictionaryPromise) {
    dictionaryPromise = import('./lib/dictionary').then(
      (mod) => {
        dictionaryModule = mod
        return mod
      },
      (err) => {
        dictionaryPromise = undefined
        throw err
      },
    )
  }
  return dictionaryPromise
}

function loadTokenizerModule(): Promise<TokenizerModule> {
  if (!tokenizerPromise) {
    tokenizerPromise = import('./lib/tokenizer').catch((err) => {
      tokenizerPromise = undefined
      throw err
    })
  }
  return tokenizerPromise
}

function loadRomajiModule(): Promise<RomajiModule> {
  if (!romajiPromise) {
    romajiPromise = romajiImporter().catch((err) => {
      romajiPromise = undefined
      throw err
    })
  }
  return romajiPromise
}

const MAX_KANJI_HISTORY = 20

const MODES: { id: Mode; labelKey: ReaderTranslationKey }[] = [
  { id: 'auto', labelKey: 'reader.mode.auto' },
  { id: 'japanese', labelKey: 'reader.mode.japanese' },
  { id: 'romaji', labelKey: 'reader.mode.romaji' },
  { id: 'english', labelKey: 'reader.mode.english' },
]

const MODE_LABEL_KEYS: Record<Mode, ReaderTranslationKey> = {
  auto: 'reader.mode.auto',
  japanese: 'reader.mode.japanese',
  romaji: 'reader.mode.romaji',
  english: 'reader.mode.english',
}

const disablesIme = (mode: Mode) => mode === 'romaji' || mode === 'english'

export type LyricsState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error'; code: SpotifyErrorCode }
  | { status: 'done'; text: string }

export type SpotifyState =
  | { status: 'loading'; link: SpotifyLink }
  | { status: 'error'; link: SpotifyLink; code: SpotifyErrorCode }
  | ({ status: 'done'; link: SpotifyLink; lyrics?: LyricsState } & SpotifyInfo)

const SPOTIFY_ERROR_KEYS: Record<SpotifyErrorCode, ReaderTranslationKey> = {
  invalid_link: 'reader.spotify.errors.invalid_link',
  not_found: 'reader.spotify.errors.not_found',
  load_failed: 'reader.spotify.errors.load_failed',
  parse_failed: 'reader.spotify.errors.parse_failed',
  rate_limited: 'reader.spotify.errors.rate_limited',
  lyrics_unsupported: 'reader.spotify.errors.lyrics_unsupported',
  lyrics_unavailable: 'reader.spotify.errors.lyrics_unavailable',
  lyrics_failed: 'reader.spotify.errors.lyrics_failed',
}

type Result =
  | {
      kind: 'analysis'
      inputKey: string
      query: string
      resolved: Exclude<Mode, 'auto'>
      text: string
      segments: Segment[]
      lines: ReadingLine[]
      lyrics: boolean
      transcriptions?: { hiragana: string; romaji: string }
    }
  | { kind: 'english'; query: string; words: Word[]; romajiKana?: string }

type LockedModeMismatch = Exclude<Mode, 'auto'>
type InlineLockedModeMismatch = Extract<LockedModeMismatch, 'japanese' | 'romaji'>

const MODE_MISMATCH_COPY: Record<
  InlineLockedModeMismatch,
  { title: ReaderTranslationKey; description: ReaderTranslationKey }
> = {
  japanese: {
    title: 'reader.modeMismatch.japaneseTitle',
    description: 'reader.modeMismatch.japaneseDescription',
  },
  romaji: {
    title: 'reader.modeMismatch.romajiTitle',
    description: 'reader.modeMismatch.romajiDescription',
  },
}

const LOCKED_ROMAJI_MACRONS: Record<string, string> = {
  ā: 'aa',
  ī: 'ii',
  ū: 'uu',
  ē: 'ee',
  ō: 'ou',
  â: 'aa',
  î: 'ii',
  û: 'uu',
  ê: 'ee',
  ô: 'ou',
}
// Hepburn/wāpuro syllable (including tch gemination and loanword v), syllabic n, or double consonant.
const LOCKED_ROMAJI_SYLLABLE = new RegExp(
  "(?:(?:[kgsztdnhbpmr]y?|ch|sh|j|jy|ts|f|w|y|v)?[aeiou]|n(?:'(?=[aeiouy]|$))?|t(?=ch)|([kgsztdhbpmrfjcv])(?=\\1))",
  'y',
)
const PARTIAL_ROMAJI_ONSET = /^(?:[kgsztdnhbpmrfwyjcv]|ch|sh|ts|tc|tch|[kgsztdnhbpmr]y|jy)$/
// Common English words that also parse as valid romaji syllables; only consulted when another word is clearly non-romaji.
const AMBIGUOUS_ENGLISH_ROMAJI_WORDS = new Set([
  'a', 'i', 'an', 'am', 'are', 'be', 'do', 'go', 'he', 'hi', 'in', 'me', 'no', 'on', 'see', 'so', 'to', 'too', 'we', 'you',
  'can', 'man', 'men', 'one', 'run', 'sun', 'ten', 'two', 'yes', 'here', 'more', 'name', 'same', 'some', 'time', 'home',
  'make', 'take', 'came', 'date', 'hate', 'late', 'rate', 'mate', 'wake', 'bake', 'cake', 'fake', 'lake', 'have', 'save',
  'wave', 'give', 'live', 'move', 'done', 'gone', 'none', 'bone', 'tone', 'zone', 'mine', 'nine', 'fine', 'line', 'wine',
  'side', 'ride', 'wide', 'hide', 'hope', 'note', 'vote', 'code', 'mode', 'node', 'role', 'page', 'base', 'case', 'face',
  'race', 'pace', 'safe', 'bare', 'care', 'dare', 'fare', 'rare', 'hire', 'fire', 'wire', 'tire', 'pure', 'sure', 'cute',
  'huge', 'tube', 'rule', 'rude',
])

type LockedRomajiWordMatch = 'full' | 'partial' | 'invalid'

function classifyLockedRomajiWord(word: string, allowPartialEnd: boolean): LockedRomajiWordMatch {
  if (!word) return 'invalid'
  LOCKED_ROMAJI_SYLLABLE.lastIndex = 0
  while (LOCKED_ROMAJI_SYLLABLE.lastIndex < word.length) {
    const index = LOCKED_ROMAJI_SYLLABLE.lastIndex
    if (!LOCKED_ROMAJI_SYLLABLE.test(word)) {
      return allowPartialEnd && PARTIAL_ROMAJI_ONSET.test(word.slice(index)) ? 'partial' : 'invalid'
    }
  }
  return 'full'
}

function isClearlyEnglishForRomajiMode(input: string): boolean {
  const hasTrailingLetter = /[a-zāīūēōâîûêô]$/i.test(input)
  const words = input
    .toLowerCase()
    .replace(/[āīūēōâîûêô]/g, (c) => LOCKED_ROMAJI_MACRONS[c]!)
    .split(/[^a-z']+/)
    .map((word) => word.replace(/^'+|'+$/g, ''))
    .filter(Boolean)

  if (words.length === 0) return false

  let invalidCount = 0
  let distinctRomajiCount = 0
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    const isLast = i === words.length - 1
    const match = classifyLockedRomajiWord(word, isLast && hasTrailingLetter)
    if (match === 'full') {
      if (!AMBIGUOUS_ENGLISH_ROMAJI_WORDS.has(word)) {
        distinctRomajiCount++
      }
    } else if (match === 'invalid') {
      invalidCount++
    }
  }

  return invalidCount > 0 && (distinctRomajiCount === 0 || invalidCount > distinctRomajiCount)
}

function detectInlineLockedMismatch(
  mode: Mode,
  input: string,
): InlineLockedModeMismatch | undefined {
  if (!input || mode === 'auto' || mode === 'english') return undefined
  if (mode === 'japanese') {
    return hasJapanese(input) ? undefined : 'japanese'
  }
  return hasJapanese(input) || isClearlyEnglishForRomajiMode(input) ? 'romaji' : undefined
}

function detectLockedEnglishMismatch({
  mode,
  input,
  suppressAnalysis,
  result,
}: {
  mode: Mode
  input: string
  suppressAnalysis: boolean
  result: Result | undefined
}): boolean {
  if (mode !== 'english' || suppressAnalysis) return false
  return Boolean(
    result?.kind === 'english' &&
      result.query === input &&
      result.words.length === 0 &&
      detect(result.query) !== 'english',
  )
}

const EMPTY_LINES: ReadingLine[] = []

const EXAMPLE_SONG_URL = 'https://open.spotify.com/track/2hoKhipu6bG2FpYDXLUk7v'
const EXAMPLE_ENGLISH_QUERY = 'to remember'

// `label` / `labelKey` is what the chip shows when the value itself would be unreadable or needs locale context.
const EXAMPLES: { value: string; label?: string; labelKey?: ReaderTranslationKey }[] = [
  { value: '私は昨日、図書館で日本語の本を読んでいました。' },
  { value: EXAMPLE_SONG_URL, label: '花鬘' },
  { value: 'watashi wa sushi ga tabetai desu' },
  { value: EXAMPLE_ENGLISH_QUERY, labelKey: 'reader.example.english' },
]

const LOADING_TRANSLATION: Translation = { status: 'loading' }
const UNAVAILABLE_TRANSLATION: Translation = { status: 'unavailable' }
const UNTRANSLATED_TRANSLATION: Translation = { status: 'untranslated' }

const WIDE_QUERY = '(min-width: 1024px)'
function subscribeWide(notify: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const mq = window.matchMedia(WIDE_QUERY)
  mq.addEventListener('change', notify)
  return () => mq.removeEventListener('change', notify)
}
const getWideSnapshot = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_QUERY).matches : false
const getWideServerSnapshot = () => false

function detect(text: string): Exclude<Mode, 'auto'> {
  if (hasJapanese(text)) return 'japanese'
  return looksLikeRomaji(text) ? 'romaji' : 'english'
}

async function normalizeForJapanese(
  raw: string,
  resolved: Exclude<Mode, 'auto'>,
  japaneseGlyphs: (text: string) => string,
): Promise<string> {
  const normalized = japaneseGlyphs(raw)
  if (resolved !== 'romaji') return normalized
  const { romajiToKana } = await loadRomajiModule()
  return romajiToKana(normalized)
}

export const MAX_HISTORY_ENTRY_CHARS = 240
const MAX_HISTORY_LABEL_CHARS = 80
const MAX_HISTORY_TITLE_CHARS = 240

function boundText(value: string, maxChars: number): string {
  const chars = Array.from(value)
  if (chars.length <= maxChars) return value
  return `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`
}

export function formatHistoryPreview(value: string): { label: string; title: string } {
  const collapsedFull = value.replace(/\s+/g, ' ').trim()
  const firstNonEmptyLine = value
    .split(/\r\n?|\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .find(Boolean)
  const labelSource = firstNonEmptyLine ?? collapsedFull
  return {
    label: boundText(labelSource, MAX_HISTORY_LABEL_CHARS),
    title: boundText(collapsedFull, MAX_HISTORY_TITLE_CHARS),
  }
}

function normalizeTrackText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim()
}

function hasCommonEdgeOverlap(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length)
  if (maxLen === 0) return false
  const minLen = Math.min(a.length, b.length)
  let prefix = 0
  while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix++
  }
  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix < maxSuffix &&
    a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
  ) {
    suffix++
  }
  return (prefix + suffix) / maxLen >= 0.5
}

function matchesReferenceText(input: string, reference: string): boolean {
  const normalizedInput = normalizeTrackText(input)
  const normalizedReference = normalizeTrackText(reference)
  if (!normalizedInput || !normalizedReference) return false
  if (normalizedInput === normalizedReference) return true
  const minLen = Math.min(normalizedInput.length, normalizedReference.length)
  const maxLen = Math.max(normalizedInput.length, normalizedReference.length)
  if (
    minLen / maxLen >= 0.5 &&
    (normalizedInput.includes(normalizedReference) || normalizedReference.includes(normalizedInput))
  ) {
    return true
  }
  return hasCommonEdgeOverlap(normalizedInput, normalizedReference)
}

function isRelatedToSpotifyTrack(input: string, state: SpotifyState | undefined): boolean {
  if (state?.status !== 'done') return false
  if (matchesReferenceText(input, state.title)) return true
  if (state.lyrics?.status !== 'done') return false
  if (matchesReferenceText(input, state.lyrics.text)) return true
  const lyricsLines = normalizeTrackText(state.lyrics.text)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const inputLines = normalizeTrackText(input)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (inputLines.length === 0) return false
  const matchingInputLines = inputLines.filter((inLine) =>
    lyricsLines.some((line) => matchesReferenceText(inLine, line)),
  ).length
  return matchingInputLines / inputLines.length >= 0.5
}

function sameDetectedLanguages(a: DetectedLanguages | undefined, b: DetectedLanguages): boolean {
  if (!a) return false
  if (a === b) return true
  return (
    a.detected === b.detected &&
    a.translationConfigured === b.translationConfigured &&
    a.languages.length === b.languages.length &&
    a.languages.every((item, index) => item.code === b.languages[index]?.code && item.name === b.languages[index]?.name)
  )
}

function hasActiveControlFocus(element?: EventTarget | null): boolean {
  return (
    typeof document !== 'undefined' &&
    element instanceof HTMLElement &&
    document.activeElement === element
  )
}

export default function ReaderApp({ title, onNavigate }: { title: string; onNavigate?: (href: string) => void }) {
  const { t, lang } = useReaderI18n()
  const [hydratedSynced, setHydratedSynced] = useState(false)
  const [text, setText] = useState('')
  const [mode, setMode] = useState<Mode>('auto')
  const [fromModule, setFromModule] = useState<StudyBridgeSource | undefined>(undefined)
  const [meta, setMeta] = useState<Meta>()
  const [kanjiReady, setKanjiReady] = useState(false)
  const [tokenizerReady, setTokenizerReady] = useState(false)
  const [loadError, setLoadError] = useState<ReaderTranslationKey>()
  const [bootAttempt, setBootAttempt] = useState(0)
  const [dictVersion, setDictVersion] = useState(0)
  const [rawResult, setResult] = useState<Result>()
  const [analysisError, setAnalysisError] = useState<ReaderTranslationKey>()
  const [analysisRetry, setAnalysisRetry] = useState(0)
  const [rawBusy, setBusy] = useState(false)
  const [kanji, setKanji] = useState<string>()
  const [kanjiHistory, setKanjiHistory] = useState<string[]>([])
  const [linkKanji, setLinkKanji] = useState<string>()
  // Song mode can fold the kanji panel away to give the lyrics the full width.
  const [kanjiOpen, setKanjiOpen] = useState(DEFAULT_KANJI_OPEN)
  const [selected, setSelected] = useState<number>()
  const [visibleWordCount, setVisibleWordCount] = useState(WORD_CARD_BATCH_SIZE)
  const lastAnalyzedTextRef = useRef<string | undefined>(undefined)
  const pendingScrollIndexRef = useRef<number | undefined>(undefined)
  const pendingFocusWordIndexRef = useRef<number | undefined>(undefined)
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null)
  const showMoreButtonRef = useRef<HTMLButtonElement>(null)
  const [options, setOptions] = useState<DisplayOptions>(DEFAULT_DISPLAY_OPTIONS)
  const [history, setHistory] = useState<ReaderHistoryEntry[]>(DEFAULT_HISTORY)
  const [chipTab, setChipTab] = useState<'examples' | 'recent'>('recent')
  const textarea = useRef<HTMLTextAreaElement>(null)
  const spotifyCardRef = useRef<HTMLDivElement>(null)
  const cancelFocusRestoreRef = useRef<(() => void) | null>(null)
  const restoreFocusToTextarea = useCallback(
    (
      shouldRestore: boolean,
      options?: { onlyIfFocusLost?: boolean; allowActiveElement?: HTMLElement | null },
    ) => {
      if (!shouldRestore) return
      cancelFocusRestoreRef.current?.()
      cancelFocusRestoreRef.current = scheduleFocusRestore(textarea, options)
    },
    [],
  )
  const clearHistory = (trigger?: EventTarget | null) => {
    const shouldRestore = hasActiveControlFocus(trigger)
    setHistory([])
    writeReaderHistory([])
    restoreFocusToTextarea(shouldRestore)
  }
  const showingRecent = history.length > 0 && chipTab === 'recent'
  const [spotify, setSpotify] = useState<SpotifyState>()
  const [spotifyRetry, setSpotifyRetry] = useState(0)
  const [translated, setTranslated] = useState<{ inputKey: string; target: string; value: Translation }>()
  const [translationRetry, setTranslationRetry] = useState(0)
  const [langs, setLangs] = useState<DetectedLanguages>()
  const [pasteFeedback, setPasteFeedback] = useState<string>()
  const pasteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [choice, setChoice] = useState<LanguageChoice>(DEFAULT_LANGUAGE_CHOICE)
  const target = targetOf(choice, langs?.detected, lang)
  const run = useRef(0)
  const changeSource = useRef<TextChangeSource>('typing')
  // The input method turns typed romaji into kana as it is typed, like a Japanese keyboard.
  const [imePreference, setImePreference] = useState(DEFAULT_IME)
  const activeIme = imePreference && !disablesIme(mode)
  const spotifyHintId = useId()
  const standaloneKanjiHeadingId = useId()

  // Hydrate browser-only URL parameters, stored preferences, and cached languages once after mount.
  useEffect(() => {
    const initial = new URLSearchParams(window.location.search)
    const initialQuery = initial.get('q')
    const initialMode = parseMode(initial.get('m'))
    const isInitialSpotifyLink = Boolean(
      initialQuery && classifySpotifyInput(initialQuery.trim()).status === 'valid',
    )
    const hydratedMode: Mode = isInitialSpotifyLink ? 'auto' : initialMode
    const initialFrom = initial.get('from')
    const initialKanji = initial.get('kanji')?.trim()
    const cachedLangs = readCachedLanguages()
    /* eslint-disable react-hooks/set-state-in-effect */
    if (initialQuery) {
      changeSource.current = 'discrete'
      setText(initialQuery)
    }
    if (hydratedMode !== 'auto') {
      changeSource.current = 'discrete'
      setMode(hydratedMode)
    }
    if (initialFrom === 'words' || initialFrom === 'kanji') setFromModule(initialFrom)
    if (initialKanji && [...initialKanji].length === 1) setLinkKanji(initialKanji)
    setKanjiOpen(readKanjiOpen())
    setOptions(readDisplayOptions())
    setHistory(readReaderHistory())
    setChoice(readLanguageChoice())
    if (cachedLangs) setLangs(cachedLangs)
    setImePreference(readIme())
    setHydratedSynced(true)
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [])
  // A ?kanji= link is only honoured once the dictionary knows the character.
  const knownLinkKanji = useMemo(() => {
    void kanjiReady
    void dictVersion
    return linkKanji && dictionaryModule?.getKanji(linkKanji) ? linkKanji : undefined
  }, [linkKanji, kanjiReady, dictVersion])
  const shownKanji = kanji ?? knownLinkKanji

  const retryLoad = (trigger?: EventTarget | null) => {
    const shouldRestore = hasActiveControlFocus(trigger)
    changeSource.current = 'discrete'
    setLoadError(undefined)
    setBootAttempt((n) => n + 1)
    restoreFocusToTextarea(shouldRestore)
  }

  const closeKanji = useCallback(() => {
    setKanji(undefined)
    setKanjiHistory([])
    setLinkKanji(undefined)
  }, [])

  const clearAnalysisState = useCallback(() => {
    setResult(undefined)
    setTranslated(undefined)
    setSelected(undefined)
    setAnalysisError(undefined)
    setBusy(false)
    lastAnalyzedTextRef.current = undefined
    setVisibleWordCount(WORD_CARD_BATCH_SIZE)
  }, [])

  const hasInput = Boolean(text.trim())
  const handleModeChange = useCallback((next: Mode) => {
    changeSource.current = 'discrete'
    setMode(next)
    const trimmed = text.trim()
    const nextInlineMismatch =
      trimmed && classifySpotifyInput(trimmed).status === 'none'
        ? detectInlineLockedMismatch(next, trimmed)
        : undefined
    const nextResolved = next === 'auto' ? detect(text) : next
    if (nextInlineMismatch || (nextResolved !== 'english' && !tokenizerReady)) {
      clearAnalysisState()
    }
    if (hasInput) closeKanji()
  }, [clearAnalysisState, closeKanji, hasInput, text, tokenizerReady])

  const resetModeToAuto = useCallback(() => {
    setMode((current) => (current === 'auto' ? current : 'auto'))
  }, [])

  const selectDiscreteText = useCallback((next: string) => {
    changeSource.current = 'discrete'
    resetModeToAuto()
    closeKanji()
    setText(next)
  }, [closeKanji, resetModeToAuto])

  const updateOptions = useCallback((next: DisplayOptions) => {
    setOptions(next)
    writeJson(READER_STORAGE_KEYS.display, next)
  }, [])
  const updateKanjiOpen = useCallback((next: boolean) => {
    setKanjiOpen(next)
    writeJson(READER_STORAGE_KEYS.kanjiOpen, next)
  }, [])
  const updateChoice = useCallback((next: LanguageChoice) => {
    setChoice(next)
    // Only the mode is kept for "auto", so the language follows the visitor's country.
    writeJson(READER_STORAGE_KEYS.translateTo, next)
  }, [])

  const toggleIme = () => {
    const next = !activeIme
    // Kana typed with it on is Japanese, so a Romaji or English tab would read it wrongly.
    if (next && disablesIme(mode)) handleModeChange('auto')
    setImePreference(next)
    writeJson(READER_STORAGE_KEYS.ime, next)
    textarea.current?.focus()
  }

  useEffect(() => {
    if (!hydratedSynced) return
    const skipLocale = choice.mode !== 'auto'
    if (hasCachedLanguages({ skipLocale })) return
    let cancelled = false
    detectLanguages({ skipLocale }).then((next) => {
      if (!cancelled) {
        setLangs((current) => (sameDetectedLanguages(current, next) ? current : next))
      }
    })
    return () => {
      cancelled = true
    }
  }, [hydratedSynced, choice.mode])


  const resolved = mode === 'auto' ? detect(text) : mode
  const input = text.trim()
  const spotifyInput = useMemo(() => classifySpotifyInput(input), [input])
  const spotifyLink = spotifyInput.status === 'valid' ? spotifyInput.link : undefined
  const invalidSpotify =
    spotifyInput.status === 'shortened' || spotifyInput.status === 'malformed'
      ? spotifyInput.status
      : undefined
  const baseSuppressAnalysis = !input || Boolean(spotifyLink) || Boolean(invalidSpotify)
  const inlineLockedMismatch = baseSuppressAnalysis ? undefined : detectInlineLockedMismatch(mode, input)
  // Empty input, a Spotify link (valid or invalid), or an inline locked-mode mismatch shows no analysis; derived here rather than reset from an effect.
  const suppressAnalysis = baseSuppressAnalysis || Boolean(inlineLockedMismatch)
  const needsKanji = Boolean(linkKanji) || Boolean(kanji)
  const needsCore = activeIme || !suppressAnalysis
  const needsTokenizer = activeIme || (!suppressAnalysis && resolved !== 'english')
  // In Auto mode, the tab of the detected input type is tinted.
  const detected = mode === 'auto' && !suppressAnalysis ? resolved : undefined

  // Load lightweight kanji metadata first when inspecting a kanji or opening a ?kanji= deep link.
  useEffect(() => {
    if (!needsKanji || kanjiReady) return
    let cancelled = false
    loadDictionaryModule()
      .then((dict) => dict.loadKanji())
      .then(() => {
        if (cancelled) return
        setKanjiReady(true)
      })
      .catch(() => {
        if (!cancelled) setLoadError('reader.dictionaryFailed')
      })
    return () => {
      cancelled = true
    }
  }, [needsKanji, kanjiReady, bootAttempt])

  // Defer dictionary bootstrap until analysis or the Japanese IME is active, or load it in the background after kanji metadata is ready for example words.
  const shouldLoadCore = needsCore || (needsKanji && kanjiReady)
  useEffect(() => {
    if (!shouldLoadCore || meta) return
    let cancelled = false
    loadDictionaryModule()
      .then((dict) => dict.loadCore())
      .then((m) => {
        if (cancelled) return
        setMeta(m)
        setKanjiReady(true)
        setDictVersion((v) => v + 1)
      })
      .catch(() => {
        if (!cancelled && needsCore) setLoadError('reader.dictionaryFailed')
      })
    return () => {
      cancelled = true
    }
  }, [shouldLoadCore, needsCore, meta, bootAttempt])

  useEffect(() => {
    if (!meta || meta.restCount === 0) return
    let cancelled = false
    loadDictionaryModule()
      .then((dict) => dict.loadRest())
      .then((n) => {
        if (!cancelled && n) setDictVersion((v) => v + 1)
      })
      .catch(() => {
        if (!cancelled) setLoadError('reader.dictionaryFailed')
      })
    return () => {
      cancelled = true
    }
  }, [meta, bootAttempt])

  // Defer Kuromoji worker initialization until Japanese/romaji input or the Japanese IME is active.
  useEffect(() => {
    if (!needsTokenizer || tokenizerReady) return
    let cancelled = false
    loadTokenizerModule()
      .then((mod) => mod.warmUp())
      .then(() => {
        if (!cancelled) setTokenizerReady(true)
      })
      .catch(() => {
        if (!cancelled) setLoadError('reader.analyzerFailed')
      })
    return () => {
      cancelled = true
    }
  }, [needsTokenizer, tokenizerReady, bootAttempt])

  // A pasted Spotify link is replaced by the title of the song, album or playlist; a song's lyrics load on request.
  useEffect(() => {
    if (!spotifyLink) return
    const controller = new AbortController()
    import('./lib/spotify')
      .then(async ({ fetchSpotifyInfo, SpotifyError }) => {
        if (controller.signal.aborted) return
        try {
          const info = await fetchSpotifyInfo(spotifyLink, controller.signal)
          if (controller.signal.aborted) return
          setSpotify({ status: 'done', link: spotifyLink, ...info })
          changeSource.current = 'discrete'
          resetModeToAuto()
          closeKanji()
          setText(info.title)
        } catch (err) {
          if (!controller.signal.aborted) {
            if (!(err instanceof SpotifyError)) console.error('Unexpected Spotify details error', err)
            const code: SpotifyErrorCode = err instanceof SpotifyError ? err.code : 'load_failed'
            setSpotify({ status: 'error', link: spotifyLink, code })
          }
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          console.error('Failed to load Spotify module', err)
          setSpotify({ status: 'error', link: spotifyLink, code: 'load_failed' })
        }
      })
    return () => controller.abort()
  }, [spotifyLink, spotifyRetry, closeKanji, resetModeToAuto])

  const latestTextRef = useRef(text)
  useEffect(() => {
    latestTextRef.current = text
  }, [text])
  const spotifyRef = useRef(spotify)
  useEffect(() => {
    spotifyRef.current = spotify
  }, [spotify])

  const lyricsRequest = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => lyricsRequest.current?.abort(), [])
  const handleTextChange = useCallback((next: string, source: TextChangeSource = 'typing') => {
    changeSource.current = source
    closeKanji()
    setText(next)
    const trimmed = next.trim()
    if (!trimmed) {
      clearAnalysisState()
      lyricsRequest.current?.abort()
      spotifyRef.current = undefined
      setSpotify(undefined)
      return
    }
    const classification = classifySpotifyInput(trimmed)
    if (classification.status === 'valid') {
      clearAnalysisState()
      resetModeToAuto()
      lyricsRequest.current?.abort()
      if (spotifyRef.current?.link.url !== classification.link.url) {
        spotifyRef.current = undefined
      }
      setSpotify((current) =>
        !current || current.link.url !== classification.link.url
          ? undefined
          : current.status === 'done' && current.lyrics?.status === 'loading'
            ? { ...current, lyrics: undefined }
            : current,
      )
      return
    }
    if (classification.status === 'shortened' || classification.status === 'malformed') {
      clearAnalysisState()
    }
    if (
      classification.status === 'shortened' ||
      classification.status === 'malformed' ||
      source === 'discrete' ||
      !isRelatedToSpotifyTrack(trimmed, spotifyRef.current)
    ) {
      lyricsRequest.current?.abort()
      spotifyRef.current = undefined
      setSpotify(undefined)
    }
    const nextInlineMismatch =
      classification.status === 'none' ? detectInlineLockedMismatch(mode, trimmed) : undefined
    const nextResolved = mode === 'auto' ? detect(next) : mode
    if (nextInlineMismatch || (nextResolved !== 'english' && !tokenizerReady)) {
      clearAnalysisState()
    }
  }, [clearAnalysisState, closeKanji, mode, resetModeToAuto, tokenizerReady])
  const handleChipSelect = useCallback((value: string, targetMode: Mode = 'auto', trigger?: EventTarget | null) => {
    const shouldRestore = hasActiveControlFocus(trigger)
    if (mode !== targetMode) handleModeChange(targetMode)
    const trimmed = value.trim()
    const nextInlineMismatch =
      trimmed && classifySpotifyInput(trimmed).status === 'none'
        ? detectInlineLockedMismatch(targetMode, trimmed)
        : undefined
    const nextResolved = targetMode === 'auto' ? detect(value) : targetMode
    if (nextInlineMismatch || (nextResolved !== 'english' && !tokenizerReady)) {
      clearAnalysisState()
    }
    handleTextChange(value, 'discrete')
    restoreFocusToTextarea(shouldRestore)
  }, [mode, handleModeChange, handleTextChange, restoreFocusToTextarea, tokenizerReady, clearAnalysisState])
  const dismissSpotify = useCallback(() => {
    const shouldRestore =
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      Boolean(spotifyCardRef.current?.contains(document.activeElement))
    lyricsRequest.current?.abort()
    spotifyRef.current = undefined
    setSpotify(undefined)
    if (spotifyLink) {
      closeKanji()
      clearAnalysisState()
      setText('')
    }
    restoreFocusToTextarea(shouldRestore)
  }, [spotifyLink, closeKanji, clearAnalysisState, restoreFocusToTextarea])
  const requestLyrics = (link: SpotifyLink, requestedFrom: string) => {
    lyricsRequest.current?.abort()
    const controller = new AbortController()
    lyricsRequest.current = controller
    // Later results only land while the card still shows this song.
    const update = (lyrics: LyricsState) => {
      if (controller.signal.aborted) return
      setSpotify((s) => (s?.status === 'done' && s.link.url === link.url ? { ...s, lyrics } : s))
    }
    update({ status: 'loading' })
    import('./lib/spotify')
      .then(async ({ fetchSpotifyLyrics, SpotifyError }) => {
        if (controller.signal.aborted) return
        try {
          const text = await fetchSpotifyLyrics(link, controller.signal)
          if (controller.signal.aborted) return
          update(text ? { status: 'done', text } : { status: 'missing' })
          // Swap the current text for the lyrics unless the song changed or the visitor edited it meanwhile.
          if (
            text &&
            spotifyRef.current?.status === 'done' &&
            spotifyRef.current.link.url === link.url &&
            latestTextRef.current.trim() === requestedFrom
          ) {
            changeSource.current = 'discrete'
            resetModeToAuto()
            closeKanji()
            setText(text)
          }
        } catch (err) {
          if (!controller.signal.aborted) {
            if (!(err instanceof SpotifyError)) console.error('Unexpected Spotify lyrics error', err)
            const code: SpotifyErrorCode = err instanceof SpotifyError ? err.code : 'lyrics_failed'
            update({ status: 'error', code })
          }
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          console.error('Failed to load Spotify module', err)
          update({ status: 'error', code: 'lyrics_failed' })
        }
      })
  }

  const waitingForAssets = !dictVersion || (resolved !== 'english' && !tokenizerReady)
  const result = suppressAnalysis || waitingForAssets ? undefined : rawResult
  const visibleAnalysisError = suppressAnalysis || waitingForAssets ? undefined : analysisError
  const busy = rawBusy && !suppressAnalysis && !waitingForAssets
  const spotifyView: SpotifyState | undefined =
    spotifyLink && spotify?.link.url !== spotifyLink.url ? { status: 'loading', link: spotifyLink } : spotify

  // Prefetch only the relevant post-submission chunks when the user begins typing or ?q= hydrates.
  const hasMultipleLines = useMemo(
    () => input.split(/\r\n?|\n/).filter((line) => line.trim()).length > 1,
    [input],
  )
  useEffect(() => {
    if (suppressAnalysis) return
    if (resolved === 'english') {
      import('./components/WordCard').catch(() => {})
      return
    }
    if (resolved === 'romaji') {
      loadRomajiModule().catch(() => {})
    }
    import('./lib/glyph-normalize').catch(() => {})
    import('./lib/analyze').catch(() => {})
    if (hasMultipleLines) {
      import('./components/LyricsView').catch(() => {})
    } else {
      import('./components/SentenceView').catch(() => {})
      import('./components/WordCard').catch(() => {})
    }
  }, [suppressAnalysis, resolved, hasMultipleLines])

  // Normalize line endings for Japanese/romaji analysis and translation; romajiToKana resolves lazily inside async effects.
  const rawTranslateInput = !suppressAnalysis && resolved !== 'english'
    ? input.replace(/\r\n?/g, '\n')
    : undefined
  const analysisInputKey = rawTranslateInput ? `${resolved}:${rawTranslateInput}` : undefined

  // Analyze shortly after typing stops; discrete actions run immediately once assets are ready.
  useEffect(() => {
    const id = ++run.current
    if (suppressAnalysis) {
      lastAnalyzedTextRef.current = undefined
      return
    }
    if (!dictVersion || (resolved !== 'english' && !tokenizerReady)) return
    let cancelled = false
    const sourceKind = changeSource.current
    const delay = sourceKind === 'discrete' ? 0 : 280
    const timer = setTimeout(async () => {
      if (cancelled || id !== run.current) return
      setBusy(true)
      setAnalysisError(undefined)
      try {
        let next: Result
        if (resolved === 'english') {
          const dict = await loadDictionaryModule()
          if (cancelled || id !== run.current) return
          const words = await dict.searchEnglishAsync(input)
          if (cancelled || id !== run.current) return
          let romajiKana: string | undefined
          if (words.length === 0 && detect(input) === 'romaji') {
            try {
              const { romajiToKana } = await loadRomajiModule()
              if (cancelled || id !== run.current) return
              romajiKana = romajiToKana(input)
            } catch {
              // Fall back to the raw query in the DeepL link if the optional romaji chunk fails to load.
            }
          }
          next = { kind: 'english', query: input, words, romajiKana }
        } else {
          const [{ japaneseGlyphs }, { analyze, readingLines, transcriptions }, tokenizer] = await Promise.all([
            import('./lib/glyph-normalize'),
            import('./lib/analyze'),
            loadTokenizerModule(),
          ])
          if (cancelled || id !== run.current) return
          const source = await normalizeForJapanese(rawTranslateInput!, resolved, japaneseGlyphs)
          if (cancelled || id !== run.current) return
          const tokens = await tokenizer.tokenize(source)
          if (cancelled || id !== run.current) return
          const segments = analyze(tokens)
          const lines = readingLines(segments)
          const lyrics = lines.filter((line) => line.text.trim()).length > 1
          next = {
            kind: 'analysis',
            inputKey: analysisInputKey!,
            query: input,
            resolved,
            text: source,
            segments,
            lines,
            lyrics,
            transcriptions: lyrics ? undefined : transcriptions(segments),
          }
        }
        if (!cancelled && id === run.current) {
          if (next.kind === 'analysis' && !next.lyrics) {
            if (!isSamePassageEdit(lastAnalyzedTextRef.current, next.text, sourceKind)) {
              setVisibleWordCount(WORD_CARD_BATCH_SIZE)
            }
            lastAnalyzedTextRef.current = next.text
          } else {
            lastAnalyzedTextRef.current = undefined
            setVisibleWordCount(WORD_CARD_BATCH_SIZE)
          }
          setResult(next)
          setAnalysisError(undefined)
          setSelected(undefined)
        }
      } catch {
        if (!cancelled && id === run.current) {
          setResult(undefined)
          setAnalysisError('reader.analysisFailed')
        }
      } finally {
        if (!cancelled && id === run.current) setBusy(false)
      }
    }, delay)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [input, rawTranslateInput, analysisInputKey, suppressAnalysis, resolved, dictVersion, tokenizerReady, analysisRetry])

  // Translate in parallel with analysis; debounce typing to protect the free quota, but run discrete actions immediately.
  const lines = result?.kind === 'analysis' ? result.lines : EMPTY_LINES
  const lyrics = result?.kind === 'analysis' ? result.lyrics : false
  const resultInputKey = result?.kind === 'analysis' ? result.inputKey : undefined
  const translationConfigured = langs?.translationConfigured
  const translation: Translation | undefined =
    !resultInputKey || !target
      ? undefined
      : translationConfigured === false
        ? UNAVAILABLE_TRANSLATION
        : translated && translated.inputKey === resultInputKey && translated.target === target
          ? translated.value
          : LOADING_TRANSLATION
  const lastTranslated = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!rawTranslateInput || !analysisInputKey) {
      lastTranslated.current = undefined
      return
    }
    if (!target || translationConfigured !== true) return
    const controller = new AbortController()
    const publish = (value: Translation) => {
      if (controller.signal.aborted) return
      setTranslated({ inputKey: analysisInputKey, target, value })
    }
    // Wait only when typing new text; discrete actions, language switches, and retries start immediately.
    const delay = changeSource.current === 'discrete' || analysisInputKey === lastTranslated.current ? 0 : 900
    lastTranslated.current = analysisInputKey
    const timer = setTimeout(() => {
      Promise.all([import('./lib/glyph-normalize'), import('./lib/translate')])
        .then(async ([{ japaneseGlyphs }, { translate, translateLines, TranslationError }]) => {
          if (controller.signal.aborted) return
          const source = await normalizeForJapanese(rawTranslateInput, resolved, japaneseGlyphs)
          if (controller.signal.aborted) return
          const sourceLines = source.split('\n')
          const isMultiLine = sourceLines.filter((line) => line.trim()).length > 1
          try {
            const translatedResult = await (isMultiLine
              ? translateLines(sourceLines, target, controller.signal)
              : translate(source, target, controller.signal))
            if (translatedResult.skipped) {
              publish(UNTRANSLATED_TRANSLATION)
            } else {
              publish({
                status: 'done',
                value: translatedResult.text,
                provider: translatedResult.provider,
                lines: translatedResult.lines,
                groups: translatedResult.groups,
              })
            }
          } catch (err) {
            if (controller.signal.aborted) return
            if (err instanceof TranslationError && err.code === 'unconfigured') {
              publish(UNAVAILABLE_TRANSLATION)
              return
            }
            if (!(err instanceof TranslationError)) {
              console.error('Unexpected translation error', err)
            }
            const code: TranslationErrorCode =
              err instanceof TranslationError && err.code ? err.code : 'upstream_error'
            const retryable = err instanceof TranslationError ? err.retryable : true
            publish({ status: 'error', code, retryable })
          }
        })
        .catch((err) => {
          if (controller.signal.aborted) return
          console.error('Failed to load translation module', err)
          publish({ status: 'error', code: 'upstream_error', retryable: true })
        })
    }, delay)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [rawTranslateInput, analysisInputKey, resolved, target, translationConfigured, translationRetry])

  const retryTranslation = useCallback(() => {
    changeSource.current = 'discrete'
    setTranslated(undefined)
    setTranslationRetry((n) => n + 1)
  }, [])

  // Keep the URL shareable (debounced and byte-capped) and remember finished queries.
  const urlSync = useMemo(() => createDebouncedUrlSync(), [])
  useEffect(() => {
    if (!hydratedSynced) return
    urlSync.schedule(input, mode, { kanji: shownKanji, from: fromModule })
    return () => urlSync.cancel()
  }, [hydratedSynced, urlSync, input, mode, shownKanji, fromModule])

  const isLoadedSpotifyLyrics =
    spotify?.status === 'done' &&
    spotify.lyrics?.status === 'done' &&
    normalizeTrackText(input) === normalizeTrackText(spotify.lyrics.text)

  const hasCurrentResult = Boolean(
    result &&
      (result.kind === 'english'
        ? resolved === 'english' && result.query === input
        : resolved !== 'english' && result.query === input && result.resolved === resolved),
  )
  const noMatches = result?.kind === 'english' && result.words.length === 0
  const emptyQueryMode = noMatches ? detect(result.query) : undefined
  const isEnglishEmptyMismatch = noMatches && emptyQueryMode !== 'english'
  const lockedEnglishMismatch = detectLockedEnglishMismatch({ mode, input, suppressAnalysis, result })
  const lockedModeMismatch: LockedModeMismatch | undefined =
    inlineLockedMismatch ?? (lockedEnglishMismatch ? 'english' : undefined)

  const canPersistHistory =
    hydratedSynced &&
    !suppressAnalysis &&
    input.length <= MAX_HISTORY_ENTRY_CHARS &&
    !isLoadedSpotifyLyrics &&
    !busy &&
    hasCurrentResult &&
    !loadError &&
    !visibleAnalysisError &&
    !noMatches &&
    !lockedModeMismatch

  useEffect(() => {
    if (!canPersistHistory) return
    const timer = setTimeout(() => {
      setHistory((h) => {
        const entry = toHistoryEntry(input, mode)
        const next = [entry, ...h.filter((x) => x.text !== input)].slice(0, 8)
        writeReaderHistory(next)
        return next
      })
    }, 2500)
    return () => clearTimeout(timer)
  }, [canPersistHistory, input, mode])

  const words = useMemo(
    () => (result?.kind === 'analysis' ? result.segments.filter((s) => s.type === 'word') : []),
    [result],
  )
  const keyedWords = useMemo(() => assignWordCardKeys(words), [words])
  const visibleWords = useMemo(() => keyedWords.slice(0, visibleWordCount), [keyedWords, visibleWordCount])
  const remainingWordCount = Math.max(0, keyedWords.length - visibleWords.length)

  const selectWord = useCallback((index: number) => {
    setSelected(index)
    const existing = document.getElementById(`word-${index}`)
    if (existing) {
      pendingScrollIndexRef.current = undefined
      existing.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    const wordPosition = words.findIndex((w) => w.index === index)
    if (wordPosition !== -1) {
      pendingScrollIndexRef.current = index
      setVisibleWordCount((current) => Math.max(current, wordPosition + 1))
    }
  }, [words])
  const toggleSelected = useCallback((index: number) => {
    setSelected((current) => (current === index ? undefined : index))
  }, [])
  const showKanjiButtonRef = useRef<HTMLButtonElement | null>(null)
  const hideKanjiButtonRef = useRef<HTMLButtonElement | null>(null)
  const pendingKanjiPanelFocusRef = useRef<'show' | 'hide' | null>(null)

  const selectKanji = useCallback((char: string) => {
    setKanji(char)
    setKanjiHistory([])
  }, [])
  const openKanji = useCallback((char: string) => {
    pendingKanjiPanelFocusRef.current = null
    setKanji(char)
    setKanjiHistory([])
    updateKanjiOpen(true)
  }, [updateKanjiOpen])
  const showKanjiPanel = useCallback(() => {
    pendingKanjiPanelFocusRef.current = 'hide'
    updateKanjiOpen(true)
  }, [updateKanjiOpen])
  const hideKanjiPanel = useCallback(() => {
    pendingKanjiPanelFocusRef.current = 'show'
    updateKanjiOpen(false)
  }, [updateKanjiOpen])
  const closeStandaloneKanji = useCallback(() => {
    closeKanji()
    textarea.current?.focus()
  }, [closeKanji])

  const sentenceTranscriptions = result?.kind === 'analysis' ? result.transcriptions : undefined
  const loading = !loadError && ((needsCore && !meta) || (needsKanji && !kanjiReady) || (needsTokenizer && !tokenizerReady))
  const showInputSpinner = loading || busy || spotifyView?.status === 'loading'
  const liveStatus = loading
    ? t('reader.loadingDictionary')
    : busy
      ? t('reader.working')
      : null
  // Unsuppressed input with no result or error yet is waiting on the dictionary, the tokenizer, the debounce or the analysis itself.
  const showAnalysisLoading = !suppressAnalysis && !result && !loadError && !visibleAnalysisError
  const announce = useAnnounce()

  const handleShowMoreWords = useCallback(() => {
    const currentVisible = Math.min(visibleWordCount, keyedWords.length)
    const nextVisible = Math.min(keyedWords.length, currentVisible + WORD_CARD_BATCH_SIZE)
    if (nextVisible >= keyedWords.length && document.activeElement === showMoreButtonRef.current) {
      pendingFocusWordIndexRef.current = keyedWords[currentVisible]?.segment.index
    }
    setVisibleWordCount(nextVisible)
    announce(t('reader.words.showingCount', { shown: nextVisible, total: keyedWords.length }))
  }, [announce, keyedWords, t, visibleWordCount])

  const shouldObserveMoreWords = result?.kind === 'analysis' && !lyrics && remainingWordCount > 0
  useEffect(() => {
    if (!shouldObserveMoreWords || typeof IntersectionObserver === 'undefined') return
    const sentinel = loadMoreSentinelRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleWordCount((current) => Math.min(keyedWords.length, current + WORD_CARD_BATCH_SIZE))
        }
      },
      { rootMargin: '200px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [shouldObserveMoreWords, keyedWords.length])

  useEffect(() => {
    const targetIndex = pendingScrollIndexRef.current
    if (targetIndex === undefined) return
    const el = document.getElementById(`word-${targetIndex}`)
    if (!el) return
    pendingScrollIndexRef.current = undefined
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    let done = false
    const recenterIfNeeded = () => {
      if (done) return
      done = true
      window.removeEventListener('scrollend', recenterIfNeeded)
      const rect = el.getBoundingClientRect()
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }
    window.addEventListener('scrollend', recenterIfNeeded, { once: true })
    const fallback = setTimeout(recenterIfNeeded, 700)
    return () => {
      done = true
      clearTimeout(fallback)
      window.removeEventListener('scrollend', recenterIfNeeded)
    }
  }, [visibleWordCount, selected, keyedWords])

  useEffect(() => {
    const focusIndex = pendingFocusWordIndexRef.current
    if (focusIndex === undefined) return
    const el = document.getElementById(`word-${focusIndex}`)
    if (!el) return
    pendingFocusWordIndexRef.current = undefined
    el.setAttribute('tabindex', '-1')
    el.focus()
    el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true })
  }, [visibleWordCount, keyedWords])
  const emptyDeeplUrl = noMatches
    ? emptyQueryMode && emptyQueryMode !== 'english'
      ? `https://www.deepl.com/translator#ja/${toTag(target ?? 'EN-US').toLowerCase()}/${encodeURIComponent(
          emptyQueryMode === 'romaji' ? (result.romajiKana ?? result.query) : result.query,
        )}`
      : `https://www.deepl.com/translator#${lang === 'es' ? 'es' : 'en'}/ja/${encodeURIComponent(result.query)}`
    : undefined
  useEffect(() => {
    if (!noMatches || resolved !== 'english') return
    if (lockedEnglishMismatch) {
      announce(`${t('reader.englishEmpty.lockedTitle')}. ${t('reader.englishEmpty.lockedDescription')}`)
      return
    }
    announce(`${t('reader.englishEmpty.title')}. ${t('reader.englishEmpty.description')}`)
  }, [announce, lockedEnglishMismatch, noMatches, resolved, t])
  useAnnounceStatus(
    inlineLockedMismatch
      ? {
          key: inlineLockedMismatch,
          message: `${t(MODE_MISMATCH_COPY[inlineLockedMismatch].title)}. ${t(MODE_MISMATCH_COPY[inlineLockedMismatch].description)}`,
          politeness: 'polite',
        }
      : null,
  )
  useAnnounceStatus(
    invalidSpotify
      ? {
          key: invalidSpotify,
          message:
            invalidSpotify === 'shortened'
              ? `${t('reader.spotify.invalid.shortenedTitle')}. ${t('reader.spotify.invalid.shortenedDescription')}`
              : `${t('reader.spotify.invalid.malformedTitle')}. ${t('reader.spotify.invalid.malformedDescription')}`,
          politeness: 'polite',
        }
      : null,
  )
  useAnnounceStatus(
    loadError ? { key: loadError, message: t(loadError), politeness: 'assertive' } : null,
  )
  useAnnounceStatus(
    visibleAnalysisError
      ? { key: visibleAnalysisError, message: t(visibleAnalysisError), politeness: 'assertive' }
      : null,
  )

  const language = useMemo(
    () => ({ languages: langs?.languages ?? [], detected: langs?.detected, choice, onChoice: updateChoice, target }),
    [langs, choice, updateChoice, target],
  )

  // Wide screens keep the kanji in a side panel; narrow ones open it as a sheet.
  const wide = useSyncExternalStore(subscribeWide, getWideSnapshot, getWideServerSnapshot)
  // Recomputed when result, kanji metadata, or dictionary version changes: getKanji only answers once kanji metadata has loaded.
  const firstKanji = useMemo(() => {
    void kanjiReady
    void dictVersion
    return result?.kind === 'analysis'
      ? [...result.text].find((c) => dictionaryModule?.getKanji(c))
      : result?.kind === 'english'
        ? [...(result.words[0]?.kanji[0] ?? '')].find((c) => dictionaryModule?.getKanji(c))
        : undefined
  }, [result, kanjiReady, dictVersion])
  const panelKanji = shownKanji ?? firstKanji
  const shouldPreloadKanji = !suppressAnalysis || Boolean(panelKanji ?? linkKanji)
  useEffect(() => {
    if (!shouldPreloadKanji) return
    if (wide) {
      import('./components/KanjiDetails').catch(() => {})
    } else {
      import('./components/KanjiSheet').catch(() => {})
    }
  }, [wide, shouldPreloadKanji])
  const folded = lyrics && !kanjiOpen
  const showKanjiSidebar = Boolean(wide && panelKanji && !folded && !noMatches)
  useEffect(() => () => clearTimeout(pasteTimer.current), [])
  const showPasteFeedback = (message: string) => {
    clearTimeout(pasteTimer.current)
    setPasteFeedback(message)
    announce(message)
    pasteTimer.current = setTimeout(() => setPasteFeedback(undefined), 3000)
  }
  const paste = () => {
    if (!navigator.clipboard?.readText) {
      showPasteFeedback(t("reader.pasteUnavailable"))
      return
    }
    navigator.clipboard.readText().then(
      (value) => {
        if (value) {
          handleTextChange(value, 'discrete')
          clearTimeout(pasteTimer.current)
          setPasteFeedback(undefined)
        } else {
          showPasteFeedback(t("reader.pasteEmpty"))
        }
      },
      () => showPasteFeedback(t("reader.pasteBlocked")),
    )
  }

  const { totalCount: reviewDeckCount, storageError: reviewDeckStorageError } = useReviewDeckCounts()
  const shouldShowStudyBridge = Boolean(fromModule || reviewDeckCount > 0 || reviewDeckStorageError)
  const [studyBridgeMounted, setStudyBridgeMounted] = useState(false)
  if (shouldShowStudyBridge && !studyBridgeMounted) {
    setStudyBridgeMounted(true)
  }
  const [studyDockActive, setStudyDockActive] = useState(false)
  const hasResults = Boolean(lyrics || words.length > 0 || result?.kind === 'english')
  const activeInspectorKanji = wide && hasResults ? panelKanji : shownKanji
  const previousKanji = kanjiHistory.at(-1)
  const jumpToKanji = useCallback((next: string) => {
    if (next === activeInspectorKanji) return
    if (activeInspectorKanji) {
      setKanjiHistory((prev) => [...prev, activeInspectorKanji].slice(-MAX_KANJI_HISTORY))
    }
    setKanji(next)
  }, [activeInspectorKanji])
  const goBackKanji = useCallback(() => {
    if (!previousKanji) return
    setKanjiHistory((prev) => prev.slice(0, -1))
    setKanji(previousKanji)
  }, [previousKanji])

  useEffect(() => {
    if (!wide || !lyrics || !hasResults || !panelKanji || noMatches) {
      pendingKanjiPanelFocusRef.current = null
      return
    }
    const intent = pendingKanjiPanelFocusRef.current
    if (!intent) return

    if (intent === 'show' && folded) {
      pendingKanjiPanelFocusRef.current = null
      focusFirstAvailableTarget(showKanjiButtonRef, { includeMainFallback: true })
    } else if (intent === 'hide' && !folded) {
      pendingKanjiPanelFocusRef.current = null
      focusFirstAvailableTarget(hideKanjiButtonRef, { includeMainFallback: true })
    }
  }, [wide, lyrics, hasResults, panelKanji, noMatches, folded])

  useEffect(() => () => {
    pendingKanjiPanelFocusRef.current = null
    cancelFocusRestoreRef.current?.()
  }, [])

  return (
    <div className={`reader ${studyDockActive ? 'pb-24 sm:pb-20' : ''}`} lang={lang}>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          {lang !== 'ja' && <p lang="ja" className="font-hand text-lg text-primary">ルビ · 読む</p>}
          <h1 className="font-hand text-3xl font-semibold leading-tight tracking-[-0.02em] sm:text-[40px]">{title}</h1>
        </div>
        <RadioOptionGroup<Mode>
          className="seg-switch"
          ariaLabel={t('reader.inputType')}
          value={mode}
          onValueChange={handleModeChange}
          options={MODES.map(m => ({
            value: m.id,
            detected: detected === m.id,
            content: <>
              {t(m.labelKey)}
              {detected === m.id && <>
                <span aria-hidden="true" className="seg-detected-dot" />
                <span className="sr-only"> ({t('reader.detected')})</span>
              </>}
            </>,
          }))}
        />
      </div>

      <div className="space-y-5">
          <Card className={`overflow-hidden ${invalidSpotify ? 'border-primary/60' : ''}`}>
            {loading && (
              <div className="h-0.5 overflow-hidden bg-primary/10" role="progressbar" aria-label={t('reader.loadingDictionary')}>
                <div className="h-full w-1/3 motion-safe:animate-[slide_1.1s_ease-in-out_infinite] bg-primary" />
              </div>
            )}
            <div className="relative">
              <JapaneseTextarea
                textareaRef={textarea}
                ime={activeIme}
                value={text}
                onValueChange={handleTextChange}
                placeholder={t("reader.inputPlaceholder")}
                aria-label={t('reader.inputLabel')}
                rows={3}
                spellCheck={false}
                lang="ja"
                aria-invalid={invalidSpotify ? true : undefined}
                aria-describedby={invalidSpotify ? spotifyHintId : undefined}
                className="block min-h-28 w-full resize-y bg-transparent px-6 py-5 pr-12 font-hand text-[22px] leading-relaxed placeholder:text-base placeholder:text-muted-foreground focus:outline-none sm:text-[26px] sm:placeholder:text-lg"
              />
              <LiveRegion className="sr-only">{liveStatus}</LiveRegion>
              {showInputSpinner && (
                <LoaderCircle aria-hidden="true" className="pointer-events-none absolute top-4 right-4 size-4 motion-safe:animate-spin text-muted-foreground" />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-border bg-background/50 px-3.5 py-2.5">
              <button type="button" onClick={paste} aria-label={t('reader.paste')} title={t('reader.paste')} className="reader-tool-button">
                <ClipboardPaste className="size-[18px]" />
              </button>
              {pasteFeedback && (
                <span className="text-xs text-destructive">
                  {pasteFeedback}
                </span>
              )}
              {text && (
                <button
                  type="button"
                  onClick={(e) => {
                    const shouldRestore = hasActiveControlFocus(e.currentTarget)
                    handleTextChange('', 'discrete')
                    restoreFocusToTextarea(shouldRestore)
                  }}
                  aria-label={t('reader.clear')}
                  title={t('reader.clear')}
                  className="reader-tool-button"
                >
                  <X className="size-[18px]" />
                </button>
              )}
              {!input && history.length > 0 && (
                <div
                  role="group"
                  aria-label={t("reader.suggestions")}
                  className="inline-flex shrink-0 items-center rounded-full border border-border bg-secondary/70 p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={!showingRecent}
                    onClick={() => setChipTab('examples')}
                    className={`inline-flex min-h-11 items-center rounded-full px-3 text-xs transition-colors sm:h-7 sm:min-h-7 sm:py-1 ${
                      !showingRecent ? 'bg-foreground font-semibold text-card' : 'font-medium text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t("reader.examples")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={showingRecent}
                    onClick={() => setChipTab('recent')}
                    className={`inline-flex min-h-11 items-center rounded-full px-3 text-xs transition-colors sm:h-7 sm:min-h-7 sm:py-1 ${
                      showingRecent ? 'bg-foreground font-semibold text-card' : 'font-medium text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t("reader.recent")}
                  </button>
                </div>
              )}
              {!input && (showingRecent
                ? history.map((entry) => {
                    const preview = formatHistoryPreview(entry.text)
                    const entryMode: Mode = entry.mode ?? 'auto'
                    const modeLabel = entryMode !== 'auto' ? t(MODE_LABEL_KEYS[entryMode]) : undefined
                    return {
                      value: entry.text,
                      mode: entryMode,
                      modeLabel,
                      label: preview.label,
                      title: modeLabel ? `${preview.title} (${modeLabel})` : preview.title,
                      labelKey: undefined,
                    }
                  })
                : EXAMPLES.map((ex) => ({ ...ex, mode: 'auto' as Mode, modeLabel: undefined, title: undefined }))
              ).slice(0, 6).map((ex) => (
                <ActionButton
                  key={ex.value}
                  variant="secondary"
                  title={ex.title}
                  onClick={(e) => handleChipSelect(ex.value, ex.mode, e.currentTarget)}
                  className="max-w-[14rem] justify-start truncate px-3 py-1 font-hand text-sm font-normal text-muted-foreground shadow-none hover:bg-card hover:text-primary sm:max-w-[16rem]"
                >
                  {showingRecent && <Clock className="size-3 shrink-0" />}
                  {parseSpotifyLink(ex.value) && <Music className="size-3 shrink-0 text-[#1db954]" />}
                  <span lang={!ex.labelKey && hasJapanese(ex.label ?? ex.value) ? "ja" : undefined} className="truncate">{ex.labelKey ? t(ex.labelKey) : (ex.label ?? ex.value)}</span>
                  {ex.modeLabel && (
                    <span className="shrink-0 rounded-full bg-secondary px-1.5 py-0.5 font-sans text-[10px] font-medium leading-none text-muted-foreground">
                      {ex.modeLabel}
                    </span>
                  )}
                </ActionButton>
              ))}
              {!input && showingRecent && (
                <ActionButton
                  variant="ghost"
                  onClick={(e) => clearHistory(e.currentTarget)}
                  title={t("reader.clearHistory")}
                  className="rounded-full px-2.5 text-xs"
                >
                  {t("reader.clear")}
                </ActionButton>
              )}
              <ActionButton
                variant={activeIme ? 'primary' : 'secondary'}
                onClick={toggleIme}
                aria-pressed={activeIme}
                className={`ml-auto whitespace-nowrap shadow-none transition-colors ${
                  activeIme
                    ? 'hover:bg-primary-soft'
                    : 'font-semibold text-muted-foreground hover:bg-card hover:text-foreground'
                }`}
              >
                <span lang="ja" aria-hidden="true" className="text-sm leading-none">あ</span>
                <span>{t("reader.ime.label")}</span>
              </ActionButton>
            </div>
            {activeIme && (
              <div className="border-t border-border/60 bg-background/40 px-4 py-2">
                <p className="text-xs text-muted-foreground">
                  <span className="sm:hidden">{t("reader.ime.instructions.narrow")}</span>
                  <span className="hidden sm:inline">{t("reader.ime.instructions")}</span>
                </p>
              </div>
            )}
          </Card>

          {invalidSpotify && (
            <div className="rounded-2xl border border-primary/35 bg-primary/5 px-5 py-4 shadow-sm">
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
                <div className="flex items-start gap-3.5">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full border border-primary/25 bg-primary/10 text-primary"
                  >
                    <Music className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold leading-snug text-foreground">
                      {t(
                        invalidSpotify === 'shortened'
                          ? 'reader.spotify.invalid.shortenedTitle'
                          : 'reader.spotify.invalid.malformedTitle',
                      )}
                    </h2>
                    <p id={spotifyHintId} className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {t(
                        invalidSpotify === 'shortened'
                          ? 'reader.spotify.invalid.shortenedDescription'
                          : 'reader.spotify.invalid.malformedDescription',
                      )}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2 self-end md:self-center">
                  <ActionButton
                    variant="secondary"
                    onClick={(e) => handleChipSelect(EXAMPLE_SONG_URL, 'auto', e.currentTarget)}
                  >
                    <Music aria-hidden="true" className="size-3.5 text-primary" />
                    <span>{t('reader.spotify.invalid.tryExample')}</span>
                  </ActionButton>
                  <ActionButton
                    variant="ghost"
                    onClick={() => {
                      handleTextChange('', 'discrete')
                      textarea.current?.focus()
                    }}
                    className="rounded-full px-3 text-xs hover:bg-primary/10"
                  >
                    {t('reader.clear')}
                  </ActionButton>
                </div>
              </div>
            </div>
          )}

          {spotifyView &&
            input &&
            !invalidSpotify &&
            (spotifyView.status === 'done' || spotifyLink?.url === spotifyView.link.url) && (
            <SpotifySource
              ref={spotifyCardRef}
              state={spotifyView}
              activeText={input}
              fallbackFocusTarget={textarea}
              onSelectText={selectDiscreteText}
              onDismiss={dismissSpotify}
              onRetry={() => {
                setSpotify(undefined)
                setSpotifyRetry((n) => n + 1)
              }}
              onRequestLyrics={() => spotifyView.status === 'done' && requestLyrics(spotifyView.link, input)}
            />
          )}

          {loadError && (
            <Card className="border-destructive/40 bg-destructive-soft p-4 text-sm text-destructive-soft-foreground">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>{t(loadError)}</span>
                <ActionButton variant="danger" onClick={(e) => retryLoad(e.currentTarget)}>
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  {t("reader.spotify.retry")}
                </ActionButton>
              </div>
            </Card>
          )}

          {visibleAnalysisError && (
            <Card className="border-destructive/40 bg-destructive-soft p-4 text-sm text-destructive-soft-foreground">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>{t(visibleAnalysisError)}</span>
                <ActionButton
                  variant="danger"
                  onClick={(e) => {
                    const shouldRestore = hasActiveControlFocus(e.currentTarget)
                    changeSource.current = 'discrete'
                    setAnalysisError(undefined)
                    setAnalysisRetry((n) => n + 1)
                    restoreFocusToTextarea(shouldRestore)
                  }}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  {t("reader.spotify.retry")}
                </ActionButton>
              </div>
            </Card>
          )}

          {inlineLockedMismatch && (
            <Card className="px-5 py-4">
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
                <div className="flex items-start gap-3.5">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-muted-foreground"
                  >
                    <BookOpen className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold leading-snug text-foreground">
                      {t(MODE_MISMATCH_COPY[inlineLockedMismatch].title)}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {t(MODE_MISMATCH_COPY[inlineLockedMismatch].description)}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2 self-end md:self-center">
                  <ActionButton
                    variant="primary"
                    onClick={(e) => {
                      const shouldRestore = hasActiveControlFocus(e.currentTarget)
                      handleModeChange('auto')
                      restoreFocusToTextarea(shouldRestore)
                    }}
                  >
                    <span>{t('reader.englishEmpty.switchToAuto')}</span>
                  </ActionButton>
                </div>
              </div>
            </Card>
          )}

          {showAnalysisLoading && (
            <AnalysisLoadingCard label={loading ? t('reader.loadingDictionary') : t('reader.working')} />
          )}

          {result?.kind === 'analysis' && !lyrics && (
            <>
              <SentenceView
                text={result.text}
                segments={result.segments}
                options={options}
                onOptions={updateOptions}
                selected={selected}
                onSelect={selectWord}
              />
              {sentenceTranscriptions && (
                <Transcriptions
                  text={result.text}
                  translation={translation}
                  language={language}
                  onRetryTranslation={retryTranslation}
                  hiragana={sentenceTranscriptions.hiragana}
                  romaji={sentenceTranscriptions.romaji}
                />
              )}
            </>
          )}

          {studyBridgeMounted && (
            <ErrorBoundary fallback={null}>
              <StudyBridgeBar
                fromModule={fromModule}
                onNavigate={onNavigate}
                onDockActiveChange={setStudyDockActive}
              />
            </ErrorBoundary>
          )}
      </div>

      {hasResults && (
        <ActiveKanji value={wide ? panelKanji : undefined}>
          <div className={`mt-8 grid items-start gap-6 ${showKanjiSidebar ? 'lg:grid-cols-[minmax(0,1fr)_340px]' : ''}`}>
            <div className="min-w-0">
              {result?.kind === 'analysis' && lyrics && (
                <LyricsView
                  text={result.text}
                  lines={lines}
                  translation={translation}
                  options={options}
                  onOptions={updateOptions}
                  language={language}
                  selected={selected}
                  onSelect={toggleSelected}
                  onRetryTranslation={retryTranslation}
                  onShowKanji={wide && folded && panelKanji ? showKanjiPanel : undefined}
                  showKanjiButtonRef={showKanjiButtonRef}
                  onKanji={openKanji}
                />
              )}

              {result?.kind === 'analysis' && !lyrics && keyedWords.length > 0 && (
                <section aria-labelledby="reader-words">
                  <div className="mb-3.5 flex flex-wrap items-baseline gap-x-3.5 gap-y-1 border-b border-border pb-2.5">
                    <h2 id="reader-words" className="font-hand text-2xl font-semibold">{t('reader.words')}</h2>
                    {lang !== 'ja' && <span lang="ja" aria-hidden="true" className="font-hand text-[17px] text-primary">単語</span>}
                    <KanjiHint wide={wide} panelOpen={showKanjiSidebar} />
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    {visibleWords.map(({ segment: s, key }) => (
                      <div key={key} id={`word-${s.index}`} className={`scroll-mt-20 ${selected === s.index ? '' : 'reader-word-card'}`}>
                        <SegmentCard segment={s} onKanji={selectKanji} highlighted={selected === s.index} />
                      </div>
                    ))}
                  </div>
                  {remainingWordCount > 0 && (
                    <div ref={loadMoreSentinelRef} className="mt-5 flex justify-center">
                      <ActionButton
                        ref={showMoreButtonRef}
                        variant="secondary"
                        size="lg"
                        onClick={handleShowMoreWords}
                        className="gap-2 px-5 py-2 text-sm"
                      >
                        <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
                        <span>{t('reader.words.showMore', { remaining: remainingWordCount })}</span>
                      </ActionButton>
                    </div>
                  )}
                </section>
              )}

              {result?.kind === 'english' && (
                result.words.length ? (
                  <section className="grid gap-4 md:grid-cols-2">
                    {result.words.map((w) => <EntryCard key={w.id} word={w} onKanji={selectKanji} />)}
                  </section>
                ) : (
                  <Card className="px-5 py-4">
                    <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
                      <div className="flex items-start gap-3.5">
                        <span
                          aria-hidden="true"
                          className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-muted-foreground"
                        >
                          <BookOpen className="size-4" />
                        </span>
                        <div className="min-w-0">
                          <h2 className="text-sm font-semibold leading-snug text-foreground">
                            {t(isEnglishEmptyMismatch ? 'reader.englishEmpty.lockedTitle' : 'reader.englishEmpty.title')}
                          </h2>
                          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                            {t(isEnglishEmptyMismatch ? 'reader.englishEmpty.lockedDescription' : 'reader.englishEmpty.description')}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2 self-end md:self-center">
                        {lockedEnglishMismatch ? (
                          <ActionButton
                            variant="primary"
                            onClick={(e) => {
                              const shouldRestore = hasActiveControlFocus(e.currentTarget)
                              handleModeChange('auto')
                              restoreFocusToTextarea(shouldRestore)
                            }}
                          >
                            <span>{t('reader.englishEmpty.switchToAuto')}</span>
                          </ActionButton>
                        ) : emptyQueryMode === 'english' ? (
                          <ActionButton
                            variant="secondary"
                            onClick={(e) => {
                              const trigger = e.currentTarget
                              const shouldRestore = hasActiveControlFocus(trigger)
                              handleTextChange(EXAMPLE_ENGLISH_QUERY, 'discrete')
                              restoreFocusToTextarea(shouldRestore, { allowActiveElement: trigger })
                            }}
                          >
                            <span>{t('reader.englishEmpty.tryExample')}</span>
                          </ActionButton>
                        ) : null}
                        <a
                          href={emptyDeeplUrl}
                          target="_blank"
                          rel="noreferrer"
                          className={actionButtonClassName({ variant: 'subtle' })}
                        >
                          <span>{t('reader.translation.openIn', { provider: 'DeepL' })}</span>
                          <ExternalLink aria-hidden="true" className="size-3 text-muted-foreground" />
                        </a>
                      </div>
                    </div>
                  </Card>
                )
              )}
            </div>

            {showKanjiSidebar && panelKanji && (
              <aside aria-label={t('reader.kanji')} className="ink-card sticky top-6 flex max-h-[calc(100dvh-3rem)] flex-col overflow-hidden">
                <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-5 pb-4">
                  <div className="flex items-baseline gap-2">
                    <h2 className="font-hand text-lg font-semibold">{t('reader.kanji')}</h2>
                    {lang !== 'ja' && <span lang="ja" aria-hidden="true" className="font-hand text-[15px] text-primary">漢字</span>}
                  </div>
                  {lyrics && (
                    <IconButton ref={hideKanjiButtonRef} label={t('reader.hideKanjiPanel')} onClick={hideKanjiPanel}>
                      <PanelRightClose className="size-4" />
                    </IconButton>
                  )}
                </div>
                <ScrollCueContainer
                  resetKey={panelKanji}
                  data-testid="kanji-panel-scroll-cue"
                  scrollClassName="px-5 pb-5"
                >
                  <div className="animate-in fade-in slide-in-from-right-2 duration-300">
                    <KanjiDetails
                      char={panelKanji}
                      dictVersion={dictVersion}
                      onKanji={jumpToKanji}
                      previousKanji={previousKanji}
                      onBack={previousKanji ? goBackKanji : undefined}
                    />
                  </div>
                </ScrollCueContainer>
              </aside>
            )}
          </div>
        </ActiveKanji>
      )}

      {wide && shownKanji && !hasResults && (
        <section
          aria-labelledby={standaloneKanjiHeadingId}
          className="ink-card mx-auto mt-8 w-full max-w-[540px] p-5 sm:p-6"
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <h2 id={standaloneKanjiHeadingId} className="font-hand text-lg font-semibold">{t('reader.kanji')}</h2>
              {lang !== 'ja' && <span lang="ja" aria-hidden="true" className="font-hand text-[15px] text-primary">漢字</span>}
            </div>
            <IconButton label={t('reader.close')} onClick={closeStandaloneKanji}>
              <X className="size-4" />
            </IconButton>
          </div>
          <div className="animate-in fade-in duration-300">
            <KanjiDetails
              char={shownKanji}
              dictVersion={dictVersion}
              onKanji={jumpToKanji}
              previousKanji={previousKanji}
              onBack={previousKanji ? goBackKanji : undefined}
            />
          </div>
        </section>
      )}

      <p className="mt-10 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {/* Attribution required by the EDRDG and KanjiVG licences. Dictionary versions are in reader/data/meta.json. */}
        <a
          className="inline-flex min-h-6 items-center py-1 underline underline-offset-4 hover:text-foreground"
          href="https://www.edrdg.org/edrdg/licence.html"
          title={meta ? t('reader.attribution.dictionaryTitle', { count: (dictionaryModule?.wordCount() ?? 0).toLocaleString(), words: meta.words, kanji: meta.kanji }) : undefined}
        >
          JMdict &amp; KANJIDIC2 © EDRDG, CC BY-SA 4.0
        </a>
        <a className="inline-flex min-h-6 items-center py-1 underline underline-offset-4 hover:text-foreground" href="https://kanjivg.tagaini.net/">KanjiVG, CC BY-SA 3.0</a>
        <a className="inline-flex min-h-6 items-center py-1 underline underline-offset-4 hover:text-foreground" href="http://www.tanos.co.uk/jlpt/">{t('reader.attribution.jlptLists')}</a>
        <span>{t('reader.attribution.translationsBy', { provider: 'DeepL' })}</span>
      </p>

      {Boolean(shownKanji && !wide) && (
        <KanjiSheet
          open
          char={shownKanji}
          dictVersion={dictVersion}
          onClose={closeKanji}
          onKanji={jumpToKanji}
          previousKanji={previousKanji}
          onBack={previousKanji ? goBackKanji : undefined}
        />
      )}
    </div>
  )

}

const LOADING_SKELETON_GROUPS: ReadonlyArray<{
  furigana?: { width: string; align?: 'start' }
  surface: { width: string; roundedFull?: boolean; muted?: boolean }
  romaji?: { width: string; align?: 'start' }
}> = [
  { furigana: { width: '3.5rem' }, surface: { width: '5rem' }, romaji: { width: '3.5rem' } },
  { surface: { width: '1.5rem' }, romaji: { width: '1rem' } },
  { furigana: { width: '4rem', align: 'start' }, surface: { width: '11rem' }, romaji: { width: '7rem', align: 'start' } },
  { surface: { width: '0.75rem', roundedFull: true, muted: true } },
]

function AnalysisLoadingCard({ label }: { label: string }) {
  return (
    <Card aria-busy="true" className="p-5 sm:p-6">
      <div className="mb-6 flex items-center gap-2.5 text-sm font-medium text-muted-foreground">
        <LoaderCircle aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin text-muted-foreground" />
        <span>{label}</span>
      </div>
      <div aria-hidden="true" className="flex flex-wrap items-end gap-x-5 gap-y-6 pb-1">
        {LOADING_SKELETON_GROUPS.map((group, index) => (
          <div key={index} className="flex flex-col items-center gap-2">
            {group.furigana ? (
              <Skeleton
                widths={[group.furigana.width]}
                className={group.furigana.align === 'start' ? 'self-start pl-1' : undefined}
                barClassName="h-2.5 rounded-full opacity-80"
              />
            ) : (
              <div className="h-2.5" />
            )}
            <Skeleton
              widths={[group.surface.width]}
              barClassName={`h-6 ${group.surface.roundedFull ? 'rounded-full' : 'rounded-md'} ${group.surface.muted ? 'opacity-80' : ''}`}
            />
            {group.romaji ? (
              <Skeleton
                widths={[group.romaji.width]}
                className={group.romaji.align === 'start' ? 'self-start pl-2' : undefined}
                barClassName="h-2.5 rounded-full opacity-75"
              />
            ) : (
              <div className="h-2.5" />
            )}
          </div>
        ))}
      </div>
    </Card>
  )
}

export function SpotifySource({
  ref,
  state,
  activeText,
  fallbackFocusTarget,
  onSelectText,
  onRetry,
  onRequestLyrics,
  onDismiss,
}: {
  ref?: Ref<HTMLDivElement>
  state: SpotifyState
  activeText?: string
  fallbackFocusTarget?: FocusTarget
  onSelectText?: (value: string) => void
  onRetry?: () => void
  onRequestLyrics?: () => void
  onDismiss?: () => void
}) {
  const { t } = useReaderI18n()
  const baseId = useId()
  const linkErrorId = `${baseId}-link-error`
  const lyricsErrorId = `${baseId}-lyrics-error`
  const loadingDismissButtonRef = useRef<HTMLButtonElement>(null)
  const showLyricsButtonRef = useRef<HTMLButtonElement>(null)
  const openSpotifyLinkRef = useRef<HTMLAnchorElement>(null)
  const dismissButtonRef = useRef<HTMLButtonElement>(null)
  const pendingLyricsFocusRef = useRef(false)
  const pendingRetryFocusRef = useRef(false)
  const prevStatusRef = useRef(state.status)
  const loadingDismissFocusedRef = useRef(false)
  const cancelFocusRestoreRef = useRef<(() => void) | null>(null)
  const lyrics = state.status === 'done' && state.link.kind === 'track' ? (state.lyrics ?? { status: 'idle' as const }) : undefined

  useEffect(() => () => {
    cancelFocusRestoreRef.current?.()
  }, [])

  useEffect(() => {
    if (!pendingLyricsFocusRef.current) return
    if (lyrics?.status === 'done') {
      pendingLyricsFocusRef.current = false
      cancelFocusRestoreRef.current?.()
      cancelFocusRestoreRef.current = scheduleFocusRestore([
        showLyricsButtonRef,
        openSpotifyLinkRef,
        dismissButtonRef,
        fallbackFocusTarget,
      ])
    } else if (lyrics?.status === 'missing') {
      pendingLyricsFocusRef.current = false
      cancelFocusRestoreRef.current?.()
      cancelFocusRestoreRef.current = scheduleFocusRestore([
        openSpotifyLinkRef,
        dismissButtonRef,
        fallbackFocusTarget,
      ])
    } else if (lyrics?.status !== 'loading') {
      pendingLyricsFocusRef.current = false
    }
  }, [lyrics?.status, fallbackFocusTarget])

  useEffect(() => {
    const prevStatus = prevStatusRef.current
    prevStatusRef.current = state.status

    if (state.status === 'loading') {
      if (!pendingRetryFocusRef.current) return
      cancelFocusRestoreRef.current?.()
      cancelFocusRestoreRef.current = scheduleFocusRestore([
        loadingDismissButtonRef,
        fallbackFocusTarget,
      ])
      return
    }

    const wasLoadingDismissFocused = prevStatus === 'loading' && loadingDismissFocusedRef.current
    loadingDismissFocusedRef.current = false

    const shouldRestoreFromRetry = pendingRetryFocusRef.current
    if (shouldRestoreFromRetry) {
      pendingRetryFocusRef.current = false
    }

    if (wasLoadingDismissFocused || (shouldRestoreFromRetry && prevStatus === 'loading')) {
      cancelFocusRestoreRef.current?.()
      cancelFocusRestoreRef.current = scheduleFocusRestore([
        dismissButtonRef,
        openSpotifyLinkRef,
        fallbackFocusTarget,
      ])
    } else if (shouldRestoreFromRetry && state.status === 'done') {
      cancelFocusRestoreRef.current?.()
      cancelFocusRestoreRef.current = scheduleFocusRestore([
        openSpotifyLinkRef,
        dismissButtonRef,
        fallbackFocusTarget,
      ])
    }
  }, [state.status, fallbackFocusTarget])

  useAnnounceStatus(
    state.status === 'loading'
      ? { key: 'loading', message: t('reader.spotify.loadingTrack'), politeness: 'polite' }
      : state.status === 'error' && state.code
        ? { key: `error:${state.code}`, message: `Spotify: ${t(SPOTIFY_ERROR_KEYS[state.code])}`, politeness: 'assertive' }
        : null,
  )

  useAnnounceStatus(
    lyrics?.status === 'loading'
      ? { key: 'loading', message: t('reader.spotify.loadingLyrics'), politeness: 'polite' }
      : lyrics?.status === 'missing'
        ? { key: 'missing', message: t('reader.spotify.noLyrics'), politeness: 'polite' }
        : lyrics?.status === 'error' && lyrics.code
          ? { key: `error:${lyrics.code}`, message: t(SPOTIFY_ERROR_KEYS[lyrics.code]), politeness: 'assertive' }
          : null,
  )

  if (state.status === 'loading') {
    return (
      <div ref={ref} className="ink-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-10 shrink-0 animate-pulse items-center justify-center rounded-lg border border-[#1db954]/20 bg-[#1db954]/10 text-[#1db954]"
          >
            <Music className="size-4" />
          </span>
          <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <LoaderCircle aria-hidden="true" className="size-4 shrink-0 animate-spin" />
            <span className="truncate">{t('reader.spotify.loadingTrack')}</span>
          </div>
        </div>
        {onDismiss && (
          <IconButton
            ref={loadingDismissButtonRef}
            label={t('reader.spotify.dismiss')}
            onClick={onDismiss}
            onFocus={() => {
              loadingDismissFocusedRef.current = true
              pendingRetryFocusRef.current = false
            }}
            onBlur={(e) => {
              if (e.currentTarget.isConnected) {
                loadingDismissFocusedRef.current = false
              }
            }}
          >
            <X className="size-4" aria-hidden="true" />
          </IconButton>
        )}
      </div>
    )
  }

  const label = state.status === 'error'
    ? `Spotify: ${t(SPOTIFY_ERROR_KEYS[state.code])}`
    : state.artist
      ? `${state.title} · ${state.artist}`
      : state.title
  const showTitleHint =
    state.status === 'done' &&
    Boolean(lyrics && (lyrics.status === 'idle' || lyrics.status === 'loading')) &&
    (activeText === undefined || activeText === state.title.trim())

  return (
    <div
      ref={ref}
      className="ink-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {state.status === 'done' && state.thumbnail ? (
          // The thumbnail is Spotify's CDN image at its own size; next/image would need a remote pattern for it.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={state.thumbnail}
            alt=""
            onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
            className="size-10 shrink-0 rounded-lg object-cover"
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-[#1db954]/20 bg-[#1db954]/10 text-[#1db954]"
          >
            <Music className="size-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p
            id={state.status === 'error' ? linkErrorId : undefined}
            className={`truncate ${state.status === 'error' ? 'text-destructive' : 'font-hand font-medium text-foreground'}`}
          >
            {label}
          </p>
          {showTitleHint && (
            <p className="truncate text-xs text-muted-foreground">
              {t('reader.spotify.analyzingTitle')}
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {state.status === 'error' && onRetry && (
          <ActionButton
            variant="ghost"
            onClick={(e) => {
              pendingRetryFocusRef.current = hasActiveControlFocus(e.currentTarget)
              onRetry()
            }}
            aria-describedby={linkErrorId}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            {t("reader.spotify.retry")}
          </ActionButton>
        )}
        {lyrics?.status === 'missing' && (
          <span className="text-muted-foreground">
            {t("reader.spotify.noLyrics")}
          </span>
        )}
        {lyrics?.status === 'error' && (
          <span id={lyricsErrorId} className="min-w-0 truncate text-destructive">
            {t(SPOTIFY_ERROR_KEYS[lyrics.code])}
          </span>
        )}
        {lyrics && lyrics.status !== 'done' && lyrics.status !== 'missing' && onRequestLyrics && (
          <ActionButton
            variant="primary"
            onClick={(e) => {
              if (lyrics.status === 'loading') return
              pendingLyricsFocusRef.current = hasActiveControlFocus(e.currentTarget)
              onRequestLyrics()
            }}
            aria-disabled={lyrics.status === 'loading' || undefined}
            aria-busy={lyrics.status === 'loading' || undefined}
            aria-describedby={lyrics.status === 'error' ? lyricsErrorId : undefined}
          >
            {lyrics.status === 'loading' ? (
              <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
            ) : lyrics.status === 'error' ? (
              <RotateCcw aria-hidden="true" className="size-3.5" />
            ) : (
              <Music aria-hidden="true" className="size-3.5" />
            )}
            <span>
              {lyrics.status === 'loading'
                ? t('reader.spotify.loadingLyrics')
                : lyrics.status === 'error'
                  ? t('reader.spotify.retry')
                  : t('reader.spotify.loadLyrics')}
            </span>
          </ActionButton>
        )}
        {state.status === 'done' && lyrics?.status === 'done' && onSelectText && (
          <div className="flex items-center gap-1" role="group" aria-label={t('reader.spotify.songContent')}>
            <ToggleChip
              ref={showLyricsButtonRef}
              label={t('reader.spotify.showLyrics')}
              pressed={activeText === lyrics.text.trim()}
              onChange={() => onSelectText(lyrics.text)}
            >
              {t('reader.spotify.lyrics')}
            </ToggleChip>
            <ToggleChip
              label={t('reader.spotify.showTitle')}
              pressed={activeText === state.title.trim()}
              onChange={() => onSelectText(state.title)}
            >
              {t('reader.spotify.title')}
            </ToggleChip>
          </div>
        )}
        <a
          ref={openSpotifyLinkRef}
          href={state.link.url}
          target="_blank"
          rel="noreferrer"
          aria-label={t('reader.spotify.openInSpotify')}
          title={t('reader.spotify.openInSpotify')}
          className={ICON_BUTTON_CLASS}
        >
          <ExternalLink className="size-4" aria-hidden="true" />
        </a>
        {onDismiss && (
          <IconButton
            ref={dismissButtonRef}
            label={t('reader.spotify.dismiss')}
            onClick={onDismiss}
          >
            <X className="size-4" aria-hidden="true" />
          </IconButton>
        )}
      </div>
    </div>
  )
}
