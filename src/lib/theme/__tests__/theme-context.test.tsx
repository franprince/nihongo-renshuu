import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime"
import { act, render, screen, waitFor } from "@testing-library/react"
import {
  DEFAULT_THEME,
  NOTEBOOK_CJK_CORE_FONTS_HREF,
  NOTEBOOK_CJK_CORE_FONTS_LINK_ID,
  NOTEBOOK_CJK_EXTENDED_FONTS_HREF,
  NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID,
  THEME_BOOTSTRAP_SCRIPT,
  THEME_STORAGE_KEY,
  THEME_SWATCHES,
  VALID_THEMES,
} from "../constants"
import {
  ThemeProvider,
  ensureNotebookExtendedCjkFonts,
  useTheme,
  type Theme,
} from "../theme-context"

function ThemeHarness() {
  const { theme, setTheme } = useTheme()
  return (
    <div>
      <span data-testid="active-theme">{theme}</span>
      <button onClick={() => setTheme("notebook")}>notebook</button>
      <button onClick={() => setTheme("notebook-dark")}>notebook-dark</button>
      <button onClick={() => setTheme("notebook-indigo")}>notebook-indigo</button>
      <button onClick={() => setTheme("daylight")}>daylight</button>
      <button onClick={() => setTheme("midnight")}>midnight</button>
    </div>
  )
}

function getCoreFontLinks() {
  return document.head.querySelectorAll(`link[rel="stylesheet"][href="${NOTEBOOK_CJK_CORE_FONTS_HREF}"]`)
}

function getExtendedFontLinks() {
  return document.head.querySelectorAll(`link[rel="stylesheet"][href="${NOTEBOOK_CJK_EXTENDED_FONTS_HREF}"]`)
}

function getThemeColorMetas() {
  return document.head.querySelectorAll('meta[name="theme-color"]')
}

function renderAtPath(pathname: string) {
  return render(
    <PathnameContext value={pathname}>
      <ThemeProvider>
        <ThemeHarness />
      </ThemeProvider>
    </PathnameContext>,
  )
}

function resetThemeTestDom() {
  localStorage.clear()
  document.documentElement.setAttribute("data-theme", DEFAULT_THEME)
  window.history.replaceState(null, "", "/")
  for (const el of Array.from(
    document.head.querySelectorAll(
      `#${NOTEBOOK_CJK_CORE_FONTS_LINK_ID}, #${NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID}, link[href="${NOTEBOOK_CJK_CORE_FONTS_HREF}"], link[href="${NOTEBOOK_CJK_EXTENDED_FONTS_HREF}"], meta[name="theme-color"]`,
    ),
  )) {
    el.remove()
  }
}

beforeEach(resetThemeTestDom)
afterEach(resetThemeTestDom)

