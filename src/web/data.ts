import { useQuery } from '@tanstack/react-query'
import { DateTime } from 'luxon'
import { useMemo } from 'react'
import { type Entry, touches, withDinners, withEvents, withMedicines, withPantry, withRecipes, withShopping, withTasks, withToday } from '../shared/changes.ts'
import type { AuthState, CalEvent, Dinner, MedicinesData, PantryItem, Recipe, ShoppingData, TasksData, Today } from '../shared/types.ts'
import { type Ahead, KEPT, MEDICINES, api, online, useAuth, useCalendars } from './api.ts'
import { useWaiting } from './offline.ts'

/* What each screen shows: the last copy from the hub, with this device's waiting changes laid over it. */

const zoneOf = (auth: AuthState | undefined) => (auth?.state === 'ready' ? auth.settings.timezone : 'Europe/London')
const useZone = () => zoneOf(useAuth().data)

function useLaid<T>(q: { data: unknown; error: Error | null }, lay: (data: T, waiting: Entry[]) => T) {
  const waiting = useWaiting()
  const data = q.data as T | undefined
  return { data: useMemo(() => (data === undefined ? undefined : lay(data, waiting)), [data, waiting]), error: q.error }
}

export const useShopping = () => useLaid<ShoppingData>(useQuery(KEPT.shopping), withShopping)
export const usePantry = () => useLaid<PantryItem[]>(useQuery(KEPT.pantry), withPantry)
export const useRecipes = () => useLaid<Recipe[]>(useQuery(KEPT.recipes), withRecipes)
export const useMedicines = () => useLaid<MedicinesData>(useQuery(MEDICINES), withMedicines)

/** The hub says what day it is. Out of reach, this device has to. */
function useDate(hubDate: string | undefined): string {
  const zone = useZone()
  const isOnline = online.use()
  const here = DateTime.now().setZone(zone).toISODate()!
  return hubDate && (isOnline || hubDate > here) ? hubDate : here
}
export function useTasks() {
  const zone = useZone()
  const q = useLaid<TasksData>(useQuery(KEPT.tasks), (d, w) => withTasks(d, w, zone))
  const today = useDate(q.data?.today)
  return { ...q, data: q.data && { ...q.data, today } }
}

/** Uses the weeks kept on the device when they cover these dates, and asks the hub for others. */
function useRange<T>(name: 'events' | 'dinners', from: string, to: string, touching: (item: T) => boolean) {
  const kept = useQuery<unknown>(KEPT[name] as typeof KEPT.today)
  const copy = kept.data as Ahead<T> | undefined
  const covered = !!copy && copy.from <= from && to <= copy.to
  const other = useQuery({
    queryKey: [KEPT[name].queryKey[0], from, to], queryFn: () => api<T[]>('GET', `/api/${name}?from=${from}&to=${to}`),
    enabled: !covered, placeholderData: (old: T[] | undefined) => old,
  })
  const list = useMemo(() => (covered ? copy.list.filter(touching) : other.data), [covered, copy, other.data, from, to])
  return { data: list, error: covered ? null : other.error, isPlaceholderData: !covered && other.isPlaceholderData }
}
export function useEvents(from: string, to: string) {
  const zone = useZone()
  const waiting = useWaiting()
  const calendars = useCalendars().data
  const q = useRange<CalEvent>('events', from, to, (e) => touches(e, from, to, zone))
  return { ...q, data: useMemo(() => q.data && withEvents(q.data, waiting, { from, to, zone, calendars: calendars ?? [] }), [q.data, waiting, from, to, zone, calendars]) }
}
export function useDinners(from: string, to: string) {
  const waiting = useWaiting()
  const recipes = useRecipes().data
  const q = useRange<Dinner>('dinners', from, to, (d) => d.date >= from && d.date < to)
  return { ...q, data: useMemo(() => q.data && withDinners(q.data, waiting, recipes ?? []).filter((d) => d.date >= from && d.date < to), [q.data, waiting, recipes, from, to]) }
}

export function useToday() {
  const q = useQuery(KEPT.today)
  const waiting = useWaiting()
  const base = q.data as Today | undefined
  const date = useDate(base?.date)
  const next = DateTime.fromISO(date, { zone: 'utc' }).plus({ days: 1 }).toISODate()!
  const tasks = useTasks().data
  const events = useEvents(date, next)
  const dinners = useDinners(date, next)
  const data = base && withToday(base, waiting, date, {
    tasks, events: events.isPlaceholderData ? undefined : events.data, dinners: dinners.isPlaceholderData ? undefined : dinners.data,
  })
  return { data, error: q.error, updatedAt: q.dataUpdatedAt }
}
