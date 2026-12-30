import type { Query } from '@tanstack/react-query'
import { useMemo } from 'react'
import { type Change, type Entry, nameOf, toRequest } from '../shared/changes.ts'
import type { AuthState } from '../shared/types.ts'
import { ApiError, affected, api, client, online, probe, store, toast } from './api.ts'
import { read, readAll, remove, uuid, write } from './storage.ts'

/*
 * Works in three parts: the app itself is kept by the service worker (sw.js), the hub's data is saved here
 * each time it changes, and changes made on this device wait here until the hub has them.
 */

// ---- The last copy of the hub's data

/** What is worth having while out. Settings screens and other weeks need the hub. */
const KEPT = new Set(['auth', 'members', 'today', 'shopping', 'tasks', 'pantry', 'recipes', 'medicines', 'calendar/list', 'calendar/ahead', 'dinners/ahead'])
/** A device out of touch this long has been signed out by the hub, so its copy goes too. */
const KEEP_FOR = 90 * 86_400_000
interface Saved { at: number; data: { key: string[]; value: unknown; updatedAt: number }[] }

const isKept = (q: Query) => KEPT.has(q.queryKey.join('/')) && q.state.data !== undefined
const signedIn = () => {
  const auth = client.getQueryData<AuthState>(['auth'])
  return auth?.state === 'ready' ? auth.me : null
}
let saving: ReturnType<typeof setTimeout> | undefined
async function saveCopy(): Promise<void> {
  clearTimeout(saving)
  saving = undefined
  const auth = client.getQueryData(['auth'])
  if (!auth) return
  // Nothing is left behind after signing out, or on a screen waiting for someone to pick a profile.
  if (!signedIn()) return void await remove('saved', 'copy').catch(() => {})
  const data = client.getQueryCache().getAll().filter(isKept).map((q) => ({ key: q.queryKey as string[], value: q.state.data, updatedAt: q.state.dataUpdatedAt }))
  await write('saved', 'copy', { at: Date.now(), data } satisfies Saved).catch(() => {})
}

/** Removes the copy straight away, for signing out. */
export async function forget(): Promise<void> {
  clearTimeout(saving)
  saving = undefined
  await remove('saved', 'copy').catch(() => {})
}

/** Runs before the first screen is drawn. */
export async function startOffline(): Promise<void> {
  const load = async () => {
    await storeNoted().catch(() => {})
    const [copy, waiting, failed] = await Promise.all([read<Saved>('saved', 'copy'), readAll<Entry>('changes'), read<Problem[]>('saved', 'problems')])
    if (copy && copy.at > Date.now() - KEEP_FOR) for (const { key, value, updatedAt } of copy.data) client.setQueryData(key, value, { updatedAt })
    entries.set(waiting.sort((a, b) => a.seq - b.seq))
    // Anything read from now on includes these.
    for (const e of waiting) if (e.sent) sentAt.set(e.id, Date.now())
    problems.set(failed ?? [])
  }
  // Without storage the app still works, but only while connected.
  await Promise.race([load().catch(() => {}), new Promise((r) => setTimeout(r, 3000))])

  let person = signedIn()
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    if (event.query.queryKey[0] === 'auth') {
      const now = signedIn()
      // Someone else, or the same person with fewer rights: drop everything they may no longer see.
      if (person && (now?.id !== person.id || now.role !== person.role)) client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' })
      person = now
      void send()
    }
    prune()
    if (isKept(event.query)) saving ??= setTimeout(() => void saveCopy(), 500)
  })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && saving) void saveCopy() })
  online.watch(() => { if (online.get()) void send() })
  setInterval(() => { if (entries.get().some((e) => !e.sent)) void (online.get() ? send() : probe()) }, 15_000)
  // Asks the browser not to clear this when space runs short.
  void navigator.storage?.persist?.().catch(() => {})
}

// ---- Changes waiting to be sent

