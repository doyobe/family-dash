import { z } from 'zod'
import { addDays, daysBetween, nextOccurrence, parseTaskText } from '../shared/dates.ts'
import type { Countdown, Dinner, Note, Today } from '../shared/types.ts'
import { agenda } from './calendar.ts'
import { type Ctx, HttpError, getSettings, idOf, notFound, today, zDate, zText } from './context.ts'
import { flag, newId } from './db.ts'
import { addItems } from './shopping.ts'
import { addTask, listChores, listTasks } from './tasks.ts'
import { createWeather } from './weather.ts'

export function registerHome(ctx: Ctx, fetcher: typeof fetch): void {
  const { app, db, hub, now } = ctx
  const weather = createWeather(ctx, fetcher)

  const notes = (adult: boolean): Note[] =>
    db.all('SELECT * FROM notes WHERE (adults_only = 0 OR ?) AND (expires_on IS NULL OR expires_on >= ?) ORDER BY created_at DESC', adult ? 1 : 0, today(ctx))
      .map((r) => ({ id: r.id, body: r.body, adultsOnly: !!r.adults_only, expiresOn: r.expires_on, createdBy: r.created_by }))

  const countdowns = (): Countdown[] => {
    const day = today(ctx)
    return db.all('SELECT * FROM countdowns').map((r) => {
      const nextDate = r.yearly && r.date < day ? nextOccurrence(r.date, 'YEARLY', 1, addDays(day, -1)) : r.date
      return { id: r.id, title: r.title, date: r.date, yearly: !!r.yearly, nextDate, days: daysBetween(day, nextDate) }
    }).filter((c) => c.days >= 0).sort((a, b) => a.days - b.days)
  }

  const dinner = (date: string): Dinner | null => {
    const r = db.get('SELECT * FROM dinners WHERE date = ?', date)
    return r ? { date: r.date, title: r.title, prep: r.prep, recipeUrl: r.recipe_url } : null
  }

  app.get('/api/today', { config: { access: 'view' } }, async (req): Promise<Today> => {
    const adult = req.session!.role === 'adult'
    const date = today(ctx)
    return {
      date, events: agenda(ctx, adult), dinner: dinner(date), notes: notes(adult), countdowns: countdowns(), weather: weather.current(),
      tasks: listTasks(ctx).filter((t) => !t.doneAt && t.due && t.due <= date),
      chores: listChores(ctx).filter((c) => c.nextDue <= date),
    }
  })

  const zNote = z.object({ body: zText(1000), adultsOnly: z.boolean().default(false), expiresOn: zDate.nullable().default(null) })
  app.post('/api/notes', async (req) => {
    const body = zNote.parse(req.body)
    addNote(ctx, body.body, req.session!.memberId, body.adultsOnly, body.expiresOn)
    return { ok: true }
  })
  app.patch('/api/notes/:id', async (req) => {
    const body = zNote.parse(req.body)
    if (!db.update('notes', idOf(req.params), { body: body.body, adults_only: flag(body.adultsOnly), expires_on: body.expiresOn })) throw notFound()
    hub.publish('home')
    return { ok: true }
  })
  app.delete('/api/notes/:id', async (req) => {
    if (!db.run('DELETE FROM notes WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('home')
    return { ok: true }
  })

  app.post('/api/countdowns', async (req) => {
    const body = z.object({ title: zText(80), date: zDate, yearly: z.boolean().default(false) }).parse(req.body)
    db.insert('countdowns', { id: newId(), title: body.title, date: body.date, yearly: body.yearly ? 1 : 0 })
    hub.publish('home')
    return { ok: true }
  })
  app.delete('/api/countdowns/:id', async (req) => {
    if (!db.run('DELETE FROM countdowns WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('home')
    return { ok: true }
  })

  app.put('/api/dinners/:date', async (req) => {
    const date = z.object({ date: zDate }).parse(req.params).date
    const body = z.object({
      title: z.string().trim().max(120), prep: z.string().trim().max(500).default(''),
      // http(s) only, because this becomes a link that people tap.
      recipeUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/, error: 'Enter a full web address starting with https://' })]).default(''),
    }).parse(req.body)
    if (body.title) {
      db.run('INSERT INTO dinners VALUES (?, ?, ?, ?) ON CONFLICT (date) DO UPDATE SET title = excluded.title, prep = excluded.prep, recipe_url = excluded.recipe_url', date, body.title, body.prep, body.recipeUrl)
    } else db.run('DELETE FROM dinners WHERE date = ?', date)
    hub.publish('home')
    return { ok: true }
  })

  app.get('/api/places', async (req) => weather.search(z.object({ q: zText(80) }).parse(req.query).q))
  app.patch('/api/settings', async (req) => {
    const body = z.object({
      householdName: zText(60), place: z.string().max(100).nullable(), lat: z.number().min(-90).max(90).nullable(), lon: z.number().min(-180).max(180).nullable(),
    }).partial().parse(req.body)
    db.tx(() => { for (const [k, v] of Object.entries(body)) db.setSetting(k, v === null ? null : String(v)) })
    hub.publish('settings')
    hub.publish('home')
    return getSettings(db)
  })

  /** For iPhone Shortcuts and similar. Uses an API token from Settings, or a normal signed-in session. */
  app.post('/api/capture', { config: { access: 'contribute', apiToken: true } }, async (req) => {
    const { text, type } = z.object({ text: zText(2000), type: z.enum(['shopping', 'task', 'note']).default('shopping') }).parse(req.body)
    const { memberId, role } = req.session!
    if (type === 'shopping') return { message: `Added ${addItems(ctx, text, null, memberId).join(', ')} to the shopping list` }
    if (role !== 'adult') throw new HttpError(403, 'This profile can only add shopping')
    if (type === 'note') { addNote(ctx, zText(1000).parse(text), memberId); return { message: 'Pinned to the noticeboard' } }
    const { title, due } = parseTaskText(zText().parse(text), today(ctx))
    addTask(ctx, { title, due, assigneeId: memberId })
    return { message: `Added “${title}” to your to-dos${due ? `, due ${due}` : ''}` }
  })

  function addNote({ db, hub }: Ctx, body: string, memberId: string | null, adultsOnly = false, expiresOn: string | null = null) {
    db.insert('notes', { id: newId(), body, adults_only: adultsOnly ? 1 : 0, expires_on: expiresOn, created_by: memberId, created_at: now().toISOString() })
    hub.publish('home')
  }
}

