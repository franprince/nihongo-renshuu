import type { TextChangeSource } from '../components/JapaneseTextarea'
import type { Segment } from './analyze'

/** Number of word cards mounted initially and appended per progressive batch. */
export const WORD_CARD_BATCH_SIZE = 24

export interface KeyedWordSegment {
  segment: Segment
  key: string
}

/**
 * Assigns occurrence-stable React keys derived from `${surface}-${base}-${occurrence}`
 * across the word list so prefix edits reuse mounted `SegmentCard` instances.
 */
export function assignWordCardKeys(words: readonly Segment[]): KeyedWordSegment[] {
  const counts = new Map<string, number>()
  return words.map((segment) => {
    const identity = `${segment.surface}\0${segment.base}`
    const occurrence = counts.get(identity) ?? 0
    counts.set(identity, occurrence + 1)
    return {
      segment,
      key: `${segment.surface}-${segment.base}-${occurrence}`,
    }
  })
}

/**
 * Returns true when an updated analysis represents a small edit to the same passage
 * (so the user's current expanded word-card window should be preserved), and false
 * when a new passage was submitted (so the visible batch count should reset).
 */
export function isSamePassageEdit(
  prevText: string | undefined,
  nextText: string,
  source: TextChangeSource,
): boolean {
  if (!prevText) return false
  if (prevText === nextText) return true
  if (source === 'discrete') return false

  const maxLen = Math.max(prevText.length, nextText.length)
  if (maxLen === 0) return false

  const minLen = Math.min(prevText.length, nextText.length)
  let prefix = 0
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix++
  }

  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix < maxSuffix &&
    prevText.charCodeAt(prevText.length - 1 - suffix) === nextText.charCodeAt(nextText.length - 1 - suffix)
  ) {
    suffix++
  }

  return (prefix + suffix) / maxLen >= 0.5
}
