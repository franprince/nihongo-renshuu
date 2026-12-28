"use client"

import * as React from "react"
import { AlertCircle, CheckCircle2, Infinity as LucideInfinity } from "lucide-react"
import { cn } from "@/lib/core"
import { useI18n } from "@/lib/i18n"
import { Button } from "@/components/ui/button"
import { LangText } from "@/components/ui/lang-text"
import { Slider } from "@/components/ui/slider"
import { LiveRegion } from "@/components/ui/live-region"
import type { CharacterGroup, WordFilter } from "@/types/japanese"
import type { GameMode, WordsGameType } from "@/types/game"

interface FilterSectionProps {
  mode: GameMode
  gameType: WordsGameType
  filter: WordFilter
  characterGroups: CharacterGroup[]
  onFilterChange: React.Dispatch<React.SetStateAction<WordFilter>>
  sectionRef: React.Ref<HTMLDivElement>
}

type KanaSubgroupId = "basic" | "lookAlikes" | "dakuten" | "yoon" | "extended"

type KanaSubgroupConfig = {
  id: KanaSubgroupId
  labelKey: "kanaGroups.basic" | "kanaGroups.lookAlikes" | "kanaGroups.dakuten" | "kanaGroups.yoon" | "kanaGroups.extended"
}

const HIRAGANA_DAKUTEN_IDS = new Set(["h11_a", "h12_a", "h13_a", "h14_a", "h15_a"])
const HIRAGANA_YOON_IDS = new Set(["h16_a", "h17_a", "h18_a", "h19_a", "h20_a", "h21_a", "h22_a", "h23_a", "h24_a", "h25_a", "h26_a"])

const KATAKANA_LOOKALIKE_IDS = new Set(["k11_s", "k12_s"])
const KATAKANA_DAKUTEN_IDS = new Set(["k13_a", "k14_a", "k15_a", "k16_a", "k17_a"])
const KATAKANA_YOON_IDS = new Set(["k18_a", "k19_a", "k20_a", "k21_a", "k22_a", "k23_a", "k24_a", "k25_a", "k26_a", "k27_a", "k28_a"])
const KATAKANA_EXTENDED_IDS = new Set(["k29_a", "k30_a", "k31_a", "k32_a", "k33_a"])

const KANA_SUBSECTIONS: ReadonlyArray<{
  type: CharacterGroup["type"]
  labelKey: "hiraganaLabel" | "katakanaLabel"
  subgroups: readonly KanaSubgroupConfig[]
}> = [
  {
    type: "hiragana",
    labelKey: "hiraganaLabel",
    subgroups: [
      { id: "basic", labelKey: "kanaGroups.basic" },
      { id: "dakuten", labelKey: "kanaGroups.dakuten" },
      { id: "yoon", labelKey: "kanaGroups.yoon" },
    ],
  },
  {
    type: "katakana",
    labelKey: "katakanaLabel",
    subgroups: [
      { id: "basic", labelKey: "kanaGroups.basic" },
      { id: "lookAlikes", labelKey: "kanaGroups.lookAlikes" },
      { id: "dakuten", labelKey: "kanaGroups.dakuten" },
      { id: "yoon", labelKey: "kanaGroups.yoon" },
      { id: "extended", labelKey: "kanaGroups.extended" },
    ],
  },
]

function resolveSubgroupId(group: CharacterGroup): KanaSubgroupId {
  if (group.type === "hiragana") {
    if (HIRAGANA_DAKUTEN_IDS.has(group.id)) return "dakuten"
    if (HIRAGANA_YOON_IDS.has(group.id)) return "yoon"
    return "basic"
  }
  if (KATAKANA_LOOKALIKE_IDS.has(group.id)) return "lookAlikes"
  if (KATAKANA_DAKUTEN_IDS.has(group.id)) return "dakuten"
  if (KATAKANA_YOON_IDS.has(group.id)) return "yoon"
  if (KATAKANA_EXTENDED_IDS.has(group.id)) return "extended"
  return "basic"
}

