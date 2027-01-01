import { readFileSync } from 'node:fs'
import path from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'bun:test'
import ts from 'typescript'
import {
  EntryCardSkeleton,
  KanjiDetailsSkeleton,
  KanjiHintSkeleton,
  KanjiSheetSkeleton,
  LyricsViewSkeleton,
  SegmentCardSkeleton,
  SentenceViewSkeleton,
  TranscriptionsSkeleton,
} from '../components/ResultSkeletons'

const READER_APP_PATH = path.resolve(import.meta.dir, '../reader-app.tsx')

afterEach(() => {
  cleanup()
})

function collectDynamicCalls(sourceText: string) {
  const sourceFile = ts.createSourceFile(READER_APP_PATH, sourceText, ts.ScriptTarget.Latest, true)
  const calls: Array<{
    name: string
    hasSsrFalse: boolean
    hasLoadingFallback: boolean
  }> = []

  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === 'dynamic'
    ) {
      const optionsArg = node.initializer.arguments[1]
      let hasSsrFalse = false
      let hasLoadingFallback = false

      if (optionsArg && ts.isObjectLiteralExpression(optionsArg)) {
        for (const prop of optionsArg.properties) {
          if (!ts.isPropertyAssignment(prop) && !ts.isMethodDeclaration(prop)) continue
          const propName = ts.isIdentifier(prop.name) ? prop.name.text : undefined
          if (
            propName === 'ssr' &&
            ts.isPropertyAssignment(prop) &&
            prop.initializer.kind === ts.SyntaxKind.FalseKeyword
          ) {
            hasSsrFalse = true
          }
          if (propName === 'loading') {
            hasLoadingFallback = true
          }
        }
      }

      calls.push({
        name: node.name.text,
        hasSsrFalse,
        hasLoadingFallback,
      })
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return calls
}

describe('ReaderApp dynamic result view loading fallbacks and preloading', () => {
  it('defines ssr: false and a loading fallback for every next/dynamic result view in reader-app.tsx', () => {
    const source = readFileSync(READER_APP_PATH, 'utf8')
    const dynamicCalls = collectDynamicCalls(source)

    expect(dynamicCalls.map((c) => c.name).sort()).toEqual([
      'EntryCard',
      'KanjiDetails',
      'KanjiHint',
      'KanjiSheet',
      'LyricsView',
      'SegmentCard',
      'SentenceView',
      'StudyBridgeBar',
      'Transcriptions',
    ])

    for (const call of dynamicCalls) {
      expect(call.hasSsrFalse, `${call.name} must preserve ssr: false`).toBe(true)
      if (call.name !== 'StudyBridgeBar') {
        expect(call.hasLoadingFallback, `${call.name} must define a loading fallback`).toBe(true)
      }
    }
  })

  it('preloads KanjiDetails and KanjiSheet as soon as unsuppressed input enters analysis rather than waiting for panelKanji', () => {
    const source = readFileSync(READER_APP_PATH, 'utf8')
    expect(source).toContain('const shouldPreloadKanji = !suppressAnalysis || Boolean(panelKanji ?? linkKanji)')
    expect(source).toContain("import('./components/KanjiDetails').catch(() => {})")
    expect(source).toContain("import('./components/KanjiSheet').catch(() => {})")
  })
})

describe('ResultSkeletons', () => {
  const skeletons = [
    { name: 'SentenceViewSkeleton', Component: SentenceViewSkeleton, busy: true },
    { name: 'TranscriptionsSkeleton', Component: TranscriptionsSkeleton, busy: true },
    { name: 'LyricsViewSkeleton', Component: LyricsViewSkeleton, busy: true },
    { name: 'SegmentCardSkeleton', Component: SegmentCardSkeleton, busy: true },
    { name: 'EntryCardSkeleton', Component: EntryCardSkeleton, busy: true },
    { name: 'KanjiHintSkeleton', Component: KanjiHintSkeleton, busy: false },
    { name: 'KanjiDetailsSkeleton', Component: KanjiDetailsSkeleton, busy: true },
    { name: 'KanjiSheetSkeleton', Component: KanjiSheetSkeleton, busy: true },
  ] as const

  for (const { name, Component, busy } of skeletons) {
    it(`${name} uses motion-safe:animate-pulse and avoids text clutter`, () => {
      const { container } = render(<Component />)
      const pulsingBars = container.querySelectorAll('.motion-safe\\:animate-pulse')
      expect(pulsingBars.length).toBeGreaterThan(0)

      // Never use raw animate-pulse without motion-safe: prefix.
      const allElements = Array.from(container.querySelectorAll('*'))
      for (const el of allElements) {
        const classes = el.getAttribute('class')?.split(/\s+/) ?? []
        expect(classes).not.toContain('animate-pulse')
      }

      if (busy) {
        expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
      }
      expect(container.textContent?.trim()).toBe('')
    })
  }
})
