import { DateTime } from 'luxon'
import { addDays, arrange, daysBetween, nextOccurrence, occurrences } from './dates.ts'
import { ingredientsOf } from './doses.ts'
import { guessAisle, nameKey, parseItem, sameItem, splitItems } from './shopping.ts'
import type {
  CalEvent, CalendarInfo, Chore, Countdown, Dinner, MedicinesData, Note, PantryItem, Place, Recipe, Repeat, ShoppingData, Stock, Task, TasksData, Today, Topic,
} from './types.ts'

/*
 * Changes that can be made without the hub. Each is kept on the device as plain data, shown by laying it over
 * the last copy of the hub's data, and sent as an ordinary request once the hub can be reached.
 * Laying one over data that already includes it must change nothing, because that happens briefly after sending.
 */

export interface EventBody { title: string; location: string; notes: string; allDay: boolean; start: string; end: string; memberId?: string | null }
type TaskFields = Omit<Task, 'id' | 'doneAt'>

export type Change =
  | { do: 'addItems'; ids: string[]; text: string; storeId: string | null }
  | { do: 'editItem'; id: string; name: string; set: { name?: string; qty?: string; aisle?: string; checked?: boolean } }
  | { do: 'removeItem'; id: string; name: string }
  | { do: 'clearTicked'; storeId: string; ids: string[] }
  | { do: 'addTask'; id: string; task: TaskFields }
  | { do: 'editTask'; id: string; name: string; set: Partial<TaskFields> }
  | { do: 'tickTask'; id: string; name: string; done: boolean }
  | { do: 'tickStep'; id: string; name: string; done: boolean }
  | { do: 'removeTask'; id: string; name: string }
  | { do: 'doChore'; id: string; name: string; due: string }
  | { do: 'undoChore'; id: string; name: string; before: Pick<Chore, 'nextDue' | 'assigneeId' | 'lastDone'> }
  | { do: 'addNote' | 'editNote'; id: string; note: Pick<Note, 'body' | 'adultsOnly' | 'expiresOn'> }
  | { do: 'removeNote'; id: string }
  | { do: 'addCountdown'; id: string; title: string; date: string; yearly: boolean }
  | { do: 'removeCountdown'; id: string; name: string }
  | { do: 'setDinner'; date: string; dinner: Pick<Dinner, 'title' | 'prep' | 'recipeUrl' | 'recipeId'> }
  | { do: 'addRecipe' | 'editRecipe'; recipe: Recipe }
  | { do: 'removeRecipe'; id: string; name: string }
  | { do: 'addPantry'; id: string; name: string; place: Place }
  | { do: 'setStock'; id: string; name: string; stock: Stock; itemId: string; /** It was in stock, so it goes on the shopping list. */ buy: boolean }
  | { do: 'removePantry'; id: string; name: string }
  | { do: 'addEvent'; id: string; calendarId: string; event: EventBody; repeat: Repeat | null }
  | { do: 'editEvent'; id: string; event: EventBody }
  | { do: 'removeEvent'; id: string; name: string; occurrence: string | null }
  | { do: 'addDose'; id: string; medicineId: string; memberId: string; name: string; dose: string; at: string | null; confirmed: boolean }

/** A change on this device: who made it, when, and whether the hub has it yet. */
export interface Entry { id: string; seq: number; by: string; at: number; change: Change; sent?: boolean; tries?: number }

export interface Request { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; body?: unknown; topics: Topic[]; /** It is no loss if the thing has gone. */ goneIsFine?: boolean }

