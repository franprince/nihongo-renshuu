import { describe, expect, it } from "bun:test"
import { NextRequest } from "next/server"
import nextConfig from "../../../next.config.mjs"
import { config, proxy } from "../../../proxy"
import {
    buildContentSecurityPolicy,
    generateCspNonce,
    NONCE_HEADER,
} from "../csp"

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
    it("covers HTML routes independently of prefetch hints and preserves the asset exclusions", () => {
        expect(config.matcher).toHaveLength(1)
        const source = config.matcher[0]
        if (typeof source !== "string") throw new Error("Expected a path-only matcher")
        const route = new RegExp(`^${source}$`)
        for (const path of ["/", "/analyzer", "/apiary", "/words"]) {
            expect(route.test(path)).toBe(true)
        }
        for (const path of ["/api/health", "/_next/static/site.js", "/fonts/core.css", "/kanji-n5.json"]) {
            expect(route.test(path)).toBe(false)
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
})