describe("ThemeProvider async CJK font loading", () => {
  it("injects only the core CJK stylesheet on non-kanji routes for the default notebook theme", () => {
    renderAtPath("/")

    expect(screen.getByTestId("active-theme").textContent).toBe("notebook")
    const coreLinks = getCoreFontLinks()
    expect(coreLinks).toHaveLength(1)
    expect(coreLinks[0]?.id).toBe(NOTEBOOK_CJK_CORE_FONTS_LINK_ID)
    expect(getExtendedFontLinks()).toHaveLength(0)
  })

  it("injects only core on /words initially, injects extended on /kanji and /analyzer, and deduplicates repeat navigations", () => {
    const { rerender } = renderAtPath("/")

    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(0)

    rerender(
      <PathnameContext value="/numbers">
        <ThemeProvider>
          <ThemeHarness />
        </ThemeProvider>
      </PathnameContext>,
    )
    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(0)

    rerender(
      <PathnameContext value="/words">
        <ThemeProvider>
          <ThemeHarness />
        </ThemeProvider>
      </PathnameContext>,
    )
    expect(getCoreFontLinks()).toHaveLength(1)
    expect((getCoreFontLinks()[0] as HTMLLinkElement | undefined)?.media).not.toBe("print")
    expect(getExtendedFontLinks()).toHaveLength(0)

    rerender(
      <PathnameContext value="/kanji">
        <ThemeProvider>
          <ThemeHarness />
        </ThemeProvider>
      </PathnameContext>,
    )
    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(1)
    const extLink = getExtendedFontLinks()[0] as HTMLLinkElement
    expect(extLink.id).toBe(NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID)
    expect(extLink.media).toBe("print")
    extLink.dispatchEvent(new Event("load"))
    expect(extLink.media).toBe("all")

    rerender(
      <PathnameContext value="/analyzer">
        <ThemeProvider>
          <ThemeHarness />
        </ThemeProvider>
      </PathnameContext>,
    )
    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(1)
  })

  it("loads extended CJK stylesheet non-blocking on demand via ensureNotebookExtendedCjkFonts for notebook themes only", () => {
    renderAtPath("/words")
    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(0)

    // Calling ensureNotebookExtendedCjkFonts in a notebook theme (e.g. /words word mode) injects it non-blocking.
    ensureNotebookExtendedCjkFonts()
    ensureNotebookExtendedCjkFonts("notebook")
    expect(getExtendedFontLinks()).toHaveLength(1)
    const extLink = getExtendedFontLinks()[0] as HTMLLinkElement
    expect(extLink.id).toBe(NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID)
    expect(extLink.media).toBe("print")
    extLink.dispatchEvent(new Event("load"))
    expect(extLink.media).toBe("all")

    // Non-notebook themes must never inject extended CJK CSS on demand.
    resetThemeTestDom()
    localStorage.setItem(THEME_STORAGE_KEY, "daylight")
    renderAtPath("/words")
    expect(getCoreFontLinks()).toHaveLength(0)
    expect(getExtendedFontLinks()).toHaveLength(0)
    ensureNotebookExtendedCjkFonts()
    ensureNotebookExtendedCjkFonts("midnight")
    expect(getExtendedFontLinks()).toHaveLength(0)
  })

  it("does not inject either CJK font stylesheet for non-notebook themes even on kanji routes", () => {
    for (const theme of ["daylight", "midnight", "sakura", "ocean"] satisfies Theme[]) {
      localStorage.setItem(THEME_STORAGE_KEY, theme)
      const { unmount } = renderAtPath("/kanji")

      expect(screen.getByTestId("active-theme").textContent).toBe(theme)
      expect(getCoreFontLinks()).toHaveLength(0)
      expect(getExtendedFontLinks()).toHaveLength(0)
      unmount()
    }
  })

  it("injects core only when switching to notebook on non-kanji route, and injects extended when switching on a kanji route", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "daylight")
    const { rerender } = renderAtPath("/dates")

    expect(getCoreFontLinks()).toHaveLength(0)
    expect(getExtendedFontLinks()).toHaveLength(0)

    act(() => {
      screen.getByRole("button", { name: "notebook" }).click()
    })
    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(0)

    act(() => {
      screen.getByRole("button", { name: "midnight" }).click()
    })
    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(0)

    // Navigating to /kanji while in a non-notebook theme must not inject extended.
    rerender(
      <PathnameContext value="/kanji">
        <ThemeProvider>
          <ThemeHarness />
        </ThemeProvider>
      </PathnameContext>,
    )
    expect(getExtendedFontLinks()).toHaveLength(0)

    // Switching back to a notebook theme on /kanji injects extended once and deduplicates across switches.
    act(() => {
      screen.getByRole("button", { name: "notebook-dark" }).click()
    })
    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(1)

    act(() => {
      screen.getByRole("button", { name: "notebook-indigo" }).click()
    })
    expect(getCoreFontLinks()).toHaveLength(1)
    expect(getExtendedFontLinks()).toHaveLength(1)
  })

  it("deduplicates a pre-existing bootstrap extended link and activates it if already loaded", () => {
    const preExisting = document.createElement("link")
    preExisting.id = NOTEBOOK_CJK_EXTENDED_FONTS_LINK_ID
    preExisting.rel = "stylesheet"
    preExisting.media = "print"
    preExisting.href = NOTEBOOK_CJK_EXTENDED_FONTS_HREF
    Object.defineProperty(preExisting, "sheet", {
      configurable: true,
      get: () => ({}),
    })
    document.head.appendChild(preExisting)

    renderAtPath("/kanji")

    expect(getExtendedFontLinks()).toHaveLength(1)
    expect(preExisting.media).toBe("all")
  })
})

