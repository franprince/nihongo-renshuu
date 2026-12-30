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
  const imeControllerRef = useRef<JapaneseTextareaImeController | null>(null)
  const imeLoadFailedRef = useRef(false)
  const preloadedRangeRef = useRef<PreloadedImeRange | undefined>(undefined)
  const [imeAria, setImeAria] = useState<JapaneseTextareaImeAria>({ hasListbox: false })

  useEffect(() => {
    if (!ime) {
      imeLoadFailedRef.current = false
      preloadedRangeRef.current = undefined
    }
  }, [ime])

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
    const preloaded = preloadedRangeRef.current
    const last = preloaded?.ranges[preloaded.ranges.length - 1]
    if (preloaded && last && !last.commit) {
      preloadedRangeRef.current = {
        ranges: [...preloaded.ranges.slice(0, -1), { start: last.start, end: last.end, commit: 'cancel' }],
        caret: preloaded.caret,
      }
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    pasted.current = false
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
    const preloaded = preloadedRangeRef.current
    const last = preloaded?.ranges[preloaded.ranges.length - 1]
    const el = e.currentTarget
    const atEnd = !!last && !last.commit && el.selectionStart === last.end && el.selectionEnd === last.end
    if (last?.convert && !last.commit && (e.key === ' ' || e.key === 'ArrowDown')) {
      e.preventDefault()
      return
    }
    if (atEnd && ((e.key === ' ' && !e.shiftKey) || e.key === 'ArrowDown')) {
      e.preventDefault()
      preloadedRangeRef.current = {
        ranges: [...preloaded.ranges.slice(0, -1), { ...last, convert: true }],
        caret: last.end,
      }
    } else if (atEnd && e.key === 'Enter') {
      e.preventDefault()
      preloadedRangeRef.current = {
        ranges: [...preloaded.ranges.slice(0, -1), { start: last.start, end: last.end, commit: 'enter' }],
        caret: last.end,
      }
    } else if (
      last &&
      !last.commit &&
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
    pasted.current = false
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
      const insertStart = el.selectionEnd - native.data.length
      const prev = preloadedRangeRef.current
      const last = prev?.ranges[prev.ranges.length - 1]
      if (prev && last && !last.commit && last.end === insertStart && prev.caret === insertStart) {
        preloadedRangeRef.current = {
          ranges: [...prev.ranges.slice(0, -1), { start: last.start, end: el.selectionEnd }],
          caret: el.selectionEnd,
        }
      } else if (prev && last?.commit && prev.caret === insertStart) {
        preloadedRangeRef.current = {
          ranges: [...prev.ranges, { start: insertStart, end: el.selectionEnd }],
          caret: el.selectionEnd,
        }
      } else {
        preloadedRangeRef.current = {
          ranges: [{ start: insertStart, end: el.selectionEnd }],
          caret: el.selectionEnd,
        }
      }
    } else if (
      !isPaste &&
      (native.inputType === 'insertLineBreak' || (native.inputType === 'insertText' && native.data === '\n')) &&
      !native.isComposing &&
      el.selectionStart === el.selectionEnd
    ) {
      const prev = preloadedRangeRef.current
      const last = prev?.ranges[prev.ranges.length - 1]
      const insertAt = el.selectionEnd - 1
      if (
        prev &&
        last?.commit &&
        insertAt >= last.end &&
        el.value.length === value.length + 1 &&
        el.value[insertAt] === '\n' &&
        el.value.slice(0, insertAt) + el.value.slice(insertAt + 1) === value
      ) {
        preloadedRangeRef.current = { ...prev, caret: el.selectionEnd }
      } else {
        preloadedRangeRef.current = undefined
      }
    } else if (
      !isPaste &&
      native.inputType === 'deleteContentBackward' &&
      !native.isComposing &&
      el.selectionStart === el.selectionEnd
    ) {
      const prev = preloadedRangeRef.current
      const last = prev?.ranges[prev.ranges.length - 1]
      const removed = value.length - el.value.length
      if (
        prev &&
        last?.commit &&
        prev.caret > last.end &&
        removed > 0 &&
        el.selectionEnd === prev.caret - removed &&
        el.selectionEnd >= last.end
      ) {
        preloadedRangeRef.current = { ...prev, caret: el.selectionEnd }
      } else if (prev && last && removed > 0 && prev.caret === last.end && el.selectionEnd === last.end - removed) {
        const end = last.end - removed
        if (end > last.start) {
          preloadedRangeRef.current = {
            ranges: [...prev.ranges.slice(0, -1), { start: last.start, end }],
            caret: end,
          }
        } else if (prev.ranges.length > 1) {
          preloadedRangeRef.current = {
            ranges: prev.ranges.slice(0, -1),
            caret: end,
          }
        } else {
          preloadedRangeRef.current = undefined
        }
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
          if (!e.defaultPrevented) pasted.current = true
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
