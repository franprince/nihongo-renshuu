import type { ReviewSessionSource } from "@/hooks/use-mistake-review"
import type { TranslationKey } from "@/lib/i18n"
import type { GameMode, WordsGameType } from "@/types/game"

export function getWordsSubtitleKey(
  mode: GameMode,
  gameType: WordsGameType,
  reviewSource?: ReviewSessionSource,
): TranslationKey {
  if (reviewSource === "deck") return gameType === "guess" ? "tipReviewGuess" : "tipReviewTyping"
  if (gameType === "guess") return "tipGuess"
  if (mode === "custom") return "tip"
  return "tipTyping"
}
