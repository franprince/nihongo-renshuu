import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DICT_HASH_RE = /^[a-f0-9]{8,64}$/i;

function readReaderDictHash() {
    try {
        const manifestPath = fileURLToPath(new URL("./public/reader/dict/manifest.json", import.meta.url));
        if (!existsSync(manifestPath)) return "";
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        return typeof manifest?.hash === "string" && DICT_HASH_RE.test(manifest.hash) ? manifest.hash : "";
    } catch {
        return "";
    }
}

const readerDictHash = readReaderDictHash();

/** @type {import('next').NextConfig} */
const nextConfig = {
    output: "standalone",
    poweredByHeader: false,
    env: {
        NEXT_PUBLIC_READER_DICT_HASH: readerDictHash,
    },
    experimental: {
        turbopackChunking: {
            minChunkSize: 10000,
        },
    },
    // kuromoji (the reader's tokenizer) imports Node's "path" and zlibjs in the browser; swap in small shims there.
    turbopack: {
        resolveAlias: {
            path: { browser: "./src/features/reader/lib/shims/path.ts" },
            "zlibjs/bin/gunzip.min.js": { browser: "./src/features/reader/lib/shims/gunzip.ts" },
        },
    },
    // The reader was renamed to the text analyzer; keep old links and search results working.
    async redirects() {
        return [{ source: "/reader", destination: "/analyzer", permanent: true }]
    },
    async headers() {
        const isProd = process.env.NODE_ENV === "production"

        return [
            {
                source: "/(.*)",
                headers: [
                    { key: "X-Frame-Options", value: "DENY" },
                    { key: "X-Content-Type-Options", value: "nosniff" },
                    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
                    {
                        key: "Permissions-Policy",
                        value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
                    },
                    ...(isProd
                        ? [
                              {
                                  key: "Strict-Transport-Security",
                                  value: "max-age=63072000; includeSubDomains",
                              },
                          ]
                        : []),
                ],
            },
            {
                source: "/wordsets/:asset((?:en|es)(?:-mobile)?-[a-f0-9]{64}\\.json)",
                headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
            },
            {
                source: "/wordsets/:asset((?:en|es)(?:-mobile)?-[a-f0-9]{64}\\.bin)",
                headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
            },
            {
                source: "/wordsets/manifest.json",
                headers: [{ key: "Cache-Control", value: "no-cache" }],
            },
            {
                source: "/kanji-n:level([1-5]).json",
                headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
            },
            {
                source: "/reader/dict/:hash([a-f0-9]{8,64})/:file([^/]+\\.dat\\.gz)",
                headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
            },
            {
                source: "/reader/dict/manifest.json",
                headers: [{ key: "Cache-Control", value: "no-cache" }],
            },
            {
                source: "/reader/data/:file(.*\\.json)",
                headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
            },
            {
                source: "/fonts/:version/:slug/:file",
                headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
            },
            {
                source: "/fonts/:version/notebook-cjk-core.css",
                headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
            },
            {
                source: "/fonts/:version/notebook-cjk-extended.css",
                headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
            },
        ]
    },
};

export default nextConfig;