export function toRequest(c: Change): Request {
  switch (c.do) {
    case 'addItems': return { method: 'POST', path: '/api/shopping', body: { text: c.text, storeId: c.storeId, ids: c.ids }, topics: ['shopping'] }
    case 'editItem': return { method: 'PATCH', path: `/api/shopping/${c.id}`, body: c.set, topics: ['shopping'], goneIsFine: Object.keys(c.set).join() === 'checked' }
    case 'removeItem': return { method: 'DELETE', path: `/api/shopping/${c.id}`, topics: ['shopping'], goneIsFine: true }
    case 'clearTicked': return { method: 'POST', path: '/api/shopping/clear', body: { storeId: c.storeId, ids: c.ids }, topics: ['shopping'] }
    case 'addTask': return { method: 'POST', path: '/api/tasks', body: { id: c.id, ...c.task }, topics: ['tasks'] }
    case 'editTask': return { method: 'PATCH', path: `/api/tasks/${c.id}`, body: c.set, topics: ['tasks'] }
    case 'tickTask': return { method: 'POST', path: `/api/tasks/${c.id}/done`, body: { done: c.done }, topics: ['tasks'], goneIsFine: true }
    case 'tickStep': return { method: 'POST', path: `/api/subtasks/${c.id}/done`, body: { done: c.done }, topics: ['tasks'], goneIsFine: true }
    case 'removeTask': return { method: 'DELETE', path: `/api/tasks/${c.id}`, topics: ['tasks'], goneIsFine: true }
    case 'doChore': return { method: 'POST', path: `/api/chores/${c.id}/done`, body: { due: c.due }, topics: ['tasks'], goneIsFine: true }
    case 'undoChore': return { method: 'POST', path: `/api/chores/${c.id}/undo`, body: { due: c.before.nextDue }, topics: ['tasks'], goneIsFine: true }
    case 'addNote': return { method: 'POST', path: '/api/notes', body: { id: c.id, ...c.note }, topics: ['home'] }
    case 'editNote': return { method: 'PATCH', path: `/api/notes/${c.id}`, body: c.note, topics: ['home'] }
    case 'removeNote': return { method: 'DELETE', path: `/api/notes/${c.id}`, topics: ['home'], goneIsFine: true }
    case 'addCountdown': return { method: 'POST', path: '/api/countdowns', body: { id: c.id, title: c.title, date: c.date, yearly: c.yearly }, topics: ['home'] }
    case 'removeCountdown': return { method: 'DELETE', path: `/api/countdowns/${c.id}`, topics: ['home'], goneIsFine: true }
    case 'setDinner': return { method: 'PUT', path: `/api/dinners/${c.date}`, body: c.dinner, topics: ['home'] }
    case 'addRecipe': return { method: 'POST', path: '/api/recipes', body: c.recipe, topics: ['meals'] }
    case 'editRecipe': return { method: 'PUT', path: `/api/recipes/${c.recipe.id}`, body: c.recipe, topics: ['meals'] }
    case 'removeRecipe': return { method: 'DELETE', path: `/api/recipes/${c.id}`, topics: ['meals'], goneIsFine: true }
    case 'addPantry': return { method: 'POST', path: '/api/pantry', body: { items: [{ id: c.id, name: c.name, place: c.place }] }, topics: ['pantry'] }
    case 'setStock': return { method: 'PATCH', path: `/api/pantry/${c.id}`, body: { stock: c.stock, itemId: c.itemId }, topics: ['pantry', 'shopping'], goneIsFine: true }
    case 'removePantry': return { method: 'DELETE', path: `/api/pantry/${c.id}`, topics: ['pantry'], goneIsFine: true }
    case 'addEvent': return { method: 'POST', path: '/api/events', body: { id: c.id, ...c.event, calendarId: c.calendarId, repeat: c.repeat }, topics: ['calendar'] }
    case 'editEvent': return { method: 'PUT', path: `/api/events/${c.id}`, body: c.event, topics: ['calendar'] }
    case 'removeEvent': return { method: 'DELETE', path: `/api/events/${c.id}?scope=one${c.occurrence ? `&occurrence=${c.occurrence}` : ''}`, topics: ['calendar'], goneIsFine: true }
    case 'addDose': return { method: 'POST', path: '/api/doses', body: { id: c.id, medicineId: c.medicineId, memberId: c.memberId, dose: c.dose, at: c.at, confirmed: c.confirmed }, topics: ['medicines'] }
  }
}

