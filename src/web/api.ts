import { QueryClient, useQueries, useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { addDays } from '../shared/dates.ts'
import type { AuthState, CalEvent, CalendarInfo, Dinner, GeminiInfo, Member, Topic } from '../shared/types.ts'
import { checkForUpdate } from './update.ts'

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

const HEALTH = '/api/health'
const NO_HUB = 'Could not reach the hub. Check your connection and try again.'

export async function api<T = unknown>(method: string, path: string, body?: unknown, timeout = 30_000, headers: Record<string, string> = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method, signal: AbortSignal.timeout(timeout), redirect: 'manual',
      // The second makes Cloudflare answer 401 once its sign-in runs out, where it would otherwise redirect.
      headers: { ...headers, 'x-family-dash': '1', 'x-requested-with': 'XMLHttpRequest', ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  } catch {
    // Plainly out of reach, so signing in would not help yet.
    if (signInEnded.get()) signInEnded.set(false)
    if (path !== HEALTH) void probe()
    throw new ApiError(0, NO_HUB)
  }
  if (res.type === 'opaqueredirect' || ([401, 403].includes(res.status) && !res.headers.has('x-family-dash'))) {
    // Turned away before reaching the hub. Carry on as if offline, but offer to sign in again.
    if (!signInEnded.get()) signInEnded.set(true)
    if (path !== HEALTH) void probe()
    throw new ApiError(0, 'Your sign-in has run out. Sign in again to carry on.')
  }
  const data = await res.json().catch(() => null)
  // Cloudflare or Tailscale answers for the hub while it is switched off or restarting.
  if (res.status >= 502 && !data?.error) {
    if (path !== HEALTH) void probe()
    throw new ApiError(0, NO_HUB)
  }
  if (signInEnded.get()) signInEnded.set(false)
  if (res.ok) return data as T
  // Signed out elsewhere, or the profile changed: let the app show the right screen.
  if (res.status === 401) void client.invalidateQueries({ queryKey: ['auth'] })
  throw new ApiError(res.status, data?.error ?? 'Something went wrong. Try again.')
}
const load = <T>(path: string) => () => api<T>('GET', path)

export const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000, networkMode: 'always',
      retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
})

export const useAuth = () => useQuery({ queryKey: ['auth'], queryFn: load<AuthState>('/api/auth') })
export const useMembers = () => useQuery({ queryKey: ['members'], queryFn: load<Member[]>('/api/members') }).data ?? []
/** Weeks either side of today, so the calendar and meals work away from the hub and open without waiting. */
export interface Ahead<T> { from: string; to: string; list: T[] }
const ahead = <T>(path: string) => async (): Promise<Ahead<T>> => {
  const day = new Date().toLocaleDateString('en-CA')
  const [from, to] = [addDays(day, -40), addDays(day, 59)]
  return { from, to, list: await api<T[]>('GET', `${path}?from=${from}&to=${to}`) }
}
const HOURLY = { refetchInterval: 3_600_000 }
/** Everything kept on the device. One place, so what is on show and what is saved always match. */
export const KEPT = {
  members: { queryKey: ['members'], queryFn: load('/api/members') },
  // Every minute, so the day rolls over and the weather stays fresh on a screen nobody touches.
  today: { queryKey: ['today'], queryFn: load('/api/today'), refetchInterval: 60_000 },
  shopping: { queryKey: ['shopping'], queryFn: load('/api/shopping') },
  tasks: { queryKey: ['tasks'], queryFn: load('/api/tasks') },
  pantry: { queryKey: ['pantry'], queryFn: load('/api/pantry') },
  recipes: { queryKey: ['recipes'], queryFn: load('/api/recipes') },
  calendars: { queryKey: ['calendar', 'list'], queryFn: load<CalendarInfo[]>('/api/calendars') },
  events: { queryKey: ['calendar', 'ahead'], queryFn: ahead<CalEvent>('/api/events'), ...HOURLY },
  dinners: { queryKey: ['dinners', 'ahead'], queryFn: ahead<Dinner>('/api/dinners'), ...HOURLY },
}
export const MEDICINES = { queryKey: ['medicines'], queryFn: load('/api/medicines') }
/** Keeps the device's copy current whichever screen is open. */
export function useCopy(isAdult: boolean): void {
  useQueries({ queries: [...Object.values(KEPT).map((q) => ({ ...q, queryFn: q.queryFn as () => Promise<unknown> })), { ...MEDICINES, enabled: isAdult }] })
}
export const useCalendars = () => useQuery(KEPT.calendars)
export const useGemini = (enabled = true) => useQuery({ queryKey: ['gemini'], queryFn: load<GeminiInfo>('/api/gemini'), enabled })
/** Settings-only data, re-read whenever that section opens. */
export const useAdmin = <T>(path: string) => useQuery({ queryKey: ['admin', path], queryFn: load<T>(path), staleTime: 0 })

// ---- Keeping screens current

