import { createHash } from 'node:crypto'
import { DateTime } from 'luxon'
import type { Config } from './config.ts'
import { HttpError } from './context.ts'
import { randomToken } from './crypto.ts'

const API = 'https://www.googleapis.com/calendar/v3'
const SCOPES = ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly']

export interface GoogleCalendar { id: string; summary: string; summaryOverride?: string; primary?: boolean; accessRole: string }
interface GoogleTime { date?: string | null; dateTime?: string | null; timeZone?: string }
export interface GoogleEvent {
  id: string; status: string; summary?: string; location?: string; description?: string
  start?: GoogleTime; end?: GoogleTime; recurringEventId?: string; eventType?: string
}
export interface EventWrite { summary: string; location: string; description: string; start: GoogleTime; end: GoogleTime; recurrence?: string[] }

export class GoogleError extends HttpError {
  readonly googleStatus: number
  constructor(googleStatus: number, message: string) { super(502, message); this.googleStatus = googleStatus }
}

/** A thin wrapper over the few Google endpoints we use. */
export class Google {
  readonly #config: NonNullable<Config['google']>
  readonly #fetch: typeof fetch
  #access = new Map<string, { token: string; expires: number }>()

  constructor(config: NonNullable<Config['google']>, fetcher: typeof fetch) { this.#config = config; this.#fetch = fetcher }

  startUrl(): { url: string; state: string; verifier: string } {
    const state = randomToken()
    const verifier = randomToken()
    const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: this.#config.clientId, redirect_uri: this.#config.redirectUri, response_type: 'code', scope: SCOPES.join(' '),
      access_type: 'offline', prompt: 'consent', state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })}`
    return { url, state, verifier }
  }

  async exchange(code: string, verifier: string): Promise<string> {
    const data = await this.#token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: this.#config.redirectUri })
    if (!data.refresh_token) throw new GoogleError(400, 'Google did not grant lasting access. Try connecting again.')
    if (!SCOPES.every((s) => String(data.scope ?? '').split(' ').includes(s))) {
      throw new GoogleError(403, 'Both calendar permissions need to be ticked on the Google screen. Try connecting again.')
    }
    return data.refresh_token
  }

  async calendars(refreshToken: string): Promise<GoogleCalendar[]> {
    const items: GoogleCalendar[] = []
    let pageToken: string | undefined
    do {
      const page = await this.#call(refreshToken, 'GET', `/users/me/calendarList?${new URLSearchParams({ maxResults: '250', ...(pageToken && { pageToken }) })}`)
      items.push(...(page.items ?? []))
      pageToken = page.nextPageToken
    } while (pageToken)
    return items
  }

  /** Changes since the sync token, or everything in the window when there is none. */
  async events(refreshToken: string, calendarId: string, sync: { token: string } | { from: string; to: string }): Promise<{ events: GoogleEvent[]; syncToken: string }> {
    const events: GoogleEvent[] = []
    let pageToken: string | undefined
    for (;;) {
      const page = await this.#call(refreshToken, 'GET', `/calendars/${encodeURIComponent(calendarId)}/events?${new URLSearchParams({
        singleEvents: 'true', maxResults: '2500',
        ...('token' in sync ? { syncToken: sync.token } : { timeMin: sync.from, timeMax: sync.to }),
        ...(pageToken && { pageToken }),
      })}`)
      events.push(...(page.items ?? []))
      if (!page.nextPageToken) return { events, syncToken: page.nextSyncToken }
      pageToken = page.nextPageToken
    }
  }

  create(refreshToken: string, calendarId: string, event: EventWrite) {
    return this.#call(refreshToken, 'POST', `/calendars/${encodeURIComponent(calendarId)}/events`, event)
  }
  patch(refreshToken: string, calendarId: string, eventId: string, event: EventWrite) {
    return this.#call(refreshToken, 'PATCH', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, event)
  }
  async remove(refreshToken: string, calendarId: string, eventId: string): Promise<void> {
    try {
      await this.#call(refreshToken, 'DELETE', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`)
    } catch (error) {
      // Already deleted on Google's side is the outcome we wanted.
      if (!(error instanceof GoogleError && [404, 410].includes(error.googleStatus))) throw error
    }
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.#request('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: refreshToken }) })
  }

  async #accessToken(refreshToken: string): Promise<string> {
    const cached = this.#access.get(refreshToken)
    if (cached && cached.expires > Date.now()) return cached.token
    const data = await this.#token({ grant_type: 'refresh_token', refresh_token: refreshToken })
    this.#access.set(refreshToken, { token: data.access_token, expires: Date.now() + (data.expires_in - 60) * 1000 })
    return data.access_token
  }

  async #token(params: Record<string, string>): Promise<any> {
    const res = await this.#request('https://oauth2.googleapis.com/token', {
      method: 'POST', body: new URLSearchParams({ client_id: this.#config.clientId, client_secret: this.#config.clientSecret, ...params }),
    })
    const data: any = await res.json().catch(() => ({}))
    if (res.ok) return data
    if (data.error === 'invalid_grant') throw new GoogleError(401, 'Google access has expired or was removed. Connect this account again.')
    throw new GoogleError(res.status, `Google sign-in failed (${data.error ?? res.status})`)
  }

  async #call(refreshToken: string, method: string, path: string, body?: unknown): Promise<any> {
    const res = await this.#request(API + path, {
      method, headers: { authorization: `Bearer ${await this.#accessToken(refreshToken)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (res.status === 204) return null
    const data: any = await res.json().catch(() => ({}))
    if (!res.ok) throw new GoogleError(res.status, `Google Calendar said: ${data.error?.message ?? res.status}`)
    return data
  }

  async #request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.#fetch(url, { ...init, signal: AbortSignal.timeout(20_000) })
    } catch {
      throw new GoogleError(0, 'Could not reach Google. Check the server’s internet connection.')
    }
  }
}

/** Our stored form: UTC instants for timed events, plain dates for all-day ones. */
export const fromGoogleTime = (t: GoogleTime) => t.date ?? DateTime.fromISO(t.dateTime!, { setZone: true }).toUTC().toISO()!
