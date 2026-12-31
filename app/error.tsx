"use client"

import { useEffect } from "react"
import { DefaultErrorStateCard } from "@/components/error-state-card"
import { useI18n } from "@/lib/i18n"

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const { setPageTitleOverride } = useI18n()

  useEffect(() => {
    console.error(error)
  }, [error])

  useEffect(() => {
    setPageTitleOverride("pageTitle.error")
    return () => setPageTitleOverride(null)
  }, [setPageTitleOverride])

  return <DefaultErrorStateCard showHeader onRetry={reset} />
}