/** For telling someone which change could not be saved. */
export function nameOf(c: Change): string {
  switch (c.do) {
    case 'addItems': return c.text
    case 'clearTicked': return 'Clear ticked'
    case 'addTask': return c.task.title
    case 'addNote': case 'editNote': return c.note.body.slice(0, 60)
    case 'removeNote': return 'Remove note'
    case 'addCountdown': return c.title
    case 'setDinner': return c.dinner.title || 'Clear dinner'
    case 'addRecipe': case 'editRecipe': return c.recipe.title
    case 'addEvent': case 'editEvent': return c.event.title
    default: return c.name
  }
}

const edit = <T extends { id: string }>(list: T[], id: string, set: Partial<T>) => list.map((x) => (x.id === id ? { ...x, ...set } : x))
const without = <T extends { id: string }>(list: T[], id: string) => list.filter((x) => x.id !== id)
/** Adds to a list unless it is there already. */
const include = <T extends { id: string }>(list: T[], item: T) => (list.some((x) => x.id === item.id) ? list : [...list, item])
const dayOf = (ms: number, zone: string) => DateTime.fromMillis(ms, { zone }).toISODate()!

export function withShopping(data: ShoppingData, entries: Entry[]): ShoppingData {
  const put = (d: ShoppingData, id: string, name: string, qty: string, storeId: string | null, by: string): ShoppingData => {
    if (d.items.some((i) => i.id === id)) return d
    const known = d.suggestions.find((s) => nameKey(s.name) === nameKey(name))
    const store = storeId ?? known?.storeId ?? d.stores[0]!.id
    const open = d.items.find((i) => i.storeId === store && !i.checked && sameItem(i.name, name))
    if (open) return qty ? { ...d, items: edit(d.items, open.id, { qty }) } : d
    return { ...d, items: [...d.items, { id, storeId: store, name, qty, aisle: known?.aisle ?? guessAisle(name), checked: false, addedBy: by }] }
  }
  return entries.reduce((d, { change: c, by }) => {
    switch (c.do) {
      case 'addItems': return splitItems(c.text).map((t) => parseItem(t)).reduce((all, item, i) => (c.ids[i] ? put(all, c.ids[i], item.name, item.qty, c.storeId, by) : all), d)
      case 'setStock': return c.buy ? put(d, c.itemId, c.name, '', null, by) : d
      case 'editItem': return { ...d, items: edit(d.items, c.id, c.set) }
      case 'removeItem': return { ...d, items: without(d.items, c.id) }
      case 'clearTicked': return { ...d, items: d.items.filter((i) => !(i.checked && c.ids.includes(i.id))) }
      default: return d
    }
  }, data)
}

export function withTasks(data: TasksData, entries: Entry[], zone: string): TasksData {
  const tasks = (d: TasksData, change: (tasks: Task[]) => Task[]) => ({ ...d, tasks: change(d.tasks) })
  const chore = (d: TasksData, id: string, change: (c: Chore) => Chore) => ({ ...d, chores: d.chores.map((c) => (c.id === id ? change(c) : c)) })
  const next = entries.reduce((d, { change: c, at, by }) => {
    switch (c.do) {
      case 'addTask': return tasks(d, (all) => include(all, { id: c.id, doneAt: null, ...c.task }))
      // The hub keeps which steps are done, so an edit made here does not untick them.
      case 'editTask': return tasks(d, (all) => all.map((t) => (t.id !== c.id ? t : {
        ...t, ...c.set, subtasks: c.set.subtasks?.map((s) => ({ ...s, done: t.subtasks.find((x) => x.id === s.id)?.done ?? false })) ?? t.subtasks,
      })))
      case 'tickTask': return tasks(d, (all) => edit(all, c.id, { doneAt: c.done ? new Date(at).toISOString() : null }))
      case 'tickStep': return tasks(d, (all) => all.map((t) => ({ ...t, subtasks: edit(t.subtasks, c.id, { done: c.done }) })))
      case 'removeTask': return tasks(d, (all) => without(all, c.id))
      case 'doChore': return chore(d, c.id, (x) => {
        if (x.nextDue !== c.due) return x
        const day = dayOf(at, zone)
        const turn = x.assigneeId ? (x.rotation.indexOf(x.assigneeId) + 1) % x.rotation.length : 0
        return {
          ...x, nextDue: nextOccurrence(x.anchor, x.freq, x.interval, x.nextDue > day ? x.nextDue : day),
          assigneeId: x.rotation[turn] ?? null, lastDone: { at: new Date(at).toISOString(), by },
        }
      })
      case 'undoChore': return chore(d, c.id, (x) => ({ ...x, ...c.before }))
      default: return d
    }
  }, data)
  // As the hub sorts them: open ones by date then priority, then the latest done.
  const rank = (a: Task, b: Task) => Number(!!a.doneAt) - Number(!!b.doneAt) || (a.doneAt && b.doneAt ? b.doneAt.localeCompare(a.doneAt) : 0)
    || (a.due ?? '9999').localeCompare(b.due ?? '9999') || Number(b.priority) - Number(a.priority)
  return next === data ? data : { ...next, tasks: [...next.tasks].sort(rank), chores: [...next.chores].sort((a, b) => a.nextDue.localeCompare(b.nextDue) || a.title.localeCompare(b.title)) }
}

