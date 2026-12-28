import { nameKey } from './shopping.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Copied from the packet by the household. The hub never supplies dosing advice of its own. */
export interface Limits { gapHours: number | null; maxPerDay: number | null }
export interface Given extends Limits { at: string }

/** Medicines sharing an active ingredient are counted together, whatever the brand. */
export const ingredientKey = (m: { name: string; ingredient: string }) => nameKey(m.ingredient || m.name)

export const hasLimits = (l: Limits) => l.gapHours !== null || l.maxPerDay !== null

const gapBetween = (a: Limits, b: Limits) => Math.max(a.gapHours ?? 0, b.gapHours ?? 0) * HOUR
const strictest = (all: Limits[]) => Math.min(...all.map((l) => l.maxPerDay ?? Infinity))

/** The earliest time from `now` that another dose fits the limits, given earlier doses of the same ingredient to the same person. */
export function nextAllowed(limits: Limits, given: Given[], now: number): number {
  const times = given.map((g) => ({ ...g, ms: Date.parse(g.at) })).sort((a, b) => b.ms - a.ms)
  let at = Math.max(now, ...times.map((g) => g.ms + gapBetween(limits, g)))
  for (;;) {
    const recent = times.filter((g) => g.ms > at - DAY)
    const max = strictest([limits, ...recent])
    if (recent.length < max) return at
    at = recent[max - 1]!.ms + DAY
  }
}

/** Why a dose at this time would break the limits, or null. Looks both ways, because doses can be written down late. */
export function problemWith(limits: Limits, given: Given[], at: number): 'gap' | 'max' | null {
  const times = given.map((g) => ({ ...g, ms: Date.parse(g.at) }))
  if (times.some((g) => Math.abs(g.ms - at) < gapBetween(limits, g))) return 'gap'
  for (const start of [at, ...times.map((g) => g.ms).filter((ms) => ms <= at && ms > at - DAY)]) {
    const inDay = times.filter((g) => g.ms >= start && g.ms < start + DAY)
    if (inDay.length + 1 > strictest([limits, ...inDay])) return 'max'
  }
  return null
}
