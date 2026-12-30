import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { createApp } from '../src/server/app.ts'

export const PASSWORD = 'correct horse battery'
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Stands in for Google Calendar: holds events and hands out changes by sync token, like the real one. */
export class FakeGoogle {
  events = new Map<string, any>()
  changes: any[] = []
  calls: string[] = []
  expireToken = false
  #id = 0
  /** What Gemini was sent, and what it answers with next. */
  asked: any[] = []
  /** Cloudflare Access's public signing keys. */
  accessKeys: object[] = []
  answer: { status?: number; json?: unknown; raw?: unknown } = {}

  put(event: any) {
    const full = { id: `g${++this.#id}`, status: 'confirmed', ...event }
    this.events.set(full.id, full)
    this.changes.push(full)
    return full
  }
  fetch = (async (input: any, init: any = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    if (url.hostname === 'oak.cloudflareaccess.com' && url.pathname === '/cdn-cgi/access/certs') return json({ keys: this.accessKeys })
    if (url.hostname === 'api.open-meteo.com') return json({}, 500)
    if (url.hostname === 'generativelanguage.googleapis.com') {
      this.asked.push({ headers: init.headers, ...JSON.parse(init.body) })
      const { status = 200, json: data, raw } = this.answer
      return json(raw ?? { status: 'completed', steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: JSON.stringify(data) }] }] }, status)
    }
    if (url.pathname === '/token') {
      return json({ access_token: 'at', refresh_token: 'refresh-secret', expires_in: 3600, scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly' })
    }
    if (url.pathname.endsWith('/calendarList')) {
      return json({ items: [
        { id: 'alex@example.com', summary: 'Alex', primary: true, accessRole: 'owner' },
        { id: 'work', summary: 'Work', accessRole: 'reader' },
      ] })
    }
    this.calls.push(`${method} ${url.pathname.split('/events')[1] || '/'}`)
    if (method === 'GET') {
      const token = url.searchParams.get('syncToken')
      if (token && this.expireToken) { this.expireToken = false; return json({ error: { message: 'gone' } }, 410) }
      const items = token ? this.changes.slice(Number(token)) : [...this.events.values()]
      return json({ items, nextSyncToken: String(this.changes.length) })
    }
    const id = url.pathname.split('/events/')[1]
    if (method === 'POST') return json(this.put(JSON.parse(init.body)))
    const found = this.events.get(id!)
    if (!found) return json({ error: { message: 'Not Found' } }, 404)
    if (method === 'PATCH') { Object.assign(found, JSON.parse(init.body)); this.changes.push(found); return json(found) }
    this.events.delete(id!)
    this.changes.push({ id, status: 'cancelled' })
    return new Response(null, { status: 204 })
  }) as typeof fetch
}

export async function hub(t: TestContext, at = '2027-03-10T09:00:00Z', gemini: { apiKey: string; model: string } | null = { apiKey: 'gemini-key', model: 'test-model' }, access: { team: string; audience: string } | null = null) {
  const dataDir = mkdtempSync(join(tmpdir(), 'family-dash-'))
  const google = new FakeGoogle()
  const time = { now: new Date(at) }
  const { app, db, calendar } = await createApp({
    config: {
      host: '127.0.0.1', port: 0, dataDir, publicUrl: 'http://localhost', trustProxy: 'loopback', secretKey: Buffer.alloc(32, 7),
      gemini, access,
      google: { clientId: 'id', clientSecret: 'secret', redirectUri: 'http://localhost/api/google/callback' },
    },
    setupCode: 'SETUPCODE1', now: () => time.now, fetcher: google.fetch,
    pageFetcher: async (url) => `<html><nav>Menu</nav><p>Page at ${url}</p><li>2 eggs</li></html>`,
  })
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true }) })

  const device = () => {
    let cookie = ''
    return async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = { 'x-family-dash': '1' }) => {
      const res = await app.inject({ method, url, payload, headers: { ...headers, ...(cookie && { cookie }) } })
      const set = res.cookies[0]
      if (set) cookie = `${set.name}=${set.value}`
      return { status: res.statusCode, headers: res.headers, text: res.body, body: res.headers['content-type']?.includes('json') ? res.json() : null }
    }
  }
  const adult = device()
  const setup = await adult('POST', '/api/auth/setup', { code: 'setupcode1', householdName: 'Test house', password: PASSWORD, name: 'Alex', pin: '1234', timezone: 'Europe/London' })
  if (setup.status !== 200) throw new Error(setup.text)
  const me: string = (await adult('GET', '/api/auth')).body.me.id
  /** A new device signed in as a new member with this role. */
  const as = async (role: 'child' | 'guest') => {
    const { id } = (await adult('POST', '/api/members', { name: role, colour: '#2f6fde', role })).body
    const call = device()
    await call('POST', '/api/auth/login', { password: PASSWORD })
    await call('POST', '/api/auth/profile', { memberId: id })
    return { id: id as string, call }
  }
  return { app, db, calendar, google, time, adult, me, as, device, dataDir }
}
