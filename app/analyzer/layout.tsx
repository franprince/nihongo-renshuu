import type { ReactNode } from "react"
import { ReaderDictHashHydrator } from "@/features/reader/components/ReaderDictHashHydrator"
import { readReaderDictHash } from "@/features/reader/lib/dict-manifest.server"
import { pageMetadata } from "@/lib/seo"

export const generateMetadata = pageMetadata({
  title: "Text Analyzer — Furigana, Romaji and Translation",
  descriptionKey: "seo.reader.description",
  path: "/analyzer",
  keywords: ["furigana", "japanese reader", "japanese text analyzer", "romaji converter", "japanese lyrics translation", "kanji lookup"],
})

export default function ReaderLayout({ children }: { children: ReactNode }) {
  const dictHash = readReaderDictHash()
  return (
    <>
      <ReaderDictHashHydrator dictHash={dictHash} />
      {children}
    </>
  )
}
