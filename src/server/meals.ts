import { z } from 'zod'
import { addDays } from '../shared/dates.ts'
import type { Dinner, Recipe } from '../shared/types.ts'
import { type Ctx, HttpError, idOf, notFound, zDate, zNewId, zNotes, zText } from './context.ts'
import { type Db, newId } from './db.ts'
import { addIngredients } from './shopping.ts'

// http(s) only, because these become links that people tap.
const zUrl = z.union([z.literal(''), z.url({ protocol: /^https?$/, error: 'Enter a full web address starting with https://' })]).default('')

/** Dinners planned in [from, to). */
export const listDinners = (db: Db, from: string, to: string): Dinner[] =>
  db.all(`SELECT d.*, r.url FROM dinners d LEFT JOIN recipes r ON r.id = d.recipe_id WHERE d.date >= ? AND d.date < ? ORDER BY d.date`, from, to).map((r) => ({
    date: r.date, title: r.title, prep: r.prep, recipeUrl: r.recipe_url || r.url || '', recipeId: r.recipe_id, shopped: !!r.shopped,
  }))

export function registerMeals(ctx: Ctx): void {
  const { app, db, hub } = ctx

  app.get('/api/dinners', { config: { access: 'view' } }, async (req) => {
    const { from, to } = z.object({ from: zDate, to: zDate }).parse(req.query)
    if (to <= from || to > addDays(from, 100)) throw new HttpError(400, 'Ask for between 1 and 100 days')
    return listDinners(db, from, to)
  })

  app.put('/api/dinners/:date', async (req) => {
    const { date } = z.object({ date: zDate }).parse(req.params)
    const body = z.object({
      title: z.string().trim().max(120), prep: z.string().trim().max(500).default(''), recipeUrl: zUrl, recipeId: z.string().nullable().default(null),
    }).parse(req.body)
    if (body.title) {
      // A different meal has not been shopped for yet.
      db.run(`INSERT INTO dinners (date, title, prep, recipe_url, recipe_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT (date) DO UPDATE SET
        shopped = CASE WHEN recipe_id IS excluded.recipe_id THEN shopped ELSE 0 END,
        title = excluded.title, prep = excluded.prep, recipe_url = excluded.recipe_url, recipe_id = excluded.recipe_id`,
      date, body.title, body.prep, body.recipeUrl, body.recipeId)
    } else db.run('DELETE FROM dinners WHERE date = ?', date)
    hub.publish('home')
    return { ok: true }
  })

  /** Puts the chosen ingredients on the shopping list and marks those dinners as shopped for. */
  app.post('/api/dinners/shop', async (req) => {
    const { dates, lines } = z.object({ dates: z.array(zDate).max(31), lines: z.array(zText()).max(300) }).parse(req.body)
    const added = db.tx(() => {
      for (const date of dates) db.run('UPDATE dinners SET shopped = 1 WHERE date = ?', date)
      return addIngredients(ctx, lines, req.session!.memberId)
    })
    hub.publish('shopping')
    hub.publish('home')
    return { added }
  })

  app.get('/api/recipes', { config: { access: 'view' } }, async (): Promise<Recipe[]> =>
    db.all('SELECT * FROM recipes ORDER BY title COLLATE NOCASE').map((r) => ({
      id: r.id, title: r.title, url: r.url, ingredients: r.ingredients.split('\n').filter(Boolean), method: r.method, prep: r.prep, minutes: r.minutes,
    })))

  const zRecipe = z.object({
    title: zText(120), url: zUrl, ingredients: z.array(z.string().trim().max(200)).max(100).default([]),
    method: z.string().trim().max(20_000).default(''), prep: zNotes.max(500).default(''),
    minutes: z.number().int().min(1).max(2880).nullable().default(null),
  }).transform((r) => ({ ...r, ingredients: r.ingredients.map((i) => i.replace(/\s+/g, ' ')).filter(Boolean).join('\n') }))

  app.post('/api/recipes', async (req) => {
    const { id } = z.object({ id: zNewId }).parse(req.body)
    db.insert('recipes', { id, ...zRecipe.parse(req.body) })
    hub.publish('meals')
    return { id }
  })
  /** Saves a set of approved suggestions: each becomes a recipe and that day's dinner. All or nothing. */
  app.post('/api/dinners/plan', async (req) => {
    const { meals } = z.object({ meals: z.array(z.object({ date: zDate, recipe: zRecipe })).min(1).max(7) }).parse(req.body)
    db.tx(() => {
      for (const { date, recipe } of meals) {
        const id = newId()
        db.insert('recipes', { id, ...recipe })
        db.run('INSERT OR REPLACE INTO dinners (date, title, prep, recipe_id) VALUES (?, ?, ?, ?)', date, recipe.title, recipe.prep, id)
      }
    })
    hub.publish('meals')
    hub.publish('home')
    return { ok: true }
  })
  app.put('/api/recipes/:id', async (req) => {
    if (!db.update('recipes', idOf(req.params), zRecipe.parse(req.body))) throw notFound()
    hub.publish('meals')
    return { ok: true }
  })
  app.delete('/api/recipes/:id', async (req) => {
    if (!db.run('DELETE FROM recipes WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('meals')
    return { ok: true }
  })
}
