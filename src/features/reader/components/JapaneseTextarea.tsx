'use client'
// Lightweight textarea shell with paste detection; the romaji IME controller loads lazily only when `ime` is enabled.
import dynamic from 'next/dynamic'
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
  type TextareaHTMLAttributes,
  type UIEvent,
} from 'react'
import type {
  JapaneseTextareaImeAria,
  JapaneseTextareaImeController,
  PreloadedImeRange,
} from './JapaneseTextareaIme'

const JapaneseTextareaIme = dynamic(
  () => import('./JapaneseTextareaIme').then((m) => m.JapaneseTextareaIme),
  { ssr: false },
)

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
  const preloadedRangeRef = useRef<PreloadedImeRange | undefined>(undefined)
  const [imeAria, setImeAria] = useState<JapaneseTextareaImeAria>({ hasListbox: false })

  useEffect(() => {
    if (!ime) {
      preloadedRangeRef.current = undefined
    }
  }, [ime])

  const handleImeAriaChange = useCallback((next: JapaneseTextareaImeAria) => {
    setImeAria((prev) =>
      prev.hasListbox === next.hasListbox && prev.activeDescendant === next.activeDescendant ? prev : next,
    )
  }, [])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    pasted.current = false
    props.onKeyDown?.(e)
    if (!ime) return
    imeControllerRef.current?.onKeyDown(e)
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
    if (
      ime &&
      !isPaste &&
      native.inputType === 'insertText' &&
      !native.isComposing &&
      native.data &&
      PRINTABLE_ASCII_RE.test(native.data) &&
      el.selectionStart === el.selectionEnd
    ) {
      const insertStart = el.selectionEnd - native.data.length
      const prev = preloadedRangeRef.current
      const start = prev && prev.end === insertStart ? prev.start : insertStart
      preloadedRangeRef.current = { start, end: el.selectionEnd }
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
        <JapaneseTextareaIme
          value={value}
          onValueChange={onValueChange}
          textareaRef={textareaRef}
          className={className}
          controllerRef={imeControllerRef}
          preloadedRangeRef={preloadedRangeRef}
          onAriaChange={handleImeAriaChange}
        />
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
          imeControllerRef.current?.onMouseDown()
        }}
        onBlur={(e) => {
          props.onBlur?.(e)
          imeControllerRef.current?.onBlur()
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
