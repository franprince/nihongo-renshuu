"use client"

import { usePathname } from "next/navigation"
import type { TranslationKey } from "@/lib/i18n/translations"

export const SITE_TITLE_BRAND = "Nihongo Renshū"

export type PageTitleKey = Extract<
  TranslationKey,
  | "pageTitle.home"
  | "pageTitle.words"
  | "pageTitle.kanji"
  | "pageTitle.numbers"
  | "pageTitle.dates"
  | "pageTitle.analyzer"
  | "pageTitle.error"
  | "pageTitle.notFound"
>

const ROUTE_PAGE_TITLE_KEYS: ReadonlyArray<readonly [string, PageTitleKey]> = [
  ["/words", "pageTitle.words"],
  ["/kanji", "pageTitle.kanji"],
  ["/numbers", "pageTitle.numbers"],
  ["/dates", "pageTitle.dates"],
  ["/analyzer", "pageTitle.analyzer"],
]

export function resolveRoutePageTitleKey(pathname: string | null | undefined): PageTitleKey | null {
  if (!pathname) return null
  const normalized = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
  if (normalized === "/") return "pageTitle.home"

  for (const [routePrefix, titleKey] of ROUTE_PAGE_TITLE_KEYS) {
    if (normalized === routePrefix || normalized.startsWith(`${routePrefix}/`)) {
      return titleKey
    }
  }

  return null
}

export function useRoutePageTitleKey(): PageTitleKey | null {
  const pathname = usePathname()
  const currentPath = pathname ?? (typeof window !== "undefined" ? window.location.pathname : null)
  return resolveRoutePageTitleKey(currentPath)
}

export function formatPageTitle(key: PageTitleKey, localizedTitle: string): string {
  if (key === "pageTitle.home") return localizedTitle
  return `${localizedTitle} | ${SITE_TITLE_BRAND}`
}

export function setDocumentTitle(title: string): void {
  if (typeof document !== "undefined") {
    document.title = title
  }
}
