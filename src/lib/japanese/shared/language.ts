export type DatasetLanguage = "en" | "es"

export const normalizeLang = (lang?: string): DatasetLanguage =>
  ["en", "ja"].includes(lang?.toLowerCase() ?? "") ? "en" : "es"
