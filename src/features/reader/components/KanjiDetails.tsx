import Link from 'next/link'
import { ArrowLeft, ArrowRight, RotateCcw, X } from 'lucide-react'
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ReviewDeckSaveButton } from '@/components/game/review-deck-save-button'
import { LangText } from '@/components/ui/lang-text'
import { useAnnounce } from '@/components/ui/live-region'
import { focusFirstAvailableTarget } from '@/lib/a11y/focus'
import { useI18n as useCoreI18n } from '@/lib/i18n'
import { useReviewDeck } from '@/hooks/use-review-deck'
import { createKanjiReviewEntry } from '@/lib/review-deck-analyzer'
import { useReaderI18n as useI18n } from '../i18n'
import { getKanji, getKanjiVersion, getStrokes, subscribeKanji, wordsWithKanjiAsync, wordsWithKanjiIfReady, type Word } from '../lib/dictionary'
import { hepburn, toRomaji } from '../lib/japanese'
import { Badge, IconButton, SpeakButton } from './ui'

function StrokeOrder({ char }: { char: string }) {
  const { t } = useI18n()
  const [paths, setPaths] = useState<string[] | null | undefined>()
  const [run, setRun] = useState(0)
  // Keyed by char by its parent, so each kanji starts from an empty state.
  useEffect(() => {
    getStrokes(char).then((p) => setPaths(p ?? null), () => setPaths(null))
  }, [char])

  return (
    <div className="flex flex-col gap-2">
      <div className="genko-cell relative size-36 overflow-hidden bg-card">
        {paths ? (
          <svg
            role="img"
            viewBox="0 0 109 109"
            className="absolute inset-0 size-full"
            aria-label={t('reader.kanji.strokeOrderOf', { char })}
          >
            <g aria-hidden="true" fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.2">
              <g className="stroke-border">
                {paths.map((d, i) => (
                  <path key={i} d={d} />
                ))}
              </g>
              <g key={run} className="stroke-anim stroke-foreground">
                {paths.map((d, i) => (
                  <path key={i} d={d} pathLength={1} style={{ animationDelay: `${i * 0.55}s` }} />
                ))}
              </g>
            </g>
          </svg>
        ) : (
          <div lang="ja" className="absolute inset-0 flex items-center justify-center font-hand text-8xl">{char}</div>
        )}
      </div>
      {paths && (
        <div className="flex justify-end">
          <IconButton
            label={t('reader.kanji.replayStrokeOrder')}
            onClick={() => setRun(run + 1)}
            className="rounded-full! border border-border bg-card shadow-sm"
          >
            <RotateCcw className="size-4" />
          </IconButton>
        </div>
      )}
    </div>
  )
}

const SECTION_LABEL_CLASS = 'mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground'

function Readings({ label, items }: { label: string; items: string[] }) {
  const headingId = useId()
  if (!items.length) return null
  return (
    <div role="group" aria-labelledby={headingId}>
      <h3 id={headingId} className={SECTION_LABEL_CLASS}>
        {label}
      </h3>
      <div className="flex flex-wrap gap-1.5">
        {items.map((r) => {
          // KANJIDIC marks okurigana with a dot (つ.ぐ) and affixes with a dash.
          const [stem, okurigana = ''] = r.split('.')
          return (
            <span
              key={r}
              className="inline-flex items-baseline gap-1.5 rounded-lg bg-secondary px-2 py-1"
            >
              <span lang="ja" className="font-hand">
                {stem}
                {okurigana && <span className="text-muted-foreground">{okurigana}</span>}
              </span>
              <span className="text-xs text-muted-foreground">
                {/* Long vowels join only within the stem: おお.きい → ōkii, と.う → tou. */}
                {hepburn(stem!.replace(/-/g, '')) + toRomaji(okurigana)}
              </span>
            </span>
          )
        })}
      </div>
    </div>
  )
}