export const withRecipes = (data: Recipe[], entries: Entry[]): Recipe[] => entries.reduce((d, { change: c }) => {
  if (c.do === 'addRecipe') return include(d, c.recipe).sort((a, b) => a.title.localeCompare(b.title))
  if (c.do === 'editRecipe') return edit(d, c.recipe.id, c.recipe)
  return c.do === 'removeRecipe' ? without(d, c.id) : d
}, data)

export const withDinners = (data: Dinner[], entries: Entry[], recipes: Recipe[]): Dinner[] => entries.reduce((d, { change: c }) => {
  if (c.do !== 'setDinner') return d
  const old = d.find((x) => x.date === c.date)
  const rest = d.filter((x) => x.date !== c.date)
  if (!c.dinner.title) return rest
  const recipeUrl = c.dinner.recipeUrl || recipes.find((r) => r.id === c.dinner.recipeId)?.url || ''
  return [...rest, { date: c.date, ...c.dinner, recipeUrl, shopped: !!old?.shopped && old.recipeId === c.dinner.recipeId }].sort((a, b) => a.date.localeCompare(b.date))
}, data)

export const withPantry = (data: PantryItem[], entries: Entry[]): PantryItem[] => entries.reduce((d, { change: c }) => {
  switch (c.do) {
    case 'addPantry': {
      const known = d.find((p) => p.id === c.id || sameItem(p.name, c.name))
      if (known) return edit(d, known.id, { place: c.place, stock: 'in' })
      return [...d, { id: c.id, name: c.name, place: c.place, stock: 'in' as const }].sort((a, b) => a.name.localeCompare(b.name))
    }
    case 'setStock': return edit(d, c.id, { stock: c.stock })
    case 'removePantry': return without(d, c.id)
    default: return d
  }
}, data)

export const withMedicines = (data: MedicinesData, entries: Entry[]): MedicinesData => entries.reduce((d, { change: c, at, by }) => {
  const medicine = c.do === 'addDose' && d.medicines.find((m) => m.id === c.medicineId)
  if (c.do !== 'addDose' || !medicine) return d
  const dose = {
    id: c.id, memberId: c.memberId, medicineId: medicine.id, name: medicine.name, ingredients: ingredientsOf(medicine), dose: c.dose,
    at: c.at ?? new Date(at).toISOString(), givenBy: by, gapHours: medicine.gapHours, maxPerDay: medicine.maxPerDay,
  }
  return { ...d, doses: include(d.doses, dose).sort((a, b) => b.at.localeCompare(a.at)) }
}, data)

