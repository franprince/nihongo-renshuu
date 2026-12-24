import kuromoji from 'kuromoji'
import { convert, type Lexicon } from './convert'
import type { RawWord } from './dictionary'
import {
  buildBrowserTokenizerWithHash,
  readCachedLexiconIndex,
  writeCachedLexiconIndex,
  type BrowserTokenizerResult,
} from './dictionary-loader'
import {
  commonWords,
  commonWordsFromTuples,
  kuromojiLexiconAsync,
  kuromojiLexiconFromIndex,
  kuromojiLexiconWithIndexAsync,
  type CommonWords,
  type CommonWordTuple,
} from './lexicon'

let tokenizer: Promise<BrowserTokenizerResult> | undefined
let lexicon: Promise<Lexicon> | undefined

function isRemoteDicPath(dicPath: string): boolean {
  return /^https?:\/\//i.test(dicPath)
}

function build(dicPath: string, dictHash?: string) {
  tokenizer ??= (
    isRemoteDicPath(dicPath)
      ? buildBrowserTokenizerWithHash(dicPath, dictHash ? { dictHash } : undefined)
      : new Promise<BrowserTokenizerResult>((resolve, reject) =>
          kuromoji.builder({ dicPath }).build((err, t) =>
            err ? reject(err) : resolve({ tokenizer: t, dictHash: undefined }),
          ),
        )
  ).catch((err) => {
    tokenizer = undefined
    throw err
  })
  return tokenizer
}

async function loadCommonWords(imeCommonUrl: string): Promise<CommonWords> {
  const res = await fetch(imeCommonUrl)
  if (res.ok) {
    const tuples = (await res.json()) as CommonWordTuple[]
    if (!Array.isArray(tuples)) {
      throw new Error('Invalid ime-common.json payload')
    }
    return commonWordsFromTuples(tuples)
  }
  if (res.status === 404) {
    const fallbackUrl = new URL('words-common.json', imeCommonUrl).href
    const fallbackRes = await fetch(fallbackUrl)
    if (!fallbackRes.ok) {
      throw new Error(`Could not load words-common.json (${fallbackRes.status})`)
    }
    const raw = (await fallbackRes.json()) as RawWord[]
    if (!Array.isArray(raw)) {
      throw new Error('Invalid words-common.json payload')
    }
    return commonWords(raw)
  }
  throw new Error(`Could not load ime-common.json (${res.status})`)
}

// Built cooperatively in chunks once the input method is used so tokenize requests are not blocked.
function buildLexicon(dicPath: string, imeCommonUrl?: string, dictHash?: string) {
  if (!lexicon) {
    if (!imeCommonUrl) {
      return Promise.reject(new Error('IME common words URL is required to initialize conversion'))
    }
    const commonPromise = loadCommonWords(imeCommonUrl)
    // Prevent unhandled rejection if build(dicPath, dictHash) rejects before commonPromise is awaited.
    commonPromise.catch(() => undefined)
    lexicon = build(dicPath, dictHash)
      .then(async ({ tokenizer: t, dictHash: resolvedDictHash }) => {
        const [common, cachedIndex] = await Promise.all([
          commonPromise,
          resolvedDictHash ? readCachedLexiconIndex(resolvedDictHash) : Promise.resolve(undefined),
        ])
        if (cachedIndex) {
          try {
            return kuromojiLexiconFromIndex(t, cachedIndex, common)
          } catch {
            // Fall back to scanning IPADIC if the cached index cannot be hydrated.
          }
        }
        if (resolvedDictHash) {
          const { lexicon: built, serializeIndex } = await kuromojiLexiconWithIndexAsync(t, common)
          setTimeout(() => {
            try {
              void writeCachedLexiconIndex(resolvedDictHash, serializeIndex())
            } catch {
              // Cache writeback is best-effort and must not disrupt worker execution.
            }
          }, 0)
          return built
        }
        return kuromojiLexiconAsync(t, common)
      })
      .catch((err) => {
        lexicon = undefined
        throw err
      })
  }
  return lexicon
}

type Request = {
  id: number
  dicPath: string
  dictHash?: string
  text?: string
  convert?: string
  lexicon?: boolean
  imeCommonUrl?: string
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const { id, dicPath, dictHash, text, convert: kana, lexicon: useLexicon, imeCommonUrl } = e.data
  const isLexiconRequest = Boolean(useLexicon || imeCommonUrl !== undefined || kana !== undefined)
  try {
    if (isLexiconRequest) {
      const lex = await buildLexicon(dicPath, imeCommonUrl, dictHash)
      self.postMessage({ id, phrases: kana ? convert(kana, lex) : [] })
      return
    }
    const { tokenizer: t } = await build(dicPath, dictHash)
    self.postMessage({ id, tokens: text === undefined ? [] : t.tokenize(text) })
  } catch (err) {
    if (isLexiconRequest) lexicon = undefined
    else tokenizer = undefined
    self.postMessage({ id, error: String(err) })
  }
}
