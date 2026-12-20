import { Card, Skeleton } from './ui'

const READING_SKELETON_GROUPS: ReadonlyArray<{
  furigana: string
  surface: string
  romaji: string
}> = [
  { furigana: '2.5rem', surface: '4rem', romaji: '3rem' },
  { furigana: '3.5rem', surface: '6rem', romaji: '4rem' },
  { furigana: '3rem', surface: '5rem', romaji: '3.5rem' },
  { furigana: '4rem', surface: '7rem', romaji: '5rem' },
]

const LYRICS_SKELETON_ROWS: ReadonlyArray<{
  source: string
  romaji: string
  translation: [string, string]
}> = [
  { source: '74%', romaji: '52%', translation: ['86%', '62%'] },
  { source: '66%', romaji: '46%', translation: ['78%', '54%'] },
  { source: '80%', romaji: '58%', translation: ['90%', '66%'] },
  { source: '62%', romaji: '44%', translation: ['74%', '50%'] },
]

export function SentenceViewSkeleton() {
  return (
    <Card aria-busy="true" className="min-h-[148px] p-5 sm:p-6">
      <div aria-hidden="true" className="mb-5 flex items-center justify-end gap-2">
        <Skeleton widths={['5rem']} className="space-y-0" barClassName="h-6 rounded-full opacity-75" />
        <Skeleton widths={['6rem']} className="space-y-0" barClassName="h-6 rounded-full opacity-75" />
      </div>
      <div aria-hidden="true" className="flex flex-wrap items-end gap-x-8 gap-y-6 pb-2">
        {READING_SKELETON_GROUPS.map((group, index) => (
          <div key={index} className="flex flex-col items-center gap-2">
            <Skeleton widths={[group.furigana]} className="space-y-0" barClassName="h-2.5 rounded-full opacity-70" />
            <Skeleton widths={[group.surface]} className="space-y-0" barClassName="h-7 rounded-md" />
            <Skeleton widths={[group.romaji]} className="space-y-0" barClassName="h-2.5 rounded-full opacity-70" />
          </div>
        ))}
      </div>
    </Card>
  )
}

export function TranscriptionsSkeleton() {
  return (
    <Card aria-busy="true" className="min-h-[116px] p-5">
      <div aria-hidden="true" className="space-y-3">
        <Skeleton widths={['92%']} className="space-y-0" barClassName="h-3.5 rounded-full" />
        <Skeleton widths={['80%', '66%']} className="space-y-3" barClassName="h-3.5 rounded-full opacity-75" />
      </div>
    </Card>
  )
}

export function LyricsViewSkeleton() {
  return (
    <Card aria-busy="true" className="min-h-[360px]">
      <div
        aria-hidden="true"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3"
      >
        <Skeleton widths={['6rem']} className="space-y-0" barClassName="h-7 rounded-lg opacity-75" />
        <div className="flex items-center gap-2">
          <Skeleton widths={['5rem']} className="space-y-0" barClassName="h-7 rounded-lg opacity-75" />
          <Skeleton widths={['4.5rem']} className="space-y-0" barClassName="h-7 rounded-lg opacity-75" />
        </div>
      </div>
      <div aria-hidden="true" className="divide-y divide-border">
        {LYRICS_SKELETON_ROWS.map((row, index) => (
          <div key={index} className="px-4 py-4 sm:px-5">
            <div className="grid gap-3 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] md:gap-8">
              <div className="space-y-2">
                <Skeleton widths={[row.source]} className="space-y-0" barClassName="h-6 rounded-md" />
                <Skeleton widths={[row.romaji]} className="space-y-0" barClassName="h-3 rounded-full opacity-70" />
              </div>
              <Skeleton
                widths={row.translation}
                className="space-y-2.5 pt-1"
                barClassName="h-3.5 rounded-full opacity-75"
              />
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}

function WordCardSkeleton() {
  return (
    <Card aria-busy="true" className="flex min-h-[144px] flex-col gap-3 p-4">
      <Skeleton widths={['6.5rem']} className="space-y-0" barClassName="h-5 rounded-md" />
      <Skeleton widths={['4.5rem']} className="space-y-0" barClassName="h-3 rounded-full opacity-75" />
      <Skeleton widths={['100%', '75%']} className="space-y-2 pt-1" barClassName="h-3 rounded-full opacity-75" />
    </Card>
  )
}

export function SegmentCardSkeleton() {
  return <WordCardSkeleton />
}

export function EntryCardSkeleton() {
  return <WordCardSkeleton />
}

export function KanjiHintSkeleton() {
  return (
    <div aria-hidden="true" className="ml-auto inline-flex items-center">
      <Skeleton widths={['7rem']} className="space-y-0" barClassName="h-4 rounded-full opacity-70" />
    </div>
  )
}

export function KanjiDetailsSkeleton() {
  return (
    <div aria-busy="true" className="min-h-[260px] space-y-5">
      <div aria-hidden="true" className="flex items-start gap-4">
        <Skeleton widths={['4.5rem']} className="shrink-0 space-y-0" barClassName="h-[4.5rem] rounded-xl" />
        <div className="min-w-0 flex-1 space-y-2.5 pt-1">
          <Skeleton widths={['75%']} className="space-y-0" barClassName="h-4 rounded-md" />
          <Skeleton widths={['100%', '66%']} className="space-y-2.5" barClassName="h-3 rounded-full opacity-75" />
        </div>
      </div>
      <div aria-hidden="true" className="border-t border-border/60 pt-3">
        <Skeleton widths={['84%', '74%', '80%']} className="space-y-2.5" barClassName="h-3.5 rounded-full opacity-75" />
      </div>
    </div>
  )
}

export function KanjiSheetSkeleton() {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-50">
      <Card aria-busy="true" className="rounded-b-none rounded-t-[20px] px-5 py-5 shadow-2xl">
        <KanjiDetailsSkeleton />
      </Card>
    </div>
  )
}
