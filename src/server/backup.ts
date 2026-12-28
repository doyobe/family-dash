import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { type Ctx, localNow, notFound } from './context.ts'
import type { Db, Row } from './db.ts'

const KEEP = 14

/** Household data only. Password, PIN, session and token hashes and Google credentials are never exported. */
const TABLES: Record<string, string> = {
  members: 'SELECT id, name, colour, role FROM members',
  settings: "SELECT key, value FROM settings WHERE key <> 'passwordHash'",
  calendars: 'SELECT id, name, google_id, member_id, category, adults_only, enabled FROM calendars',
  events: 'SELECT * FROM events', stores: 'SELECT * FROM stores', shopping_items: 'SELECT * FROM shopping_items',
  shopping_history: 'SELECT * FROM shopping_history', tasks: 'SELECT * FROM tasks', subtasks: 'SELECT * FROM subtasks',
  chores: 'SELECT * FROM chores', chore_log: 'SELECT * FROM chore_log', notes: 'SELECT * FROM notes',
  countdowns: 'SELECT * FROM countdowns', dinners: 'SELECT * FROM dinners', recipes: 'SELECT * FROM recipes', pantry: 'SELECT * FROM pantry',
  medicines: 'SELECT * FROM medicines', doses: 'SELECT * FROM doses',
}

export function toCsv(rows: Row[]): string {
  if (!rows.length) return ''
  const cell = (v: unknown) => {
    let s = v === null ? '' : String(v)
    // Stops a spreadsheet running text such as "=HYPERLINK(...)" as a formula.
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }
  const keys = Object.keys(rows[0]!)
  return [keys.join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\r\n') + '\r\n'
}

/** A consistent copy taken while the app runs. Written under a temporary name so a half-finished file is never mistaken for a backup. */
export function backUp(db: Db, dir: string, date: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, `family-${date}.db`)
  const partial = `${path}.partial`
  rmSync(partial, { force: true })
  db.raw.prepare('VACUUM INTO ?').run(partial)
  renameSync(partial, path)
  const old = readdirSync(dir).filter((f) => /^family-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -KEEP)
  for (const file of old) rmSync(join(dir, file))
  return path
}

export function registerBackup(ctx: Ctx): { start: () => () => void } {
  const { app, db, config } = ctx
  const dir = join(config.dataDir, 'backups')
  const day = () => localNow(ctx).toISODate()!

  app.get('/api/backups', async () => {
    try {
      return readdirSync(dir).filter((f) => f.endsWith('.db')).sort().reverse().map((name) => ({ name, size: statSync(join(dir, name)).size }))
    } catch { return [] }
  })
  app.post('/api/backups', async () => { backUp(db, dir, day()); return { ok: true } })

  app.get('/api/export', async (_req, reply) => {
    reply.header('content-disposition', `attachment; filename="family-dash-${day()}.json"`)
    return { exportedAt: ctx.now().toISOString(), ...Object.fromEntries(Object.entries(TABLES).map(([k, sql]) => [k, db.all(sql)])) }
  })
  app.get('/api/export/:table', async (req, reply) => {
    const { table } = z.object({ table: z.string() }).parse(req.params)
    if (!Object.hasOwn(TABLES, table)) throw notFound()
    reply.header('content-disposition', `attachment; filename="${table}-${day()}.csv"`).type('text/csv; charset=utf-8')
    return `\uFEFF${toCsv(db.all(TABLES[table]!))}`
  })

  return {
    start() {
      const check = () => {
        try {
          const done = readdirSync(dir, { withFileTypes: true }).some((f) => f.name === `family-${day()}.db`)
          if (done) return
        } catch { /* no backups folder yet */ }
        try { backUp(db, dir, day()) } catch (error) { app.log.error(error, 'Backup failed') }
      }
      check()
      const timer = setInterval(check, 60 * 60_000)
      return () => clearInterval(timer)
    },
  }
}
