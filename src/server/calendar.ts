import type { FastifyBaseLogger } from 'fastify'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { CATEGORIES, FREQS, type CalEvent, type CalendarInfo, type GoogleAccount, type Repeat } from '../shared/types.ts'
import { addDays, occurrences, toRRule } from '../shared/dates.ts'
import type { Config } from './config.ts'
import { type Ctx, HttpError, getSettings, idOf, localNow, notFound, zDate, zNotes, zText } from './context.ts'
import { decrypt, encrypt } from './crypto.ts'
import { type Db, type Row, flag, newId } from './db.ts'
import { Google, GoogleError, type EventWrite, type GoogleEvent, fromGoogleTime } from './google.ts'
import type { Hub } from './realtime.ts'

const SYNC_EVERY = 2 * 60_000
/** Google's sync token keeps the date window it was made with, so start afresh daily to move the window on. */
const FULL_SYNC_EVERY = 24 * 60 * 60_000

const zLocal = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Enter a date and time')
const eventFields = {
  title: zText(), location: z.string().trim().max(500).default(''), notes: zNotes.default(''),
  /** Only used for events kept in the hub. */
  memberId: z.string().nullable().optional(),
}
/** Times arrive as household wall-clock time; all-day ends are the last day, inclusive. */
const zEvent = z.discriminatedUnion('allDay', [
  z.object({ ...eventFields, allDay: z.literal(true), start: zDate, end: zDate }),
  z.object({ ...eventFields, allDay: z.literal(false), start: zLocal, end: zLocal }),
])
const zRepeat = z.object({ freq: z.enum(FREQS), interval: z.number().int().min(1).max(99), until: zDate.nullable().optional() })
type EventInput = z.infer<typeof zEvent>

export class CalendarService {
  readonly db: Db
  readonly hub: Hub
  readonly google: Google | null
  readonly #key: Buffer
  readonly #now: () => Date
  readonly #log: FastifyBaseLogger
  #queues = new Map<string, Promise<unknown>>()

  constructor(deps: { db: Db; hub: Hub; config: Config; now: () => Date; fetcher: typeof fetch; log: FastifyBaseLogger }) {
    this.db = deps.db; this.hub = deps.hub; this.#now = deps.now; this.#key = deps.config.secretKey; this.#log = deps.log
    this.google = deps.config.google && new Google(deps.config.google, deps.fetcher)
  }

