import type { FastifyInstance, FastifyRequest } from 'fastify'
import { DateTime } from 'luxon'
import { z } from 'zod'
import type { DisplaySettings, Settings, Viewer } from '../shared/types.ts'
import type { Config } from './config.ts'
import { type Db, newId } from './db.ts'
import type { Hub } from './realtime.ts'
import type { CalendarService } from './calendar.ts'

/**
 * Who may call a route. Any /api route that does not say is adults only.
 * public: anyone · device: signed-in device, no profile yet · view: any profile
 * contribute: adults, children and wall displays · adult: adults
 */
export type Access = 'public' | 'device' | 'view' | 'contribute' | 'adult'

export interface Session { id: string; memberId: string | null; role: Viewer['role'] | null; display: DisplaySettings | null }

declare module 'fastify' {
  interface FastifyContextConfig { access?: Access; apiToken?: boolean }
  interface FastifyRequest { session: Session | null }
}

export interface Ctx { app: FastifyInstance; db: Db; hub: Hub; config: Config; calendar: CalendarService; now: () => Date }

export class HttpError extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode }
}
export const notFound = () => new HttpError(404, 'That no longer exists. It may have been removed on another device.')

export function getSettings(db: Db): Settings {
  const num = (key: string) => { const v = db.setting(key); return v === null ? null : Number(v) }
  return {
    householdName: db.setting('householdName') ?? 'Home', timezone: db.setting('timezone') ?? 'Europe/London',
    place: db.setting('place'), lat: num('lat'), lon: num('lon'),
  }
}
export const localNow = ({ db, now }: Pick<Ctx, 'db' | 'now'>) => DateTime.fromJSDate(now(), { zone: getSettings(db).timezone })
export const today = (ctx: Pick<Ctx, 'db' | 'now'>) => localNow(ctx).toISODate()!

/** When a change was made. A device that was offline says how long ago that was, which works even if its clock is wrong. */
export function madeAt({ now }: Pick<Ctx, 'now'>, req: FastifyRequest): Date {
  const age = Number(req.headers['x-change-age'] ?? 0)
  return new Date(now().getTime() - (age > 0 ? Math.min(age, 90 * 86_400_000) : 0))
}

// Validators shared by several routes.
export const zText = (max = 200) => z.string().trim().min(1, 'This cannot be empty').max(max)
export const zNotes = z.string().trim().max(5000)
export const zDate = z.iso.date()
export const zId = z.string().min(1).max(200)
/** New things can arrive with an id chosen by the device, so it can keep working with them before they are sent. */
export const zNewId = z.uuid().default(() => newId())
export const idOf = (params: unknown) => z.object({ id: zId }).parse(params).id
