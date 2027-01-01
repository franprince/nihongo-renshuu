'use client'
// Lazy-loaded romaji IME controller for JapaneseTextarea: typed romaji becomes kana,
// Space converts the kana to kanji, and ↓/↑ (or Space) step through the other spellings of a phrase.
import { useAnnounce } from '@/components/ui/live-region'
import { writeJson } from '@/lib/safe-storage'
import { ChevronDown, ChevronUp } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { toKana } from 'wanakana'
import { useReaderI18n as useI18n } from '../i18n'
import type { Phrase } from '../lib/convert'
import { convertible, imeInput, type Pending } from '../lib/ime'
import { hasJapanese } from '../lib/japanese-script'
import { READER_STORAGE_KEYS, readImePicks } from '../lib/storage'
import { convertKana, prepareConversion } from '../lib/tokenizer'
import type { TextChangeSource } from './JapaneseTextarea'

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

const PAGE = 9
const POPUP_WIDTH = 176
const MOBILE_POPUP_WIDTH = 264
const MOBILE_BREAKPOINT = 640
const POPUP_MARGIN = 8
const POPUP_GAP = 4
const PICKS_KEY = READER_STORAGE_KEYS.imePicks
const MAX_PICKS = 500

type Range = { start: number; end: number }
type Conversion = { start: number; phrases: (Phrase & { chosen: number })[]; active: number }

export type PreloadedImeSegment = { start: number; end: number; commit?: 'enter' | 'cancel'; convert?: boolean }
export type PreloadedImeRange = { value: string; ranges: PreloadedImeSegment[]; caret: number }
export type JapaneseTextareaImeAria = { hasListbox: boolean; activeDescendant?: string }
export interface JapaneseTextareaImeController {
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  onChange: (e: ChangeEvent<HTMLTextAreaElement>, isPaste: boolean) => void
  syncScroll: () => void
  onMouseDown: () => void
  onBlur: () => void
}

const spelling = (c: Conversion) => c.phrases.map((p) => p.candidates[p.chosen]).join('')

// The spellings a visitor picked, by phrase reading, so the next conversion offers them first.
function loadPicks(): Record<string, string> {
  return readImePicks()
}

function savePicks(c: Conversion) {
  const picks = loadPicks()
  for (const p of c.phrases) {
    const pick = p.candidates[p.chosen]!
    if (p.chosen === 0 && picks[p.reading] === undefined) continue
    delete picks[p.reading]
    picks[p.reading] = pick
  }
  const entries = Object.entries(picks)
  writeJson(PICKS_KEY, Object.fromEntries(entries.slice(-MAX_PICKS)))
}

/** Finishes the romaji still waiting for a letter: a final n becomes ん. */
const finish = (kana: string) => toKana(kana)

export interface JapaneseTextareaImeProps {
  value: string
  onValueChange: (value: string, source?: TextChangeSource) => void
  textareaRef: RefObject<HTMLTextAreaElement | null>
  className: string
  controllerRef: MutableRefObject<JapaneseTextareaImeController | null>
  preloadedRangeRef: MutableRefObject<PreloadedImeRange | undefined>
  onAriaChange: (aria: JapaneseTextareaImeAria) => void
  onLoadError?: () => void
}

