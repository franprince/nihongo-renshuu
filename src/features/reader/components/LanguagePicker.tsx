import { Languages } from 'lucide-react'
import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useAnnounceStatus } from '@/components/ui/live-region'
import type { Language as AppLanguage } from '@/lib/i18n'
import { useReaderI18n as useI18n } from '../i18n'
import { ENGLISH, filterIndexedLanguages, indexLanguages, nativeName, type Language } from '../lib/languages'

export type LanguageChoice = { mode: 'auto' } | { mode: 'en' } | { mode: 'custom'; lang: string }

const isEnglish = (code?: string) => !!code?.startsWith('EN')
const MAX_VISIBLE_LANGUAGES = 8
const DROPDOWN_MIN_CLEARANCE_PX = 248

/** Aligns the automatic translation target with the active app locale while keeping regional variants. */
function defaultTargetForLocale(appLang?: AppLanguage, detected?: string): string | undefined {
  if (appLang === 'es') return detected?.startsWith('ES') ? detected : 'ES'
  if (appLang === 'en') return detected?.startsWith('EN') ? detected : ENGLISH
  return detected
}

/** The language a choice translates into; undefined while the visitor's language is still being detected. */
export function targetOf(choice: LanguageChoice, detected?: string, appLang?: AppLanguage): string | undefined {
  if (choice.mode === 'en') return ENGLISH
  if (choice.mode === 'custom') return choice.lang
  return defaultTargetForLocale(appLang, detected)
}

const CHIP = 'inline-flex min-h-11 items-center rounded-lg px-2.5 text-sm font-medium transition sm:h-8 sm:min-h-8'
const ON = 'bg-primary-soft text-primary-soft-foreground'
const OFF = 'text-muted-foreground hover:bg-secondary hover:text-foreground'
const MENU_SURFACE =
  'absolute top-full z-20 mt-1 max-h-72 w-60 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-[var(--shadow-popover)]'

/** "*" after a non-English target: word meanings and kanji stay in English (see the card's footnote). */
const Star = () => <sup className="ml-0.5 text-primary">*</sup>

/**
 * [detected language] [English] [type to pick another]. The detected chip is
 * left out when it is English already; focusing opens default suggestions.
 */
