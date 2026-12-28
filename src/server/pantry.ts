import { z } from 'zod'
import { sameItem } from '../shared/shopping.ts'
import { PLACES, type PantryItem, STOCK } from '../shared/types.ts'
import { type Ctx, idOf, notFound, zText } from './context.ts'
import { type Db, newId } from './db.ts'
import { addOne } from './shopping.ts'

export const listPantry = (db: Db): PantryItem[] =>
  db.all('SELECT * FROM pantry ORDER BY name COLLATE NOCASE').map((r) => ({ id: r.id, name: r.name, place: r.place, stock: r.stock }))

export function registerPantry(ctx: Ctx): void {
  const { app, db, hub } = ctx
  const contribute = { config: { access: 'contribute' } } as const
  const zItem = z.object({ name: zText(80), place: z.enum(PLACES) })

  app.get('/api/pantry', { config: { access: 'view' } }, async () => listPantry(db))

  /** Something already listed goes back to being in stock, rather than appearing twice. */
  app.post('/api/pantry', contribute, async (req) => {
    const { items } = z.object({ items: z.array(zItem).min(1).max(100) }).parse(req.body)
    db.tx(() => {
      for (const { name, place } of items) {
        const known = listPantry(db).find((p) => sameItem(p.name, name))
        if (known) db.update('pantry', known.id, { place, stock: 'in' })
        else db.insert('pantry', { id: newId(), name, place, stock: 'in' })
      }
    })
    hub.publish('pantry')
    return { ok: true }
  })

  /** Goes on the shopping list when it first runs low. */
  app.patch('/api/pantry/:id', contribute, async (req) => {
    const id = idOf(req.params)
    const body = zItem.extend({ stock: z.enum(STOCK) }).partial().parse(req.body)
    const listed = db.tx(() => {
      const before = db.get('SELECT * FROM pantry WHERE id = ?', id)
      if (!before) throw notFound()
      db.update('pantry', id, body)
      if (before.stock !== 'in' || !body.stock || body.stock === 'in') return false
      addOne(ctx, body.name ?? before.name, req.session!.memberId)
      return true
    })
    hub.publish('pantry')
    if (listed) hub.publish('shopping')
    return { listed }
  })
  app.delete('/api/pantry/:id', contribute, async (req) => {
    if (!db.run('DELETE FROM pantry WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('pantry')
    return { ok: true }
  })
}
