import { nameKey } from './shopping.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Copied from the packet by the household. The hub never supplies dosing advice of its own. */
export interface Limits { gapHours: number | null; maxPerDay: number | null }
export interface Given extends Limits { at: string; ingredients: string[] }

const STRENGTH = /\d+(?:[.,]\d+)?\s*(?:mg|mcg|µg|micrograms?|milligrams?|grams?|g|ml|iu|%)(?![a-z])(?:\s*(?:\/|per|in)\s*(?:\d+(?:[.,]\d+)?\s*)?ml(?![a-z]))?/g

/**
 * What a medicine is counted as. Accepts the ways packets put it: "Paracetamol 500mg, Caffeine 65mg" or "paracetamol and caffeine".
 * With no ingredients entered, a medicine only counts against itself.
 */
export function ingredientsOf(m: { name: string; ingredient: string }): string[] {
  const parts = m.ingredient.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(STRENGTH, ' ')
    .split(/[,;+&/\n]|\b(?:and|with)\b/).map((p) => nameKey(p.replace(/\.\s*$/, ''))).filter(Boolean)
  return parts.length ? [...new Set(parts)] : [nameKey(m.name)]
}

export const hasLimits = (l: Limits) => l.gapHours !== null || l.maxPerDay !== null

const gapBetween = (a: Limits, b: Limits) => Math.max(a.gapHours ?? 0, b.gapHours ?? 0) * HOUR
const strictest = (all: Limits[]) => Math.min(...all.map((l) => l.maxPerDay ?? Infinity))

/** The earliest time from `now` that another dose fits the limits, given earlier doses of one ingredient to one person. */
function nextForOne(limits: Limits, given: Given[], now: number): number {
  const times = given.map((g) => ({ ...g, ms: Date.parse(g.at) })).sort((a, b) => b.ms - a.ms)
  let at = Math.max(now, ...times.map((g) => g.ms + gapBetween(limits, g)))
  for (;;) {
    const recent = times.filter((g) => g.ms > at - DAY)
    const max = strictest([limits, ...recent])
    if (recent.length < max) return at
    at = recent[max - 1]!.ms + DAY
  }
}

/** Why a dose at this time would break the limits for one ingredient. Looks both ways, because doses can be written down late. */
function problemForOne(limits: Limits, given: Given[], at: number): 'gap' | 'max' | null {
  const times = given.map((g) => ({ ...g, ms: Date.parse(g.at) }))
  if (times.some((g) => Math.abs(g.ms - at) < gapBetween(limits, g))) return 'gap'
  for (const start of [at, ...times.map((g) => g.ms).filter((ms) => ms <= at && ms > at - DAY)]) {
    const inDay = times.filter((g) => g.ms >= start && g.ms < start + DAY)
    if (inDay.length + 1 > strictest([limits, ...inDay])) return 'max'
  }
  return null
}

/*
 * Each ingredient is checked on its own. Someone who has had paracetamol and, separately, caffeine
 * has had one dose of each, not two of a medicine that contains both.
 */
const containing = <T extends Given>(given: T[], ingredient: string) => given.filter((g) => g.ingredients.includes(ingredient))

/** The earliest time every ingredient fits. `given` is everything this person has had. */
export function nextAllowed(medicine: Limits & { ingredients: string[] }, given: Given[], now: number): number {
  let at = now
  for (;;) {
    const next = Math.max(...medicine.ingredients.map((i) => nextForOne(medicine, containing(given, i), at)))
    if (next === at) return at
    at = next
  }
}

export interface Problem { kind: 'gap' | 'max'; ingredients: string[] }
/** Which ingredients would break the limits at this time, or null. `given` is everything this person has had. */
export function problemWith(medicine: Limits & { ingredients: string[] }, given: Given[], at: number): Problem | null {
  const found = medicine.ingredients.map((i) => ({ i, kind: problemForOne(medicine, containing(given, i), at) }))
  const kind = (['gap', 'max'] as const).find((k) => found.some((f) => f.kind === k))
  return kind ? { kind, ingredients: found.filter((f) => f.kind).map((f) => f.i) } : null
}

/** "paracetamol", "paracetamol and caffeine", "a, b and c" */
export const listOf = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1')
