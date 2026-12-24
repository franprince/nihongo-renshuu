import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { act, render, screen } from "@testing-library/react"
import { createTranslationCatalog, type TranslationLoader } from "../catalog"

const defaultMessages = {
  greeting: "Hola {name}",
  fallbackOnly: "Solo español",
}

type TestKey = keyof typeof defaultMessages

describe("createTranslationCatalog", () => {
  afterEach(() => {
    localStorage.clear()
  })

  it("imports no locale JSON files statically", () => {
    const catalogSource = readFileSync(path.join(process.cwd(), "src/lib/i18n/catalog.ts"), "utf8")
    expect(catalogSource).not.toContain("@/locales/")
    expect(catalogSource).not.toContain(".json")
  })

  it("returns defaultMessages synchronously with isLoading=false and skips loader when enabled=false", () => {
    let loaderCalls = 0
    const loader: TranslationLoader = async () => {
      loaderCalls += 1
      return { greeting: "Hello {name}", fallbackOnly: "English only" }
    }
    const catalog = createTranslationCatalog<TestKey>({
      defaultMessages,
      loadTranslations: loader,
      errorMessage: "Failed to load test translations",
      getStoredLanguage: () => null,
    })

    function Probe() {
      const { t, isLoading } = catalog.useCatalog("en", loader, false)
      return (
        <div>
          <output data-testid="loading">{String(isLoading)}</output>
          <output data-testid="greeting">{t("greeting", { name: "Ada" })}</output>
        </div>
      )
    }

    render(<Probe />)
    expect(screen.getByTestId("loading")).toHaveTextContent("false")
    expect(screen.getByTestId("greeting")).toHaveTextContent("Hola Ada")
    expect(loaderCalls).toBe(0)
  })

  it("logs the configured errorMessage and falls back to defaultMessages on load failure", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {})
    try {
      const error = new Error("network down")
      let rejectLoad!: (reason: Error) => void
      const loader: TranslationLoader = () => new Promise((_, reject) => { rejectLoad = reject })
      const catalog = createTranslationCatalog<TestKey>({
        defaultMessages,
        loadTranslations: loader,
        errorMessage: "Failed to load custom catalog",
        getStoredLanguage: () => null,
      })

      function Probe() {
        const { t, isLoading } = catalog.useCatalog("en", loader)
        return (
          <div>
            <output data-testid="loading">{String(isLoading)}</output>
            <output data-testid="greeting">{t("greeting", { name: "Ada" })}</output>
          </div>
        )
      }

      render(<Probe />)
      expect(screen.getByTestId("loading")).toHaveTextContent("true")

      await act(async () => {
        rejectLoad(error)
      })

      expect(screen.getByTestId("loading")).toHaveTextContent("false")
      expect(screen.getByTestId("greeting")).toHaveTextContent("Hola Ada")
      expect(errorSpy).toHaveBeenCalledWith("Failed to load custom catalog", error)
    } finally {
      errorSpy.mockRestore()
    }
  })

  it("bypasses the shared cache when a custom loader is passed", async () => {
    const defaultLoader: TranslationLoader = async () => ({ greeting: "Default EN {name}", fallbackOnly: "Default EN" })
    const customLoader: TranslationLoader = async () => ({ greeting: "Custom EN {name}", fallbackOnly: "Custom EN" })
    const catalog = createTranslationCatalog<TestKey>({
      defaultMessages,
      loadTranslations: defaultLoader,
      errorMessage: "Failed to load test translations",
      getStoredLanguage: () => null,
    })

    catalog.seedCacheForTests("en", { greeting: "Cached EN {name}", fallbackOnly: "Cached EN" })

    function Probe({ loader }: { loader?: TranslationLoader }) {
      const { t, isLoading } = catalog.useCatalog("en", loader)
      return (
        <div>
          <output data-testid="loading">{String(isLoading)}</output>
          <output data-testid="greeting">{t("greeting", { name: "Ada" })}</output>
        </div>
      )
    }

    const customView = render(<Probe loader={customLoader} />)
    await act(async () => {})
    expect(customView.getByTestId("loading")).toHaveTextContent("false")
    expect(customView.getByTestId("greeting")).toHaveTextContent("Custom EN Ada")
    customView.unmount()

    // Cached entry for default loader must remain untouched
    const defaultView = render(<Probe />)
    expect(defaultView.getByTestId("loading")).toHaveTextContent("false")
    expect(defaultView.getByTestId("greeting")).toHaveTextContent("Cached EN Ada")
  })
})
