import {
  isBoolean,
  isPlainObject,
  isStringRecord,
  readJson,
  removeKey,
  writeJson,
} from '@/lib/safe-storage'
import type { LanguageChoice } from '../components/LanguagePicker'
import type { DisplayOptions } from '../components/SentenceView'
import { VALID_MODES, type Mode } from './url-sync'

export type ExplicitMode = Exclude<Mode, 'auto'>

export interface ReaderHistoryEntry {
  text: string
  mode?: ExplicitMode
}

export type StoredReaderHistoryItem = string | { text: string; mode?: Mode }

export function toHistoryEntry(text: string, mode: Mode = 'auto'): ReaderHistoryEntry {
  return mode === 'auto' ? { text } : { text, mode }
}

export function serializeReaderHistoryItem(entry: ReaderHistoryEntry): StoredReaderHistoryItem {
  return entry.mode ? { text: entry.text, mode: entry.mode } : entry.text
}

export function writeReaderHistory(entries: ReaderHistoryEntry[]): void {
  writeJson(READER_STORAGE_KEYS.history, entries.map(serializeReaderHistoryItem))
}

export const READER_STORAGE_KEYS = {
  display: 'reader-display',
  history: 'reader-history',
  translateTo: 'reader-translateTo',
  kanjiOpen: 'reader-kanjiOpen',
  ime: 'reader-ime',
  imePicks: 'reader-ime-picks',
} as const

export const DEFAULT_DISPLAY_OPTIONS: DisplayOptions = { furigana: true, romaji: true }
export const DEFAULT_HISTORY: ReaderHistoryEntry[] = []
export const DEFAULT_LANGUAGE_CHOICE: LanguageChoice = { mode: 'auto' }
export const DEFAULT_KANJI_OPEN = true
export const DEFAULT_IME = false
export const DEFAULT_IME_PICKS: Record<string, string> = {}

function isValidMode(value: unknown): value is Mode {
  return typeof value === 'string' && VALID_MODES.includes(value as Mode)
}

function normalizeReaderHistoryItem(item: unknown): ReaderHistoryEntry | undefined {
  if (typeof item === 'string') return { text: item }
  if (!isPlainObject(item) || typeof item.text !== 'string') return undefined
  if (item.mode === undefined) return { text: item.text }
  if (!isValidMode(item.mode)) return undefined
  return toHistoryEntry(item.text, item.mode)
}

export function isDisplayOptions(value: unknown): value is DisplayOptions {
  return (
    isPlainObject(value) &&
    typeof value.furigana === 'boolean' &&
    typeof value.romaji === 'boolean'
  )
}

export function isReaderHistory(value: unknown): value is StoredReaderHistoryItem[] {
  return Array.isArray(value) && value.every((item) => normalizeReaderHistoryItem(item) !== undefined)
}

export function isLanguageChoice(value: unknown): value is LanguageChoice {
  if (!isPlainObject(value)) return false
  if (value.mode === 'auto' || value.mode === 'en') return true
  return value.mode === 'custom' && typeof value.lang === 'string' && value.lang.length > 0
}

export function isImePicks(value: unknown): value is Record<string, string> {
  return isStringRecord(value)
}

const isAnyJson = (value: unknown): value is unknown => value !== undefined

// List-like keys keep their valid entries: only a wrong container type discards the whole key.
function readSanitized<T>(key: string, fallback: T, sanitize: (value: unknown) => T | undefined): T {
  const parsed = readJson<unknown>(key, undefined, isAnyJson, { removeOnInvalid: true })
  if (parsed === undefined) return fallback
  const clean = sanitize(parsed)
  if (clean === undefined) {
    removeKey(key)
    return fallback
  }
  if (JSON.stringify(clean) !== JSON.stringify(parsed)) writeJson(key, clean)
  return clean
}

export function sanitizeReaderHistory(value: unknown): ReaderHistoryEntry[] | undefined {
  if (!Array.isArray(value)) return undefined
  const clean: ReaderHistoryEntry[] = []
  for (const item of value) {
    const normalized = normalizeReaderHistoryItem(item)
    if (normalized !== undefined) clean.push(normalized)
  }
  return clean
}

function sanitizeImePicks(value: unknown): Record<string, string> | undefined {
  if (!isPlainObject(value)) return undefined
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

export function readDisplayOptions(): DisplayOptions {
  return readJson(
    READER_STORAGE_KEYS.display,
    { ...DEFAULT_DISPLAY_OPTIONS },
    isDisplayOptions,
    { removeOnInvalid: true },
  )
}

export function readReaderHistory(): ReaderHistoryEntry[] {
  const parsed = readJson<unknown>(READER_STORAGE_KEYS.history, undefined, isAnyJson, { removeOnInvalid: true })
  if (parsed === undefined) return [...DEFAULT_HISTORY]
  if (!Array.isArray(parsed)) {
    removeKey(READER_STORAGE_KEYS.history)
    return [...DEFAULT_HISTORY]
  }
  const validRaw: StoredReaderHistoryItem[] = []
  const clean: ReaderHistoryEntry[] = []
  for (const item of parsed) {
    const normalized = normalizeReaderHistoryItem(item)
    if (normalized !== undefined) {
      validRaw.push(item as StoredReaderHistoryItem)
      clean.push(normalized)
    }
  }
  // Only rewrite storage when invalid entries were stripped, preserving existing string entries as strings.
  if (validRaw.length !== parsed.length) {
    writeJson(READER_STORAGE_KEYS.history, validRaw)
  }
  return clean
}

export function readLanguageChoice(): LanguageChoice {
  return readJson(
    READER_STORAGE_KEYS.translateTo,
    { ...DEFAULT_LANGUAGE_CHOICE },
    isLanguageChoice,
    { removeOnInvalid: true },
  )
}

export function readKanjiOpen(): boolean {
  return readJson(
    READER_STORAGE_KEYS.kanjiOpen,
    DEFAULT_KANJI_OPEN,
    isBoolean,
    { removeOnInvalid: true },
  )
}

export function readIme(): boolean {
  return readJson(
    READER_STORAGE_KEYS.ime,
    DEFAULT_IME,
    isBoolean,
    { removeOnInvalid: true },
  )
}

export function readImePicks(): Record<string, string> {
  return readSanitized(READER_STORAGE_KEYS.imePicks, { ...DEFAULT_IME_PICKS }, sanitizeImePicks)
}

/**
 * Validates every known `reader-*` localStorage key and removes any corrupted entries,
 * while leaving valid user history and preferences untouched.
 */
export function clearInvalidReaderStorage(): void {
  readDisplayOptions()
  readReaderHistory()
  readLanguageChoice()
  readKanjiOpen()
  readIme()
  readImePicks()
}
