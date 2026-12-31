"use client"

import { useId } from "react"
import { Button } from "@/components/ui/button"
import { LiveRegion } from "@/components/ui/live-region"
import { cn } from "@/lib/core"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogOverlay,
    DialogPortal,
    DialogTitle,
} from "@/components/ui/dialog"

interface MobileWordsetModalProps {
    open: boolean
    title: string
    message: string
    progress: number | null
    busy?: boolean
    statusMessage?: string
    error?: string | null
    onCancel: () => void
    onConfirm: () => void
    confirmDisabled?: boolean
    cancelDisabled?: boolean
    confirmLabel: string
    cancelLabel: string
}

export function MobileWordsetModal({
    open,
    title,
    message,
    progress,
    busy = false,
    statusMessage,
    error,
    onCancel,
    onConfirm,
    confirmDisabled = false,
    cancelDisabled = false,
    confirmLabel,
    cancelLabel,
}: MobileWordsetModalProps) {
    const statusId = useId()

    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen && !cancelDisabled) onCancel()
            }}
        >
            <DialogPortal>
                <DialogOverlay className="fixed inset-0 z-[100] bg-black/40 backdrop-blur-[2px]" />
                <DialogContent
                    data-testid="mobile-wordset-modal"
                    className="mobile-wordset-dialog fixed inset-x-0 bottom-0 z-[101] flex max-h-[92dvh] flex-col overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-2xl border border-border bg-card text-card-foreground shadow-xl sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[min(440px,calc(100vw_-_2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
                    onKeyDown={(event) => event.stopPropagation()}
                    onEscapeKeyDown={(event) => {
                        if (cancelDisabled) event.preventDefault()
                    }}
                    onPointerDownOutside={(event) => {
                        if (cancelDisabled) event.preventDefault()
                    }}
                    onInteractOutside={(event) => {
                        if (cancelDisabled) event.preventDefault()
                    }}
                >
                    <header className="shrink-0 border-b p-5">
                        <DialogTitle className="font-hand text-2xl font-semibold text-foreground">{title}</DialogTitle>
                    </header>
                    <div
                        tabIndex={0}
                        role="region"
                        aria-label={title}
                        className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                        <DialogDescription className={cn("text-sm text-muted-foreground", !error && !busy && "!mb-0")}>
                            {message}
                        </DialogDescription>
                        <LiveRegion role="alert" className={error ? undefined : "!mb-0"}>
                            {error && <p className="text-sm text-destructive">{error}</p>}
                        </LiveRegion>
                        <LiveRegion role="status" className={busy ? undefined : "!mb-0"}>
                            {busy && (
                                <div className="space-y-2">
                                    <div
                                        role="progressbar"
                                        aria-labelledby={statusMessage ? statusId : undefined}
                                        aria-label={statusMessage ? undefined : title}
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        aria-valuenow={progress ?? undefined}
                                        className="h-2 w-full rounded-full bg-muted border border-border overflow-hidden"
                                    >
                                        <div
                                            className={`h-full bg-primary transition-[width] duration-200 ${progress === null ? "animate-pulse" : ""}`}
                                            style={{ width: progress === null ? "100%" : `${progress}%` }}
                                        />
                                    </div>
                                    <p id={statusId} className="text-xs text-muted-foreground text-right tabular-nums">
                                        {statusMessage}{progress !== null ? ` ${progress}%` : ""}
                                    </p>
                                </div>
                            )}
                        </LiveRegion>
                    </div>
                    <footer className="shrink-0 border-t bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                        <div className="flex gap-3">
                            <Button
                                variant="outline"
                                onClick={onCancel}
                                className="min-h-11 flex-1"
                                disabled={cancelDisabled}
                            >
                                {cancelLabel}
                            </Button>
                            <Button
                                onClick={onConfirm}
                                className="ink-button min-h-11 flex-[2]"
                                disabled={confirmDisabled}
                            >
                                {confirmLabel}
                            </Button>
                        </div>
                    </footer>
                </DialogContent>
            </DialogPortal>
        </Dialog>
    )
}
