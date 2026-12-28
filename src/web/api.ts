import { QueryClient, useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { AuthState, CalEvent, CalendarInfo, Dinner, GeminiInfo, MedicinesData, Member, PantryItem, Recipe, ShoppingData, TasksData, Today, Topic } from '../shared/types.ts'

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown, timeout = 30_000): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method, signal: AbortSignal.timeout(timeout),
      headers: { 'x-family-dash': '1', ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  } catch {
    throw new ApiError(0, 'Could not reach the hub. Check your connection and try again.')
  }
  const data = await res.json().catch(() => null)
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
/** Asked for every minute, so the day rolls over and the weather stays fresh on a screen nobody touches. */
export const useToday = () => useQuery({ queryKey: ['today'], queryFn: load<Today>('/api/today'), refetchInterval: 60_000 })
export const useShopping = () => useQuery({ queryKey: ['shopping'], queryFn: load<ShoppingData>('/api/shopping') })
export const useTasks = () => useQuery({ queryKey: ['tasks'], queryFn: load<TasksData>('/api/tasks') })
export const useCalendars = () => useQuery({ queryKey: ['calendar', 'list'], queryFn: load<CalendarInfo[]>('/api/calendars') })
export const useEvents = (from: string, to: string) =>
  useQuery({ queryKey: ['calendar', from, to], queryFn: load<CalEvent[]>(`/api/events?from=${from}&to=${to}`), placeholderData: (old) => old })
export const useDinners = (from: string, to: string) =>
  useQuery({ queryKey: ['dinners', from, to], queryFn: load<Dinner[]>(`/api/dinners?from=${from}&to=${to}`), placeholderData: (old) => old })
export const useRecipes = () => useQuery({ queryKey: ['recipes'], queryFn: load<Recipe[]>('/api/recipes') })
export const useMedicines = () => useQuery({ queryKey: ['medicines'], queryFn: load<MedicinesData>('/api/medicines') })
export const usePantry = () => useQuery({ queryKey: ['pantry'], queryFn: load<PantryItem[]>('/api/pantry') })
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

/** Re-reads are held back while a change is being saved, so a tick never flickers off and on again. */
export function refresh(...topics: Topic[]): void {
  for (const topic of topics) for (const key of AFFECTS[topic]) waiting.add(key)
  if (acting) return
  for (const key of waiting) void client.invalidateQueries({ queryKey: [key] })
  waiting.clear()
}

/** Shows a change straight away. Returns a function that puts the old data back. */
export function preview<T>(key: string, change: (data: T) => T): () => void {
  void client.cancelQueries({ queryKey: [key] })
  const before = client.getQueryData<T>([key])
  if (before === undefined) return () => {}
  client.setQueryData<T>([key], change(before))
  return () => client.setQueryData([key], before)
}

/** Saves a one-tap change. Problems appear as a toast. Resolves to whether it worked. */
export async function act(topics: Topic[], save: () => Promise<unknown>, ...undo: (() => void)[]): Promise<boolean> {
  acting++
  try {
    await save()
    return true
  } catch (error) {
    undo.forEach((fn) => fn())
    toast((error as Error).message)
    return false
  } finally {
    acting--
    refresh(...topics)
  }
}

// ---- A tiny store for the toast and the connection state

function store<T>(value: T) {
  const listeners = new Set<() => void>()
  const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
  return {
    set(next: T) { value = next; listeners.forEach((fn) => fn()) },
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

export const online = store(true)

/** Listens for changes made on other screens. */
export function listen(): () => void {
  let source: EventSource
  let retry: ReturnType<typeof setTimeout>
  let slow: ReturnType<typeof setTimeout> | undefined
  const connect = () => {
    source = new EventSource('/api/live')
    source.onopen = () => {
      clearTimeout(slow)
      slow = undefined
      online.set(true)
      // Anything could have changed while we were away, including what this profile may see.
      void client.invalidateQueries()
    }
    source.onmessage = (e) => refresh(e.data as Topic)
    source.onerror = () => {
      // Brief drops are normal, such as a phone waking up, so only mention longer ones.
      slow ??= setTimeout(() => online.set(false), 5000)
      if (source.readyState !== EventSource.CLOSED) return
      void client.invalidateQueries({ queryKey: ['auth'] })
      clearTimeout(retry)
      retry = setTimeout(connect, 5000)
    }
  }
  connect()
  return () => { source.close(); clearTimeout(retry); clearTimeout(slow); online.set(true) }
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