const SPAN = 100
/** Events touching [from, to). */
export function withEvents(data: CalEvent[], entries: Entry[], { from, to, zone, calendars }: { from: string; to: string; zone: string; calendars: CalendarInfo[] }): CalEvent[] {
  const times = (e: EventBody) => {
    if (e.allDay) return { start: e.start, end: addDays(e.end, 1) }
    const [start, end] = [e.start, e.end].map((t) => DateTime.fromISO(t, { zone }).toUTC().toISO()!)
    return { start: start!, end: end! }
  }
  const fields = (e: EventBody) => ({ title: e.title, location: e.location, notes: e.notes, allDay: e.allDay, ...times(e) })
  let changed = false
  const next = entries.reduce((d, { change: c }) => {
    if (c.do === 'removeEvent') { changed = true; return d.filter((e) => e.id !== c.id || (c.occurrence && e.occurrence !== c.occurrence)) }
    if (c.do === 'editEvent') {
      changed = true
      const owner = calendars.find((x) => x.id === d.find((e) => e.id === c.id)?.calendarId)?.memberId ?? null
      return edit(d, c.id, { ...fields(c.event), ...(c.event.memberId !== undefined && { memberId: c.event.memberId ?? owner }) })
    }
    const cal = c.do === 'addEvent' && calendars.find((x) => x.id === c.calendarId)
    if (c.do !== 'addEvent' || !cal) return d
    changed = true
    const one = fields(c.event)
    const base: CalEvent = { ...one, id: c.id, calendarId: cal.id, memberId: c.event.memberId ?? cal.memberId, category: cal.category, source: cal.source, recurring: !!c.repeat, occurrence: null, editable: cal.writable, clash: false }
    const first = DateTime.fromISO(one.start, { zone })
    const length = DateTime.fromISO(one.end, { zone }).diff(first, one.allDay ? 'days' : 'milliseconds')
    const iso = (x: DateTime) => (one.allDay ? x.toISODate()! : x.toUTC().toISO()!)
    const starts = c.repeat ? occurrences(first, c.repeat, DateTime.fromISO(from, { zone }).plus({ days: SPAN })) : [first]
    const made = [...starts].map((s) => ({ ...base, start: iso(s), end: iso(s.plus(length)), occurrence: c.repeat ? s.toISODate() : null }))
    return [...d, ...made.filter((m) => !d.some((e) => e.id === m.id && e.occurrence === m.occurrence))]
  }, data)
  return changed ? arrange(next.filter((e) => touches(e, from, to, zone))) : data
}
export function touches(e: CalEvent, from: string, to: string, zone: string): boolean {
  if (e.allDay) return e.start < to && e.end > from
  const [start, end] = [from, to].map((d) => DateTime.fromISO(d, { zone }).toUTC().toISO()!) as [string, string]
  return e.start < end && (e.end > start || e.start >= start)
}

/** The Today screen from the last copy, brought up to date with waiting changes, and with the date if a new day began while out of reach. */
export function withToday(data: Today, entries: Entry[], date: string, more: { tasks?: TasksData; events?: CalEvent[]; dinners?: Dinner[] }): Today {
  const sameDay = date === data.date
  let { notes, countdowns } = data
  for (const { change: c, by } of entries) {
    if (c.do === 'addNote' && !notes.some((n) => n.id === c.id)) notes = [{ id: c.id, createdBy: by, ...c.note }, ...notes]
    if (c.do === 'editNote') notes = edit<Note>(notes, c.id, c.note)
    if (c.do === 'removeNote') notes = without(notes, c.id)
    if (c.do === 'addCountdown') countdowns = include<Countdown>(countdowns, { id: c.id, title: c.title, date: c.date, yearly: c.yearly, nextDate: c.date, days: 0 })
    if (c.do === 'removeCountdown') countdowns = without(countdowns, c.id)
  }
  return {
    ...data, date, notes: notes.filter((n) => !n.expiresOn || n.expiresOn >= date),
    countdowns: countdowns.map((c) => {
      const nextDate = c.yearly && c.date < date ? nextOccurrence(c.date, 'YEARLY', 1, addDays(date, -1)) : c.date
      return { ...c, nextDate, days: daysBetween(date, nextDate) }
    }).filter((c) => c.days >= 0).sort((a, b) => a.days - b.days),
    tasks: more.tasks?.tasks.filter((t) => !t.doneAt && t.due && t.due <= date) ?? data.tasks,
    chores: more.tasks?.chores.filter((c) => c.nextDue <= date) ?? data.chores,
    events: more.events ?? (sameDay ? data.events : []),
    dinner: more.dinners ? more.dinners.find((d) => d.date === date) ?? null : sameDay ? data.dinner : null,
    weather: sameDay ? data.weather : null,
  }
}