/** The kanji's details: stroke order, meanings, readings and words that use it. */
export const KanjiDetails = memo(function KanjiDetails({
  char,
  dictVersion = 0,
  onKanji,
  onClose,
  previousKanji,
  onBack,
}: {
  char: string
  dictVersion?: number
  onKanji: (c: string) => void
  onClose?: () => void
  previousKanji?: string
  onBack?: () => void
}) {
  const { t } = useI18n()
  const { t: tCore } = useCoreI18n()
  const announce = useAnnounce()
  const examplesHeadingId = useId()
  const detailsRootRef = useRef<HTMLDivElement | null>(null)
  const backButtonRef = useRef<HTMLButtonElement | null>(null)
  const pendingNavigationFocusRef = useRef(false)
  const kanjiDeck = useReviewDeck('kanji')
  const kanjiVersion = useSyncExternalStore(subscribeKanji, getKanjiVersion, getKanjiVersion)
  const k = useMemo(() => {
    void dictVersion
    void kanjiVersion
    return getKanji(char)
  }, [char, dictVersion, kanjiVersion])
  const warmExamples = useMemo(() => {
    void dictVersion
    return wordsWithKanjiIfReady(char)
  }, [char, dictVersion])
  const [asyncExamples, setAsyncExamples] = useState<{ char: string; words: Word[] } | null>(null)
  useEffect(() => {
    if (warmExamples !== undefined) return
    let cancelled = false
    wordsWithKanjiAsync(char).then(
      (words) => {
        if (!cancelled) setAsyncExamples({ char, words })
      },
      () => {
        if (!cancelled) setAsyncExamples({ char, words: [] })
      },
    )
    return () => {
      cancelled = true
    }
  }, [char, dictVersion, warmExamples])
  const examples = warmExamples ?? (asyncExamples?.char === char ? asyncExamples.words : [])
  const reviewEntry = useMemo(
    () =>
      k
        ? createKanjiReviewEntry({ char, meanings: k.meanings, onyomi: k.onyomi, kunyomi: k.kunyomi, jlpt: k.jlpt })
        : null,
    [char, k],
  )
  const handleBack = useCallback(() => {
    if (!onBack) return
    pendingNavigationFocusRef.current = true
    onBack()
  }, [onBack])
  const handleExampleKanji = useCallback((nextChar: string) => {
    if (nextChar === char) return
    pendingNavigationFocusRef.current = true
    onKanji(nextChar)
  }, [char, onKanji])
  useEffect(() => {
    if (!pendingNavigationFocusRef.current) return
    pendingNavigationFocusRef.current = false
    focusFirstAvailableTarget([backButtonRef, detailsRootRef], { includeMainFallback: true })
    announce(t('reader.kanji.label', { char }))
  }, [announce, char, t])
  return (
    <div
      ref={detailsRootRef}
      tabIndex={-1}
      className="space-y-5 rounded-lg focus-visible:outline-none! focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <div className="flex items-start gap-4">
        <StrokeOrder key={char} char={char} />
        <div className="min-w-0 flex-1 space-y-2 pt-1">
          <div className="flex items-center justify-end gap-1">
            {previousKanji && onBack && (
              <button
                ref={backButtonRef}
                type="button"
                onClick={handleBack}
                aria-label={t('reader.kanji.backTo', { char: previousKanji })}
                title={t('reader.kanji.backTo', { char: previousKanji })}
                className="mr-auto inline-flex min-h-11 items-center gap-1 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground transition hover:border-primary hover:bg-secondary sm:h-8 sm:min-h-8 sm:px-2.5"
              >
                <ArrowLeft className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span lang="ja" className="font-hand text-sm leading-none">{previousKanji}</span>
              </button>
            )}
            <SpeakButton text={char} />
            {onClose && (
              <IconButton label={t('reader.close')} onClick={onClose}>
                <X className="size-4" />
              </IconButton>
            )}
          </div>
          {k ? (
            <>
              <p className="font-hand text-lg font-medium leading-snug">
                <LangText lang="en">{k.meanings.join(', ')}</LangText>
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Badge>
                  {k.strokeCount === 1
                    ? t('reader.kanji.strokeOne', { count: k.strokeCount })
                    : t('reader.kanji.strokes', { count: k.strokeCount })}
                </Badge>
                {k.jlpt && <Badge tone="accent">JLPT {k.jlpt}</Badge>}
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t('reader.kanji.unavailable')}</p>
          )}
        </div>
      </div>
      {(reviewEntry || kanjiDeck.count > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {reviewEntry && (
            <ReviewDeckSaveButton kind="kanji" question={reviewEntry} variant="pill" />
          )}
          {kanjiDeck.count > 0 && (
            <Link
              href="/kanji?review=1"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition hover:border-primary hover:bg-primary-soft hover:text-primary-soft-foreground sm:min-h-8"
            >
              <span>{tCore('reviewDeck.practiceSavedKanji')}</span>
              <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
            </Link>
          )}
        </div>
      )}
      {k && (k.onyomi.length > 0 || k.kunyomi.length > 0) && (
        <div className="space-y-3">
          <Readings label={t('reader.kanji.onyomi')} items={k.onyomi} />
          <Readings label={t('reader.kanji.kunyomi')} items={k.kunyomi} />
        </div>
      )}
      {examples.length > 0 && (
        <div className="border-t border-dashed border-border pt-3">
          <h3 id={examplesHeadingId} className={SECTION_LABEL_CLASS}>
            {t('reader.kanji.wordsWith', { char })}
          </h3>
          <ul className="divide-y divide-border" aria-labelledby={examplesHeadingId}>
            {examples.map((w) => (
              <li key={w.id} className="flex items-baseline gap-3 py-1 sm:py-2">
                <span lang="ja" className="inline-flex shrink-0 items-baseline gap-0.5 font-hand text-lg">
                  {[...w.kanji[0]!].map((c, i) =>
                    c !== char && getKanji(c) ? (
                      <button
                        key={i}
                        type="button"
                        title={t('reader.kanji.label', { char: c })}
                        onClick={() => handleExampleKanji(c)}
                        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded border border-border bg-secondary/60 px-1 underline decoration-muted-foreground/60 underline-offset-2 transition hover:border-primary hover:bg-secondary hover:text-primary hover:decoration-primary sm:min-h-6 sm:min-w-6"
                      >
                        {c}
                      </button>
                    ) : (
                      <span key={i} className={c === char ? 'text-primary' : ''}>
                        {c}
                      </span>
                    ),
                  )}
                </span>
                <span lang="ja" className="shrink-0 font-hand text-sm text-primary">{w.kana[0]}</span>
                <LangText lang="en" className="min-w-0 truncate text-sm text-muted-foreground">{w.senses[0]?.glosses.slice(0, 3).join(', ')}</LangText>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
})
