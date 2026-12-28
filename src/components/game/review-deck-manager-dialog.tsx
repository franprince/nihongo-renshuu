"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Trash2, X } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  type DialogFocusTarget,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { LangText } from "@/components/ui/lang-text"
import { RadioOptionGroup } from "@/components/ui/radio-option-group"
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container"
import { useAnnounce } from "@/components/ui/live-region"
import { useReviewDeck, type ReviewDeckEntry } from "@/hooks/use-review-deck"
import {
  getReviewDeckStorageErrorAnnouncement,
  ReviewDeckErrorNotice,
} from "./review-deck-error-notice"
import { useI18n } from "@/lib/i18n"
import type { ReviewDeckKind, ReviewItemSource } from "@/lib/review-deck"
import { resolveKanjiMeaning } from "@/lib/japanese/kanji"
import type { WordQuestion } from "@/lib/japanese/words"
import { normalizeLang } from "@/lib/japanese/shared"
import type { KanjiEntry } from "@/types/japanese"
import { ensureNotebookExtendedCjkFonts } from "@/lib/theme"
import { cn } from "@/lib/core"

type SourceFilter = "all" | ReviewItemSource

export interface ReviewDeckManagerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Lock to a single deck on practice pages. Omit on Home to switch between Words and Kanji. */
  kind?: ReviewDeckKind
  /** Pre-select a source filter tab when the dialog opens. */
  initialFilter?: SourceFilter
  /** Launch review for the active deck, optionally filtered by source. */
  onStartReview?: (kind: ReviewDeckKind, source?: ReviewItemSource) => void
  /** Starting a review would discard answers in the current session, so it asks first. */
  inProgress?: boolean
  /** Focus target to restore if the original trigger is unavailable when the dialog closes. */
  fallbackFocusTarget?: DialogFocusTarget
}

