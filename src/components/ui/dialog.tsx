"use client"

import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"

import { cn } from "@/lib/core"
import {
  canFocusElement,
  getMainContentFocusTarget,
  resolveFocusTarget,
  type FocusTarget,
} from "@/lib/a11y/focus"

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn("fixed inset-0 z-50 bg-black/40", className)}
      {...props}
    />
  )
}

export type DialogFocusTarget = FocusTarget

function DialogContent({
  className,
  onOpenAutoFocus,
  onCloseAutoFocus,
  fallbackFocusTarget,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  fallbackFocusTarget?: DialogFocusTarget
}) {
  const returnFocusRef = React.useRef<HTMLElement | null>(null)

  return (
    <DialogPrimitive.Content
      data-slot="dialog-content"
      aria-modal={props["aria-modal"] ?? true}
      onOpenAutoFocus={(event) => {
        if (
          typeof document !== "undefined" &&
          document.activeElement instanceof HTMLElement &&
          document.activeElement !== document.body &&
          document.activeElement !== document.documentElement
        ) {
          returnFocusRef.current = document.activeElement
        }
        onOpenAutoFocus?.(event)
      }}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event)
        if (event.defaultPrevented) return

        if (canFocusElement(returnFocusRef.current)) {
          event.preventDefault()
          returnFocusRef.current.focus()
          return
        }

        const configuredFallback = resolveFocusTarget(fallbackFocusTarget)
        if (canFocusElement(configuredFallback)) {
          event.preventDefault()
          configuredFallback.focus()
          return
        }

        const mainFallback = getMainContentFocusTarget()
        if (canFocusElement(mainFallback)) {
          event.preventDefault()
          mainFallback.focus()
        }
      }}
      className={cn(
        "fixed z-50 border border-border bg-card text-card-foreground shadow-lg outline-none",
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
}
