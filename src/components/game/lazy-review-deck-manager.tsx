"use client"

import dynamic from "next/dynamic"

export const LazyReviewDeckManagerDialog = dynamic(
  () => import("./review-deck-manager-dialog").then((m) => m.ReviewDeckManagerDialog),
  { ssr: false },
)

export function preloadReviewDeckManagerDialog() {
  import("./review-deck-manager-dialog").catch(() => {})
}