describe("ThemeProvider browser theme-color synchronization", () => {
  it("creates meta[name='theme-color'] in document.head when missing on initial mount", () => {
    expect(getThemeColorMetas()).toHaveLength(0)

    renderAtPath("/")

    const metas = getThemeColorMetas()
    expect(metas).toHaveLength(1)
    expect(metas[0]?.getAttribute("content")).toBe(THEME_SWATCHES[DEFAULT_THEME].background)
  })

  it("updates an existing meta[name='theme-color'] in place on mount, route changes, and setTheme without duplicating", () => {
    const existingMeta = document.createElement("meta")
    existingMeta.name = "theme-color"
    existingMeta.content = THEME_SWATCHES[DEFAULT_THEME].background
    document.head.appendChild(existingMeta)

    localStorage.setItem(THEME_STORAGE_KEY, "midnight")
    const { rerender } = renderAtPath("/")

    expect(getThemeColorMetas()).toHaveLength(1)
    expect(getThemeColorMetas()[0]).toBe(existingMeta)
    expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES.midnight.background)

    rerender(
      <PathnameContext value="/kanji">
        <ThemeProvider>
          <ThemeHarness />
        </ThemeProvider>
      </PathnameContext>,
    )
    expect(getThemeColorMetas()).toHaveLength(1)
    expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES.midnight.background)

    act(() => {
      screen.getByRole("button", { name: "notebook-dark" }).click()
    })
    expect(getThemeColorMetas()).toHaveLength(1)
    expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES["notebook-dark"].background)

    act(() => {
      screen.getByRole("button", { name: "daylight" }).click()
    })
    expect(getThemeColorMetas()).toHaveLength(1)
    expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES.daylight.background)
  })

  it("syncs meta[name='theme-color'] for all 11 themes during pre-paint bootstrap and after ThemeProvider mount", () => {
    const existingMeta = document.createElement("meta")
    existingMeta.name = "theme-color"
    existingMeta.content = THEME_SWATCHES[DEFAULT_THEME].background
    document.head.appendChild(existingMeta)

    for (const theme of VALID_THEMES) {
      document.documentElement.setAttribute("data-theme", DEFAULT_THEME)
      localStorage.setItem(THEME_STORAGE_KEY, theme)

      new Function(THEME_BOOTSTRAP_SCRIPT)()
      expect(getThemeColorMetas()).toHaveLength(1)
      expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES[theme].background)

      const { unmount } = renderAtPath("/")
      expect(getThemeColorMetas()).toHaveLength(1)
      expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES[theme].background)
      unmount()
    }
  })

  it("syncs all existing meta[name='theme-color'] tags without removing React-managed nodes", () => {
    const first = document.createElement("meta")
    first.name = "theme-color"
    first.content = THEME_SWATCHES.lavender.background
    const second = document.createElement("meta")
    second.name = "theme-color"
    second.content = THEME_SWATCHES[DEFAULT_THEME].background
    document.head.appendChild(first)
    document.head.appendChild(second)

    localStorage.setItem(THEME_STORAGE_KEY, "lavender")
    renderAtPath("/")

    const metas = Array.from(getThemeColorMetas())
    expect(metas).toHaveLength(2)
    expect(metas[0]).toBe(first)
    expect(metas[1]).toBe(second)
    expect(first.getAttribute("content")).toBe(THEME_SWATCHES.lavender.background)
    expect(second.getAttribute("content")).toBe(THEME_SWATCHES.lavender.background)
  })

  it("syncs late meta[name='theme-color'] tags inserted into document.head before and after theme changes and disconnects on unmount", async () => {
    const existingMeta = document.createElement("meta")
    existingMeta.name = "theme-color"
    existingMeta.content = THEME_SWATCHES[DEFAULT_THEME].background
    document.head.appendChild(existingMeta)

    localStorage.setItem(THEME_STORAGE_KEY, "midnight")
    const { unmount } = renderAtPath("/")

    expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES.midnight.background)

    // Simulate Next.js inserting the default viewport theme-color tag after ThemeProvider's effect runs.
    const lateNavMeta = document.createElement("meta")
    lateNavMeta.name = "theme-color"
    lateNavMeta.content = THEME_SWATCHES[DEFAULT_THEME].background
    document.head.appendChild(lateNavMeta)

    await waitFor(() => {
      expect(lateNavMeta.getAttribute("content")).toBe(THEME_SWATCHES.midnight.background)
    })
    const metasAfterNav = Array.from(getThemeColorMetas())
    expect(metasAfterNav).toHaveLength(2)
    expect(metasAfterNav[0]).toBe(existingMeta)
    expect(metasAfterNav[1]).toBe(lateNavMeta)
    expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES.midnight.background)

    // Switch theme and verify all tags update, plus another late-inserted default tag gets the new theme color.
    act(() => {
      screen.getByRole("button", { name: "daylight" }).click()
    })
    expect(existingMeta.getAttribute("content")).toBe(THEME_SWATCHES.daylight.background)
    expect(lateNavMeta.getAttribute("content")).toBe(THEME_SWATCHES.daylight.background)

    const lateAfterSwitchMeta = document.createElement("meta")
    lateAfterSwitchMeta.name = "theme-color"
    lateAfterSwitchMeta.content = THEME_SWATCHES[DEFAULT_THEME].background
    document.head.appendChild(lateAfterSwitchMeta)

    await waitFor(() => {
      expect(lateAfterSwitchMeta.getAttribute("content")).toBe(THEME_SWATCHES.daylight.background)
    })
    const metasAfterSwitch = Array.from(getThemeColorMetas())
    expect(metasAfterSwitch).toHaveLength(3)
    expect(metasAfterSwitch[0]).toBe(existingMeta)
    expect(metasAfterSwitch[1]).toBe(lateNavMeta)
    expect(metasAfterSwitch[2]).toBe(lateAfterSwitchMeta)

    // After unmount, the head observer must be disconnected so newly inserted tags are left untouched.
    const disconnectSpy = spyOn(MutationObserver.prototype, "disconnect")
    try {
      unmount()
      expect(disconnectSpy).toHaveBeenCalledTimes(1)
    } finally {
      disconnectSpy.mockRestore()
    }
    const afterUnmountMeta = document.createElement("meta")
    afterUnmountMeta.name = "theme-color"
    afterUnmountMeta.content = THEME_SWATCHES[DEFAULT_THEME].background
    document.head.appendChild(afterUnmountMeta)

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(afterUnmountMeta.getAttribute("content")).toBe(THEME_SWATCHES[DEFAULT_THEME].background)
  })
})