  /** Events touching [from, to), both household dates. */
  events(from: string, to: string, adult: boolean): CalEvent[] {
    const zone = getSettings(this.db).timezone
    const start = DateTime.fromISO(from, { zone })
    const end = DateTime.fromISO(to, { zone })
    const [startUtc, endUtc] = [start.toUTC().toISO()!, end.toUTC().toISO()!]
    const rows = this.db.all(`
      SELECT e.*, coalesce(e.member_id, c.member_id) AS owner_id, c.category, c.writable, c.account_id FROM events e JOIN calendars c ON c.id = e.calendar_id
      WHERE c.enabled = 1 AND (c.adults_only = 0 OR ?) AND (
        (e.repeat IS NOT NULL AND e.start < ?) OR
        (e.repeat IS NULL AND e.all_day = 1 AND e.start < ? AND e."end" > ?) OR
        (e.repeat IS NULL AND e.all_day = 0 AND e.start < ? AND (e."end" > ? OR e.start >= ?)))`,
      adult ? 1 : 0, endUtc, to, from, endUtc, startUtc, startUtc)

    const out: CalEvent[] = []
    for (const r of rows) {
      const base: CalEvent = {
        id: r.id, calendarId: r.calendar_id, title: r.title, location: r.location, notes: r.notes, allDay: !!r.all_day,
        start: r.start, end: r.end, memberId: r.owner_id, category: r.category, source: r.account_id ? 'google' : 'local',
        recurring: !!(r.repeat || r.series_id), occurrence: null, editable: !!r.writable, clash: false,
      }
      if (!r.repeat) { out.push(base); continue }
      const skipped: string[] = JSON.parse(r.skipped)
      const first = DateTime.fromISO(r.start, { zone })
      const length = DateTime.fromISO(r.end, { zone }).diff(first, r.all_day ? 'days' : 'milliseconds')
      for (const at of occurrences(first, JSON.parse(r.repeat), end)) {
        const until = at.plus(length)
        const occurrence = at.toISODate()!
        if ((until <= start && at < start) || skipped.includes(occurrence)) continue
        const iso = (d: DateTime) => (r.all_day ? d.toISODate()! : d.toUTC().toISO()!)
        out.push({ ...base, start: iso(at), end: iso(until), occurrence })
      }
    }
    markClashes(out)
    return out.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title))
  }

  calendars(adult: boolean): CalendarInfo[] {
    return this.db.all('SELECT * FROM calendars WHERE adults_only = 0 OR ? ORDER BY account_id IS NOT NULL, name', adult ? 1 : 0).map((r) => ({
      id: r.id, name: r.name, source: r.account_id ? 'google' : 'local', accountId: r.account_id, memberId: r.member_id,
      category: r.category, adultsOnly: !!r.adults_only, writable: !!r.writable, enabled: !!r.enabled,
      syncedAt: r.synced_at, lastError: r.last_error,
    }))
  }

  // ---- Editing. Google is the source of truth: write there first, then read the result back.

  async create(calendarId: string, input: EventInput, repeat: Repeat | null): Promise<void> {
    const cal = this.#calendar(calendarId)
    const times = this.#times(input)
    if (cal.account_id) {
      const zone = getSettings(this.db).timezone
      await this.#google().create(this.#token(cal.account_id), cal.google_id, {
        ...this.#body(input, times), ...(repeat && { recurrence: [toRRule(repeat, input.allDay, zone)] }),
      })
      await this.sync(calendarId)
    } else {
      this.db.insert('events', { id: newId(), calendar_id: calendarId, ...this.#row(input, times), member_id: input.memberId ?? null, repeat: repeat && JSON.stringify(repeat) })
    }
    this.hub.publish('calendar')
  }

  /** Changes one Google event, or a whole hub-held series (a series keeps its first date and repeat rule). */
  async update(id: string, input: EventInput, occurrence: string | null): Promise<void> {
    const event = this.#event(id)
    const cal = this.#calendar(event.calendar_id)
    if (cal.account_id) {
      const body = this.#body(input, this.#times(input))
      // A patch merges, so clear the other form when switching between all-day and timed.
      const clear = input.allDay ? { dateTime: null } : { date: null }
      await this.#google().patch(this.#token(cal.account_id), cal.google_id, event.google_id, {
        ...body, start: { ...body.start, ...clear }, end: { ...body.end, ...clear },
      })
      await this.sync(cal.id)
    } else {
      let moved = input
      if (event.repeat && occurrence) {
        const zone = getSettings(this.db).timezone
        const first = DateTime.fromISO(event.start, { zone }).toISODate()!
        const shift = (value: string) => {
          const days = Math.round(DateTime.fromISO(first, { zone: 'utc' }).diff(DateTime.fromISO(occurrence, { zone: 'utc' }), 'days').days)
          return addDays(value.slice(0, 10), days) + value.slice(10)
        }
        moved = { ...input, start: shift(input.start), end: shift(input.end) } as EventInput
      }
      this.db.update('events', id, { ...this.#row(moved, this.#times(moved)), member_id: input.memberId })
    }
    this.hub.publish('calendar')
  }

  async remove(id: string, scope: 'one' | 'series', occurrence: string | null): Promise<void> {
    const event = this.#event(id)
    const cal = this.#calendar(event.calendar_id)
    if (cal.account_id) {
      const target = scope === 'series' && event.series_id ? event.series_id : event.google_id
      await this.#google().remove(this.#token(cal.account_id), cal.google_id, target)
      await this.sync(cal.id)
    } else if (event.repeat && scope === 'one' && occurrence) {
      this.db.update('events', id, { skipped: JSON.stringify([...JSON.parse(event.skipped), occurrence]) })
    } else {
      this.db.run('DELETE FROM events WHERE id = ?', id)
    }
    this.hub.publish('calendar')
  }

  #event(id: string): Row {
    const row = this.db.get('SELECT * FROM events WHERE id = ?', id)
    if (!row) throw notFound()
    return row
  }
  #calendar(id: string): Row {
    const row = this.db.get('SELECT * FROM calendars WHERE id = ?', id)
    if (!row) throw notFound()
    if (!row.writable) throw new HttpError(403, 'Google only lets you view this calendar')
    return row
  }
  #times(input: EventInput): { start: string; end: string } {
    if (input.allDay) {
      if (input.end < input.start) throw new HttpError(400, 'The end is before the start')
      return { start: input.start, end: addDays(input.end, 1) }
    }
    const zone = getSettings(this.db).timezone
    const [start, end] = [input.start, input.end].map((t) => DateTime.fromISO(t, { zone })) as [DateTime, DateTime]
    if (!start.isValid || !end.isValid) throw new HttpError(400, 'Enter a valid date and time')
    if (end < start) throw new HttpError(400, 'The end is before the start')
    return { start: start.toUTC().toISO()!, end: end.toUTC().toISO()! }
  }
  #row(input: EventInput, times: { start: string; end: string }) {
    return { title: input.title, location: input.location, notes: input.notes, all_day: input.allDay ? 1 : 0, ...times }
  }
  #body(input: EventInput, times: { start: string; end: string }): EventWrite {
    const timeZone = getSettings(this.db).timezone
    const at = (t: string) => (input.allDay ? { date: t } : { dateTime: t, timeZone })
    return { summary: input.title, location: input.location, description: input.notes, start: at(times.start), end: at(times.end) }
  }

  // ---- Google accounts

  #google(): Google {
    if (!this.google) throw new HttpError(400, 'Google Calendar is not configured on the server. See the README.')
    return this.google
  }
  #token(accountId: string): string {
    return decrypt(this.db.get('SELECT refresh_token FROM google_accounts WHERE id = ?', accountId)!.refresh_token, this.#key)
  }

  accounts(): GoogleAccount[] {
    return this.db.all('SELECT id, email, last_error FROM google_accounts ORDER BY email').map((r) => ({ id: r.id, email: r.email, lastError: r.last_error }))
  }

  async connect(code: string, verifier: string, memberId: string | null): Promise<void> {
    const refreshToken = await this.#google().exchange(code, verifier)
    const found = await this.#google().calendars(refreshToken)
    const email = found.find((c) => c.primary)?.id ?? 'Google account'
    const sealed = encrypt(refreshToken, this.#key)
    const id = this.db.tx(() => {
      const existing = this.db.get('SELECT id FROM google_accounts WHERE email = ?', email)
      const accountId: string = existing?.id ?? newId()
      if (existing) this.db.update('google_accounts', accountId, { refresh_token: sealed, last_error: null })
      else this.db.insert('google_accounts', { id: accountId, email, refresh_token: sealed })
      this.#saveCalendars(accountId, found, memberId)
      return accountId
    })
    this.hub.publish('calendar')
    void this.syncAccount(id)
  }

  /** New calendars start switched off, apart from the main one, so nothing private appears on the kitchen screen by surprise. */
  #saveCalendars(accountId: string, found: Awaited<ReturnType<Google['calendars']>>, memberId: string | null): void {
    const visible = found.filter((c) => c.accessRole !== 'freeBusyReader')
    for (const c of visible) {
      const writable = c.accessRole === 'owner' || c.accessRole === 'writer' ? 1 : 0
      const name = c.summaryOverride ?? c.summary
      const row = this.db.get('SELECT id FROM calendars WHERE account_id = ? AND google_id = ?', accountId, c.id)
      if (row) this.db.update('calendars', row.id, { name, writable })
      else this.db.insert('calendars', { id: newId(), account_id: accountId, google_id: c.id, name, writable, enabled: c.primary ? 1 : 0, member_id: memberId })
    }
    for (const row of this.db.all('SELECT id, google_id FROM calendars WHERE account_id = ?', accountId)) {
      if (!visible.some((c) => c.id === row.google_id)) this.db.run('DELETE FROM calendars WHERE id = ?', row.id)
    }
  }

  async disconnect(id: string): Promise<void> {
    if (!this.db.get('SELECT 1 FROM google_accounts WHERE id = ?', id)) throw notFound()
    try { await this.google?.revoke(this.#token(id)) } catch (error) { this.#log.warn(error, 'Could not revoke Google access') }
    this.db.run('DELETE FROM google_accounts WHERE id = ?', id)
    this.hub.publish('calendar')
  }

  // ---- Sync

  async syncAll(): Promise<void> {
    if (!this.google) return
    await Promise.all(this.accounts().map((a) => this.syncAccount(a.id)))
  }

  async syncAccount(id: string): Promise<void> {
    let error: string | null = null
    try {
      const found = await this.#google().calendars(this.#token(id))
      if (!this.db.get('SELECT 1 FROM google_accounts WHERE id = ?', id)) return
      this.db.tx(() => this.#saveCalendars(id, found, null))
      for (const cal of this.db.all('SELECT id FROM calendars WHERE account_id = ? AND enabled = 1', id)) await this.sync(cal.id)
    } catch (e) {
      error = message(e)
      this.#log.warn(e, 'Google account sync failed')
    }
    if (this.db.run('UPDATE google_accounts SET last_error = ? WHERE id = ? AND last_error IS NOT ?', error, id, error)) this.hub.publish('calendar')
  }

  /** Runs after any sync already under way, so a change just written to Google is always picked up. */
  sync(calendarId: string): Promise<void> {
    const next = (this.#queues.get(calendarId) ?? Promise.resolve()).then(() => this.#syncNow(calendarId))
    this.#queues.set(calendarId, next)
    void next.finally(() => { if (this.#queues.get(calendarId) === next) this.#queues.delete(calendarId) })
    return next
  }

  async #syncNow(calendarId: string): Promise<void> {
    const cal = this.db.get('SELECT * FROM calendars WHERE id = ? AND enabled = 1 AND account_id IS NOT NULL', calendarId)
    if (!cal) return
    const now = this.#now()
    let full = !cal.sync_token || now.getTime() - Date.parse(cal.full_synced_at) > FULL_SYNC_EVERY
    let changed = false
    let error: string | null = null
    try {
      const token = this.#token(cal.account_id)
      const window = { from: new Date(now.getTime() - 60 * 86_400_000).toISOString(), to: new Date(now.getTime() + 400 * 86_400_000).toISOString() }
      let result
      try {
        result = await this.#google().events(token, cal.google_id, full ? window : { token: cal.sync_token })
      } catch (e) {
        // 410 means Google has dropped our sync token.
        if (full || !(e instanceof GoogleError && e.googleStatus === 410)) throw e
        full = true
        result = await this.#google().events(token, cal.google_id, window)
      }
      const { events, syncToken } = result
      this.db.tx(() => {
        // Switched off or disconnected while we were waiting on Google.
        if (!this.db.get('SELECT 1 FROM calendars WHERE id = ? AND enabled = 1', calendarId)) return
        if (full) this.#removeMissing(calendarId, events)
        for (const e of events) this.#store(calendarId, e)
        this.db.update('calendars', calendarId, { sync_token: syncToken, ...(full && { full_synced_at: now.toISOString() }) })
      })
      changed = events.length > 0 || full
    } catch (e) {
      error = message(e)
      this.#log.warn(e, 'Google calendar sync failed')
    }
    this.db.update('calendars', calendarId, { last_error: error, ...(!error && { synced_at: now.toISOString() }) })
    if (changed || error !== cal.last_error) this.hub.publish('calendar')
  }

  #removeMissing(calendarId: string, events: GoogleEvent[]): void {
    const keep = new Set(events.map((e) => e.id))
    for (const row of this.db.all('SELECT id, google_id FROM events WHERE calendar_id = ?', calendarId)) {
      if (!keep.has(row.google_id)) this.db.run('DELETE FROM events WHERE id = ?', row.id)
    }
  }

  #store(calendarId: string, e: GoogleEvent): void {
    if (e.status === 'cancelled' || e.eventType === 'workingLocation' || !e.start || !e.end) {
      // A cancelled series arrives as its parent id, so clear its occurrences too.
      this.db.run('DELETE FROM events WHERE calendar_id = ? AND (google_id = ? OR series_id = ?)', calendarId, e.id, e.id)
      return
    }
    const row = {
      title: e.summary || '(No title)', location: e.location ?? '', notes: e.description ?? '', all_day: e.start.date ? 1 : 0,
      start: fromGoogleTime(e.start), end: fromGoogleTime(e.end), series_id: e.recurringEventId ?? null,
    }
    const existing = this.db.get('SELECT id FROM events WHERE calendar_id = ? AND google_id = ?', calendarId, e.id)
    if (existing) this.db.update('events', existing.id, row)
    else this.db.insert('events', { id: newId(), calendar_id: calendarId, google_id: e.id, ...row })
  }

  startPolling(): () => void {
    void this.syncAll()
    const timer = setInterval(() => void this.syncAll(), SYNC_EVERY)
    return () => clearInterval(timer)
  }
}

const message = (e: unknown) => (e instanceof HttpError ? e.message : 'Something went wrong while syncing')

function markClashes(events: CalEvent[]): void {
  const timed = events.filter((e) => !e.allDay && e.memberId)
  for (const a of timed) a.clash = timed.some((b) => a !== b && a.memberId === b.memberId && a.start < b.end && b.start < a.end)
}

export function registerCalendar(ctx: Ctx): void {
  const { app, db, hub, calendar } = ctx
  const pending = new Map<string, { verifier: string; session: string; expires: number }>()
  const isAdult = (role: string | null | undefined) => role === 'adult'

  app.get('/api/events', { config: { access: 'view' } }, async (req) => {
    const { from, to } = z.object({ from: zDate, to: zDate }).parse(req.query)
    if (to <= from || to > addDays(from, 100)) throw new HttpError(400, 'Ask for between 1 and 100 days')
    return calendar.events(from, to, isAdult(req.session?.role))
  })
  app.get('/api/calendars', { config: { access: 'view' } }, async (req) => calendar.calendars(isAdult(req.session?.role)))

  app.post('/api/events', async (req) => {
    const { calendarId, repeat } = z.object({ calendarId: z.string(), repeat: zRepeat.nullable().default(null) }).parse(req.body)
    await calendar.create(calendarId, zEvent.parse(req.body), repeat)
    return { ok: true }
  })
  const zOccurrence = z.object({ occurrence: zDate.nullable().default(null) })
  app.put('/api/events/:id', async (req) => {
    await calendar.update(idOf(req.params), zEvent.parse(req.body), zOccurrence.parse(req.body).occurrence)
    return { ok: true }
  })
  app.delete('/api/events/:id', async (req) => {
    const { scope, occurrence } = zOccurrence.extend({ scope: z.enum(['one', 'series']) }).parse(req.query)
    await calendar.remove(idOf(req.params), scope, occurrence)
    return { ok: true }
  })

  app.patch('/api/calendars/:id', async (req) => {
    const id = idOf(req.params)
    const body = z.object({ memberId: z.string().nullable(), category: z.enum(CATEGORIES), adultsOnly: z.boolean(), enabled: z.boolean() }).partial().parse(req.body)
    if (!db.update('calendars', id, { member_id: body.memberId, category: body.category, adults_only: flag(body.adultsOnly), enabled: flag(body.enabled) })) throw notFound()
    if (body.enabled === false && db.get('SELECT 1 FROM calendars WHERE id = ? AND account_id IS NOT NULL', id)) {
      db.run('DELETE FROM events WHERE calendar_id = ?', id)
      db.update('calendars', id, { sync_token: null })
    }
    if (body.enabled) void calendar.sync(id)
    hub.publish('calendar')
    return { ok: true }
  })

  app.get('/api/google', async () => ({ configured: !!calendar.google, accounts: calendar.accounts() }))
  app.post('/api/google/start', async (req) => {
    if (!calendar.google) throw new HttpError(400, 'Google Calendar is not configured on the server. See the README.')
    const { url, state, verifier } = calendar.google.startUrl()
    for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k)
    pending.set(state, { verifier, session: req.session!.id, expires: Date.now() + 10 * 60_000 })
    return { url }
  })
  app.get('/api/google/callback', async (req, reply) => {
    const { state, code } = z.object({ state: z.string(), code: z.string().optional() }).parse(req.query)
    const flow = pending.get(state)
    pending.delete(state)
    if (!flow || flow.session !== req.session!.id || flow.expires < Date.now()) return reply.redirect('/settings?google=expired')
    if (!code) return reply.redirect('/settings?google=cancelled')
    try {
      await calendar.connect(code, flow.verifier, req.session!.memberId)
      return reply.redirect('/settings?google=connected')
    } catch (error) {
      req.log.warn(error, 'Google connection failed')
      return reply.redirect('/settings?google=failed')
    }
  })
  app.post('/api/google/sync', async () => { await calendar.syncAll(); return { ok: true } })
  app.delete('/api/google/:id', async (req) => { await calendar.disconnect(idOf(req.params)); return { ok: true } })
}

export const agenda = (ctx: Ctx, adult: boolean): CalEvent[] => {
  const date = localNow(ctx).toISODate()!
  return ctx.calendar.events(date, addDays(date, 1), adult)
}