export interface Problem { id: string; by: string; text: string }
const entries = store<Entry[]>([])
const problems = store<Problem[]>([])
/** When each change reached the hub. */
const sentAt = new Map<string, number>()
/** Screens lay these over the hub's data. */
export function useWaiting(): Entry[] {
  const all = entries.use()
  const me = signedIn()?.id
  return useMemo(() => all.filter((e) => e.by === me), [all, me])
}
export function useProblems(): Problem[] {
  const me = signedIn()?.id
  return problems.use().filter((p) => p.by === me)
}
function setProblems(next: Problem[]): void {
  problems.set(next)
  void write('saved', 'problems', next).catch(() => {})
}
export const dismiss = (list: Problem[]) => setProblems(problems.get().filter((p) => !list.includes(p)))

/**
 * Writing to storage takes a few milliseconds, in which the app could be closed on a change already on screen.
 * So each change is first noted here, which is instant, and the note goes once it is properly stored.
 */
const NOTE = 'family-dash:'
function note(entry: Entry): () => void {
  try { localStorage.setItem(NOTE + entry.id, JSON.stringify(entry)) } catch { /* full or switched off: storage alone will do */ }
  return () => { try { localStorage.removeItem(NOTE + entry.id) } catch { /* as above */ } }
}
async function storeNoted(): Promise<void> {
  const keys = Object.keys(localStorage).filter((k) => k.startsWith(NOTE))
  for (const key of keys) {
    const entry = JSON.parse(localStorage.getItem(key)!) as Entry
    if (!(await read('changes', entry.id))) await write('changes', entry.id, entry)
    localStorage.removeItem(key)
  }
}

const answers = new Map<string, { done: () => void; failed: (e: Error) => void }>()
const update = (entry: Entry) => entries.set(entries.get().map((e) => (e.id === entry.id ? entry : e)))
const drop = (id: string) => { entries.set(entries.get().filter((e) => e.id !== id)); return remove('changes', id).catch(() => {}) }

/**
 * Shows a change straight away and sends it when the hub can be reached. Resolves once the hub has it,
 * or once it is safely kept on this device. Rejects if the hub says no while someone is still there to be told.
 */
export async function save(change: Change): Promise<'sent' | 'kept'> {
  const by = signedIn()?.id
  if (!by) throw new Error('Please sign in')
  const entry: Entry = { id: uuid(), seq: Math.max(Date.now(), (entries.get().at(-1)?.seq ?? 0) + 1), by, at: Date.now(), change }
  const answered = new Promise<void>((done, failed) => answers.set(entry.id, { done, failed }))
  answered.catch(() => {})
  const stored = note(entry)
  entries.set([...entries.get(), entry])
  const kept = await write('changes', entry.id, entry).then(() => true, () => false)
  stored()
  if (!online.get() && !kept) {
    void drop(entry.id)
    answers.delete(entry.id)
    throw new Error('This device has no room to keep that. Connect to the hub and try again.')
  }
  try {
    if (!online.get()) return 'kept'
    void send()
    let stop = () => {}
    const gaveUp = new Promise<'kept'>((resolve) => {
      // No answer yet: find out whether that is just the hub being slow.
      const check = setTimeout(() => void probe(), 3000)
      const timer = setTimeout(() => resolve('kept'), 8000)
      const unwatch = online.watch(() => { if (!online.get()) resolve('kept') })
      stop = () => { clearTimeout(check); clearTimeout(timer); unwatch() }
    })
    return await Promise.race([answered.then(() => 'sent' as const), gaveUp]).finally(() => stop())
  } finally { answers.delete(entry.id) }
}

/** For one-tap changes. Problems appear as a toast. Resolves to whether it worked. */
export const tap = (change: Change): Promise<boolean> => save(change).then(() => true, (error: Error) => { toast(error.message); return false })

let sending: Promise<void> | undefined
let more = false
/** Sends what is waiting, oldest first. Only one page on this device sends at a time. */
export function send(): Promise<void> {
  more = true
  sending ??= (async () => {
    try {
      while (more) {
        more = false
        await (navigator.locks ? navigator.locks.request('family-dash-send', sendAll) : sendAll())
      }
    } finally { sending = undefined }
  })()
  return sending
}

