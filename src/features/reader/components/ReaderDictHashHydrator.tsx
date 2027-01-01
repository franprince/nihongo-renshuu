'use client'

import { useEffect } from 'react'
import { setReaderDataHash } from '../lib/data-url'
import { setReaderDictHash } from '../lib/tokenizer'

export function ReaderDictHashHydrator({
  dictHash,
  dataHash,
}: {
  dictHash?: string
  dataHash?: string
}) {
  useEffect(() => {
    setReaderDictHash(dictHash)
    setReaderDataHash(dataHash)
  }, [dictHash, dataHash])

  return null
}
