// Types shared by the server and the web app.

export const ROLES = ['adult', 'child', 'guest'] as const
export type Role = (typeof ROLES)[number]

export const CATEGORIES = ['family', 'work', 'school', 'other'] as const
export type Category = (typeof CATEGORIES)[number]

export const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const
export type Freq = (typeof FREQS)[number]

/** Data areas. The server announces the area that changed; screens re-fetch it. */
export const TOPICS = ['members', 'settings', 'calendar', 'shopping', 'tasks', 'home', 'meals', 'medicines', 'pantry'] as const
export type Topic = (typeof TOPICS)[number]

export const MEMBER_COLOURS = [
  '#d6453d', '#2f6fde', '#1f8f5f', '#b0409c', '#d97a06', '#0f8a9d', '#7257d6', '#7a6a1f',
] as const

export interface Member { id: string; name: string; colour: string; role: Role; hasPin: boolean; /** Signs them in through Cloudflare. Sent to adults only. */ email?: string | null }

/** Whoever is using a device: a person, or a wall display, which belongs to nobody. */
export type Viewer = Omit<Member, 'role'> & { role: Role | 'display' }
export const DISPLAY: Viewer = { id: 'display', name: 'Wall display', colour: '#16305c', role: 'display', hasPin: false }
export const TEXT_SIZES = ['normal', 'large', 'largest'] as const
export interface DisplaySettings { textSize: (typeof TEXT_SIZES)[number]; dim: { from: string; to: string } | null }

export interface Settings { householdName: string; timezone: string; place: string | null; lat: number | null; lon: number | null }

export type AuthState =
  | { state: 'setup' }
  | { state: 'login' }
  | { state: 'profile'; members: Member[] }
  | { state: 'ready'; me: Viewer; settings: Settings; /** Set on a device fixed up as a wall display, whoever is using it. */ display: DisplaySettings | null }

export interface CalendarInfo {
  id: string; name: string; source: 'local' | 'google'; accountId: string | null; memberId: string | null
  category: Category; adultsOnly: boolean; writable: boolean; enabled: boolean
  syncedAt: string | null; lastError: string | null
}

export interface GoogleAccount { id: string; email: string; lastError: string | null }

export interface CalEvent {
  id: string
  calendarId: string
  title: string
  location: string
  notes: string
  allDay: boolean
  /** Timed: UTC ISO instant. All-day: YYYY-MM-DD, with an exclusive end. */
  start: string
  end: string
  memberId: string | null
  category: Category
  source: 'local' | 'google'
  recurring: boolean
  /** Date of this occurrence, for repeating events held in the hub. */
  occurrence: string | null
  editable: boolean
  /** Overlaps another timed event belonging to the same person. */
  clash: boolean
}

export interface Repeat { freq: Freq; interval: number; until?: string | null }

export interface ShoppingItem { id: string; storeId: string; name: string; qty: string; aisle: string; checked: boolean; addedBy: string | null }
export interface Store { id: string; name: string }
export interface Suggestion { name: string; aisle: string; storeId: string }
export interface ShoppingData { stores: Store[]; items: ShoppingItem[]; suggestions: Suggestion[] }

export interface Subtask { id: string; title: string; done: boolean }
export interface Task {
  id: string; title: string; notes: string; assigneeId: string | null; due: string | null
  priority: boolean; doneAt: string | null; subtasks: Subtask[]
}
export interface Chore {
  id: string; title: string; freq: Freq; interval: number; nextDue: string
  /** The date the schedule is counted from. */
  anchor: string
  /** Who takes turns, in order. Empty means anyone. */
  rotation: string[]
  assigneeId: string | null
  lastDone: { at: string; by: string | null } | null
}
export interface TasksData { today: string; tasks: Task[]; chores: Chore[] }

export interface Note { id: string; body: string; adultsOnly: boolean; expiresOn: string | null; createdBy: string | null }
export interface Countdown { id: string; title: string; date: string; yearly: boolean; nextDate: string; days: number }
export interface Dinner {
  date: string; title: string; prep: string; recipeUrl: string; recipeId: string | null
  /** Its ingredients have been put on the shopping list. */
  shopped: boolean
}
export interface RecipeDraft { title: string; url: string; ingredients: string[]; method: string; prep: string; minutes: number | null }
export interface Recipe extends RecipeDraft { id: string }
export interface MealIdea extends RecipeDraft { uses: string[] }
export interface GeminiInfo { configured: boolean; rules: string }

export const STOCK = ['in', 'low', 'out'] as const
export type Stock = (typeof STOCK)[number]
export const PLACES = ['fridge', 'freezer', 'cupboard'] as const
export type Place = (typeof PLACES)[number]
export interface PantryItem { id: string; name: string; place: Place; stock: Stock }
export interface Medicine {
  id: string; name: string
  /** As typed, and it can name several. See ingredientsOf. */
  ingredient: string; dose: string; gapHours: number | null; maxPerDay: number | null
  /** Offered in the dose log. Off for things like plasters. */
  tracked: boolean
  stock: Stock; expiresOn: string | null; notes: string
}
export interface Dose {
  id: string; memberId: string; medicineId: string | null; name: string; ingredients: string[]; dose: string; at: string
  givenBy: string | null; gapHours: number | null; maxPerDay: number | null
}
export interface MedicinesData { medicines: Medicine[]; doses: Dose[] }

export interface WeatherHour { time: string; temp: number; rain: number; code: number }
export interface Weather { place: string; temp: number; code: number; high: number; low: number; hours: WeatherHour[]; fetchedAt: string }

export interface Today {
  date: string; events: CalEvent[]; tasks: Task[]; chores: Chore[]
  dinner: Dinner | null; notes: Note[]; countdowns: Countdown[]; weather: Weather | null
}

export interface Device { id: string; label: string; lastSeen: string; memberId: string | null; current: boolean; display: DisplaySettings | null }
export interface ApiToken { id: string; label: string; memberId: string; lastUsed: string | null }