async function sendAll(): Promise<void> {
  // Another window may have sent some of these already, or be holding ones this window has not seen.
  const stored = await readAll<Entry>('changes').catch(() => null)
  if (stored) {
    const sent = new Set(stored.filter((e) => e.sent).map((e) => e.id))
    const known = new Set(entries.get().map((e) => e.id))
    const extra = stored.filter((e) => !known.has(e.id))
    for (const id of sent) if (!sentAt.has(id)) sentAt.set(id, Date.now())
    if (extra.length || sent.size) entries.set([...entries.get().map((e) => (sent.has(e.id) ? { ...e, sent: true } : e)), ...extra].sort((a, b) => a.seq - b.seq))
  }
  for (;;) {
    const me = signedIn()?.id
    const entry = entries.get().find((e) => e.by === me && !e.sent)
    if (!entry) return
    const { method, path, body, topics, goneIsFine } = toRequest(entry.change)
    try {
      const reply = await api<{ ids?: Record<string, string> }>(method, path, body, 15_000, {
        'x-change-id': entry.id, 'x-change-by': entry.by, 'x-change-age': String(Math.max(0, Date.now() - entry.at)),
      })
      await finish(entry, reply?.ids)
      affected(topics)
      answers.get(entry.id)?.done()
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0
      // Out of reach, signed out or still busy with it: keep it and try again later.
      if ([0, 401, 425, 429, 503].includes(status)) return
      if (status >= 500 && (entry.tries ?? 0) < 20) {
        update({ ...entry, tries: (entry.tries ?? 0) + 1 })
        return
      }
      if (status === 404 && goneIsFine) {
        await finish(entry)
        affected(topics)
        answers.get(entry.id)?.done()
        continue
      }
      const { message } = error as Error
      const waiting = answers.get(entry.id)
      const c = entry.change
      if (!waiting && status === 409 && c.do === 'addDose' && !c.confirmed) {
        // It has already been given, so the log must have it. Whoever recorded it needs to know it was too close.
        const kept = { ...entry, change: { ...c, confirmed: true } }
        update(kept)
        await write('changes', entry.id, kept).catch(() => {})
        setProblems([...problems.get(), { id: entry.id, by: entry.by, text: `${c.name} has been recorded. ${message}` }])
        continue
      }
      await drop(entry.id)
      affected(topics)
      if (waiting) waiting.failed(error as Error)
      else setProblems([...problems.get(), { id: entry.id, by: entry.by, text: `“${nameOf(c)}” was not saved. ${message}` }])
    }
  }
}

/** Marks a change as sent. It stays on screen until the hub's own data shows it, so nothing flickers. */
async function finish(entry: Entry, ids: Record<string, string> = {}): Promise<void> {
  // The hub may already have had this item under another id. Later changes to it must use that one.
  const rename = Object.entries(ids)
  const next = entries.get().map((e) => {
    const change = rename.reduce((c, [from, to]) => (JSON.stringify(c).includes(from) ? (JSON.parse(JSON.stringify(c).replaceAll(from, to)) as Change) : c), e.change)
    return e.id === entry.id ? { ...e, change, sent: true } : change === e.change ? e : { ...e, change }
  })
  const before = new Map(entries.get().map((e) => [e.id, e]))
  entries.set(next)
  sentAt.set(entry.id, Date.now())
  await Promise.all(next.filter((e) => before.get(e.id) !== e).map((e) => write('changes', e.id, e).catch(() => {})))
}

/** Forgets sent changes once every screen's data has been read again since. */
function prune(): void {
  for (const e of entries.get()) {
    if (!e.sent) continue
    const queries = affected.queries(toRequest(e.change).topics)
    if (queries.every((q) => q.state.dataUpdatedAt >= (sentAt.get(e.id) ?? 0))) { sentAt.delete(e.id); void drop(e.id) }
  }
}

/** Before leaving a profile: gives waiting changes a last chance. Resolves to whether all of them are sent. */
export async function settle(): Promise<boolean> {
  await send()
  const me = signedIn()?.id
  return !entries.get().some((e) => e.by === me && !e.sent)
}
