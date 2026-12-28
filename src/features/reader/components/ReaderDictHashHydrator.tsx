'use client'

import { useEffect } from 'react'
import { setReaderDictHash } from '../lib/tokenizer'

export function ReaderDictHashHydrator({ dictHash }: { dictHash?: string }) {
  useEffect(() => {
    setReaderDictHash(dictHash)
  }, [dictHash])

  return null
}
