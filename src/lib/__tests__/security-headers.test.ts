import { describe, expect, it } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { NextRequest } from "next/server"
import nextConfig from "../../../next.config.mjs"
import { config, proxy } from "../../../proxy"
import { publishWordsets } from "../../../scripts/publish-wordsets"
import type { WordsetManifest } from "../japanese/wordsets/build"
import {
    buildContentSecurityPolicy,
    CSP_HEADER,
    generateCspNonce,
    getVerifiedCspNonce,
    NONCE_HEADER,
} from "../csp"

const ROOT = path.resolve(import.meta.dir, "../../..")

const setNodeEnv = (value: string | undefined) => {
    const env = process.env as Record<string, string | undefined>
    if (value === undefined) delete env.NODE_ENV
    else env.NODE_ENV = value
}

describe("next.config.mjs security headers", () => {
    it("disables the X-Powered-By header", () => {
        expect(nextConfig.poweredByHeader).toBe(false)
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

describe("per-request nonce-based CSP and proxy", () => {
    it("covers HTML routes including 404 paths under asset/api prefixes and preserves concrete static exclusions", () => {
        expect(config.matcher).toHaveLength(1)
        const source = config.matcher[0]
        if (typeof source !== "string") throw new Error("Expected a path-only matcher")
        const route = new RegExp(`^${source}$`)
        for (const path of [
            "/",
            "/analyzer",
            "/apiary",
            "/words",
            "/api",
            "/api/nonexistent-csp-check",
            "/reader",
            "/reader/nonexistent-csp-check",
            "/reader/dict/nonexistent-csp-check",
            "/reader/dict/other.json",
            "/fonts/nonexistent-csp-check",
            "/wordsets/nonexistent-csp-check",
            "/wordsets/manifest.bin",
        ]) {
            expect(route.test(path)).toBe(true)
        }
        for (const path of [
            "/api/health",
            "/api/reader/languages",
            "/api/reader/locale",
            "/api/reader/spotify",
            "/api/reader/translate",
            "/_next/static/site.js",
            "/_next/image",
            "/favicon.ico",
            "/fonts/v1/notebook-cjk-core.css",
            "/fonts/v1/notebook-cjk-extended.css",
            "/fonts/v1/klee-one/klee-one-japanese-400-normal.woff2",
            "/kanji-n5.json",
            "/wordsets/manifest.json",
            `/wordsets/en-${"a".repeat(64)}.json`,
            `/wordsets/es-mobile-${"0".repeat(64)}.json`,
            `/wordsets/en-${"a".repeat(64)}.bin`,
            `/wordsets/en-mobile-${"b".repeat(64)}.bin`,
            `/wordsets/es-${"c".repeat(64)}.bin`,
            `/wordsets/es-mobile-${"0".repeat(64)}.bin`,
            "/reader/dict/manifest.json",
            "/reader/dict/base.dat.gz",
            "/reader/data/kanji.json",
            "/reader/data/strokes/0.json",
        ]) {
            expect(route.test(path)).toBe(false)
        }
    })

    it("excludes every published wordset and reader dictionary asset listed in manifests", async () => {
        expect(config.matcher).toHaveLength(1)
        const source = config.matcher[0]
        if (typeof source !== "string") throw new Error("Expected a path-only matcher")
        const route = new RegExp(`^${source}$`)

        const wordsetsManifestPath = path.join(ROOT, "public/wordsets/manifest.json")
        let wordsetsManifest: WordsetManifest
        if (existsSync(wordsetsManifestPath)) {
            wordsetsManifest = JSON.parse(readFileSync(wordsetsManifestPath, "utf8")) as WordsetManifest
        } else {
            const tempDir = mkdtempSync(path.join(tmpdir(), "wordsets-proxy-matcher-"))
            try {
                wordsetsManifest = await publishWordsets(tempDir, path.join(ROOT, "data"))
            } finally {
                rmSync(tempDir, { recursive: true, force: true })
            }
        }

        const dictManifestPath = path.join(ROOT, "public/reader/dict/manifest.json")
        const dictManifest = JSON.parse(readFileSync(dictManifestPath, "utf8")) as {
            basePath: string
            files: string[]
        }

        const publishedWordsetPaths = ["/wordsets/manifest.json"]
        for (const dataset of Object.values(wordsetsManifest.datasets)) {
            publishedWordsetPaths.push(dataset.url)
            if (dataset.mobile) {
                publishedWordsetPaths.push(dataset.mobile.url)
            }
        }
        expect(publishedWordsetPaths.length).toBeGreaterThanOrEqual(5)

        const publishedDictPaths = [
            "/reader/dict/manifest.json",
            ...dictManifest.files.map(file => `${dictManifest.basePath}${file}`),
        ]
        expect(dictManifest.files.length).toBeGreaterThan(0)

        for (const assetPath of [...publishedWordsetPaths, ...publishedDictPaths]) {
            expect(route.test(assetPath)).toBe(false)
        }
    })

    it("generates distinct base64 nonces on consecutive calls", () => {
        const first = generateCspNonce()
        const second = generateCspNonce()

        expect(first).toMatch(/^[A-Za-z0-9+/]+=*$/)
        expect(second).toMatch(/^[A-Za-z0-9+/]+=*$/)
        expect(first.length).toBeGreaterThanOrEqual(22)
        expect(first).not.toBe(second)
    })

    it("builds a strict production CSP without unsafe-inline or unsafe-eval in script-src", () => {
        const nonce = "testNonceValue123456=="
        const csp = buildContentSecurityPolicy(nonce, false)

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
            `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://va.vercel-scripts.com`,
        )
        expect(csp).not.toContain("'unsafe-eval'")
        expect(csp).toContain("style-src 'self' 'unsafe-inline'")

        const scriptSrc = csp
            .split(";")
            .map(d => d.trim())
            .find(d => d.startsWith("script-src "))
        expect(scriptSrc).toBeDefined()
        expect(scriptSrc).not.toContain("'unsafe-inline'")
    })

    it("allows unsafe-eval in script-src only in development mode", () => {
        const nonce = "devNonceValue123456=="
        const csp = buildContentSecurityPolicy(nonce, true)

        expect(csp).toContain(
            `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval' https://va.vercel-scripts.com`,
        )
    })

    it("emits a fresh per-request CSP nonce and forwards x-nonce in proxy", () => {
        const originalEnv = process.env.NODE_ENV
        setNodeEnv("production")
        try {
            const firstResponse = proxy(new NextRequest("http://127.0.0.1/"))
            const secondResponse = proxy(new NextRequest("http://127.0.0.1/analyzer"))

            const firstCsp = firstResponse.headers.get("Content-Security-Policy") ?? ""
            const secondCsp = secondResponse.headers.get("Content-Security-Policy") ?? ""
            const firstNonce = firstResponse.headers.get(`x-middleware-request-${NONCE_HEADER}`)
            const secondNonce = secondResponse.headers.get(`x-middleware-request-${NONCE_HEADER}`)

            expect(firstNonce).toBeTruthy()
            expect(secondNonce).toBeTruthy()
            expect(firstNonce).not.toBe(secondNonce)

            expect(firstCsp).toContain(
                `script-src 'self' 'nonce-${firstNonce}' 'strict-dynamic' https://va.vercel-scripts.com`,
            )
            expect(secondCsp).toContain(
                `script-src 'self' 'nonce-${secondNonce}' 'strict-dynamic' https://va.vercel-scripts.com`,
            )
            expect(firstResponse.headers.get("x-middleware-request-content-security-policy")).toBe(
                firstCsp,
            )
            expect(secondResponse.headers.get("x-middleware-request-content-security-policy")).toBe(
                secondCsp,
            )
        } finally {
            setNodeEnv(originalEnv)
        }
    })

    it("overwrites any client-supplied x-nonce header in proxy", () => {
        const originalEnv = process.env.NODE_ENV
        setNodeEnv("production")
        try {
            const clientNonce = "inert-client-nonce-probe"
            const response = proxy(
                new NextRequest("http://127.0.0.1/api/nonexistent-csp-check", {
                    headers: { [NONCE_HEADER]: clientNonce },
                }),
            )

            const forwardedNonce = response.headers.get(`x-middleware-request-${NONCE_HEADER}`)
            const forwardedCsp = response.headers.get(`x-middleware-request-${CSP_HEADER}`)
            const responseCsp = response.headers.get("Content-Security-Policy") ?? ""

            expect(forwardedNonce).toBeTruthy()
            expect(forwardedCsp).toBeTruthy()
            if (!forwardedNonce || !forwardedCsp) {
                throw new Error("Expected proxy to forward nonce and CSP request headers")
            }
            expect(forwardedNonce).not.toBe(clientNonce)
            expect(responseCsp).toContain(`'nonce-${forwardedNonce}'`)
            expect(responseCsp).not.toContain(clientNonce)
            expect(
                getVerifiedCspNonce(
                    new Headers({
                        [NONCE_HEADER]: forwardedNonce,
                        [CSP_HEADER]: forwardedCsp,
                    }),
                ),
            ).toBe(forwardedNonce)
        } finally {
            setNodeEnv(originalEnv)
        }
    })

    it("validates x-nonce format and CSP directive match in getVerifiedCspNonce", () => {
        const validNonce = generateCspNonce()
        const validCsp = buildContentSecurityPolicy(validNonce, false)

        expect(
            getVerifiedCspNonce(
                new Headers({
                    [NONCE_HEADER]: validNonce,
                    [CSP_HEADER]: validCsp,
                }),
            ),
        ).toBe(validNonce)

        // Rejects client-supplied x-nonce when proxy did not forward a CSP header
        expect(
            getVerifiedCspNonce(new Headers({ [NONCE_HEADER]: "inert-client-nonce-probe" })),
        ).toBeUndefined()
        expect(
            getVerifiedCspNonce(new Headers({ [NONCE_HEADER]: validNonce })),
        ).toBeUndefined()

        // Rejects malformed nonce even if reflected in a CSP header
        expect(
            getVerifiedCspNonce(
                new Headers({
                    [NONCE_HEADER]: "inert-client-nonce-probe",
                    [CSP_HEADER]: "script-src 'self' 'nonce-inert-client-nonce-probe'",
                }),
            ),
        ).toBeUndefined()

        // Rejects valid-format nonce that does not match the CSP script-src directive
        const otherNonce = generateCspNonce()
        expect(
            getVerifiedCspNonce(
                new Headers({
                    [NONCE_HEADER]: otherNonce,
                    [CSP_HEADER]: validCsp,
                }),
            ),
        ).toBeUndefined()
    })
})
