import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { DISPLAY, MEMBER_COLOURS, ROLES, TEXT_SIZES, type AuthState, type Device, type Member, type ApiToken } from '../shared/types.ts'
import { type Access, type Ctx, HttpError, type Session, getSettings, idOf, notFound, zText } from './context.ts'
import { type Db, type Row, newId } from './db.ts'
import { hashSecret, randomToken, sha256, verifySecret } from './crypto.ts'

const COOKIE = 'fd_session'
const SESSION_DAYS = 90
const DAY = 86_400_000

const zPin = z.string().regex(/^\d{4,12}$/, 'Use 4 to 12 digits for the PIN')
const zPassword = z.string().min(12, 'Use at least 12 characters for the household password').max(200)
const zTimezone = z.string().refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false } }, 'Unknown time zone')

const toMember = (r: Row): Member => ({ id: r.id, name: r.name, colour: r.colour, role: r.role, hasPin: !!r.pin_hash })
export const listMembers = (db: Db) => db.all('SELECT * FROM members ORDER BY sort, name').map(toMember)

/** Five wrong attempts lock that key for 15 minutes. Attempts count before checking, so parallel guesses gain nothing. */
class Throttle {
  #tries = new Map<string, { count: number; until: number }>()
  readonly #now: () => Date
  constructor(now: () => Date) { this.#now = now }
  attempt(key: string): void {
    const now = this.#now().getTime()
    for (const [k, v] of this.#tries) if (v.until <= now) this.#tries.delete(k)
    const entry = this.#tries.get(key) ?? { count: 0, until: now + 15 * 60_000 }
    if (entry.count >= 5) throw new HttpError(429, 'Too many wrong attempts. Try again in 15 minutes.')
    entry.count++
    this.#tries.set(key, entry)
  }
  clear(key: string): void { this.#tries.delete(key) }
}

const RANK: Record<Access, number> = { public: 0, device: 1, view: 2, contribute: 3, adult: 4 }
const rankOf = (s: Session | null) => (!s ? 0 : s.role === null ? 1 : { guest: 2, child: 3, display: 3, adult: 4 }[s.role])

export function registerAuth(ctx: Ctx, setupCode: string): void {
  const { app, db, hub, now } = ctx
  const throttle = new Throttle(now)
  const isSetUp = () => db.setting('passwordHash') !== null

  app.decorateRequest('session', null)

  app.addHook('onRequest', async (req) => {
    if (!req.routeOptions.url?.startsWith('/api/')) return
    const { access = 'adult', apiToken = false } = req.routeOptions.config

    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
    if (apiToken && bearer) {
      const row = db.get('SELECT t.id, t.member_id, m.role FROM api_tokens t JOIN members m ON m.id = t.member_id WHERE token_hash = ?', sha256(bearer))
      if (!row) throw new HttpError(401, 'That API token is not valid')
      db.run('UPDATE api_tokens SET last_used = ? WHERE id = ?', now().toISOString(), row.id)
      req.session = { id: `token:${row.id}`, memberId: row.member_id, role: row.role, display: null }
    } else {
      req.session = readSession(req)
      // Another website cannot add a custom header to a request without our permission, which blocks CSRF.
      if (req.method !== 'GET' && req.headers['x-family-dash'] !== '1') throw new HttpError(403, 'Missing X-Family-Dash header')
    }
    if (rankOf(req.session) < RANK[access]) {
      if (!req.session) throw new HttpError(401, 'Please sign in')
      throw new HttpError(403, 'This profile is not allowed to do that')
    }
  })

  function readSession(req: FastifyRequest): Session | null {
    const token = req.cookies[COOKIE]
    if (!token) return null
    const row = db.get('SELECT s.id, s.member_id, s.last_seen, s.display, m.role FROM sessions s LEFT JOIN members m ON m.id = s.member_id WHERE token_hash = ?', sha256(token))
    if (!row) return null
    const idle = now().getTime() - Date.parse(row.last_seen)
    if (idle > SESSION_DAYS * DAY) { db.run('DELETE FROM sessions WHERE id = ?', row.id); return null }
    if (idle > 60_000) db.run('UPDATE sessions SET last_seen = ? WHERE id = ?', now().toISOString(), row.id)
    // Nobody in particular, until someone picks their own profile on it.
    return { id: row.id, memberId: row.member_id, role: row.role ?? (row.display ? 'display' : null), display: row.display && JSON.parse(row.display) }
  }

  function startSession(req: FastifyRequest, reply: FastifyReply, memberId: string | null): void {
    const token = randomToken()
    const at = now().toISOString()
    db.insert('sessions', { id: newId(), token_hash: sha256(token), member_id: memberId, label: describeDevice(req.headers['user-agent']), created_at: at, last_seen: at })
    // Browsers cap cookies at 400 days; the 90-day idle limit is enforced above.
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https', maxAge: 400 * 86_400 })
  }

  app.get('/api/auth', { config: { access: 'public' } }, async (req): Promise<AuthState> => {
    if (!isSetUp()) return { state: 'setup' }
    if (!req.session) return { state: 'login' }
    const me = listMembers(db).find((m) => m.id === req.session!.memberId)
    const { display } = req.session
    return me || display ? { state: 'ready', me: me ?? DISPLAY, settings: getSettings(db), display } : { state: 'profile', members: listMembers(db) }
  })

  app.post('/api/auth/setup', { config: { access: 'public' } }, async (req, reply) => {
    const body = z.object({
      code: z.string(), householdName: zText(60), password: zPassword, name: zText(40), pin: zPin, timezone: zTimezone,
    }).parse(req.body)
    if (isSetUp()) throw new HttpError(409, 'This hub has already been set up')
    throttle.attempt(`setup:${req.ip}`)
    if (sha256(body.code.trim().toUpperCase()) !== sha256(setupCode)) throw new HttpError(403, 'That setup code is not right. It is printed in the server log.')
    const [passwordHash, pinHash] = await Promise.all([hashSecret(body.password), hashSecret(body.pin)])
    const memberId = newId()
    db.tx(() => {
      if (isSetUp()) throw new HttpError(409, 'This hub has already been set up')
      db.setSetting('passwordHash', passwordHash)
      db.setSetting('householdName', body.householdName)
      db.setSetting('timezone', body.timezone)
      db.insert('members', { id: memberId, name: body.name, colour: MEMBER_COLOURS[0], role: 'adult', pin_hash: pinHash })
      seed(db)
    })
    startSession(req, reply, memberId)
    return { ok: true }
  })

  app.post('/api/auth/login', { config: { access: 'public' } }, async (req, reply) => {
    const { password } = z.object({ password: z.string().max(200) }).parse(req.body)
    const hash = db.setting('passwordHash')
    if (!hash) throw new HttpError(409, 'This hub has not been set up yet')
    throttle.attempt(`login:${req.ip}`)
    if (!(await verifySecret(password, hash))) throw new HttpError(403, 'That is not the household password')
    throttle.clear(`login:${req.ip}`)
    startSession(req, reply, null)
    return { ok: true }
  })

  app.post('/api/auth/profile', { config: { access: 'device' } }, async (req) => {
    const { memberId, pin } = z.object({ memberId: z.string(), pin: z.string().max(12).optional() }).parse(req.body)
    const row = db.get('SELECT * FROM members WHERE id = ?', memberId)
    if (!row) throw notFound()
    if (row.pin_hash) {
      throttle.attempt(`pin:${memberId}`)
      if (!(await verifySecret(pin ?? '', row.pin_hash))) throw new HttpError(403, 'That PIN is not right')
      throttle.clear(`pin:${memberId}`)
    }
    db.run('UPDATE sessions SET member_id = ? WHERE id = ?', memberId, req.session!.id)
    hub.drop(req.session!.id)
    return { ok: true }
  })

  app.post('/api/auth/leave-profile', { config: { access: 'device' } }, async (req) => {
    db.run('UPDATE sessions SET member_id = NULL WHERE id = ?', req.session!.id)
    hub.drop(req.session!.id)
    return { ok: true }
  })

  app.post('/api/auth/logout', { config: { access: 'device' } }, async (req, reply) => {
    db.run('DELETE FROM sessions WHERE id = ?', req.session!.id)
    hub.drop(req.session!.id)
    reply.clearCookie(COOKIE, { path: '/' })
    return { ok: true }
  })

  app.post('/api/auth/password', async (req) => {
    const { current, password } = z.object({ current: z.string().max(200), password: zPassword }).parse(req.body)
    throttle.attempt(`login:${req.ip}`)
    if (!(await verifySecret(current, db.setting('passwordHash')!))) throw new HttpError(403, 'The current password is not right')
    throttle.clear(`login:${req.ip}`)
    db.setSetting('passwordHash', await hashSecret(password))
    db.run('DELETE FROM sessions WHERE id <> ?', req.session!.id)
    hub.drop()
    return { ok: true }
  })

  // ---- Family members

  app.get('/api/members', { config: { access: 'view' } }, async () => listMembers(db))

  const zMember = z.object({
    name: zText(40), colour: z.enum(MEMBER_COLOURS), role: z.enum(ROLES), pin: zPin.nullable().optional(),
  })
  const adultCount = () => db.get("SELECT count(*) n FROM members WHERE role = 'adult'")!.n as number

  app.post('/api/members', async (req) => {
    const { pin, ...body } = zMember.parse(req.body)
    if (body.role === 'adult' && !pin) throw new HttpError(400, 'Adult profiles need a PIN')
    const id = newId()
    db.insert('members', { id, ...body, pin_hash: pin ? await hashSecret(pin) : null, sort: listMembers(db).length })
    hub.publish('members')
    return { id }
  })

  app.patch('/api/members/:id', async (req) => {
    const id = idOf(req.params)
    const { pin, ...body } = zMember.partial().parse(req.body)
    const pinHash = pin ? await hashSecret(pin) : pin
    db.tx(() => {
      if (!db.update('members', id, { ...body, pin_hash: pinHash })) throw notFound()
      if (!adultCount()) throw new HttpError(400, 'Keep at least one adult')
      const after = db.get('SELECT role, pin_hash FROM members WHERE id = ?', id)!
      if (after.role === 'adult' && !after.pin_hash) throw new HttpError(400, 'Adult profiles need a PIN')
      // A new PIN or role must not leave devices signed in under the old one.
      if (pin !== undefined || body.role) db.run('UPDATE sessions SET member_id = NULL WHERE member_id = ? AND id <> ?', id, req.session!.id)
    })
    hub.publish('members')
    hub.drop()
    return { ok: true }
  })

  app.delete('/api/members/:id', async (req) => {
    const id = idOf(req.params)
    if (id === req.session!.memberId) throw new HttpError(400, 'Switch to another adult profile before removing this one')
    db.tx(() => {
      if (!db.run('DELETE FROM members WHERE id = ?', id)) throw notFound()
      // Rotations hold a list of ids, so foreign keys cannot tidy them up.
      for (const chore of db.all('SELECT id, rotation, turn FROM chores')) {
        const old: string[] = JSON.parse(chore.rotation)
        const at = old.indexOf(id)
        if (at < 0) continue
        const rotation = old.filter((m) => m !== id)
        const turn = rotation.length ? (at < chore.turn ? chore.turn - 1 : chore.turn) % rotation.length : 0
        db.update('chores', chore.id, { rotation: JSON.stringify(rotation), turn })
      }
    })
    for (const topic of ['members', 'tasks', 'calendar'] as const) hub.publish(topic)
    hub.drop()
    return { ok: true }
  })

  // ---- Signed-in devices and API tokens

  app.get('/api/devices', async (req): Promise<Device[]> =>
    db.all('SELECT * FROM sessions ORDER BY last_seen DESC').map((r) => ({
      id: r.id, label: r.label, lastSeen: r.last_seen, memberId: r.member_id, current: r.id === req.session!.id, display: r.display && JSON.parse(r.display),
    })))

  /** Only an adult can make a device a wall display, because it then shows the household without anyone's PIN. */
  app.patch('/api/devices/:id', async (req) => {
    const id = idOf(req.params)
    const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time')
    const { display } = z.object({
      display: z.object({ textSize: z.enum(TEXT_SIZES), dim: z.object({ from: zTime, to: zTime }).nullable() }).nullable(),
    }).parse(req.body)
    const before = db.get('SELECT display FROM sessions WHERE id = ?', id)
    if (!before) throw notFound()
    const isNew = display && !before.display
    db.update('sessions', id, { display: display && JSON.stringify(display), ...(isNew && { member_id: null }) })
    hub.publish('settings')
    // Being set up or taken down changes what the device may see.
    if (isNew || !display) hub.drop(id)
    return { ok: true }
  })

  app.delete('/api/devices/:id', async (req) => {
    const id = idOf(req.params)
    if (!db.run('DELETE FROM sessions WHERE id = ?', id)) throw notFound()
    hub.drop(id)
    return { ok: true }
  })

  app.get('/api/tokens', async (): Promise<ApiToken[]> =>
    db.all('SELECT * FROM api_tokens ORDER BY label').map((r) => ({ id: r.id, label: r.label, memberId: r.member_id, lastUsed: r.last_used })))

  app.post('/api/tokens', async (req) => {
    const { label, memberId } = z.object({ label: zText(60), memberId: z.string() }).parse(req.body)
    if (!db.get('SELECT 1 FROM members WHERE id = ?', memberId)) throw notFound()
    const token = `fd_${randomToken()}`
    db.insert('api_tokens', { id: newId(), token_hash: sha256(token), member_id: memberId, label })
    return { token }
  })

  app.delete('/api/tokens/:id', async (req) => {
    if (!db.run('DELETE FROM api_tokens WHERE id = ?', idOf(req.params))) throw notFound()
    return { ok: true }
  })
}

function describeDevice(agent = ''): string {
  const device = /iPhone|iPad|Android|Macintosh|Windows|CrOS|Linux/.exec(agent)?.[0] ?? 'Unknown device'
  const browser = /Edg|Firefox|CriOS|Chrome|Safari/.exec(agent)?.[0]
  const names: Record<string, string> = { Macintosh: 'Mac', CrOS: 'Chromebook', Edg: 'Edge', CriOS: 'Chrome' }
  return [names[device] ?? device, browser && (names[browser] ?? browser)].filter(Boolean).join(' · ')
}

function seed(db: Db): void {
  db.insert('calendars', { id: newId(), name: 'Household', category: 'family' })
  const stores = ['Supermarket', 'Hardware', 'Pharmacy'].map((name, sort) => ({ id: newId(), name, sort }))
  stores.forEach((s) => db.insert('stores', s))
  const staples = [['Milk', 'Dairy & eggs'], ['Bread', 'Bakery'], ['Eggs', 'Dairy & eggs'], ['Loo roll', 'Household'], ['Butter', 'Dairy & eggs'], ['Bananas', 'Produce']] as const
  for (const [name, aisle] of staples) db.insert('shopping_history', { name_key: name.toLowerCase(), name, aisle, store_id: stores[0]!.id })
}
