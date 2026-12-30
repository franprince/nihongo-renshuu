import { useAnnounce, useAnnounceStatus } from '@/components/ui/live-region'
import { focusFirstAvailableTarget } from '@/lib/a11y/focus'
import { ChevronDown, PanelRightOpen, X } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useReaderI18n as useI18n } from '../i18n'
import { transcriptions, type ReadingLine } from '../lib/analyze'
import { toTag } from '../lib/languages'
import type { Provider } from '../lib/translate'
import { LanguagePicker } from './LanguagePicker'
import {
  DictionaryFootnote,
  DisplayControls,
  ProviderBadge,
  Reading,
  TranscriptionRows,
  TranslationContent,
  TranslationLinks,
  type DisplayOptions,
  type LanguageControls,
  type Translation,
} from './SentenceView'
import { SegmentCard } from './WordCard'
import { Card, CopyButton, IconButton, Skeleton, SpeakButton } from './ui'

/** Number of lyric rows mounted initially and appended per progressive batch. */
export const LYRICS_ROW_BATCH_SIZE = 20

type LyricsRowData = {
  start: number
  source: ReadingLine[]
  lineCount: number
  rowReadings?: ReturnType<typeof transcriptions>[]
  skeletonWidths: string[]
  speakText: string
  speakLabel: string
  wordIndices: Set<number>
}

type LyricsRowEntry = {
  row: LyricsRowData
  translationText?: string
  translationProvider?: Provider
}

function getRowEndLine(row: LyricsRowData): number {
  return row.start + row.source.length - 1
}

function buildLyricsRowData(
  start: number,
  source: ReadingLine[],
  rowReadings: ReturnType<typeof transcriptions>[] | undefined,
  speakLabel: string,
): LyricsRowData {
  const wordIndices = new Set<number>()
  let lineCount = 0
  for (const line of source) {
    if (!line.text.trim()) continue
    lineCount++
    for (const segment of line.segments) {
      if (segment.type === 'word') wordIndices.add(segment.index)
    }
  }
  return {
    start,
    source,
    lineCount,
    rowReadings,
    skeletonWidths: source.map((_, i) => ['90%', '65%', '78%'][i % 3]!),
    speakText: source.map((line) => line.text).join('\n'),
    speakLabel,
    wordIndices,
  }
}

