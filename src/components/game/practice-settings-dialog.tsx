"use client"

import { useState, type ReactNode } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { X } from "lucide-react"
import { useI18n } from "@/lib/i18n"
import { Button } from "@/components/ui/button"
import { LiveRegion } from "@/components/ui/live-region"
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container"

export function PracticeSettingsDialog({ open, onOpenChange, children, onApply, showRestartNotice = false, showEarlyCompleteNotice = false, invalid = false }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
  onApply: () => void
  showRestartNotice?: boolean
  showEarlyCompleteNotice?: boolean
  invalid?: boolean
}) {
  const { t } = useI18n()
  const [returnFocus] = useState(() => typeof document !== "undefined" ? document.activeElement as HTMLElement | null : null)

  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay data-testid="popover-backdrop" className="fixed inset-0 z-[100] bg-black/50" />
      <Dialog.Content
        onCloseAutoFocus={event => { event.preventDefault(); returnFocus?.focus() }}
        className="practice-settings fixed inset-x-0 bottom-0 z-[101] flex max-h-[92dvh] flex-col rounded-t-2xl border bg-card text-card-foreground shadow-xl sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[min(640px,calc(100vw_-_2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
        onKeyDown={event => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b p-5">
          <div>
            <Dialog.Title className="font-hand text-2xl font-semibold">{t("practiceSettings")}</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-muted-foreground">{t("settings.subtitle")}</Dialog.Description>
          </div>
          <Dialog.Close asChild>
            <Button variant="ghost" size="icon" className="size-11 shrink-0" aria-label={t("practice.close")}>
              <X className="size-5" />
            </Button>
          </Dialog.Close>
        </header>
        <ScrollCueContainer
          scrollClassName="p-5"
          contentClassName="space-y-6"
          data-testid="settings-scroll-cue"
        >
          {children}
        </ScrollCueContainer>
        <footer className="shrink-0 border-t bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <LiveRegion>
            {showRestartNotice ? (
              <p className="mb-3 text-sm text-muted-foreground">{t("practice.restartNotice")}</p>
            ) : showEarlyCompleteNotice ? (
              <p className="mb-3 text-sm text-muted-foreground">{t("practice.earlyCompleteNotice")}</p>
            ) : null}
          </LiveRegion>
          <div className="flex gap-3">
            <Button variant="outline" className="min-h-11 flex-1" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
            <Button className="ink-button min-h-11 flex-[2]" onClick={onApply} disabled={invalid}>{t("settings.saveSettings")}</Button>
          </div>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
