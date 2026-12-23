import { NextResponse, type NextRequest } from "next/server"
import {
  buildContentSecurityPolicy,
  CSP_HEADER,
  generateCspNonce,
  NONCE_HEADER,
  NONCE_SIGNATURE_HEADER,
  signCspNonce,
} from "@/lib/csp"

export function proxy(request: NextRequest) {
  const nonce = generateCspNonce()
  const csp = buildContentSecurityPolicy(
    nonce,
    process.env.NODE_ENV === "development",
  )

  const requestHeaders = new Headers(request.headers)
  requestHeaders.delete(NONCE_HEADER)
  requestHeaders.delete(NONCE_SIGNATURE_HEADER)
  requestHeaders.delete(CSP_HEADER)
  requestHeaders.set(NONCE_HEADER, nonce)
  requestHeaders.set(NONCE_SIGNATURE_HEADER, signCspNonce(nonce))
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
    "/((?!api/(?:health|reader/(?:languages|locale|spotify|translate))$|_next/static/|_next/image(?:/|$)).*)",
  ],
}
