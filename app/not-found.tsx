"use client"

import { useEffect } from "react"
import { ErrorStateCard } from "@/components/error-state-card"
import { useI18n } from "@/lib/i18n"

export default function NotFoundPage() {
  const { t, setPageTitleOverride } = useI18n()

  useEffect(() => {
    setPageTitleOverride("pageTitle.notFound")
    return () => setPageTitleOverride(null)
  }, [setPageTitleOverride])

  return (
    <ErrorStateCard
      showHeader
      isError={false}
      brandSubtitle={t("brand.subtitle")}
      kickerJa="404"
      kicker={t("notFound.kicker")}
      title={t("notFound.title")}
      description={t("notFound.description")}
      homeLabel={t("error.backHome")}
      homeHref="/"
      kanjiGrid={["４", "０", "４", "？"]}
    />
  )
}
