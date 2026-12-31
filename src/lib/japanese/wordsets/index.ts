/** Public runtime dataset API. Internal modules import their direct dependencies. */
export { WordsetAcquisition, wordsetAcquisition } from "./acquisition"
export { ConsentRequired, WordsetError } from "./errors"
export { normalizeLang } from "../shared/language"
export { isMobileDevice, isSaveDataEnabled, getWordsetCacheKey } from "./policy"
export { loadWordSets, updateWordset, requestFullWordset, subscribeWordsetUpdates } from "./loader"
export {
  buildPoolGroupBitmasks,
  createWordGroupMatcher,
  getOverriddenGroupWordCount,
  getWordGroupMatcherBitmask,
  hasLazyDerivedBothForms,
  hasPoolOverriddenGroups,
  isLazyBinaryWordList,
  isLazyDerivedGroupPool,
  isPoolGroupBitmasksCurrent,
} from "./compact"
export type { PoolGroupBitmasks, WordGroupMatcher, WordGroupMatcherBitmask } from "./compact"
export type { DatasetLanguage, WordsetEvent, WordsetFetch, WordSets } from "./contracts"