export function JapaneseTextareaIme({
  value,
  onValueChange,
  textareaRef,
  className,
  controllerRef,
  preloadedRangeRef,
  onAriaChange,
}: JapaneseTextareaImeProps) {
  const { t } = useI18n()
  const announce = useAnnounce()
  const pending = useRef<Pending | undefined>(undefined)
  const caret = useRef<{ value: string; at: number } | undefined>(undefined)
  // The kana typed with the input method and not yet committed, then its conversion.
  const [composition, setComposition] = useState<Range>()
  const [conversion, setConversion] = useState<Conversion>()
  const [converting, setConverting] = useState(false)
  const [conversionError, setConversionError] = useState(false)
  const request = useRef(0)
  const overlay = useRef<HTMLDivElement>(null)
  const marked = useRef<HTMLSpanElement>(null)
  const popupRef = useRef<HTMLElement | null>(null)
  const activeOptionRef = useRef<HTMLDivElement | null>(null)
  const placedWithPopup = useRef(false)
  const lastMeasuredMaxWidth = useRef<number | undefined>(undefined)
  const lastMeasuredMaxHeight = useRef<number | undefined>(undefined)
  const placeFrame = useRef<number | null>(null)
  const [popup, setPopup] = useState<{ left: number; top: number; maxWidth: number; maxHeight: number }>()
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    prepareConversion().catch(() => undefined)
    return () => {
      mountedRef.current = false
    }
  }, [])

  const update = (next: string, at: number) => {
    caret.current = next !== value ? { value: next, at } : undefined
    onValueChange(next)
  }

  // A rewritten value sends the caret to the end; put it back once React applies the new value.
  useIsomorphicLayoutEffect(() => {
    const pendingCaret = caret.current
    if (!pendingCaret) return
    const el = textareaRef.current
    if (!el || value !== pendingCaret.value || el.value !== pendingCaret.value) return
    el.setSelectionRange(pendingCaret.at, pendingCaret.at)
    caret.current = undefined
  }, [value, textareaRef])

  const startConversionFor = (workingValue: string, target: Range, currentValue = workingValue) => {
    const kana = finish(workingValue.slice(target.start, target.end))
    const base = workingValue.slice(0, target.start) + kana + workingValue.slice(target.end)
    const range = { start: target.start, end: target.start + kana.length }
    if (base !== currentValue) update(base, range.end)
    setComposition(range)
    pending.current = undefined
    const id = ++request.current
    setConversionError(false)
    setConverting(true)
    announce(t('reader.ime.converting'))
    convertKana(kana).then(
      (phrases) => {
        if (id !== request.current || !mountedRef.current) return
        if (!phrases.length) {
          setConverting(false)
          return
        }
        const picks = loadPicks()
        const c: Conversion = {
          start: range.start,
          active: 0,
          phrases: phrases.map((p) => ({ ...p, chosen: Math.max(0, p.candidates.indexOf(picks[p.reading] ?? '')) })),
        }
        setConverting(false)
        setConversionError(false)
        setConversion(c)
        const text = spelling(c)
        const nextValue = base.slice(0, range.start) + text + base.slice(range.end)
        if (nextValue !== base) {
          caret.current = { value: nextValue, at: range.start + text.length }
        } else if (caret.current && caret.current.value !== nextValue) {
          caret.current = undefined
        }
        onValueChange(nextValue)
      },
      () => {
        if (id !== request.current || !mountedRef.current) return
        setConverting(false)
        setConversion(undefined)
        setConversionError(true)
        announce(t('reader.ime.conversionFailed'), 'assertive')
      },
    )
  }

  const startConversion = () => {
    if (!composition) return
    startConversionFor(value, composition)
  }

  const dismissError = () => {
    setConversionError(false)
  }

  // Adopt any printable ASCII typed while this lazy IME chunk was still loading.
  const latestRef = useRef({ value, update, startConversionFor })
  useIsomorphicLayoutEffect(() => {
    latestRef.current = { value, update, startConversionFor }
  })
  useIsomorphicLayoutEffect(() => {
    const preloaded = preloadedRangeRef.current
    preloadedRangeRef.current = undefined
    if (!preloaded) return
    const { value: currentValue, update: currentUpdate, startConversionFor: currentStartConversionFor } = latestRef.current
    const el = textareaRef.current
    if (
      !el ||
      preloaded.value !== currentValue ||
      preloaded.ranges.length === 0 ||
      preloaded.caret < 0 ||
      preloaded.caret > currentValue.length
    ) {
      return
    }
    let activeRange: PreloadedImeSegment | undefined
    let prevEnd = 0
    for (const range of preloaded.ranges) {
      if (
        range.start < prevEnd ||
        range.end <= range.start ||
        range.end > currentValue.length
      ) {
        return
      }
      if (!range.commit) {
        if (activeRange || preloaded.caret !== range.end) {
          return
        }
        activeRange = range
      }
      prevEnd = range.end
    }
    const caretAt = el.selectionStart
    const caretMatches =
      el.selectionStart === el.selectionEnd &&
      (caretAt === preloaded.caret ||
        (!activeRange && caretAt >= 0 && caretAt <= currentValue.length))
    if (!caretMatches) {
      return
    }
    let workingValue = currentValue
    let offset = 0
    let caretDelta = 0
    let nextPending: Pending | undefined
    let nextComposition: Range | undefined
    let shouldConvert = false
    for (const range of preloaded.ranges) {
      const start = range.start + offset
      const end = range.end + offset
      const typed = workingValue.slice(start, end)
      if (!convertible(typed)) continue
      const next = imeInput(workingValue, end, typed, undefined)
      let delta: number
      if (range.commit === 'enter') {
        const kana = finish(next.value.slice(start, next.caret))
        workingValue = next.value.slice(0, start) + kana + next.value.slice(next.caret)
        delta = kana.length - (end - start)
      } else if (range.commit === 'cancel') {
        workingValue = next.value
        delta = next.caret - end
      } else {
        workingValue = next.value
        delta = next.caret - end
        nextPending = next.pending
        nextComposition = { start, end: next.caret }
        shouldConvert = Boolean(range.convert)
      }
      if (caretAt >= range.end) {
        caretDelta += delta
      } else if (caretAt > range.start) {
        caretDelta += Math.max(range.start - caretAt, delta)
      }
      offset += delta
    }
    if (shouldConvert && nextComposition) {
      currentStartConversionFor(workingValue, nextComposition, currentValue)
    } else {
      pending.current = nextPending
      setComposition(nextComposition)
      if (workingValue !== currentValue) {
        currentUpdate(workingValue, caretAt + caretDelta)
      }
    }
  }, [preloadedRangeRef, textareaRef])

  const commit = () => {
    if (conversion) savePicks(conversion)
    request.current++
    setConversion(undefined)
    setConverting(false)
    setConversionError(false)
    setComposition(undefined)
    pending.current = undefined
  }

  /** Swaps the shown spellings for those of `next`, keeping the caret after them. */
  const show = (next: Conversion) => {
    if (!conversion) return
    const end = conversion.start + spelling(conversion).length
    setConversion(next)
    update(value.slice(0, next.start) + spelling(next) + value.slice(end), next.start + spelling(next).length)
  }

  const choose = (index: number) => {
    if (!conversion) return
    const phrases = conversion.phrases.map((p, i) => (i === conversion.active ? { ...p, chosen: index } : p))
    show({ ...conversion, phrases })
  }

  const step = (by: number) => {
    const phrase = conversion?.phrases[conversion.active]
    if (phrase) choose((phrase.chosen + by + phrase.candidates.length) % phrase.candidates.length)
  }

  /** Back to the kana the conversion was made from. */
  const revert = () => {
    if (!conversion) return
    const kana = conversion.phrases.map((p) => p.reading).join('')
    const end = conversion.start + spelling(conversion).length
    request.current++
    setConversion(undefined)
    setComposition({ start: conversion.start, end: conversion.start + kana.length })
    update(value.slice(0, conversion.start) + kana + value.slice(end), conversion.start + kana.length)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    if (conversion) {
      const handled = (fn: () => void) => {
        e.preventDefault()
        fn()
      }
      const digit = /^[1-9]$/.test(e.key) ? Number(e.key) : 0
      const phrase = conversion.phrases[conversion.active]!
      if ((e.key === ' ' && !e.shiftKey) || e.key === 'ArrowDown') return handled(() => step(1))
      if (e.key === ' ' || e.key === 'ArrowUp') return handled(() => step(-1))
      if (e.key === 'ArrowRight') return handled(() => setConversion({ ...conversion, active: Math.min(conversion.active + 1, conversion.phrases.length - 1) }))
      if (e.key === 'ArrowLeft') return handled(() => setConversion({ ...conversion, active: Math.max(conversion.active - 1, 0) }))
      if (e.key === 'PageDown') return handled(() => choose(Math.min(phrase.candidates.length - 1, (Math.floor(phrase.chosen / PAGE) + 1) * PAGE)))
      if (e.key === 'PageUp') return handled(() => choose(Math.max(0, (Math.floor(phrase.chosen / PAGE) - 1) * PAGE)))
      if (digit) {
        const index = Math.floor(phrase.chosen / PAGE) * PAGE + digit - 1
        if (index < phrase.candidates.length) return handled(() => choose(index))
      }
      if (e.key === 'Enter') return handled(commit)
      if (e.key === 'Escape' || e.key === 'Backspace') return handled(revert)
      // Anything else keeps the conversion and goes on as usual: typing more starts a new phrase.
      if (e.key.length === 1 || e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') commit()
      return
    }
    if (converting && (e.key === ' ' || e.key === 'ArrowDown')) return e.preventDefault()
    const el = e.currentTarget
    const atEnd = composition && el.selectionStart === composition.end && el.selectionEnd === composition.end
    if (!composition) return
    if (atEnd && ((e.key === ' ' && !e.shiftKey) || e.key === 'ArrowDown')) {
      e.preventDefault()
      startConversion()
    } else if (atEnd && e.key === 'Enter') {
      // Enter accepts the kana as typed, as with any input method, instead of starting a line.
      e.preventDefault()
      const kana = finish(value.slice(composition.start, composition.end))
      update(value.slice(0, composition.start) + kana + value.slice(composition.end), composition.start + kana.length)
      commit()
    } else if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End' || e.key === 'Escape' || e.key === 'Tab') {
      commit()
    }
  }

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>, isPaste: boolean) => {
    const el = e.target
    const native = e.nativeEvent as InputEvent
    if (conversionError) setConversionError(false)
    if (conversion) {
      savePicks(conversion)
      setConversion(undefined)
      setComposition(undefined)
    }
    // Keystrokes only: pastes, deletions and a system input method's own composition pass through as they are.
    if (native.inputType === 'insertText' && !native.isComposing && convertible(native.data) && el.selectionStart === el.selectionEnd) {
      const insertStart = el.selectionEnd - native.data.length
      // Where the converted romaji begins: the waiting letters, if the key continues them.
      const runStart = pending.current?.end === insertStart ? pending.current.start : insertStart
      const next = imeInput(el.value, el.selectionEnd, native.data, pending.current)
      pending.current = next.pending
      const start = !conversion && composition?.end === insertStart ? composition.start : runStart
      setComposition({ start, end: next.caret })
      update(next.value, next.caret)
      return
    }
    pending.current = undefined
    caret.current = undefined
    const removed = value.length - el.value.length
    if (!conversion && composition && native.inputType === 'deleteContentBackward' && el.selectionEnd === composition.end - removed && removed > 0) {
      const end = composition.end - removed
      setComposition(end > composition.start ? { start: composition.start, end } : undefined)
    } else {
      setComposition(undefined)
    }
    onValueChange(el.value, isPaste ? 'discrete' : 'typing')
  }

  // The candidate list (or, while typing, a hint that kana can become kanji) sits under the marked
  // text, outside the card so it is never clipped.
  const marking = conversion ?? composition
  const composed = composition && !conversion ? value.slice(composition.start, composition.end) : ''
  const hint = !converting && !conversionError && hasJapanese(composed)
  const open = !!conversion || converting || conversionError || hint
  const syncScroll = useCallback(() => {
    if (!overlay.current || !textareaRef.current) return
    const nextScrollTop = textareaRef.current.scrollTop
    if (overlay.current.scrollTop !== nextScrollTop) {
      overlay.current.scrollTop = nextScrollTop
    }
  }, [textareaRef])

  useIsomorphicLayoutEffect(() => {
    if (!marking) return
    void value
    syncScroll()
  }, [marking, value, syncScroll])

  const place = useCallback(() => {
    const span = marked.current
    if (!span) return
    const clientRects = Array.from(span.getClientRects())
    const rects = clientRects.length > 0 ? clientRects : [span.getBoundingClientRect()]
    const textareaRect = textareaRef.current?.getBoundingClientRect()
    let rect = rects[0]!
    if (textareaRect && textareaRect.height > 0) {
      const visibleRect = rects.find(
        (r) =>
          r.bottom > textareaRect.top &&
          r.top < textareaRect.bottom &&
          (textareaRect.width <= 0 || (r.right > textareaRect.left && r.left < textareaRect.right)),
      )
      if (!visibleRect) {
        placedWithPopup.current = false
        setPopup(undefined)
        return
      }
      rect = visibleRect
    }
    const vv = window.visualViewport
    const viewportLeft = vv?.offsetLeft ?? 0
    const viewportTop = vv?.offsetTop ?? 0
    const viewportWidth = vv && vv.width > 0 ? vv.width : window.innerWidth
    const viewportHeight = vv && vv.height > 0 ? vv.height : window.innerHeight
    const viewportRight = viewportLeft + viewportWidth
    const viewportBottom = viewportTop + viewportHeight

    const maxWidth = Math.max(0, Math.floor(viewportWidth - POPUP_MARGIN * 2))
    const maxHeight = Math.max(0, Math.floor(viewportHeight - POPUP_MARGIN * 2))

    const popupEl = popupRef.current
    placedWithPopup.current = Boolean(popupEl)
    const popupRect = popupEl?.getBoundingClientRect()
    const fallbackPopupWidth = viewportWidth < MOBILE_BREAKPOINT ? MOBILE_POPUP_WIDTH : POPUP_WIDTH
    const measuredPopupWidth = popupRect && popupRect.width > 0 ? popupRect.width : fallbackPopupWidth
    const popupWidth = maxWidth > 0 ? Math.min(measuredPopupWidth, maxWidth) : measuredPopupWidth
    const measuredPopupHeight = popupRect && popupRect.height > 0 ? popupRect.height : 0
    const popupHeight = maxHeight > 0 ? Math.min(measuredPopupHeight, maxHeight) : measuredPopupHeight

    const minLeft = viewportLeft + POPUP_MARGIN
    const maxLeft = Math.max(minLeft, viewportRight - popupWidth - POPUP_MARGIN)
    const left = Math.round(Math.min(Math.max(rect.left, minLeft), maxLeft))

    const minTop = viewportTop + POPUP_MARGIN
    const maxTop = Math.max(minTop, viewportBottom - popupHeight - POPUP_MARGIN)
    const belowTop = rect.bottom + POPUP_GAP
    const aboveTop = rect.top - popupHeight - POPUP_GAP
    const spaceBelow = viewportBottom - POPUP_MARGIN - belowTop
    const spaceAbove = rect.top - POPUP_GAP - minTop
    const rawTop = spaceBelow < popupHeight && spaceAbove > spaceBelow ? aboveTop : belowTop
    const top = Math.round(Math.min(Math.max(rawTop, minTop), maxTop))

    setPopup((p) => (
      p && p.left === left && p.top === top && p.maxWidth === maxWidth && p.maxHeight === maxHeight
        ? p
        : { left, top, maxWidth, maxHeight }
    ))
  }, [textareaRef])

  useIsomorphicLayoutEffect(() => {
    if (!open) return
    void hint
    void converting
    void conversion
    void conversionError
    void value
    place()
  }, [open, hint, converting, conversion, conversionError, value, place])

  const hasPopup = Boolean(open && popup)
  const popupMaxWidth = popup?.maxWidth
  const popupMaxHeight = popup?.maxHeight
  useIsomorphicLayoutEffect(() => {
    if (!hasPopup) {
      lastMeasuredMaxWidth.current = undefined
      lastMeasuredMaxHeight.current = undefined
      return
    }
    const needsInitialMeasure = !placedWithPopup.current
    const needsMaxWidthRemeasure = lastMeasuredMaxWidth.current !== popupMaxWidth
    const needsMaxHeightRemeasure = !hint && lastMeasuredMaxHeight.current !== popupMaxHeight
    if (!needsInitialMeasure && !needsMaxWidthRemeasure && !needsMaxHeightRemeasure) return
    lastMeasuredMaxWidth.current = popupMaxWidth
    lastMeasuredMaxHeight.current = popupMaxHeight
    const rect = popupRef.current?.getBoundingClientRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) return
    place()
  }, [hasPopup, hint, popupMaxWidth, popupMaxHeight, place])

  useEffect(() => {
    if (!open) return
    const schedulePlace = () => {
      if (placeFrame.current !== null) return
      placeFrame.current = requestAnimationFrame(() => {
        placeFrame.current = null
        place()
      })
    }
    const onScroll = (event: Event) => {
      const target = event.target
      const textarea = textareaRef.current
      if (
        target !== window &&
        target !== event.currentTarget &&
        target !== document &&
        target !== document.documentElement &&
        target !== textarea &&
        !(textarea && target instanceof Node && target.contains(textarea))
      ) {
        return
      }
      schedulePlace()
    }
    const vv = window.visualViewport
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    window.addEventListener('resize', schedulePlace, { passive: true })
    vv?.addEventListener('resize', schedulePlace, { passive: true })
    vv?.addEventListener('scroll', schedulePlace, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', schedulePlace)
      vv?.removeEventListener('resize', schedulePlace)
      vv?.removeEventListener('scroll', schedulePlace)
      if (placeFrame.current !== null) {
        cancelAnimationFrame(placeFrame.current)
        placeFrame.current = null
      }
    }
  }, [open, place, textareaRef])

  useIsomorphicLayoutEffect(() => {
    controllerRef.current = {
      onKeyDown,
      onChange,
      syncScroll,
      onMouseDown: () => {
        caret.current = undefined
        if (conversion || composition) commit()
      },
      onBlur: () => {
        caret.current = undefined
        if (conversion || composition) commit()
      },
    }
  })

  useIsomorphicLayoutEffect(() => {
    return () => {
      controllerRef.current = null
      onAriaChange({ hasListbox: false, activeDescendant: undefined })
    }
  }, [controllerRef, onAriaChange])

  const phrase = conversion?.phrases[conversion.active]
  const page = phrase ? Math.floor(phrase.chosen / PAGE) : 0
  const optionId = (i: number) => `ime-candidate-${i}`
  const hasListbox = Boolean(open && popup && !hint && phrase)
  const activeDescendant = hasListbox && phrase ? optionId(phrase.chosen) : undefined
  const chosenIndex = phrase?.chosen
  const activePhrase = conversion?.active

  useEffect(() => {
    if (!hasListbox) return
    activeOptionRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [hasListbox, activePhrase, chosenIndex, popupMaxHeight])

  useIsomorphicLayoutEffect(() => {
    onAriaChange({ hasListbox, activeDescendant })
  }, [onAriaChange, hasListbox, activeDescendant])

  return (
    <>
      {marking && (
        <div ref={overlay} aria-hidden="true" className={`${className} ime-overlay`}>
          {value.slice(0, marking.start)}
          {conversion ? (
            conversion.phrases.map((p, i) => (
              <span key={i} ref={i === conversion.active ? marked : undefined} data-ime={i === conversion.active ? 'active' : 'phrase'}>
                {p.candidates[p.chosen]}
              </span>
            ))
          ) : (
            <span ref={marked} data-ime="compose">{value.slice(marking.start, (marking as Range).end)}</span>
          )}
          {value.slice(conversion ? conversion.start + spelling(conversion).length : (marking as Range).end)}
          {'\n'}
        </div>
      )}
      {open && popup && hint && createPortal(
        <button
          ref={(el) => {
            popupRef.current = el
          }}
          type="button"
          tabIndex={-1}
          className="ime-hint"
          style={{ left: popup.left, top: popup.top, maxWidth: popup.maxWidth }}
          // Keeps the focus in the text, so the conversion opens where the visitor is typing.
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={startConversion}
        >
          <span className="sm:hidden">{t('reader.ime.hint.narrow')}</span>
          <span className="hidden sm:inline-flex sm:items-center sm:gap-1">
            <kbd>↓</kbd>{t('reader.ime.hintBetween')}<kbd>{t('reader.ime.spaceKey')}</kbd>{t('reader.ime.hintSuffix')}
          </span>
        </button>,
        document.body,
      )}
      {open && popup && !hint && createPortal(
        <div
          ref={(el) => {
            popupRef.current = el
          }}
          className="ime-candidates"
          style={{ left: popup.left, top: popup.top, maxWidth: popup.maxWidth, maxHeight: popup.maxHeight }}
          // Clicks in the list must not take the focus from the text.
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
        >
          {!phrase ? (
            conversionError ? (
              <div className="flex flex-col gap-2 p-2">
                <p className="text-xs leading-snug text-destructive-soft-foreground">
                  {t('reader.ime.conversionFailed')}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    tabIndex={-1}
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={startConversion}
                    className="inline-flex min-h-11 min-w-11 flex-1 items-center justify-center rounded-lg border border-destructive bg-destructive-soft px-3 text-xs font-semibold text-destructive-soft-foreground transition hover:bg-destructive/15 sm:min-h-8 sm:min-w-0 sm:px-2.5"
                  >
                    {t('reader.ime.retry')}
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={dismissError}
                    className="inline-flex min-h-11 min-w-11 flex-1 items-center justify-center rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition hover:bg-secondary sm:min-h-8 sm:min-w-0 sm:px-2.5"
                  >
                    {t('reader.ime.dismiss')}
                  </button>
                </div>
              </div>
            ) : (
              <p className="px-2 py-1 text-sm text-muted-foreground">{t('reader.ime.converting')}</p>
            )
          ) : (
            <>
              <div id="ime-candidates" role="listbox" aria-label={t('reader.ime.conversions')}>
                {phrase.candidates.slice(page * PAGE, page * PAGE + PAGE).map((c, i) => {
                  const index = page * PAGE + i
                  return (
                    <div
                      key={index}
                      ref={index === phrase.chosen ? activeOptionRef : undefined}
                      id={optionId(index)}
                      role="option"
                      aria-selected={index === phrase.chosen}
                      onClick={() => choose(index)}
                      className="ime-candidate"
                    >
                      <span className="ime-candidate-number">{i + 1}.</span>
                      <span lang="ja">{c}</span>
                    </div>
                  )
                })}
              </div>
              <div className="mt-1 flex shrink-0 items-center justify-between gap-2 border-t border-border px-2 pt-2 text-xs text-muted-foreground sm:px-1 sm:pt-1">
                <span>{phrase.chosen + 1}/{phrase.candidates.length}</span>
                <span className="flex items-center gap-2 sm:gap-1">
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t('reader.ime.previous')}
                    onClick={() => step(-1)}
                    className="inline-flex size-11 items-center justify-center rounded-lg border border-border bg-card text-foreground transition hover:bg-secondary sm:size-6 sm:rounded sm:border-0 sm:bg-transparent sm:text-inherit"
                  >
                    <ChevronUp aria-hidden="true" className="size-4 sm:size-3.5" />
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t('reader.ime.next')}
                    onClick={() => step(1)}
                    className="inline-flex size-11 items-center justify-center rounded-lg border border-border bg-card text-foreground transition hover:bg-secondary sm:size-6 sm:rounded sm:border-0 sm:bg-transparent sm:text-inherit"
                  >
                    <ChevronDown aria-hidden="true" className="size-4 sm:size-3.5" />
                  </button>
                </span>
              </div>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
