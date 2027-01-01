'use client'
// Lightweight textarea shell with paste detection; the romaji IME controller loads lazily only when `ime` is enabled.
import dynamic from 'next/dynamic'
import { ErrorBoundary } from '@/components/error-boundary'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentType,
  type KeyboardEvent,
  type RefObject,
  type TextareaHTMLAttributes,
  type UIEvent,
} from 'react'
import type {
  JapaneseTextareaImeAria,
  JapaneseTextareaImeController,
  JapaneseTextareaImeProps,
  PreloadedImeRange,
  PreloadedImeSegment,
} from './JapaneseTextareaIme'

type JapaneseTextareaImeModule = typeof import('./JapaneseTextareaIme')
type ImeLoadStatus = 'idle' | 'pending' | 'loaded' | 'failed'

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function MissingJapaneseTextareaIme({ onLoadError }: Partial<JapaneseTextareaImeProps>): null {
  useIsomorphicLayoutEffect(() => {
    onLoadError?.()
  }, [onLoadError])
  return null
}

const defaultJapaneseTextareaImeImporter = () => import('./JapaneseTextareaIme')
let japaneseTextareaImeImporter: () => Promise<JapaneseTextareaImeModule> = defaultJapaneseTextareaImeImporter
let imeLoadStatus: ImeLoadStatus = 'idle'

export function loadJapaneseTextareaIme(): Promise<ComponentType<JapaneseTextareaImeProps>> {
  imeLoadStatus = 'pending'
  return japaneseTextareaImeImporter()
    .then((m) => {
      imeLoadStatus = 'loaded'
      return m.JapaneseTextareaIme
    })
    .catch((err) => {
      imeLoadStatus = 'failed'
      console.error('Failed to load JapaneseTextareaIme module', err)
      return MissingJapaneseTextareaIme
    })
}

let JapaneseTextareaIme = dynamic(loadJapaneseTextareaIme, { ssr: false })

export function setJapaneseTextareaImeLoaderForTests(loader?: () => Promise<JapaneseTextareaImeModule>) {
  japaneseTextareaImeImporter = loader ?? defaultJapaneseTextareaImeImporter
  imeLoadStatus = 'idle'
  JapaneseTextareaIme = dynamic(loadJapaneseTextareaIme, { ssr: false })
}

const PRINTABLE_ASCII_RE = /^[\x20-\x7e]+$/

export type TextChangeSource = 'discrete' | 'typing'

