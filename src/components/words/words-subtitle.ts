import type { TranslationKey } from "@/lib/i18n"
import type { GameMode, WordsGameType } from "@/types/game"

export function getWordsSubtitleKey(mode: GameMode, gameType: WordsGameType, reviewing = false): TranslationKey {
  if (reviewing) return gameType === "guess" ? "tipReviewGuess" : "tipReviewTyping"
  if (gameType === "guess") return "tipGuess"
  if (mode === "custom") return "tip"
  return "tipTyping"
}
