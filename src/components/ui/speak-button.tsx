"use client"

import { memo, useEffect, useId, useRef, useState, useSyncExternalStore } from "react"
import { Volume2 } from "lucide-react"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import {
  getJapaneseVoiceStatus,
  speak,
  stopSpeech,
  subscribeJapaneseVoiceStatus,
  type JapaneseVoiceStatus,
  type SpeechErrorCode,
} from "@/lib/speech"
import { cn } from "@/lib/core"
import { useAnnounce } from "./live-region"

const SPEECH_ERROR_KEYS: Record<SpeechErrorCode, TranslationKey> = {
  unavailable: "speech.errors.unavailable",
  playback_failed: "speech.errors.playback_failed",
}

const getServerVoiceStatus = (): JapaneseVoiceStatus => "unsupported"

export interface SpeakButtonProps {
  text: string
  label?: string
  showLabel?: boolean
  className?: string
}

export const SpeakButton = memo(function SpeakButton({ text, label, showLabel = false, className }: SpeakButtonProps) {
  const { t } = useI18n()
  const announce = useAnnounce()
  const tooltipId = useId()
  const [status, setStatus] = useState<"idle" | "speaking" | "error">("idle")
  const [errorCode, setErrorCode] = useState<SpeechErrorCode>()
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const voiceStatus = useSyncExternalStore(
    subscribeJapaneseVoiceStatus,
    getJapaneseVoiceStatus,
    getServerVoiceStatus,
  )
  const available = voiceStatus === "available"
  const [prevAvailable, setPrevAvailable] = useState(available)
  if (prevAvailable !== available) {
    setPrevAvailable(available)
    if (available) setTooltipOpen(false)
  }

  const speaking = useRef(false)

  useEffect(() => {
    speaking.current = status === "speaking"
  }, [status])

  useEffect(() => () => {
    clearTimeout(timer.current)
    if (speaking.current) stopSpeech()
  }, [])

  const buttonLabel =
    voiceStatus === "available"
      ? (label ?? t("speech.listen"))
      : voiceStatus === "no_ja_voice"
        ? t("speech.noJapaneseVoice")
        : t("speech.noSpeech")

  const showTooltip = !available && !showLabel && tooltipOpen

  useEffect(() => {
    if (!showTooltip) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation()
        setTooltipOpen(false)
      }
    }
    document.addEventListener("keydown", handleKeyDown, true)
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true)
    }
  }, [showTooltip])

  const handleSpeak = () => {
    if (!available) {
      if (!showLabel) setTooltipOpen(true)
      announce(buttonLabel)
      return
    }
    clearTimeout(timer.current)
    setErrorCode(undefined)
    if (status === "speaking") {
      stopSpeech()
      setStatus("idle")
      return
    }
    speak(text, 0.9, {
      onStart: () => {
        setStatus("speaking")
        setErrorCode(undefined)
      },
      onEnd: () => {
        setStatus("idle")
      },
      onError: (code) => {
        setStatus("error")
        setErrorCode(code)
        announce(t(SPEECH_ERROR_KEYS[code]))
        timer.current = setTimeout(() => {
          setStatus("idle")
          setErrorCode(undefined)
        }, 2500)
      },
    })
  }

  return (
    <span
      className="relative inline-flex items-center gap-1"
      onMouseEnter={() => {
        if (!available && !showLabel) setTooltipOpen(true)
      }}
      onMouseLeave={() => {
        if (tooltipOpen) setTooltipOpen(false)
      }}
    >
      <button
        type="button"
        title={available || showLabel ? buttonLabel : undefined}
        aria-label={showLabel ? undefined : buttonLabel}
        aria-pressed={status === "speaking"}
        aria-disabled={!available}
        aria-describedby={showTooltip ? tooltipId : undefined}
        onClick={handleSpeak}
        onFocus={() => {
          if (!available && !showLabel) setTooltipOpen(true)
        }}
        onBlur={() => {
          if (tooltipOpen) setTooltipOpen(false)
        }}
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-lg text-muted-foreground transition",
          available ? "hover:bg-secondary hover:text-foreground" : "cursor-not-allowed opacity-40",
          showLabel ? "min-h-11 gap-1.5 px-2.5 text-xs font-medium sm:h-8 sm:min-h-8" : "size-11 sm:size-8",
          status === "speaking" && "bg-primary-soft text-primary-soft-foreground hover:bg-primary-soft hover:text-primary-soft-foreground",
          className,
        )}
      >
        <Volume2 className={cn("size-4", status === "speaking" && "animate-pulse")} aria-hidden="true" />
        {showLabel && <span>{buttonLabel}</span>}
      </button>
      {showTooltip && (
        <span className="absolute right-0 top-full z-50 pt-1.5">
          <span
            id={tooltipId}
            role="tooltip"
            className="block w-max max-w-56 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-left text-xs font-medium text-popover-foreground shadow-[var(--shadow-popover-sm)]"
          >
            {buttonLabel}
          </span>
        </span>
      )}
      {errorCode && (
        <span className="text-xs text-destructive">
          {t(SPEECH_ERROR_KEYS[errorCode])}
        </span>
      )}
    </span>
  )
})