const AFFECTS: Record<Topic, string[]> = {
  members: ['members', 'auth', 'today'], settings: ['auth'], calendar: ['calendar', 'today', 'admin'],
  shopping: ['shopping'], tasks: ['tasks', 'today'], home: ['today', 'dinners'], meals: ['recipes', 'dinners', 'today'], medicines: ['medicines'], pantry: ['pantry'],
}
const waiting = new Set<string>()
let acting = 0

/** Re-reads are held back while a change is being saved, so nothing flickers. */
export function refresh(...topics: Topic[]): void {
  for (const topic of topics) for (const key of AFFECTS[topic]) waiting.add(key)
  if (acting) return
  for (const key of waiting) void client.invalidateQueries({ queryKey: [key] })
  waiting.clear()
}

/** After a waiting change is sent. */
export const affected = Object.assign((topics: Topic[]) => refresh(...topics), {
  /** The data on show that a change to these areas alters. */
  queries: (topics: Topic[]) => client.getQueryCache().getAll().filter((q) => q.isActive() && topics.some((t) => AFFECTS[t].includes(String(q.queryKey[0])))),
})

/** Saves a one-tap change that needs the hub. Problems appear as a toast. Resolves to whether it worked. */
export async function act(topics: Topic[], save: () => Promise<unknown>): Promise<boolean> {
  acting++
  try {
    await save()
    return true
  } catch (error) {
    toast((error as Error).message)
    return false
  } finally {
    acting--
    refresh(...topics)
  }
}

// ---- A tiny store for the toast and the connection state

export function store<T>(value: T) {
  const listeners = new Set<() => void>()
  const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
  return {
    set(next: T) { value = next; listeners.forEach((fn) => fn()) },
    get: () => value,
    watch: subscribe,
    use: () => useSyncExternalStore(subscribe, () => value),
  }
}

export interface Toast { text: string; undo?: () => void }
export const toastStore = store<Toast | null>(null)
let toastTimer: ReturnType<typeof setTimeout>
export function toast(text: string, undo?: () => void): void {
  toastStore.set({ text, undo })
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toastStore.set(null), undo ? 7000 : 5000)
}

// ---- The connection to the hub

export const online = store(true)
/** Cloudflare wants a new sign-in before it lets this device through. */
export const signInEnded = store(false)
/** A real page load, which Cloudflare can interrupt with its sign-in screen. */
export const signInAgain = () => { location.href = '/api/signin' }
const setOnline = (yes: boolean) => { if (online.get() !== yes) online.set(yes) }
let probing: Promise<void> | undefined
let reconnect = () => {}

/** Finds out whether the hub can be reached. Brief drops are normal, such as a phone waking up, so it tries twice. */
export function probe(): Promise<void> {
  probing ??= (async () => {
    for (let attempt = 0; attempt < (navigator.onLine ? 2 : 1); attempt++) {
      try {
        await api('GET', HEALTH, undefined, 5000)
        setOnline(true)
        reconnect()
        return
      } catch { if (online.get() && navigator.onLine && attempt === 0 && !signInEnded.get()) await new Promise((r) => setTimeout(r, 1500)) }
    }
    setOnline(false)
  })().finally(() => { probing = undefined })
  return probing
}
/** Notices the hub coming and going, even when nobody is touching the screen. */
export function watchConnection(): void {
  addEventListener('online', () => void probe())
  addEventListener('offline', () => void probe())
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void probe() })
  setInterval(() => { if (!online.get() && document.visibilityState === 'visible') void probe() }, 10_000)
  void probe()
}

/** Listens for changes made on other screens. */
export function listen(): () => void {
  let source: EventSource
  let retry: ReturnType<typeof setTimeout>
  let started = 0
  const connect = () => {
    clearTimeout(retry)
    started = Date.now()
    source = new EventSource('/api/live')
    source.onopen = () => {
      setOnline(true)
      // Anything could have changed while we were away, including what this profile may see.
      void client.invalidateQueries()
      checkForUpdate()
    }
    source.onmessage = (e) => refresh(e.data as Topic)
    source.onerror = () => {
      void probe()
      if (source.readyState !== EventSource.CLOSED) return
      void client.invalidateQueries({ queryKey: ['auth'] })
      clearTimeout(retry)
      retry = setTimeout(connect, 5000)
    }
  }
  connect()
  // A stream opened while out of reach can hang long after the hub is back, so start another.
  reconnect = () => { if (source.readyState !== EventSource.OPEN && Date.now() - started > 3000) { source.close(); connect() } }
  return () => { reconnect = () => {}; source.close(); clearTimeout(retry) }
}

// ---- Addresses

const pathListeners = new Set<() => void>()
const onPath = (fn: () => void) => {
  pathListeners.add(fn)
  window.addEventListener('popstate', fn)
  return () => { pathListeners.delete(fn); window.removeEventListener('popstate', fn) }
}
export const usePath = () => useSyncExternalStore(onPath, () => location.pathname)
export function go(path: string): void {
  history.pushState(null, '', path)
  pathListeners.forEach((fn) => fn())
  window.scrollTo(0, 0)
}
