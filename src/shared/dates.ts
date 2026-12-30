import { DateTime } from 'luxon'
import type { CalEvent, Freq, Repeat } from './types.ts'

const UNIT: Record<Freq, 'days' | 'weeks' | 'months' | 'years'> = { DAILY: 'days', WEEKLY: 'weeks', MONTHLY: 'months', YEARLY: 'years' }

export const addDays = (date: string, days: number) => DateTime.fromISO(date, { zone: 'utc' }).plus({ days }).toISODate()!
export const daysBetween = (a: string, b: string) =>
  Math.round(DateTime.fromISO(b, { zone: 'utc' }).diff(DateTime.fromISO(a, { zone: 'utc' }), 'days').days)

/**
 * The first scheduled date after `after`. Always counted from the anchor, so a
 * chore set for the 31st goes 31 Jan → 28 Feb → 31 Mar rather than drifting.
 */
export function nextOccurrence(anchor: string, freq: Freq, interval: number, after: string): string {
  const start = DateTime.fromISO(anchor, { zone: 'utc' })
  const elapsed = Math.floor(DateTime.fromISO(after, { zone: 'utc' }).diff(start, UNIT[freq]).as(UNIT[freq]))
  for (let n = Math.max(0, Math.floor(elapsed / interval) - 1); ; n++) {
    const date = start.plus({ [UNIT[freq]]: n * interval }).toISODate()!
    if (date > after) return date
  }
}

/** Start instants of a repeating event that fall before `before`, keeping its wall-clock time across DST. */
export function* occurrences(start: DateTime, repeat: Repeat, before: DateTime): Generator<DateTime> {
  for (let n = 0; n < 50_000; n++) {
    const at = start.plus({ [UNIT[repeat.freq]]: n * repeat.interval })
    if (at >= before || (repeat.until && at.toISODate()! > repeat.until)) return
    // Calendars skip months without a 31st rather than moving the event, so we do too.
    if ((repeat.freq === 'MONTHLY' || repeat.freq === 'YEARLY') && at.day !== start.day) continue
    yield at
  }
}

export function toRRule(repeat: Repeat, allDay: boolean, zone: string): string {
  let rule = `RRULE:FREQ=${repeat.freq};INTERVAL=${repeat.interval}`
  if (repeat.until) {
    const end = DateTime.fromISO(repeat.until, { zone }).endOf('day')
    rule += `;UNTIL=${allDay ? end.toFormat('yyyyMMdd') : end.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`
  }
  return rule
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

/** Pulls a trailing "today", "tomorrow" or weekday off a quick-added task. */
export function parseTaskText(text: string, today: string): { title: string; due: string | null } {
  const m = /^(.+?)\s+(?:(?:on|by)\s+)?(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.exec(text.trim())
  if (!m) return { title: text.trim(), due: null }
  const word = m[2]!.toLowerCase()
  if (word === 'today') return { title: m[1]!, due: today }
  if (word === 'tomorrow') return { title: m[1]!, due: addDays(today, 1) }
  const ahead = (WEEKDAYS.indexOf(word) + 1 - DateTime.fromISO(today, { zone: 'utc' }).weekday + 7) % 7 || 7
  return { title: m[1]!, due: addDays(today, ahead) }
}

/** Puts events in the order they are shown and marks the ones that overlap for the same person. */
export function arrange(events: CalEvent[]): CalEvent[] {
  const timed = events.filter((e) => !e.allDay && e.memberId)
  const clashes = (a: CalEvent) => timed.some((b) => a !== b && a.memberId === b.memberId && a.start < b.end && b.start < a.end)
  return events.map((e) => ({ ...e, clash: timed.includes(e) && clashes(e) }))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title))
}

/** Whether a clock time falls between two others, which can run past midnight. */
export const isNight = (time: string, from: string, to: string) => (from <= to ? time >= from && time < to : time >= from || time < to)
