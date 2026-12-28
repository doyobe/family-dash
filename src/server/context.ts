import type { FastifyInstance } from 'fastify'
import { DateTime } from 'luxon'
import { z } from 'zod'
import type { Role, Settings } from '../shared/types.ts'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import type { Hub } from './realtime.ts'
import type { CalendarService } from './calendar.ts'

/**
 * Who may call a route. Any /api route that does not say is adults only.
 * public: anyone · device: signed-in device, no profile yet · view: any profile
 * contribute: adults and children · adult: adults
 */
export type Access = 'public' | 'device' | 'view' | 'contribute' | 'adult'

export interface Session { id: string; memberId: string | null; role: Role | null }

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

// Validators shared by several routes.
export const zText = (max = 200) => z.string().trim().min(1, 'This cannot be empty').max(max)
export const zNotes = z.string().trim().max(5000)
export const zDate = z.iso.date()
export const zId = z.string().min(1).max(200)
export const idOf = (params: unknown) => z.object({ id: zId }).parse(params).id