export function ReviewDeckManagerDialog({
  open,
  onOpenChange,
  kind,
  initialFilter = "all",
  onStartReview,
  inProgress = false,
  fallbackFocusTarget,
}: ReviewDeckManagerDialogProps) {
  const { t, lang } = useI18n()
  const announce = useAnnounce()
  const clearConfirmId = useId()
  const startConfirmId = useId()
  const wordsDeck = useReviewDeck("words")
  const kanjiDeck = useReviewDeck("kanji")

  const [selectedKind, setSelectedKind] = useState<ReviewDeckKind | null>(null)
  const [filter, setFilter] = useState<SourceFilter>(initialFilter)
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setFilter(initialFilter)
    }
  }
  const [confirmingClear, setConfirmingClear] = useState(false)
  const [confirmingStart, setConfirmingStart] = useState(false)
  const [lastFailedAction, setLastFailedAction] = useState<
    | { kind: ReviewDeckKind; type: "remove"; key: string }
    | { kind: ReviewDeckKind; type: "clear" }
    | null
  >(null)

  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const allFilterButtonRef = useRef<HTMLButtonElement | null>(null)
  const clearDeckButtonRef = useRef<HTMLButtonElement | null>(null)
  const cancelClearButtonRef = useRef<HTMLButtonElement | null>(null)
  const startReviewButtonRef = useRef<HTMLButtonElement | null>(null)
  const cancelStartButtonRef = useRef<HTMLButtonElement | null>(null)
  const removeButtonRefs = useRef(new Map<string, HTMLButtonElement>())
  const focusFrameRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
      }
    }
  }, [])

  const scheduleFocus = (getTarget: () => HTMLElement | null | undefined) => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
    }
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      const target = getTarget()
      if (
        target &&
        target.isConnected &&
        !("disabled" in target && Boolean((target as HTMLButtonElement).disabled))
      ) {
        target.focus()
      }
    })
  }

  const defaultKind: ReviewDeckKind = kind ?? (wordsDeck.count > 0 ? "words" : kanjiDeck.count > 0 ? "kanji" : "words")
  const activeKind: ReviewDeckKind = kind ?? selectedKind ?? defaultKind

  const activeDeck = activeKind === "words" ? wordsDeck : kanjiDeck
  const activeItems = activeDeck.items
  const activeStorageError = activeDeck.storageError
  const hasRelevantKanji =
    (kind !== "kanji" && wordsDeck.items.some((item) => Boolean(item.question.word?.kanji))) ||
    (kind !== "words" && kanjiDeck.items.some((item) => Boolean(item.question.char)))

  useEffect(() => {
    if (open && hasRelevantKanji) {
      ensureNotebookExtendedCjkFonts()
    }
  }, [open, hasRelevantKanji])
  const totalCount = activeItems.length
  const savedCount = activeItems.filter((item) => item.source === "saved").length
  const missedCount = activeItems.filter((item) => item.source === "missed").length

  const filteredItems = filter === "all"
    ? activeItems
    : activeItems.filter((item) => item.source === filter)
  if (confirmingStart && (!inProgress || filteredItems.length === 0)) {
    setConfirmingStart(false)
  }
  const activeSource: ReviewItemSource | undefined = filter === "all" ? undefined : filter
  const reviewButtonKey =
    filter === "saved"
      ? "reviewDeck.reviewSaved"
      : filter === "missed"
        ? "reviewDeck.reviewMissed"
        : "reviewDeck.reviewNow"

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
        focusFrameRef.current = null
      }
      setConfirmingClear(false)
      setConfirmingStart(false)
      setFilter(initialFilter)
      setSelectedKind(null)
      setLastFailedAction(null)
    }
    onOpenChange(nextOpen)
  }

  const handleSelectKind = (nextKind: ReviewDeckKind) => {
    setSelectedKind(nextKind)
    setFilter("all")
    setConfirmingClear(false)
    setConfirmingStart(false)
    setLastFailedAction(null)
  }

  const handleSelectFilter = (nextFilter: SourceFilter) => {
    setFilter(nextFilter)
    setConfirmingClear(false)
    setConfirmingStart(false)
  }

  const handleRemove = (key: string) => {
    const removedIndex = filteredItems.findIndex((item) => item.key === key)
    const remainingFiltered = filteredItems.filter((item) => item.key !== key)
    const nextTotalCount = activeItems.filter((item) => item.key !== key).length
    const nextKey =
      remainingFiltered.length > 0
        ? remainingFiltered[Math.min(Math.max(0, removedIndex), remainingFiltered.length - 1)]?.key
        : undefined

    const result = activeKind === "words" ? wordsDeck.remove(key) : kanjiDeck.remove(key)
    setConfirmingClear(false)
    setConfirmingStart(false)
    if (!result.persisted) {
      if (result.error) {
        setLastFailedAction({ kind: activeKind, type: "remove", key })
        announce(getReviewDeckStorageErrorAnnouncement(result.error, t), "assertive")
      }
      scheduleFocus(() => removeButtonRefs.current.get(key) ?? closeButtonRef.current)
      return
    }

    setLastFailedAction(null)
    announce(t("reviewDeck.removedFromReview"))

    scheduleFocus(() => {
      if (nextKey) {
        const nextRowButton = removeButtonRefs.current.get(nextKey)
        if (nextRowButton) return nextRowButton
      }
      return nextTotalCount > 0 ? allFilterButtonRef.current : closeButtonRef.current
    })
  }

  const clearConfirmPrompt = t(
    totalCount === 1 ? "reviewDeck.clearDeckConfirmOne" : "reviewDeck.clearDeckConfirm",
    { count: totalCount },
  )

  const handleRequestClear = () => {
    if (totalCount === 0) return
    setConfirmingStart(false)
    setConfirmingClear(true)
    announce(clearConfirmPrompt)
    scheduleFocus(() => cancelClearButtonRef.current)
  }

  const handleCancelClear = () => {
    setConfirmingClear(false)
    scheduleFocus(() => clearDeckButtonRef.current)
  }

  const handleConfirmClear = () => {
    const result = activeKind === "words" ? wordsDeck.clear() : kanjiDeck.clear()
    setConfirmingClear(false)
    setConfirmingStart(false)
    if (!result.persisted) {
      if (result.error) {
        setLastFailedAction({ kind: activeKind, type: "clear" })
        announce(getReviewDeckStorageErrorAnnouncement(result.error, t), "assertive")
      }
      scheduleFocus(() => clearDeckButtonRef.current ?? closeButtonRef.current)
      return
    }

    setLastFailedAction(null)
    setFilter("all")
    announce(t("reviewDeck.deckCleared"))
    scheduleFocus(() => closeButtonRef.current)
  }

  const handleStartReviewClick = () => {
    if (!onStartReview || filteredItems.length === 0) return
    if (inProgress && !confirmingStart) {
      setConfirmingClear(false)
      setConfirmingStart(true)
      announce(t("reviewDeck.confirmStart"))
      scheduleFocus(() => cancelStartButtonRef.current)
      return
    }
    setConfirmingStart(false)
    handleOpenChange(false)
    onStartReview(activeKind, activeSource)
  }

  const handleCancelStart = () => {
    setConfirmingStart(false)
    scheduleFocus(() => startReviewButtonRef.current)
  }

  const handleDismissStorageError = () => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = null
    }
    activeDeck.clearStorageError()
    setLastFailedAction(null)
  }

  const retryFailedAction =
    lastFailedAction && lastFailedAction.kind === activeKind
      ? () => {
          if (lastFailedAction.type === "remove") {
            handleRemove(lastFailedAction.key)
          } else {
            handleConfirmClear()
          }
        }
      : undefined

  const title = activeKind === "words"
    ? t("reviewDeck.dialogTitleWords")
    : t("reviewDeck.dialogTitleKanji")

  const totalLabel = t(totalCount === 1 ? "reviewDeck.dialogCountOne" : "reviewDeck.dialogCount", { count: totalCount })
  const savedLabel = t(savedCount === 1 ? "reviewDeck.savedCountOne" : "reviewDeck.savedCount", { count: savedCount })
  const missedLabel = t(missedCount === 1 ? "reviewDeck.missedCountOne" : "reviewDeck.missedCount", { count: missedCount })
  const subtitle = totalCount > 0 ? `${totalLabel} (${savedLabel} · ${missedLabel})` : t("reviewDeck.emptyDeck")

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPortal>
        <DialogOverlay className="fixed inset-0 z-[100] bg-black/40 backdrop-blur-[2px]" />
        <DialogContent
          data-testid="review-deck-manager-dialog"
          fallbackFocusTarget={fallbackFocusTarget}
          onKeyDown={(event) => event.stopPropagation()}
          className="review-deck-dialog fixed inset-x-0 bottom-0 z-[101] flex max-h-[92dvh] flex-col overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-2xl border border-border bg-card text-card-foreground shadow-xl sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[min(540px,calc(100vw_-_2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
        >
          <header className="flex shrink-0 items-start justify-between gap-3 border-b p-5">
            <div className="min-w-0">
              <DialogTitle className="font-hand text-2xl font-semibold text-foreground">
                {title}
              </DialogTitle>
              <DialogDescription className="mt-1 text-sm text-muted-foreground">
                {subtitle}
              </DialogDescription>
            </div>
            <Button
              ref={closeButtonRef}
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 shrink-0"
              aria-label={t("reviewDeck.closeDialog")}
              onClick={() => handleOpenChange(false)}
            >
              <X className="size-5" aria-hidden="true" />
            </Button>
          </header>

          {!kind && (
            <div data-review-deck-tabs="" className="shrink-0 border-b border-border/60 bg-muted/25 px-5 py-2.5">
              <RadioOptionGroup<ReviewDeckKind>
                value={activeKind}
                onValueChange={handleSelectKind}
                ariaLabel={t("reviewDeck.deckTypeLabel")}
                className="flex flex-wrap items-center gap-2"
                optionClassName={(_, selected) =>
                  cn(
                    "min-h-11 min-w-11 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors",
                    selected
                      ? "border-border bg-card text-foreground shadow-xs"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )
                }
                options={[
                  { value: "words", content: t("reviewDeck.tabWords", { count: wordsDeck.count }) },
                  { value: "kanji", content: t("reviewDeck.tabKanji", { count: kanjiDeck.count }) },
                ]}
              />
            </div>
          )}

          <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pb-3 pt-3.5" role="group" aria-label={t("reviewDeck.filterLabel")}>
            {(
              [
                { id: "all", label: t("reviewDeck.filterAll", { count: totalCount }) },
                { id: "saved", label: t("reviewDeck.filterSaved", { count: savedCount }) },
                { id: "missed", label: t("reviewDeck.filterMissed", { count: missedCount }) },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id
              return (
                <button
                  key={tab.id}
                  ref={tab.id === "all" ? allFilterButtonRef : undefined}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectFilter(tab.id)}
                  className={cn(
                    "min-h-11 min-w-11 rounded-full border px-4 py-2 text-xs font-semibold transition-colors",
                    active
                      ? "border-foreground bg-foreground text-background"
                      : "border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>

          {activeStorageError && (
            <div className="shrink-0 px-5 pb-2">
              <ReviewDeckErrorNotice
                error={activeStorageError}
                onDismiss={handleDismissStorageError}
                onRetry={retryFailedAction}
                returnFocusTarget={closeButtonRef}
              />
            </div>
          )}

          <ScrollCueContainer
            resetKey={`${activeKind}:${filter}`}
            data-testid="review-deck-scroll-cue"
            className="min-h-24 [@media(max-height:520px)]:flex-none"
            scrollClassName="px-5 [@media(max-height:520px)]:overflow-y-visible"
          >
            {filteredItems.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {t(totalCount === 0 ? "reviewDeck.emptyDeck" : "reviewDeck.emptyFilter")}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {activeKind === "words"
                  ? (filteredItems as readonly ReviewDeckEntry<WordQuestion>[]).map((item) => {
                      const { word } = item.question
                      if (!word) return null
                      const resolvedMeaningLang = word.meaningLang ?? normalizeLang(lang)
                      const meaningLang = resolvedMeaningLang !== lang ? resolvedMeaningLang : undefined
                      return (
                        <li key={item.key} className="flex items-center justify-between gap-4 py-3.5">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span lang="ja" className="text-base font-bold text-foreground">
                                {word.kana}
                              </span>
                              {word.kanji && (
                                <span lang="ja" className="font-hand text-sm font-medium text-foreground/85">
                                  {word.kanji}
                                </span>
                              )}
                              <span className="text-sm font-medium text-muted-foreground">
                                ({word.romaji})
                              </span>
                            </div>
                            {word.meaning && (
                              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                <LangText lang={meaningLang}>{word.meaning}</LangText>
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-2.5">
                            <SourceBadge source={item.source} />
                            <Button
                              ref={(node) => {
                                if (node) removeButtonRefs.current.set(item.key, node)
                                else removeButtonRefs.current.delete(item.key)
                              }}
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("reviewDeck.removeItemAria", { item: word.kana })}
                              onClick={() => handleRemove(item.key)}
                              className="size-11 shrink-0 rounded-lg text-muted-foreground hover:bg-destructive-soft hover:text-destructive"
                            >
                              <Trash2 className="size-4" aria-hidden="true" />
                            </Button>
                          </div>
                        </li>
                      )
                    })
                  : (filteredItems as readonly ReviewDeckEntry<KanjiEntry>[]).map((item) => {
                      const entry = item.question
                      const meaning = resolveKanjiMeaning(entry, lang)
                      return (
                        <li key={item.key} className="flex items-center justify-between gap-4 py-3.5">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span lang="ja" className="font-hand text-lg font-bold text-foreground">
                                {entry.char}
                              </span>
                              {entry.reading && (
                                <span lang="ja" className="text-sm font-medium text-muted-foreground">
                                  ({entry.reading})
                                </span>
                              )}
                            </div>
                            {meaning.text && (
                              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                <LangText lang={meaning.lang}>{meaning.text}</LangText>
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-2.5">
                            <SourceBadge source={item.source} />
                            <Button
                              ref={(node) => {
                                if (node) removeButtonRefs.current.set(item.key, node)
                                else removeButtonRefs.current.delete(item.key)
                              }}
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("reviewDeck.removeItemAria", { item: entry.char })}
                              onClick={() => handleRemove(item.key)}
                              className="size-11 shrink-0 rounded-lg text-muted-foreground hover:bg-destructive-soft hover:text-destructive"
                            >
                              <Trash2 className="size-4" aria-hidden="true" />
                            </Button>
                          </div>
                        </li>
                      )
                    })}
              </ul>
            )}
          </ScrollCueContainer>

          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t bg-card px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <div className="flex flex-wrap items-center gap-2">
              {confirmingClear ? (
                <>
                  <span id={clearConfirmId} className="text-xs font-medium text-destructive">
                    {clearConfirmPrompt}
                  </span>
                  <Button
                    type="button"
                    variant="destructive"
                    aria-describedby={clearConfirmId}
                    className="h-auto min-h-11 px-3.5 py-2 text-xs font-semibold"
                    onClick={handleConfirmClear}
                  >
                    {t("reviewDeck.clearDeckConfirmAction")}
                  </Button>
                  <Button
                    ref={cancelClearButtonRef}
                    type="button"
                    variant="ghost"
                    className="h-auto min-h-11 px-3.5 py-2 text-xs"
                    onClick={handleCancelClear}
                  >
                    {t("common.cancel")}
                  </Button>
                </>
              ) : confirmingStart ? (
                <>
                  <span id={startConfirmId} className="text-xs font-medium text-muted-foreground">
                    {t("reviewDeck.confirmStart")}
                  </span>
                  <Button
                    type="button"
                    aria-describedby={startConfirmId}
                    className="ink-button h-auto min-h-11 px-4 py-2 text-xs font-semibold"
                    onClick={handleStartReviewClick}
                  >
                    {t("reviewDeck.confirmStartAction")}
                  </Button>
                  <Button
                    ref={cancelStartButtonRef}
                    type="button"
                    variant="ghost"
                    className="h-auto min-h-11 px-3.5 py-2 text-xs"
                    onClick={handleCancelStart}
                  >
                    {t("common.cancel")}
                  </Button>
                </>
              ) : (
                <Button
                  ref={clearDeckButtonRef}
                  type="button"
                  variant="outline"
                  disabled={totalCount === 0}
                  className="h-auto min-h-11 px-3.5 py-2 text-xs font-semibold"
                  onClick={handleRequestClear}
                >
                  {t("reviewDeck.clearDeck")}
                </Button>
              )}
            </div>

            {onStartReview && totalCount > 0 && !confirmingClear && !confirmingStart && (
              <Button
                ref={startReviewButtonRef}
                type="button"
                disabled={filteredItems.length === 0}
                className="ink-button h-auto min-h-11 px-4 py-2 text-xs font-semibold"
                onClick={handleStartReviewClick}
              >
                {t(reviewButtonKey, { count: filteredItems.length })}
              </Button>
            )}
          </footer>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  )
}

function SourceBadge({ source }: { source: ReviewItemSource }) {
  const { t } = useI18n()
  return (
    <span
      className={cn(
        "rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
        source === "missed"
          ? "border-primary/35 bg-primary-soft text-primary-soft-foreground"
          : "border-border bg-secondary text-muted-foreground",
      )}
    >
      {t(source === "missed" ? "reviewDeck.sourceMissed" : "reviewDeck.sourceSaved")}
    </span>
  )
}
