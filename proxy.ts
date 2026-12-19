import { NextResponse, type NextRequest } from "next/server"
import {
  buildContentSecurityPolicy,
  generateCspNonce,
  NONCE_HEADER,
} from "@/lib/csp"

export function proxy(request: NextRequest) {
  const nonce = generateCspNonce()
  const csp = buildContentSecurityPolicy(
    nonce,
    process.env.NODE_ENV === "development",
  )

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set(NONCE_HEADER, nonce)
  requestHeaders.set("Content-Security-Policy", csp)

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  })
  response.headers.set("Content-Security-Policy", csp)

  return response
}

export const config = {
  matcher: [
    {
      source:
        "/((?!api|_next/static|_next/image|favicon\\.ico|wordsets/|fonts/|reader/|kanji-n[1-5]\\.json).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
}