export const LanguagePicker = memo(function LanguagePicker({
  languages,
  detected,
  choice,
  onChoice,
}: {
  languages: Language[]
  detected?: string
  choice: LanguageChoice
  onChoice: (c: LanguageChoice) => void
}) {
  const { t, lang } = useI18n()
  const [editing, setEditing] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [alignRight, setAlignRight] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const isComposingRef = useRef(false)
  const listId = useId()
  const indexedLanguages = useMemo(() => indexLanguages(languages), [languages])
  const trimmedQuery = query.trim()
  const results = useMemo(() => {
    if (!editing) return []
    if (!trimmedQuery) return languages.slice(0, MAX_VISIBLE_LANGUAGES)
    return filterIndexedLanguages(trimmedQuery, indexedLanguages, MAX_VISIBLE_LANGUAGES)
  }, [editing, trimmedQuery, languages, indexedLanguages])
  const hasResults = results.length > 0
  const showEmpty = editing && !hasResults && trimmedQuery.length > 0
  useAnnounceStatus(
    showEmpty ? { key: `empty:${lang}`, message: t('reader.language.noMatches'), politeness: 'polite' } : null,
  )
  const isOpen = hasResults || showEmpty
  const activeIndex = hasResults ? Math.min(active, results.length - 1) : -1
  const autoTarget = defaultTargetForLocale(lang, detected)
  const englishOn = choice.mode === 'en' || (choice.mode === 'auto' && isEnglish(autoTarget))

  useEffect(() => {
    if (!isOpen) return
    const updateAlignment = () => {
      const el = containerRef.current
      if (!el || typeof window === 'undefined') return
      const rect = el.getBoundingClientRect()
      const spaceRight = window.innerWidth - rect.left
      setAlignRight(spaceRight < DROPDOWN_MIN_CLEARANCE_PX && rect.right > spaceRight)
    }
    updateAlignment()
    window.addEventListener('resize', updateAlignment)
    return () => window.removeEventListener('resize', updateAlignment)
  }, [isOpen])

  const pick = (l: Language) => {
    onChoice({ mode: 'custom', lang: l.code })
    setEditing(false)
    setQuery('')
  }

  const menuPosition = `${MENU_SURFACE} ${alignRight ? 'right-0' : 'left-0'}`

  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('reader.language.groupLabel')}>
      {autoTarget && !isEnglish(autoTarget) && (
        <button
          type="button"
          aria-pressed={choice.mode === 'auto'}
          onClick={() => onChoice({ mode: 'auto' })}
          className={`${CHIP} ${choice.mode === 'auto' ? ON : OFF}`}
        >
          {nativeName(autoTarget)}
          {choice.mode === 'auto' && <Star />}
        </button>
      )}
      <button type="button" aria-pressed={englishOn} onClick={() => onChoice({ mode: 'en' })} className={`${CHIP} ${englishOn ? ON : OFF}`}>
        {t('reader.language.english')}
      </button>
      <div ref={containerRef} className="relative">
        <Languages className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          role="combobox"
          aria-label={t('reader.language.other')}
          aria-autocomplete="list"
          aria-expanded={hasResults}
          aria-controls={hasResults ? listId : undefined}
          aria-activedescendant={activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={t("reader.otherPlaceholder")}
          value={editing ? query : choice.mode === 'custom' ? nativeName(choice.lang) : ''}
          onFocus={() => {
            setEditing(true)
            setQuery('')
            setActive(0)
          }}
          onClick={() => {
            if (!editing) {
              setEditing(true)
              setQuery('')
              setActive(0)
            }
          }}
          onBlur={() => {
            isComposingRef.current = false
            setEditing(false)
          }}
          onCompositionStart={() => {
            isComposingRef.current = true
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false
          }}
          onChange={(e) => {
            const prevDisplay = choice.mode === 'custom' ? nativeName(choice.lang) : ''
            const raw = e.target.value
            const nextQuery = !editing && prevDisplay && raw.startsWith(prevDisplay) ? raw.slice(prevDisplay.length) : raw
            setEditing(true)
            setQuery(nextQuery)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (isComposingRef.current || e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              if (!editing) {
                setEditing(true)
                setQuery('')
                setActive(0)
              } else if (hasResults) {
                setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length)
              }
            } else if (e.key === 'Enter' && activeIndex >= 0 && results[activeIndex]) {
              e.preventDefault()
              pick(results[activeIndex])
            } else if (e.key === 'Escape') {
              setEditing(false)
              setQuery('')
            }
          }}
          className={`${CHIP} w-28 pl-7 placeholder:text-muted-foreground focus:w-44 focus:border-primary focus:bg-secondary focus:text-foreground focus:outline-none ${
            choice.mode === 'custom' && !editing
              ? ON
              : 'border border-border bg-background/60 text-muted-foreground hover:border-border hover:text-foreground'
          }`}
        />
        {choice.mode === 'custom' && !editing && !isEnglish(choice.lang) && (
          <span className="pointer-events-none absolute top-0.5 right-1.5">
            <Star />
          </span>
        )}
        {hasResults && (
          <ul
            id={listId}
            role="listbox"
            aria-label={t('reader.language.options')}
            className={menuPosition}
          >
            {results.map((l, i) => {
              const own = nativeName(l.code)
              return (
                <li
                  key={l.code}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === activeIndex}
                  // Keep blur prevention on mousedown so the combobox stays open, but commit on click for pointer cancellation.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(l)}
                  onMouseEnter={() => setActive(i)}
                  className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-sm sm:min-h-8 sm:items-baseline ${
                    i === activeIndex ? 'bg-primary-soft text-primary-soft-foreground' : ''
                  }`}
                >
                  <span className="min-w-0 truncate">{own}</span>
                  {own.toLowerCase() !== l.name.toLowerCase() && <span className="min-w-0 truncate text-xs text-muted-foreground">{l.name}</span>}
                </li>
              )
            })}
          </ul>
        )}
        {showEmpty && (
          <div
            onMouseDown={(e) => e.preventDefault()}
            className={menuPosition}
          >
            <p className="px-2.5 py-2 text-sm text-muted-foreground">{t('reader.language.noMatches')}</p>
          </div>
        )}
      </div>
    </div>
  )
})
