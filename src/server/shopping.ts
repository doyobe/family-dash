import { z } from 'zod'
import { AISLES, addQty, guessAisle, nameKey, parseIngredient, parseItem, sameItem, splitItems } from '../shared/shopping.ts'
import type { ShoppingData } from '../shared/types.ts'
import { type Ctx, HttpError, idOf, madeAt, notFound, zNewId, zText } from './context.ts'
import { type Row, newId } from './db.ts'

/** Adds one or more items ("milk, 2x bread"). An item already on the list is updated, not repeated. */
export function addItems(ctx: Ctx, text: string, storeId: string | null, memberId: string | null, ids: string[] = []): Put[] {
  const items = splitItems(text).slice(0, 50).map((raw) => parseItem(raw.slice(0, 200)))
  if (!items.length) throw new HttpError(400, 'Type something to add')
  if (storeId && !ctx.db.get('SELECT 1 FROM stores WHERE id = ?', storeId)) throw notFound()
  const added = ctx.db.tx(() => items.map((item, i) => put(ctx, item, storeId, memberId, (_old, qty) => qty, ids[i])))
  ctx.hub.publish('shopping')
  return added
}

/** Adds recipe lines on top of what is already on the list. Call inside a transaction. */
export const addIngredients = (ctx: Ctx, lines: string[], memberId: string | null = null): string[] =>
  lines.map((line) => put(ctx, parseIngredient(line), null, memberId, addQty).name)

/** Puts one thing on the list, unless it is there already. Call inside a transaction. */
export const addOne = (ctx: Ctx, name: string, memberId: string | null, id?: string) => put(ctx, { name, qty: '' }, null, memberId, (old) => old, id)

/** Call inside a transaction. Uses the shop called Pharmacy if there still is one. */
export function addToPharmacy(ctx: Ctx, name: string, memberId: string | null): void {
  const store = ctx.db.get("SELECT id FROM stores WHERE name LIKE '%pharmacy%' OR name LIKE '%chemist%' ORDER BY sort")?.id ?? null
  put(ctx, { name, qty: '' }, store, memberId, (old) => old)
}

interface Put { name: string; id: string }
/** Tells a device which of the ids it chose ended up as something already listed. */
export const idMap = (ids: (string | undefined)[], put: { id: string }[]) =>
  Object.fromEntries(ids.flatMap((id, i) => (id && put[i] && put[i].id !== id ? [[id, put[i].id]] : [])))

function put({ db, now }: Ctx, { name, qty }: { name: string; qty: string }, storeId: string | null, memberId: string | null, merge: (old: string, qty: string) => string, id: string = newId()): Put {
  const key = nameKey(name)
  const known = db.get('SELECT * FROM shopping_history WHERE name_key = ?', key)
  const store: string = storeId ?? known?.store_id ?? db.get('SELECT id FROM stores ORDER BY sort, name')!.id
  const aisle = known?.aisle ?? guessAisle(name)
  const open = db.all('SELECT id, name, qty FROM shopping_items WHERE store_id = ? AND checked_at IS NULL', store).find((i) => sameItem(i.name, name))
  if (open) {
    if (qty) db.update('shopping_items', open.id, { qty: merge(open.qty, qty) })
    return { name, id: open.id }
  } else {
    db.insert('shopping_items', { id, store_id: store, name, qty, aisle, added_by: memberId, created_at: now().toISOString() })
    db.run(`INSERT INTO shopping_history VALUES (?, ?, ?, ?, 1) ON CONFLICT (name_key) DO UPDATE SET
      name = excluded.name, store_id = excluded.store_id, times = times + 1`, key, name, aisle, store)
  }
  return { name, id }
}

export function registerShopping(ctx: Ctx): void {
  const { app, db, hub } = ctx

  app.get('/api/shopping', { config: { access: 'view' } }, async (): Promise<ShoppingData> => ({
    stores: db.all('SELECT id, name FROM stores ORDER BY sort, name') as Row[] as ShoppingData['stores'],
    items: db.all('SELECT * FROM shopping_items ORDER BY created_at, name').map((r) => ({
      id: r.id, storeId: r.store_id, name: r.name, qty: r.qty, aisle: r.aisle, checked: !!r.checked_at, addedBy: r.added_by,
    })),
    suggestions: db.all('SELECT name, aisle, store_id FROM shopping_history ORDER BY times DESC, name LIMIT 200')
      .map((r) => ({ name: r.name, aisle: r.aisle, storeId: r.store_id })),
  }))

  app.post('/api/shopping', { config: { access: 'contribute' } }, async (req) => {
    const { text, storeId, ids } = z.object({ text: zText(2000), storeId: z.string().nullable().default(null), ids: z.array(zNewId).max(50).default([]) }).parse(req.body)
    const added = addItems(ctx, text, storeId, req.session!.memberId, ids)
    return { added: added.map((a) => a.name), ids: idMap(ids, added) }
  })

  app.patch('/api/shopping/:id', { config: { access: 'contribute' } }, async (req) => {
    const id = idOf(req.params)
    const body = z.object({ name: zText(), qty: z.string().trim().max(40), aisle: z.enum(AISLES), checked: z.boolean() }).partial().parse(req.body)
    db.tx(() => {
      const found = db.update('shopping_items', id, {
        name: body.name, qty: body.qty, aisle: body.aisle,
        checked_at: body.checked === undefined ? undefined : body.checked ? madeAt(ctx, req).toISOString() : null,
      })
      if (!found) throw notFound()
      // Remember a corrected aisle for next time.
      if (body.aisle) {
        const item = db.get('SELECT * FROM shopping_items WHERE id = ?', id)!
        db.run('INSERT INTO shopping_history VALUES (?, ?, ?, ?, 1) ON CONFLICT (name_key) DO UPDATE SET aisle = excluded.aisle', nameKey(item.name), item.name, item.aisle, item.store_id)
      }
    })
    hub.publish('shopping')
    return { ok: true }
  })

  app.delete('/api/shopping/:id', { config: { access: 'contribute' } }, async (req) => {
    if (!db.run('DELETE FROM shopping_items WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('shopping')
    return { ok: true }
  })
  app.post('/api/shopping/clear', { config: { access: 'contribute' } }, async (req) => {
    // The ones on screen, so things ticked on another device since then stay.
    const { storeId, ids } = z.object({ storeId: z.string(), ids: z.array(z.string()).max(1000).optional() }).parse(req.body)
    db.run(`DELETE FROM shopping_items WHERE store_id = ? AND checked_at IS NOT NULL AND (? IS NULL OR id IN (SELECT value FROM json_each(?)))`,
      storeId, ids ? 1 : null, JSON.stringify(ids ?? []))
    hub.publish('shopping')
    return { ok: true }
  })

  app.post('/api/stores', async (req) => {
    const { name } = z.object({ name: zText(40) }).parse(req.body)
    const id = newId()
    db.insert('stores', { id, name, sort: db.get('SELECT coalesce(max(sort), 0) + 1 n FROM stores')!.n })
    hub.publish('shopping')
    return { id }
  })
  app.delete('/api/stores/:id', async (req) => {
    if (db.get('SELECT count(*) n FROM stores')!.n === 1) throw new HttpError(400, 'Keep at least one shop')
    if (!db.run('DELETE FROM stores WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('shopping')
    return { ok: true }
  })
}
