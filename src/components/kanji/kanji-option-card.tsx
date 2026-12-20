"use client"

import { useEffect, useState, type Ref } from "react"
import { Info } from "lucide-react"

import { cn } from "@/lib/core"
import { LangText } from "@/components/ui/lang-text"
import { getKanaRomajiMap, kanaToRomaji } from "@/lib/japanese/shared"
import { resolveKanjiMeaning, type KanjiEntry, type KanjiDifficulty } from "@/lib/japanese/kanji"
import { useI18n, type Language } from "@/lib/i18n"
import { OptionStateIndicator } from "@/components/game/primitives"


let romajiMapPromise: Promise<void> | null = null

interface KanjiOptionCardProps {
  kanji: KanjiEntry
  difficulty: KanjiDifficulty
  language: Language
  isSelected: boolean
  isCorrect: boolean | null
  isRevealed: boolean
  onClick: () => void
  disabled: boolean
  shortcutNumber?: number
  ref?: Ref<HTMLButtonElement>
}

export function KanjiOptionCard({
  kanji,
  difficulty,
  language,
  isSelected,
  isCorrect,
  isRevealed,
  onClick,
  disabled,
  shortcutNumber,
  ref,
}: KanjiOptionCardProps) {
  const { t } = useI18n()
  const showMeaning = difficulty === "easy" || difficulty === "medium"
  const showReading = difficulty === "easy"
  const resolvedMeaning = resolveKanjiMeaning(kanji, language, { fallbackToSpanish: false })

  const reading = kanji.reading
  const syncRomaji = showReading && reading ? kanaToRomaji(reading) : ""
  const [, setRomajiMapVersion] = useState(0)

  useEffect(() => {
    if (!showReading || !reading || syncRomaji) return
    let cancelled = false

    if (!romajiMapPromise) {
      const pending = getKanaRomajiMap()
        .then(() => {})
        .finally(() => {
          if (romajiMapPromise === pending) {
            romajiMapPromise = null
          }
        })
      romajiMapPromise = pending
    }

    romajiMapPromise
      .then(() => {
        if (!cancelled) {
          setRomajiMapVersion((version) => version + 1)
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [showReading, reading, syncRomaji])

  const resultState = isRevealed ? (isCorrect === true ? "correct" : isSelected ? "wrong" : "other") : undefined

  return (
    <button
      ref={ref}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={isSelected}
      aria-keyshortcuts={shortcutNumber !== undefined ? String(shortcutNumber) : undefined}
      data-result={resultState}
      className={cn(
        "choice-card flex min-h-11 w-full flex-col justify-start rounded-xl border-2 px-3 py-2 text-left transition-all duration-200 sm:px-3.5 sm:py-2.5",
        "disabled:cursor-not-allowed disabled:hover:scale-100",
        !isRevealed && !isSelected && "border-border bg-secondary/30 hover:border-primary hover:bg-secondary/50",
        !isRevealed && isSelected && "border-primary bg-primary/10",
        isRevealed && isCorrect === true && "border-success bg-success/10",
        isRevealed && isCorrect === false && isSelected && "border-destructive bg-destructive/10",
        isRevealed && isCorrect === false && !isSelected && "border-border/30 bg-secondary/20 opacity-50",
      )}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span lang="ja" className="break-words text-lg font-medium leading-snug">{kanji.reading}</span>

          {(showReading || showMeaning) && (
            <div className="flex flex-col gap-0.5 text-xs leading-tight text-muted-foreground">
              {showReading && (
                !reading ? (
                  <LangText className="min-w-0 break-words">—</LangText>
                ) : syncRomaji ? (
                  <LangText className="min-w-0 break-words">{syncRomaji}</LangText>
                ) : (
                  <span aria-hidden="true" className="min-w-0 break-words">{"\u00a0"}</span>
                )
              )}
              {showMeaning && (
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 break-words">
                  <LangText lang={resolvedMeaning.lang} className="min-w-0 break-words">{resolvedMeaning.text ?? "—"}</LangText>
                  {resolvedMeaning.usedEnglishFallback && (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/50 px-1.5 py-[1px] text-[10px] text-muted-foreground"
                      title={t("kanji.fallback.englishMeaning")}
                    >
                      <Info className="h-3 w-3" />
                      <span>EN</span>
                    </span>
                  )}
                </span>
              )}
            </div>
          )}
        </div>
        {(resultState === "correct" || resultState === "wrong" || shortcutNumber !== undefined) && (
          <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
            {(resultState === "correct" || resultState === "wrong") && (
              <OptionStateIndicator state={resultState} t={t} className="shrink-0" />
            )}
            {shortcutNumber !== undefined && (
              <span className="hidden sm:block leading-none">
                <kbd
                  aria-hidden="true"
                  className="hidden sm:inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[4px] border border-b-2 border-border bg-background px-1 font-mono text-[11px] font-medium leading-none text-muted-foreground select-none"
                >
                  {shortcutNumber}
                </kbd>
              </span>
            )}
          </div>
        )}
      </div>
    </button>
  )
}