export const JapaneseTextarea = memo(function JapaneseTextarea({
  value,
  onValueChange,
  ime,
  textareaRef,
  className = '',
  ...props
}: {
  value: string
  onValueChange: (value: string, source?: TextChangeSource) => void
  ime: boolean
  textareaRef: RefObject<HTMLTextAreaElement | null>
  className?: string
} & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'>) {
  const pasted = useRef(false)
  const cut = useRef(false)
  const pasteSelectionRef = useRef<{ start: number; end: number } | null>(null)
  const imeControllerRef = useRef<JapaneseTextareaImeController | null>(null)
  const imeLoadFailedRef = useRef(false)
  const preloadedRangeRef = useRef<PreloadedImeRange | undefined>(undefined)
  const [imeAria, setImeAria] = useState<JapaneseTextareaImeAria>({ hasListbox: false })

  useIsomorphicLayoutEffect(() => {
    if (!ime) {
      imeLoadFailedRef.current = false
      preloadedRangeRef.current = undefined
    }
  }, [ime])

  useIsomorphicLayoutEffect(() => {
    if (preloadedRangeRef.current && preloadedRangeRef.current.value !== value) {
      preloadedRangeRef.current = undefined
    }
  }, [value])

  const getPreloadedRange = () => {
    const preloaded = preloadedRangeRef.current
    if (!preloaded) return undefined
    if (preloaded.value !== value) {
      preloadedRangeRef.current = undefined
      return undefined
    }
    return preloaded
  }

  const handleImeAriaChange = useCallback((next: JapaneseTextareaImeAria) => {
    setImeAria((prev) =>
      prev.hasListbox === next.hasListbox && prev.activeDescendant === next.activeDescendant ? prev : next,
    )
  }, [])

  const handleImeError = useCallback(() => {
    imeLoadFailedRef.current = true
    imeControllerRef.current = null
    preloadedRangeRef.current = undefined
    setImeAria((prev) => (prev.hasListbox || prev.activeDescendant !== undefined ? { hasListbox: false } : prev))
  }, [])

  const cancelPreloadedComposition = () => {
    if (!ime || imeControllerRef.current) return
    if (imeLoadFailedRef.current || imeLoadStatus === 'failed') {
      preloadedRangeRef.current = undefined
      return
    }
    const preloaded = getPreloadedRange()
    if (!preloaded) return
    const activeIndex = preloaded.ranges.findIndex((r) => !r.commit)
    if (activeIndex >= 0) {
      const active = preloaded.ranges[activeIndex]!
      const ranges = preloaded.ranges.slice()
      ranges[activeIndex] = { start: active.start, end: active.end, commit: 'cancel' }
      preloadedRangeRef.current = {
        value: preloaded.value,
        ranges,
        caret: preloaded.caret,
      }
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    pasted.current = false
    cut.current = false
    pasteSelectionRef.current = null
    props.onKeyDown?.(e)
    if (!ime) return
    if (imeControllerRef.current) {
      imeControllerRef.current.onKeyDown(e)
      return
    }
    if (imeLoadFailedRef.current || imeLoadStatus === 'failed') {
      preloadedRangeRef.current = undefined
      return
    }
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    const preloaded = getPreloadedRange()
    const activeIndex = preloaded ? preloaded.ranges.findIndex((r) => !r.commit) : -1
    const active = activeIndex >= 0 ? preloaded!.ranges[activeIndex] : undefined
    const el = e.currentTarget
    const atEnd = !!active && el.selectionStart === active.end && el.selectionEnd === active.end
    if (active?.convert && (e.key === ' ' || e.key === 'ArrowDown')) {
      e.preventDefault()
      return
    }
    if (atEnd && ((e.key === ' ' && !e.shiftKey) || e.key === 'ArrowDown')) {
      e.preventDefault()
      const ranges = preloaded!.ranges.slice()
      ranges[activeIndex] = { ...active, convert: true }
      preloadedRangeRef.current = {
        value: preloaded!.value,
        ranges,
        caret: active.end,
      }
    } else if (atEnd && e.key === 'Enter') {
      e.preventDefault()
      const ranges = preloaded!.ranges.slice()
      ranges[activeIndex] = { start: active.start, end: active.end, commit: 'enter' }
      preloadedRangeRef.current = {
        value: preloaded!.value,
        ranges,
        caret: active.end,
      }
    } else if (
      active &&
      (e.key === 'Escape' ||
        e.key === 'End' ||
        e.key === 'Home' ||
        e.key === 'Tab' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' ||
        e.key === 'ArrowUp' ||
        (!atEnd && e.key === 'ArrowDown'))
    ) {
      cancelPreloadedComposition()
    }
  }

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target
    const native = e.nativeEvent as InputEvent
    const isPaste =
      native.inputType === 'insertFromPaste' ||
      native.inputType === 'insertFromPasteAsQuotation' ||
      pasted.current
    const isCut = native.inputType === 'deleteByCut' || cut.current
    const pasteSelection = pasteSelectionRef.current
    pasted.current = false
    cut.current = false
    pasteSelectionRef.current = null
    if (ime && imeControllerRef.current) {
      imeControllerRef.current.onChange(e, isPaste)
      return
    }
    if (!ime || imeLoadFailedRef.current || imeLoadStatus === 'failed') {
      preloadedRangeRef.current = undefined
      onValueChange(el.value, isPaste ? 'discrete' : 'typing')
      return
    }
    if (
      !isPaste &&
      native.inputType === 'insertText' &&
      !native.isComposing &&
      native.data &&
      PRINTABLE_ASCII_RE.test(native.data) &&
      el.selectionStart === el.selectionEnd
    ) {
      const insertLen = native.data.length
      const insertEnd = el.selectionEnd
      const insertStart = insertEnd - insertLen
      const suffixLen = el.value.length - insertEnd
      const replaceStart = insertStart
      const replaceEnd = value.length - suffixLen
      const isValidReplace =
        replaceStart >= 0 &&
        replaceEnd >= replaceStart &&
        replaceEnd <= value.length &&
        el.value.slice(0, replaceStart) === value.slice(0, replaceStart) &&
        el.value.slice(replaceStart, insertEnd) === native.data &&
        el.value.slice(insertEnd) === value.slice(replaceEnd)
      const isPureInsert = isValidReplace && replaceEnd === replaceStart
      const prev = getPreloadedRange()
      const activeIndex = prev ? prev.ranges.findIndex((r) => !r.commit) : -1
      const active = activeIndex >= 0 ? prev!.ranges[activeIndex] : undefined
      if (prev && isPureInsert && active && active.end === insertStart && prev.caret === insertStart) {
        const ranges = prev.ranges.map((r, i) => {
          if (i === activeIndex) return { start: r.start, end: insertEnd }
          return r.start >= insertStart ? { ...r, start: r.start + insertLen, end: r.end + insertLen } : r
        })
        preloadedRangeRef.current = {
          value: el.value,
          ranges,
          caret: insertEnd,
        }
      } else if (prev && isValidReplace) {
        const delta = insertEnd - replaceEnd
        const ranges: PreloadedImeSegment[] = []
        let inserted = false
        for (const r of prev.ranges) {
          if (r.end <= replaceStart) {
            ranges.push(r.commit ? r : { start: r.start, end: r.end, commit: 'cancel' })
          } else if (r.start >= replaceEnd) {
            if (!inserted) {
              ranges.push({ start: insertStart, end: insertEnd })
              inserted = true
            }
            const shifted = { ...r, start: r.start + delta, end: r.end + delta }
            ranges.push(
              shifted.commit
                ? shifted
                : { start: shifted.start, end: shifted.end, commit: 'cancel' },
            )
          }
        }
        if (!inserted) {
          ranges.push({ start: insertStart, end: insertEnd })
        }
        preloadedRangeRef.current = {
          value: el.value,
          ranges,
          caret: insertEnd,
        }
      } else {
        preloadedRangeRef.current = {
          value: el.value,
          ranges: [{ start: insertStart, end: insertEnd }],
          caret: insertEnd,
        }
      }
    } else if (
      !isPaste &&
      (native.inputType === 'insertLineBreak' || (native.inputType === 'insertText' && native.data === '\n')) &&
      !native.isComposing &&
      el.selectionStart === el.selectionEnd
    ) {
      const prev = getPreloadedRange()
      const insertEnd = el.selectionEnd
      const replaceStart = insertEnd - 1
      const suffixLen = el.value.length - insertEnd
      const replaceEnd = value.length - suffixLen
      const isValidReplace =
        replaceStart >= 0 &&
        replaceEnd >= replaceStart &&
        replaceEnd <= value.length &&
        el.value.slice(0, replaceStart) === value.slice(0, replaceStart) &&
        el.value[replaceStart] === '\n' &&
        el.value.slice(insertEnd) === value.slice(replaceEnd)
      if (prev && isValidReplace) {
        const delta = insertEnd - replaceEnd
        const ranges: PreloadedImeSegment[] = []
        for (const r of prev.ranges) {
          if (r.end <= replaceStart) {
            ranges.push(r.commit ? r : { start: r.start, end: r.end, commit: 'cancel' })
          } else if (r.start >= replaceEnd) {
            const shifted = { ...r, start: r.start + delta, end: r.end + delta }
            ranges.push(
              shifted.commit
                ? shifted
                : { start: shifted.start, end: shifted.end, commit: 'cancel' },
            )
          }
        }
        preloadedRangeRef.current = ranges.length > 0 ? { value: el.value, ranges, caret: insertEnd } : undefined
      } else {
        preloadedRangeRef.current = undefined
      }
    } else if (
      !isPaste &&
      (native.inputType === 'deleteContentBackward' ||
        native.inputType === 'deleteContentForward' ||
        isCut) &&
      !native.isComposing &&
      el.selectionStart === el.selectionEnd
    ) {
      const prev = getPreloadedRange()
      const activeIndex = prev ? prev.ranges.findIndex((r) => !r.commit) : -1
      const active = activeIndex >= 0 ? prev!.ranges[activeIndex] : undefined
      const removed = value.length - el.value.length
      const deleteStart = el.selectionEnd
      const deleteEnd = deleteStart + removed
      const isPureDelete =
        removed > 0 && el.value === value.slice(0, deleteStart) + value.slice(deleteEnd)
      if (
        prev &&
        native.inputType === 'deleteContentBackward' &&
        active &&
        isPureDelete &&
        prev.caret === active.end &&
        deleteStart === active.end - removed &&
        deleteStart >= active.start
      ) {
        const end = active.end - removed
        const ranges: PreloadedImeSegment[] = []
        for (let i = 0; i < prev.ranges.length; i++) {
          const r = prev.ranges[i]!
          if (i === activeIndex) {
            if (end > active.start) {
              ranges.push({ start: active.start, end })
            }
          } else if (i > activeIndex) {
            ranges.push({ ...r, start: r.start - removed, end: r.end - removed })
          } else {
            ranges.push(r)
          }
        }
        preloadedRangeRef.current = ranges.length > 0 ? { value: el.value, ranges, caret: end } : undefined
      } else if (prev && isPureDelete) {
        const ranges: PreloadedImeSegment[] = []
        for (const r of prev.ranges) {
          if (r.start < deleteEnd && r.end > deleteStart) continue
          const shifted =
            r.start >= deleteEnd
              ? { ...r, start: r.start - removed, end: r.end - removed }
              : r
          ranges.push(
            shifted.commit
              ? shifted
              : { start: shifted.start, end: shifted.end, commit: 'cancel' },
          )
        }
        preloadedRangeRef.current = ranges.length > 0 ? { value: el.value, ranges, caret: deleteStart } : undefined
      } else {
        preloadedRangeRef.current = undefined
      }
    } else if (isPaste && !native.isComposing && el.selectionStart === el.selectionEnd) {
      const prev = getPreloadedRange()
      const insertEnd = el.selectionEnd
      let replaceStart = -1
      let replaceEnd = -1
      if (
        prev &&
        pasteSelection &&
        pasteSelection.start >= 0 &&
        pasteSelection.end >= pasteSelection.start &&
        pasteSelection.end <= value.length &&
        pasteSelection.start <= insertEnd &&
        el.value.length - insertEnd === value.length - pasteSelection.end &&
        el.value.slice(0, pasteSelection.start) === value.slice(0, pasteSelection.start) &&
        el.value.slice(insertEnd) === value.slice(pasteSelection.end)
      ) {
        replaceStart = pasteSelection.start
        replaceEnd = pasteSelection.end
      } else if (prev) {
        const suffixLen = el.value.length - insertEnd
        const candidateEnd = value.length - suffixLen
        if (
          candidateEnd >= 0 &&
          candidateEnd <= value.length &&
          el.value.slice(insertEnd) === value.slice(candidateEnd)
        ) {
          replaceEnd = candidateEnd
          if (
            candidateEnd <= insertEnd &&
            el.value.slice(0, candidateEnd) === value.slice(0, candidateEnd)
          ) {
            replaceStart = candidateEnd
          } else {
            let prefix = 0
            const maxPrefix = Math.min(candidateEnd, insertEnd)
            while (prefix < maxPrefix && value[prefix] === el.value[prefix]) {
              prefix++
            }
            replaceStart = prefix
          }
        }
      }
      if (prev && replaceStart >= 0 && replaceEnd >= replaceStart) {
        const delta = insertEnd - replaceEnd
        const ranges: PreloadedImeSegment[] = []
        for (const r of prev.ranges) {
          if (r.end <= replaceStart) {
            ranges.push(r.commit ? r : { start: r.start, end: r.end, commit: 'cancel' })
          } else if (r.start >= replaceEnd) {
            const shifted = { ...r, start: r.start + delta, end: r.end + delta }
            ranges.push(
              shifted.commit
                ? shifted
                : { start: shifted.start, end: shifted.end, commit: 'cancel' },
            )
          }
        }
        preloadedRangeRef.current = ranges.length > 0 ? { value: el.value, ranges, caret: insertEnd } : undefined
      } else {
        preloadedRangeRef.current = undefined
      }
    } else {
      preloadedRangeRef.current = undefined
    }
    onValueChange(el.value, isPaste ? 'discrete' : 'typing')
  }

  const onScroll = (e: UIEvent<HTMLTextAreaElement>) => {
    props.onScroll?.(e)
    imeControllerRef.current?.syncScroll()
  }

  const hasListbox = Boolean(ime && imeAria.hasListbox)

  return (
    <div className="relative">
      {ime && (
        <ErrorBoundary fallback={null} onError={handleImeError}>
          <JapaneseTextareaIme
            value={value}
            onValueChange={onValueChange}
            textareaRef={textareaRef}
            className={className}
            controllerRef={imeControllerRef}
            preloadedRangeRef={preloadedRangeRef}
            onAriaChange={handleImeAriaChange}
            onLoadError={handleImeError}
          />
        </ErrorBoundary>
      )}
      <textarea
        {...props}
        ref={textareaRef}
        value={value}
        onChange={onChange}
        onPaste={(e) => {
          props.onPaste?.(e)
          cut.current = false
          if (!e.defaultPrevented) {
            pasted.current = true
            pasteSelectionRef.current = {
              start: e.currentTarget.selectionStart,
              end: e.currentTarget.selectionEnd,
            }
          }
        }}
        onCut={(e) => {
          props.onCut?.(e)
          if (!e.defaultPrevented && e.currentTarget.selectionStart !== e.currentTarget.selectionEnd) {
            cut.current = true
          }
        }}
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        onMouseDown={(e) => {
          props.onMouseDown?.(e)
          if (imeControllerRef.current) {
            imeControllerRef.current.onMouseDown()
          } else {
            cancelPreloadedComposition()
          }
        }}
        onBlur={(e) => {
          props.onBlur?.(e)
          if (imeControllerRef.current) {
            imeControllerRef.current.onBlur()
          } else {
            cancelPreloadedComposition()
          }
        }}
        role={ime ? 'combobox' : props.role}
        aria-haspopup={ime ? 'listbox' : props['aria-haspopup']}
        aria-autocomplete={ime ? 'list' : props['aria-autocomplete']}
        aria-expanded={ime ? hasListbox : props['aria-expanded']}
        autoCapitalize={ime ? 'off' : props.autoCapitalize}
        autoComplete={ime ? 'off' : props.autoComplete}
        aria-activedescendant={hasListbox ? imeAria.activeDescendant : undefined}
        aria-controls={hasListbox ? 'ime-candidates' : undefined}
        className={className}
      />
    </div>
  )
})
JapaneseTextarea.displayName = 'JapaneseTextarea'
