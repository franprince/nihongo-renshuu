"use client"

import dynamic from "next/dynamic"
import Link from "next/link"
import { useRef, useState } from "react"
import { ArrowLeft } from "lucide-react"
import { ReviewDeckErrorNotice } from "@/components/game/review-deck-error-notice"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"
import { useReviewDeckCounts } from "@/hooks/use-review-deck"
import { buildReviewDeckUrl, type ReviewDeckKind, type ReviewItemSource } from "@/lib/review-deck"

const ReviewDeckManagerDialog = dynamic(
  () => import("@/components/game/review-deck-manager-dialog").then((m) => m.ReviewDeckManagerDialog),
  { ssr: false },
)
const preloadReviewDeckManagerDialog = () => { import("@/components/game/review-deck-manager-dialog").catch(() => {}) }

export type StudyBridgeSource = "words" | "kanji"

export interface StudyBridgeBarProps {
  fromModule?: StudyBridgeSource
  onNavigate?: (href: string) => void
}

export function StudyBridgeBar({ fromModule, onNavigate }: StudyBridgeBarProps) {
  const { t } = useI18n()
  const { wordsCount, kanjiCount, totalCount, storageError, clearStorageError } = useReviewDeckCounts()
  const [managerOpen, setManagerOpen] = useState(false)
  const backLinkRef = useRef<HTMLAnchorElement | null>(null)
  const manageButtonRef = useRef<HTMLButtonElement | null>(null)
  const practiceWordsLinkRef = useRef<HTMLAnchorElement | null>(null)
  const practiceKanjiLinkRef = useRef<HTMLAnchorElement | null>(null)

  if (!fromModule && totalCount === 0 && !storageError && !managerOpen) return null

  const handleStartReview = (deckKind: ReviewDeckKind, source?: ReviewItemSource) => {
    const href = buildReviewDeckUrl(deckKind, source)
    if (onNavigate) {
      onNavigate(href)
    } else if (typeof window !== "undefined") {
      window.location.assign(href)
    }
  }

  return (
    <>
      {(fromModule || totalCount > 0 || storageError) && (
        <section
          aria-label={t("reviewDeck.summary", { count: totalCount })}
          data-testid="study-bridge-bar"
          className="ink-card flex flex-col gap-2.5 px-5 py-2.5"
        >
          {(fromModule || totalCount > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center">
                {fromModule && (
                  <Link
                    ref={backLinkRef}
                    href={`/${fromModule}`}
                    className="inline-flex min-h-8 items-center gap-1.5 text-xs font-medium text-muted-foreground transition hover:text-foreground"
                  >
                    <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {fromModule === "words"
                        ? t("studyBridge.backToWords")
                        : t("studyBridge.backToKanji")}
                    </span>
                  </Link>
                )}
              </div>

              {totalCount > 0 && (
                <div className="ml-auto flex flex-wrap items-center gap-2.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("reviewDeck.summary", { count: totalCount })}
                  </span>
                  {wordsCount > 0 && (
                    <Link
                      ref={practiceWordsLinkRef}
                      href="/words?review=1"
                      className="inline-flex min-h-8 items-center rounded-lg border border-primary bg-primary-soft px-3 py-1.5 text-xs font-semibold text-primary-soft-foreground transition hover:bg-primary-soft"
                    >
                      {t("reviewDeck.practiceWords", { count: wordsCount })}
                    </Link>
                  )}
                  {kanjiCount > 0 && (
                    <Link
                      ref={practiceKanjiLinkRef}
                      href="/kanji?review=1"
                      className={`inline-flex min-h-8 items-center rounded-lg border px-3 py-1.5 text-xs transition ${
                        wordsCount === 0
                          ? "border-primary bg-primary-soft font-semibold text-primary-soft-foreground hover:bg-primary-soft"
                          : "border-border bg-card font-medium text-foreground hover:bg-secondary"
                      }`}
                    >
                      {t("reviewDeck.practiceKanji", { count: kanjiCount })}
                    </Link>
                  )}
                  <Button
                    ref={manageButtonRef}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-auto min-h-8 rounded-lg px-3 py-1.5 text-xs font-semibold"
                    onClick={() => setManagerOpen(true)}
                    onPointerEnter={preloadReviewDeckManagerDialog}
                    onPointerDown={preloadReviewDeckManagerDialog}
                    onFocus={preloadReviewDeckManagerDialog}
                  >
                    {t("reviewDeck.manage")}
                  </Button>
                </div>
              )}
            </div>
          )}

          {storageError && (
            <ReviewDeckErrorNotice
              error={storageError}
              onDismiss={clearStorageError}
              returnFocusTarget={[
                backLinkRef,
                manageButtonRef,
                practiceWordsLinkRef,
                practiceKanjiLinkRef,
              ]}
            />
          )}
        </section>
      )}

      {managerOpen && (
        <ReviewDeckManagerDialog
          open={managerOpen}
          onOpenChange={setManagerOpen}
          onStartReview={handleStartReview}
        />
      )}
    </>
  )
}