function extractRomajiCue(group: CharacterGroup): string {
  const parts = group.label.split("·")
  const cue = (parts.length > 1 ? parts[parts.length - 1] : group.label)?.trim()
  return cue || group.id
}

function formatKanaPreview(group: CharacterGroup, subgroupId: KanaSubgroupId): string {
  const chars = group.characters ?? []
  if (subgroupId === "lookAlikes" && chars.length >= 2) {
    return `${chars[0]}・${chars[1]}…`
  }
  return chars[0] || "?"
}

// Renders group and length controls from the shell-owned draft.
export function FilterSection({ mode, gameType, filter, characterGroups, onFilterChange, sectionRef }: FilterSectionProps) {
  const { t } = useI18n()
  const descriptionIdPrefix = React.useId()
  // Queue changes against the latest shell-owned draft, including batched edits.
  const update = (change: (filter: WordFilter) => WordFilter) => onFilterChange(change)
  const toggleGroup = (groupId: string) => update(current => ({
    ...current,
    selectedGroups: current.selectedGroups.includes(groupId)
      ? current.selectedGroups.filter(id => id !== groupId)
      : [...current.selectedGroups, groupId],
  }))
  const selectAll = () => update(current => ({ ...current, selectedGroups: characterGroups.map(group => group.id) }))
  const deselectAll = () => update(current => ({ ...current, selectedGroups: [] }))
  const isUnlimited = filter.maxLength > 10

  return (
    <section
      ref={sectionRef}
      className={cn(
        "space-y-4 transition-all scroll-mt-14",
        mode !== "custom" && "hidden"
      )}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <h4 className="text-sm font-medium">{t("characters")}</h4>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={selectAll} className="text-sm min-h-11 px-3 bg-secondary hover:bg-muted">{t("selectAll")}</Button>
          <Button variant="ghost" size="sm" onClick={deselectAll} className="text-sm min-h-11 px-3 bg-secondary hover:bg-muted">{t("deselectAll")}</Button>
        </div>
      </div>

      <LiveRegion role="alert" className="!mt-0">
        {mode === "custom" && filter.selectedGroups.length === 0 && (
          <div className="mt-3 flex items-center gap-2 p-3 rounded-2xl bg-destructive-soft border border-destructive/20 text-destructive-soft-foreground text-sm font-medium animate-in slide-in-from-top-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            {t("selectGroupsHint")}
          </div>
        )}
      </LiveRegion>

      {(gameType === "words" || gameType === "characters") && (
        <div className="space-y-6 pt-2 pb-2">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-medium px-1">
                {gameType === "words" ? t("settings.wordLength") : t("settings.characterLength")}
              </h4>
              <div className="flex items-center gap-2">
                {!isUnlimited && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      update(prev => ({ ...prev, minLength: 1, maxLength: 100 }));
                    }}
                    className="text-sm min-h-11 px-3 bg-secondary hover:bg-muted"
                  >
                    {t("settings.any") || "Any"}
                  </Button>
                )}
                <span className="flex items-center gap-1 text-sm font-medium tabular-nums bg-primary-soft text-primary-soft-foreground px-2 py-1.5 rounded-lg border border-primary/20 transition-all duration-300">
                  {isUnlimited ? (
                    <>
                      <LucideInfinity className="w-3 h-3" />
                      <span className="text-sm">{t("settings.any") || "Any"}</span>
                    </>
                  ) : (
                    <>{filter.minLength} — {filter.maxLength}</>
                  )}
                </span>
              </div>
            </div>

            <div className="px-2 py-2">
              <Slider
                min={1}
                max={10}
                step={1}
                thumbLabels={[t("practice.minimumLength"), t("practice.maximumLength")]}
                value={[Math.min(filter.minLength, 10), Math.min(filter.maxLength, 10)]}
                onValueChange={(vals: number[]) => {
                  if (vals.length === 2 && vals[0] !== undefined && vals[1] !== undefined) {
                    update(prev => ({
                      ...prev,
                      minLength: vals[0] ?? 1,
                      maxLength: vals[1] ?? 10
                    }))
                  }
                }}
                className="w-full"
              />
            </div>
          </div>
          <div className="h-px bg-secondary mx-auto w-1/2" />
        </div>
      )}

      <div className="space-y-6">
        {KANA_SUBSECTIONS.map(subsection => {
          const scriptLabel = t(subsection.labelKey)
          const scriptGroups = characterGroups.filter(g => g.type === subsection.type)

          return (
            <div key={subsection.type} className="space-y-4">
              <h4 className="text-sm font-semibold px-1">{scriptLabel}</h4>
              <div className="space-y-4">
                {subsection.subgroups.map(subgroup => {
                  const subgroupItems = scriptGroups.filter(g => resolveSubgroupId(g) === subgroup.id)
                  if (subgroupItems.length === 0) return null

                  const isLookAlikes = subgroup.id === "lookAlikes"
                  const isExtended = subgroup.id === "extended"
                  const subgroupTiles = subgroupItems.map(group => {
                    const isSelected = filter.selectedGroups.includes(group.id)
                    const kanaPreview = formatKanaPreview(group, subgroup.id)
                    const romajiCue = extractRomajiCue(group)
                    const memberCount = group.characters?.length ?? 0
                    const groupDescriptor = isLookAlikes
                      ? `${scriptLabel} · ${t("kanaGroups.lookAlikeLabel")}`
                      : `${scriptLabel} · ${romajiCue}`
                    const fullLabel = group.labelJp ? `${groupDescriptor} (${group.labelJp})` : groupDescriptor
                    const secondaryCue = isLookAlikes
                      ? t("kanaGroups.count", { count: memberCount })
                      : isExtended
                        ? `${romajiCue} · ${memberCount}`
                        : romajiCue
                    const descriptionId = `${descriptionIdPrefix}-${group.id}-desc`

                    return {
                      group,
                      isSelected,
                      kanaPreview,
                      secondaryCue,
                      fullLabel,
                      descriptionId,
                    }
                  })

                  return (
                    <div key={subgroup.id} className="space-y-2" data-kana-subgroup={`${subsection.type}-${subgroup.id}`}>
                      <h5 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
                        {t(subgroup.labelKey)} ({subgroupItems.length})
                      </h5>
                      <div className="relative">
                        <div
                          className={cn(
                            "grid w-full gap-2 sm:gap-2.5",
                            isLookAlikes ? "grid-cols-2" : "grid-cols-4 sm:grid-cols-5"
                          )}
                        >
                          {subgroupTiles.map(({ group, isSelected, kanaPreview, secondaryCue, fullLabel, descriptionId }) => (
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              aria-describedby={descriptionId}
                              title={fullLabel}
                              key={group.id}
                              onClick={() => toggleGroup(group.id)}
                              className={cn(
                                "relative flex min-h-14 w-full flex-col items-center justify-center gap-0.5 rounded-xl border px-2 py-2.5 transition-all",
                                isSelected
                                  ? "bg-primary text-primary-foreground border-primary"
                                  : "bg-secondary border-border text-foreground hover:bg-muted"
                              )}
                            >
                              {isSelected && (
                                <span className="kana-tile-check absolute top-1.5 right-1.5 flex items-center justify-center" aria-hidden="true">
                                  <CheckCircle2 className="size-3.5" aria-hidden="true" />
                                </span>
                              )}
                              <LangText
                                lang="ja"
                                className={cn(
                                  "font-medium leading-tight",
                                  isLookAlikes ? "text-base sm:text-lg" : "text-lg"
                                )}
                              >
                                {kanaPreview}
                              </LangText>
                              {" "}
                              <span
                                className={cn(
                                  "kana-tile-cue text-xs font-medium leading-tight tabular-nums",
                                  isSelected ? "text-primary-foreground" : "text-muted-foreground"
                                )}
                              >
                                {secondaryCue}
                              </span>
                            </button>
                          ))}
                        </div>
                        {subgroupTiles.map(({ group, fullLabel, descriptionId }) => (
                          <span key={`${group.id}-desc`} id={descriptionId} className="sr-only">
                            {fullLabel}
                          </span>
                        ))}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
