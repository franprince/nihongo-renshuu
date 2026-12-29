"use client"

import type { ComponentProps } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/core"

export type PracticeStatusVariant = "loading" | "error" | "empty"
export type PracticeStatusSurface = "standalone" | "inline"

export interface PracticeStatusCardProps {
  status: PracticeStatusVariant
  message: string
  description?: string
  actionLabel?: string
  onAction?: () => void
  actionVariant?: ComponentProps<typeof Button>["variant"]
  surface?: PracticeStatusSurface
  className?: string
}

export function PracticeStatusCard({
  status,
  message,
  description,
  actionLabel,
  onAction,
  actionVariant,
  surface = "standalone",
  className,
}: PracticeStatusCardProps) {
  const isLoading = status === "loading"
  const resolvedVariant = actionVariant ?? (status === "empty" ? "secondary" : "default")

  return (
    <div
      data-practice-status={status}
      data-surface={surface}
      aria-busy={isLoading ? true : undefined}
      className={cn(
        "flex w-full flex-col items-center justify-center gap-4 text-center",
        surface === "standalone"
          ? "ink-card px-5 py-12"
          : "rounded-xl border border-border/60 bg-background/60 p-5",
        className,
      )}
    >
      <div className="space-y-2">
        <p
          className={cn(
            isLoading
              ? "text-muted-foreground motion-safe:animate-pulse"
              : "text-foreground",
          )}
        >
          {message}
        </p>
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {actionLabel && onAction && (
        <Button
          type="button"
          variant={resolvedVariant}
          onClick={onAction}
          className="min-h-11 cursor-pointer"
        >
          {actionLabel}
        </Button>
      )}
    </div>
  )
}
