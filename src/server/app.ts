import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { ZodError } from 'zod'
import { registerAssistant } from './assistant.ts'
import { registerAuth } from './auth.ts'
import { registerBackup } from './backup.ts'
import { CalendarService, registerCalendar } from './calendar.ts'
import { registerChanges } from './changes.ts'
import type { Config } from './config.ts'
import type { Ctx } from './context.ts'
import { Db } from './db.ts'
import { registerHome } from './home.ts'
import { registerMeals } from './meals.ts'
import { registerMedicines } from './medicines.ts'
import type { fetchPage } from './page.ts'
import { registerPantry } from './pantry.ts'
import { Hub } from './realtime.ts'
import { registerShopping } from './shopping.ts'
import { registerTasks } from './tasks.ts'

const CSP = [
  "default-src 'self'", "img-src 'self' data:", "style-src 'self'", "script-src 'self'", "connect-src 'self'",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ')

export interface AppOptions { config: Config; setupCode: string; now?: () => Date; fetcher?: typeof fetch; pageFetcher?: typeof fetchPage; log?: boolean }

export async function createApp({ config, setupCode, now = () => new Date(), fetcher = fetch, pageFetcher, log = false }: AppOptions) {
  // Per-request logs stay off so sign-in codes in URLs are never written down.
  const app: FastifyInstance = Fastify({ logger: log, disableRequestLogging: true, trustProxy: config.trustProxy, bodyLimit: 256 * 1024 })
  const db = new Db(join(config.dataDir, 'family.db'))
  const hub = new Hub()
  const calendar = new CalendarService({ db, hub, config, now, fetcher, log: app.log })
  const ctx: Ctx = { app, db, hub, config, calendar, now }

  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ error: error.issues[0]?.message ?? 'Check what you entered' })
    if (/FOREIGN KEY/.test(error.message)) return reply.code(400).send({ error: 'That refers to something that no longer exists' })
    if (/UNIQUE constraint/.test(error.message)) return reply.code(409).send({ error: 'That has already been added' })
    const status = error.statusCode ?? 500
    if (status >= 500) req.log.error(error)
    return reply.code(status).send({ error: status === 500 ? 'Something went wrong on the server' : error.message })
  })
  app.addHook('onSend', async (req, reply) => {
    reply.headers({
      'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    })
    // The name lets devices tell the hub's own answers from Cloudflare's.
    if (req.url.startsWith('/api/')) reply.headers({ 'cache-control': 'no-store', 'x-family-dash': '1' })
  })

  await app.register(cookie)
  registerAuth(ctx, setupCode, fetcher)
  registerChanges(ctx)
  registerCalendar(ctx)
  registerShopping(ctx)
  registerTasks(ctx)
  registerMeals(ctx)
  registerPantry(ctx)
  registerAssistant(ctx, fetcher, pageFetcher)
  registerMedicines(ctx)
  registerHome(ctx, fetcher)
  const backups = registerBackup(ctx)

  app.get('/api/live', { config: { access: 'view' } }, (req, reply) => {
    reply.hijack()
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
    hub.add(reply.raw, req.session!.id)
  })
  app.get('/api/health', { config: { access: 'public' } }, async () => { db.get('SELECT 1'); return { ok: true } })

  const dist = resolve(import.meta.dirname, '../../dist')
  if (existsSync(dist)) {
    await app.register(fastifyStatic, {
      root: dist, cacheControl: false,
      setHeaders: (reply, path) => { reply.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache') },
    })
  }
  app.setNotFoundHandler((req, reply) => {
    const isPage = req.method === 'GET' && !req.url.startsWith('/api/') && !/\.\w+$/.test(req.url.split('?')[0]!)
    if (isPage && existsSync(dist)) return reply.sendFile('index.html')
    return reply.code(404).send({ error: 'Not found' })
  })

  let stop: (() => void)[] = []
  app.addHook('onClose', async () => { stop.forEach((fn) => fn()); hub.close(); db.raw.close() })
  // End live streams first, otherwise shutdown waits for every open screen.
  app.addHook('preClose', async () => hub.drop())
  return { app, db, calendar, start: () => { stop = [calendar.startPolling(), backups.start()] } }
}
