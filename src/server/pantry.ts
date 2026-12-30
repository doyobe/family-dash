import { z } from 'zod'
import { sameItem } from '../shared/shopping.ts'
import { PLACES, type PantryItem, STOCK } from '../shared/types.ts'
import { type Ctx, idOf, notFound, zNewId, zText } from './context.ts'
import type { Db } from './db.ts'
import { addOne, idMap } from './shopping.ts'

export const listPantry = (db: Db): PantryItem[] =>
  db.all('SELECT * FROM pantry ORDER BY name COLLATE NOCASE').map((r) => ({ id: r.id, name: r.name, place: r.place, stock: r.stock }))

export function registerPantry(ctx: Ctx): void {
  const { app, db, hub } = ctx
  const contribute = { config: { access: 'contribute' } } as const
  const zItem = z.object({ name: zText(80), place: z.enum(PLACES) })

  app.get('/api/pantry', { config: { access: 'view' } }, async () => listPantry(db))

  /** Something already listed goes back to being in stock, rather than appearing twice. */
  app.post('/api/pantry', contribute, async (req) => {
    const { items } = z.object({ items: z.array(zItem.extend({ id: zNewId })).min(1).max(100) }).parse(req.body)
    const saved = db.tx(() => items.map(({ id, name, place }) => {
      const known = listPantry(db).find((p) => sameItem(p.name, name))
      if (known) db.update('pantry', known.id, { place, stock: 'in' })
      else db.insert('pantry', { id, name, place, stock: 'in' })
      return known ?? { id }
    }))
    hub.publish('pantry')
    return { ids: idMap(items.map((i) => i.id), saved) }
  })

  /** Goes on the shopping list when it first runs low. */
  app.patch('/api/pantry/:id', contribute, async (req) => {
    const id = idOf(req.params)
    const { itemId, ...body } = zItem.extend({ stock: z.enum(STOCK), itemId: z.uuid() }).partial().parse(req.body)
    const listed = db.tx(() => {
      const before = db.get('SELECT * FROM pantry WHERE id = ?', id)
      if (!before) throw notFound()
      db.update('pantry', id, body)
      if (before.stock !== 'in' || !body.stock || body.stock === 'in') return null
      return addOne(ctx, body.name ?? before.name, req.session!.memberId, itemId)
    })
    hub.publish('pantry')
    if (listed) hub.publish('shopping')
    return { listed: !!listed, ids: listed ? idMap([itemId], [listed]) : {} }
  })
  app.delete('/api/pantry/:id', contribute, async (req) => {
    if (!db.run('DELETE FROM pantry WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('pantry')
    return { ok: true }
  })
}
