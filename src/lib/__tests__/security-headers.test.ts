import { afterEach, describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { NextRequest } from "next/server"
import nextConfig from "../../../next.config.mjs"
import { config, proxy, setCspManifestForTests } from "../../../proxy"
import {
    extractInlineScriptHashes,
    htmlFileToRoute,
} from "../../../scripts/generate-csp-hashes"
import {
    buildContentSecurityPolicy,
    normalizeRoutePathname,
    type CspHashManifest,
} from "../csp"

const setNodeEnv = (value: string | undefined) => {
    const env = process.env as Record<string, string | undefined>
    if (value === undefined) delete env.NODE_ENV
    else env.NODE_ENV = value
}

describe("next.config.mjs security headers", () => {
    it("disables the X-Powered-By header and enables SHA-256 SRI", () => {
        expect(nextConfig.poweredByHeader).toBe(false)
        expect(nextConfig.experimental?.sri).toEqual({ algorithm: "sha256" })
    })

    it("configures baseline security headers and HSTS in production while preserving static cache rules", async () => {
        const originalEnv = process.env.NODE_ENV
        setNodeEnv("production")
        try {
            expect(nextConfig.headers).toBeDefined()
            const rules = await nextConfig.headers!()
            const catchAll = rules.find(rule => rule.source === "/(.*)")
            expect(catchAll).toBeDefined()

            const headerMap = new Map(catchAll!.headers.map(h => [h.key, h.value]))
            expect(headerMap.get("X-Frame-Options")).toBe("DENY")
            expect(headerMap.get("X-Content-Type-Options")).toBe("nosniff")
            expect(headerMap.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin")
            expect(headerMap.get("Permissions-Policy")).toBe(
                "camera=(), microphone=(), geolocation=(), interest-cohort=()",
            )
            expect(headerMap.get("Strict-Transport-Security")).toBe(
                "max-age=63072000; includeSubDomains",
            )
            expect(headerMap.get("Strict-Transport-Security")).not.toContain("preload")
            expect(headerMap.has("Content-Security-Policy")).toBe(false)

            const sources = rules.map(rule => rule.source)
            expect(sources).toContain("/wordsets/:asset((?:en|es)(?:-mobile)?-[a-f0-9]{64}\\.json)")
            expect(sources).toContain("/wordsets/manifest.json")
            expect(sources).toContain("/kanji-n:level([1-5]).json")
        } finally {
            setNodeEnv(originalEnv)
        }
    })

    it("omits Strict-Transport-Security in development mode", async () => {
        const originalEnv = process.env.NODE_ENV
        setNodeEnv("development")
        try {
            expect(nextConfig.headers).toBeDefined()
            const rules = await nextConfig.headers!()
            const catchAll = rules.find(rule => rule.source === "/(.*)")
            const headerMap = new Map(catchAll!.headers.map(h => [h.key, h.value]))
            expect(headerMap.has("Strict-Transport-Security")).toBe(false)
        } finally {
            setNodeEnv(originalEnv)
        }
    })
})

describe("build-time SHA-256 hash-based CSP and proxy", () => {
    afterEach(() => {
        setCspManifestForTests(undefined)
    })

    it("excludes static metadata routes, static assets, and prefetch requests in proxy matcher", () => {
        expect(config.matcher).toHaveLength(1)
        const matcher = config.matcher[0]
        if (!matcher || typeof matcher === "string") {
            throw new Error("Expected an object matcher with missing prefetch headers")
        }

        const route = new RegExp(`^${matcher.source}$`)
        for (const path of ["/", "/words", "/kanji", "/numbers", "/dates", "/analyzer", "/apiary"]) {
            expect(route.test(path)).toBe(true)
        }
        for (const path of [
            "/api/health",
            "/_next/static/site.js",
            "/_next/image",
            "/favicon.ico",
            "/robots.txt",
            "/sitemap.xml",
            "/manifest.webmanifest",
            "/icon.svg",
            "/opengraph-image",
            "/wordsets/manifest.json",
            "/fonts/core.css",
            "/reader/data/jmdict.json",
            "/kanji-n5.json",
        ]) {
            expect(route.test(path)).toBe(false)
        }

        expect(matcher.missing).toEqual([
            { type: "header", key: "next-router-prefetch" },
            { type: "header", key: "purpose", value: "prefetch" },
        ])
    })

    it("extracts SHA-256 hashes only for executable inline scripts", () => {
        const themeScript = "document.documentElement.dataset.theme='notebook';"
        const rscScript = "self.__next_f.push([1,\"hello\"]);"
        const expectedThemeHash = `sha256-${createHash("sha256").update(themeScript, "utf8").digest("base64")}`
        const expectedRscHash = `sha256-${createHash("sha256").update(rscScript, "utf8").digest("base64")}`

        const html = [
            "<!doctype html><html><head>",
            `<script>${themeScript}</script>`,
            `<script src="/_next/static/chunks/main.js" integrity="sha256-external"></script>`,
            `<script type="application/ld+json">{"@context":"https://schema.org"}</script>`,
            `<script type="application/json">{"ignored":true}</script>`,
            `<script></script>`,
            "</head><body>",
            `<script>${rscScript}</script>`,
            `<script type="text/javascript">${rscScript}</script>`,
            "</body></html>",
        ].join("")

        expect(extractInlineScriptHashes(html)).toEqual([expectedThemeHash, expectedRscHash])
        expect(htmlFileToRoute("index.html")).toBe("/")
        expect(htmlFileToRoute("words.html")).toBe("/words")
        expect(htmlFileToRoute("_not-found.html")).toBe("/_not-found")
        expect(normalizeRoutePathname("/words/")).toBe("/words")
        expect(normalizeRoutePathname("/")).toBe("/")
    })

    it("builds a strict production CSP with SHA-256 hashes and without unsafe-inline, unsafe-eval, or strict-dynamic", () => {
        const hashes = ["sha256-abc123==", "sha256-def456=="]
        const csp = buildContentSecurityPolicy(hashes, false)

        expect(csp).toContain("default-src 'self'")
        expect(csp).toContain("frame-ancestors 'none'")
        expect(csp).toContain("base-uri 'self'")
        expect(csp).toContain("form-action 'self'")
        expect(csp).toContain("object-src 'none'")
        expect(csp).toContain("worker-src 'self' blob:")
        expect(csp).toContain(
            "img-src 'self' data: blob: https://i.scdn.co https://*.scdn.co https://*.spotifycdn.com",
        )
        expect(csp).toContain(
            "connect-src 'self' https://open.spotify.com https://va.vercel-scripts.com",
        )
        expect(csp).toContain(
            "script-src 'self' 'sha256-abc123==' 'sha256-def456==' https://va.vercel-scripts.com",
        )
        expect(csp).not.toContain("'unsafe-eval'")
        expect(csp).not.toContain("'strict-dynamic'")
        expect(csp).not.toContain("'nonce-")
        expect(csp).toContain("style-src 'self' 'unsafe-inline'")

        const scriptSrc = csp
            .split(";")
            .map(d => d.trim())
            .find(d => d.startsWith("script-src "))
        expect(scriptSrc).toBeDefined()
        expect(scriptSrc).not.toContain("'unsafe-inline'")
    })

    it("allows unsafe-eval in script-src only in development mode", () => {
        const hashes = ["sha256-devHash123=="]
        const csp = buildContentSecurityPolicy(hashes, true)

        expect(csp).toContain(
            "script-src 'self' 'sha256-devHash123==' 'unsafe-eval' https://va.vercel-scripts.com",
        )
    })

    it("serves precomputed per-route CSP headers from the manifest without x-nonce or cache mutation", () => {
        const originalEnv = process.env.NODE_ENV
        setNodeEnv("production")
        const manifest: CspHashManifest = {
            generatedAt: "2026-01-01T00:00:00.000Z",
            routes: {
                "/": ["sha256-homeHash=="],
                "/analyzer": ["sha256-analyzerHash=="],
                "/_not-found": ["sha256-notFoundHash=="],
            },
        }
        setCspManifestForTests(manifest)
        try {
            const homeFirst = proxy(new NextRequest("http://127.0.0.1/"))
            const homeSecond = proxy(new NextRequest("http://127.0.0.1/"))
            const analyzerResponse = proxy(new NextRequest("http://127.0.0.1/analyzer/"))
            const unknownResponse = proxy(new NextRequest("http://127.0.0.1/does-not-exist"))

            const homeCsp = homeFirst.headers.get("Content-Security-Policy") ?? ""
            expect(homeCsp).toBe(homeSecond.headers.get("Content-Security-Policy") ?? "")
            expect(homeCsp).toContain(
                "script-src 'self' 'sha256-homeHash==' https://va.vercel-scripts.com",
            )
            expect(analyzerResponse.headers.get("Content-Security-Policy")).toContain(
                "script-src 'self' 'sha256-analyzerHash==' https://va.vercel-scripts.com",
            )
            expect(unknownResponse.headers.get("Content-Security-Policy")).toContain(
                "script-src 'self' 'sha256-notFoundHash==' https://va.vercel-scripts.com",
            )

            expect(homeFirst.headers.get("x-nonce")).toBeNull()
            expect(homeFirst.headers.get("x-middleware-request-x-nonce")).toBeNull()
            expect(homeFirst.headers.get("x-middleware-request-content-security-policy")).toBeNull()
            expect(homeFirst.headers.get("Cache-Control")).toBeNull()
        } finally {
            setNodeEnv(originalEnv)
        }
    })
})
