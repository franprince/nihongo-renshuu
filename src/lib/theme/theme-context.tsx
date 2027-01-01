"use client"

import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from "react"
import { usePathname } from "next/navigation"
import { useStoredPreference } from "@/hooks/use-stored-preference"


import type { Theme } from "@/types/ui"
import {
  DEFAULT_THEME,
  NOTEBOOK_CJK_CORE_FONTS_HREF,
  NOTEBOOK_CJK_CORE_FONTS_LINK_ID,
  NOTEBOOK_CJK_EXTENDED_FONTS_HREF,
  NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID,
  THEME_BACKGROUND_COLORS,
  THEME_STORAGE_KEY,
  isNotebookTheme,
  isTheme,
  needsExtendedCjkFonts,
} from "./constants"

export type { Theme } from "@/types/ui"

interface ThemeContextType {
  theme: Theme
  setTheme: (theme: Theme) => void
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined)

function readStoredTheme(): Theme | null {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    return isTheme(saved) ? saved : null
  } catch {
    return null
  }
}

function ensureStylesheetLoaded(
  linkId: string,
  href: string,
  options?: { nonBlocking?: boolean },
) {
  const nonBlocking = options?.nonBlocking ?? false
  const existing =
    document.getElementById(linkId) ??
    document.head.querySelector(`link[rel="stylesheet"][href="${href}"]`)
  if (existing) {
    if (
      nonBlocking &&
      existing instanceof HTMLLinkElement &&
      existing.media === "print" &&
      existing.sheet
    ) {
      existing.onload = null
      existing.media = "all"
    }
    return
  }

  const link = document.createElement("link")
  link.id = linkId
  link.rel = "stylesheet"
  if (nonBlocking) {
    link.media = "print"
    link.onload = () => {
      link.onload = null
      link.media = "all"
    }
  }
  link.href = href
  document.head.appendChild(link)
  if (nonBlocking && link.sheet) {
    link.onload = null
    link.media = "all"
  }
}

function syncThemeColorMeta(theme: Theme): void {
  try {
    const color = THEME_BACKGROUND_COLORS[theme] ?? THEME_BACKGROUND_COLORS[DEFAULT_THEME]
    const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
    if (metas.length > 0) {
      for (const meta of Array.from(metas)) {
        if (meta.getAttribute("content") !== color) {
          meta.setAttribute("content", color)
        }
      }
      return
    }
    if (!document.head) return
    const meta = document.createElement("meta")
    meta.name = "theme-color"
    meta.setAttribute("content", color)
    document.head.appendChild(meta)
  } catch {
    // Ignore DOM access failures in restricted environments.
  }
}

function hasAddedThemeColorMeta(records: MutationRecord[]): boolean {
  for (const record of records) {
    for (const node of Array.from(record.addedNodes)) {
      if (
        node.nodeType === 1 &&
        (node as Element).tagName.toUpperCase() === "META" &&
        (node as Element).getAttribute("name")?.toLowerCase() === "theme-color"
      ) {
        return true
      }
    }
  }
  return false
}

export function ensureNotebookExtendedCjkFonts(theme?: Theme): void {
  if (typeof document === "undefined") return
  const activeTheme = theme ?? document.documentElement.getAttribute("data-theme")
  if (!activeTheme || !isTheme(activeTheme) || !isNotebookTheme(activeTheme)) return
  ensureStylesheetLoaded(NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID, NOTEBOOK_CJK_EXTENDED_FONTS_HREF, {
    nonBlocking: true,
  })
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setStoredTheme] = useStoredPreference<Theme>(THEME_STORAGE_KEY, DEFAULT_THEME, isTheme)
  const pathname = usePathname()
  const hasExplicitChangeRef = useRef(false)

  const setTheme = useCallback((next: Theme) => {
    hasExplicitChangeRef.current = true
    setStoredTheme(next)
  }, [setStoredTheme])

  useEffect(() => {
    // During the initial hydration commit, useSyncExternalStore may still report DEFAULT_THEME
    // before switching to the client snapshot; read localStorage so non-notebook themes never
    // trigger a spurious CJK font stylesheet request.
    const effectiveTheme = !hasExplicitChangeRef.current ? (readStoredTheme() ?? theme) : theme
    document.documentElement.setAttribute("data-theme", effectiveTheme)
    syncThemeColorMeta(effectiveTheme)
    if (isNotebookTheme(effectiveTheme)) {
      ensureStylesheetLoaded(NOTEBOOK_CJK_CORE_FONTS_LINK_ID, NOTEBOOK_CJK_CORE_FONTS_HREF)
      const currentPath = pathname ?? (typeof window !== "undefined" ? window.location.pathname : null)
      if (needsExtendedCjkFonts(currentPath)) {
        ensureStylesheetLoaded(NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID, NOTEBOOK_CJK_EXTENDED_FONTS_HREF, {
          nonBlocking: true,
        })
      }
    }

    if (typeof MutationObserver === "undefined" || !document.head) return
    try {
      const observer = new MutationObserver((records) => {
        if (hasAddedThemeColorMeta(records)) {
          syncThemeColorMeta(effectiveTheme)
        }
      })
      observer.observe(document.head, { childList: true })
      return () => {
        observer.disconnect()
      }
    } catch {
      // Ignore MutationObserver failures in restricted environments.
    }
  }, [theme, pathname])

  return (
    <ThemeContext value={{ theme, setTheme }}>
      {children}
    </ThemeContext>
  )
}

export function useTheme() {
  const context = useContext(ThemeContext)
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider")
  }
  return context
}