export const LyricsRow = memo(function LyricsRow({
  row,
  translationText,
  translationProvider,
  readingOptions,
  showRomaji,
  pending,
  showTranslationColumn,
  translationLang,
  selectedWordIndex,
  onSelect,
  onKanji,
}: {
  row: LyricsRowData
  translationText?: string
  translationProvider?: Provider
  readingOptions: DisplayOptions
  showRomaji: boolean
  pending: boolean
  showTranslationColumn: boolean
  translationLang?: string
  selectedWordIndex?: number
  onSelect: (index: number) => void
  onKanji: (char: string) => void
}) {
  const { t } = useI18n()
  const rowRef = useRef<HTMLDivElement | null>(null)
  const rowTranslation = useMemo<Translation | undefined>(
    () => (translationText !== undefined && translationProvider !== undefined
      ? { status: 'done', value: translationText, provider: translationProvider }
      : undefined),
    [translationText, translationProvider],
  )

  const handleCloseWordDetails = (wordIndex: number) => {
    const detailsPanel = typeof document !== 'undefined' ? document.getElementById(`word-${wordIndex}`) : null
    const activeElement = typeof document !== 'undefined' ? document.activeElement : null
    const focusWasInsideDetails = Boolean(activeElement && detailsPanel?.contains(activeElement))

    onSelect(wordIndex)

    if (!focusWasInsideDetails) return

    const restoreFocus = () => {
      focusFirstAvailableTarget(
        () => rowRef.current?.querySelector<HTMLButtonElement>(`button[data-word-index="${wordIndex}"]`) ?? null,
        {
          includeMainFallback: true,
          onlyIfFocusLost: true,
        },
      )
    }

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(restoreFocus)
    } else {
      restoreFocus()
    }
  }

  return (
    <div
      ref={rowRef}
      role="listitem"
      data-lyrics-row-start={row.start}
      className={`border-b border-border px-4 py-4 last:border-b-0 sm:px-5${selectedWordIndex === undefined ? ' reader-lyrics-row' : ''}`}
    >
      <div className="flex items-start gap-2">
        <div className={`grid min-w-0 flex-1 gap-3 ${showTranslationColumn ? 'md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] md:gap-8' : ''}`}>
          <div className="min-w-0 space-y-3">
            {row.source.map((line, offset) => {
              const i = row.start + offset
              if (!line.text.trim()) return <div key={i} aria-hidden="true" className="h-6" />
              const word = selectedWordIndex !== undefined
                ? line.segments.find((s) => s.type === 'word' && s.index === selectedWordIndex)
                : undefined
              return (
                <div key={i}>
                  <Reading
                    segments={line.segments}
                    options={readingOptions}
                    selected={word ? selectedWordIndex : undefined}
                    onSelect={onSelect}
                    className="text-xl sm:text-2xl"
                  />
                  {showRomaji && row.rowReadings && (
                    <p className="break-words text-sm leading-relaxed text-muted-foreground">
                      {row.rowReadings[offset]!.romaji}
                    </p>
                  )}
                  {word && (
                    <div id={`word-${word.index}`} className="mt-3 max-w-xl scroll-mt-4">
                      <div className="mb-1 flex justify-end">
                        <IconButton label={t('reader.lyrics.closeWordDetails')} onClick={() => handleCloseWordDetails(word.index)}>
                          <X className="size-4" />
                        </IconButton>
                      </div>
                      <SegmentCard key={word.index} segment={word} onKanji={onKanji} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {pending && (
            <div className="min-w-0 self-start pt-2">
              <Skeleton widths={row.skeletonWidths} className="py-1" />
            </div>
          )}
          {rowTranslation && (
            <div className="min-w-0 self-start pt-1 sm:pt-1.5" lang={translationLang} dir="auto">
              <TranslationContent translation={rowTranslation} attribution={false} />
            </div>
          )}
        </div>
        {/* At the row's edge, so it doesn't sit between the lyrics and their translation. */}
        <SpeakButton
          text={row.speakText}
          label={row.speakLabel}
        />
      </div>
    </div>
  )
})

export const LyricsView = memo(function LyricsView({ text, lines, translation, options, onOptions, language, selected, onSelect, onKanji, onShowKanji, showKanjiButtonRef, onRetryTranslation }: {
  text: string
  lines: ReadingLine[]
  translation?: Translation
  options: DisplayOptions
  onOptions: (o: DisplayOptions) => void
  language: LanguageControls
  selected?: number
  onSelect: (index: number) => void
  onKanji: (char: string) => void
  /** Set while the kanji panel is folded away; the toolbar then offers a way to bring it back. */
  onShowKanji?: () => void
  showKanjiButtonRef?: RefObject<HTMLButtonElement | null>
  onRetryTranslation?: () => void
}) {
  const { t } = useI18n()
  const announce = useAnnounce()
  const toolbarRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null)
  const showMoreButtonRef = useRef<HTMLButtonElement>(null)
  const pendingFocusRowStartRef = useRef<number | undefined>(undefined)
  const [transcriptionsOpen, setTranscriptionsOpen] = useState(false)
  const needTranscriptions = options.romaji || transcriptionsOpen
  const readings = useMemo(
    () => (needTranscriptions ? lines.map((line) => transcriptions(line.segments)) : undefined),
    [lines, needTranscriptions],
  )
  const fullTranscriptions = useMemo(
    () =>
      transcriptionsOpen && readings
        ? {
            hiragana: readings.map((line) => line.hiragana).join('\n'),
            romaji: readings.map((line) => line.romaji).join('\n'),
          }
        : undefined,
    [readings, transcriptionsOpen],
  )

  useEffect(() => {
    const el = toolbarRef.current
    if (!el) return
    const root = document.documentElement
    const update = () => {
      const height = Math.ceil(el.getBoundingClientRect().height)
      root.style.setProperty('--sticky-header-offset', `${height + 12}px`)
    }
    update()
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        root.style.removeProperty('--sticky-header-offset')
      }
    }
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--sticky-header-offset')
    }
  }, [])
  const readingOptions = useMemo<DisplayOptions>(
    () => ({ furigana: options.furigana, romaji: false }),
    [options.furigana],
  )
  const rowReadingsSource = options.romaji ? readings : undefined
  const baseRows = useMemo<(LyricsRowData | null)[]>(
    () =>
      lines.map((line, i) => {
        if (!line.text.trim()) return null
        return buildLyricsRowData(
          i,
          [line],
          rowReadingsSource ? [rowReadingsSource[i]!] : undefined,
          t('reader.lyrics.listenLine', { line: i + 1 }),
        )
      }),
    [lines, rowReadingsSource, t],
  )

  const doneTranslation = translation?.status === 'done' ? translation : undefined
  const groups = useMemo(
    () => doneTranslation
      ? doneTranslation.groups ?? (doneTranslation.lines
        ? doneTranslation.lines.map((lineText, i) => ({ start: i, end: i, text: lineText }))
        : [{ start: 0, end: lines.length - 1, text: doneTranslation.value }])
      : lines.map((_, i) => ({ start: i, end: i, text: '' })),
    [doneTranslation, lines],
  )

  const rows = useMemo<LyricsRowEntry[]>(() => {
    const result: LyricsRowEntry[] = []
    for (const group of groups) {
      if (group.start === group.end) {
        const baseRow = baseRows[group.start]
        if (!baseRow) continue
        result.push({
          row: baseRow,
          translationText: doneTranslation ? group.text : undefined,
          translationProvider: doneTranslation?.provider,
        })
        continue
      }
      const source = lines.slice(group.start, group.end + 1)
      if (source.every((line) => !line.text.trim())) continue
      const row = buildLyricsRowData(
        group.start,
        source,
        rowReadingsSource ? rowReadingsSource.slice(group.start, group.end + 1) : undefined,
        t('reader.lyrics.listenLines', { start: group.start + 1, end: group.end + 1 }),
      )
      result.push({
        row,
        translationText: doneTranslation ? group.text : undefined,
        translationProvider: doneTranslation?.provider,
      })
    }
    return result
  }, [baseRows, doneTranslation, groups, lines, rowReadingsSource, t])

  const selectedRowIndex = useMemo(() => {
    if (selected === undefined) return -1
    return rows.findIndex((entry) => entry.row.wordIndices.has(selected))
  }, [rows, selected])
  const [rowWindow, setRowWindow] = useState(() => {
    const initialCount = Math.min(
      rows.length,
      Math.max(LYRICS_ROW_BATCH_SIZE, selectedRowIndex >= 0 ? selectedRowIndex + 1 : 0),
    )
    const lastRow = initialCount > 0 ? rows[initialCount - 1]?.row : undefined
    return {
      songText: text,
      lastLine: lastRow ? getRowEndLine(lastRow) : -1,
    }
  })
  const persistedLastLine = rowWindow.songText === text ? rowWindow.lastLine : -1
  const lineWindowCount = useMemo(() => {
    if (persistedLastLine < 0) return 0
    let count = 0
    for (const entry of rows) {
      if (entry.row.start <= persistedLastLine) count++
      else break
    }
    return count
  }, [persistedLastLine, rows])
  const visibleRowCount = Math.min(
    rows.length,
    Math.max(LYRICS_ROW_BATCH_SIZE, lineWindowCount, selectedRowIndex >= 0 ? selectedRowIndex + 1 : 0),
  )
  const lastVisibleRow = visibleRowCount > 0 ? rows[visibleRowCount - 1]?.row : undefined
  const lastVisibleLine = lastVisibleRow ? getRowEndLine(lastVisibleRow) : -1
  if (rowWindow.songText !== text || lastVisibleLine > rowWindow.lastLine) {
    setRowWindow({
      songText: text,
      lastLine: Math.max(persistedLastLine, lastVisibleLine),
    })
  }
  const visibleRows = useMemo(() => rows.slice(0, visibleRowCount), [rows, visibleRowCount])
  const cumulativeLineCounts = useMemo(() => {
    let total = 0
    const counts = [0]
    for (const entry of rows) {
      total += entry.row.lineCount
      counts.push(total)
    }
    return counts
  }, [rows])
  const totalLineCount = cumulativeLineCounts[rows.length] ?? 0
  const visibleLineCount = cumulativeLineCounts[visibleRowCount] ?? 0
  const remainingLineCount = Math.max(0, totalLineCount - visibleLineCount)

  const handleShowMoreLines = useCallback(() => {
    const nextVisible = Math.min(rows.length, visibleRowCount + LYRICS_ROW_BATCH_SIZE)
    if (nextVisible <= visibleRowCount) return
    if (
      nextVisible >= rows.length
      && showMoreButtonRef.current !== null
      && document.activeElement === showMoreButtonRef.current
    ) {
      pendingFocusRowStartRef.current = rows[visibleRowCount]?.row.start
    }
    const nextLastRow = rows[nextVisible - 1]?.row
    const nextLastLine = nextLastRow ? getRowEndLine(nextLastRow) : persistedLastLine
    setRowWindow({ songText: text, lastLine: Math.max(persistedLastLine, nextLastLine) })
    const nextShownLineCount = cumulativeLineCounts[nextVisible] ?? totalLineCount
    announce(t('reader.lyrics.showingCount', { shown: nextShownLineCount, total: totalLineCount }))
  }, [announce, cumulativeLineCounts, persistedLastLine, rows, t, text, totalLineCount, visibleRowCount])

  const shouldObserveMoreRows = remainingLineCount > 0
  useEffect(() => {
    if (!shouldObserveMoreRows || typeof IntersectionObserver === 'undefined') return
    const sentinel = loadMoreSentinelRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          handleShowMoreLines()
        }
      },
      { rootMargin: '200px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [handleShowMoreLines, shouldObserveMoreRows])

  useEffect(() => {
    const focusRowStart = pendingFocusRowStartRef.current
    if (focusRowStart === undefined) return
    const el = listRef.current?.querySelector<HTMLDivElement>(`[data-lyrics-row-start="${focusRowStart}"]`)
    if (!el) return
    pendingFocusRowStartRef.current = undefined
    el.setAttribute('tabindex', '-1')
    el.focus()
    el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true })
  }, [visibleRowCount, rows])

  const pending = !translation || translation.status === 'loading'
  const showTranslationColumn = translation?.status === 'done' || pending
  const translationLang = language.target ? toTag(language.target) : undefined
  useAnnounceStatus(
    pending ? { key: 'pending', message: t('reader.translation.translating'), politeness: 'polite' } : null,
  )

  return (
    <Card>
      <div ref={toolbarRef} className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-t-2xl border-b border-border bg-card px-3 py-3 sm:px-4">
        <div className="flex items-center gap-1">
          <LanguagePicker {...language} />
          {translation?.status === 'done' && <CopyButton text={translation.value} label={t('reader.translation.copy')} />}
        </div>
        <div className="flex items-center gap-1">
          <DisplayControls text={text} options={options} onOptions={onOptions} />
          {onShowKanji && (
            <IconButton ref={showKanjiButtonRef} label={t('reader.showKanjiPanel')} onClick={onShowKanji}>
              <PanelRightOpen className="size-4" />
            </IconButton>
          )}
        </div>
      </div>
      {(translation?.status === 'error' || translation?.status === 'unavailable' || translation?.status === 'untranslated') && (
        <div className="border-b border-border px-5 py-4">
          <TranslationContent
            translation={translation}
            text={text}
            target={language.target}
            onRetry={onRetryTranslation}
          />
        </div>
      )}
      <div ref={listRef} role="list" aria-label={t('reader.lyrics.listLabel')}>
        {visibleRows.map(({ row, translationText, translationProvider }) => (
          <LyricsRow
            key={row.start}
            row={row}
            translationText={translationText}
            translationProvider={translationProvider}
            readingOptions={readingOptions}
            showRomaji={options.romaji}
            pending={pending}
            showTranslationColumn={showTranslationColumn}
            translationLang={translationLang}
            selectedWordIndex={selected !== undefined && row.wordIndices.has(selected) ? selected : undefined}
            onSelect={onSelect}
            onKanji={onKanji}
          />
        ))}
      </div>
      {remainingLineCount > 0 && (
        <div ref={loadMoreSentinelRef} className="flex justify-center border-t border-border px-4 py-4">
          <button
            ref={showMoreButtonRef}
            type="button"
            onClick={handleShowMoreLines}
            className="inline-flex min-h-10 items-center gap-2 rounded-full border border-border bg-card px-5 py-2 text-sm font-medium text-foreground shadow-2xs transition hover:border-primary hover:bg-secondary"
          >
            <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
            <span>{t('reader.lyrics.showMore', { remaining: remainingLineCount })}</span>
          </button>
        </div>
      )}
      {translation?.status !== 'unavailable' && translation?.status !== 'untranslated' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 sm:px-4">
          <TranslationLinks text={text} target={language.target} />
          <div className="flex items-center gap-2">
            {translation?.status === 'done' && <ProviderBadge provider={translation.provider} />}
          </div>
        </div>
      )}
      <details
        className="group border-t border-border"
        onToggle={(e) => setTranscriptionsOpen(e.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-3 text-sm font-medium text-muted-foreground hover:text-foreground">
          <span><span lang="ja">かな</span> / {t('reader.display.romaji')}</span>
          <ChevronDown className="size-4 transition group-open:rotate-180" />
        </summary>
        {transcriptionsOpen && fullTranscriptions && (
          <div className="divide-y divide-border border-t border-border">
            <TranscriptionRows
              hiragana={fullTranscriptions.hiragana}
              romaji={fullTranscriptions.romaji}
            />
          </div>
        )}
      </details>
      <DictionaryFootnote target={language.target} />
    </Card>
  )
})
