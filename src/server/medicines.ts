import { z } from 'zod'
import { ingredientsOf, listOf, problemWith } from '../shared/doses.ts'
import { type Dose, type Medicine, type MedicinesData, STOCK } from '../shared/types.ts'
import { type Ctx, HttpError, idOf, madeAt, notFound, zDate, zNewId, zNotes, zText } from './context.ts'
import { type Row, newId } from './db.ts'
import { addToPharmacy } from './shopping.ts'

/** Longer than the longest gap allowed below, so every dose that matters is always looked at. */
const HISTORY = 14 * 86_400_000

const toMedicine = (r: Row): Medicine => ({
  id: r.id, name: r.name, ingredient: r.ingredient, dose: r.dose, gapHours: r.gap_hours, maxPerDay: r.max_per_day,
  tracked: !!r.tracked, stock: r.stock, expiresOn: r.expires_on, notes: r.notes,
})
const toDose = (r: Row): Dose => ({
  id: r.id, memberId: r.member_id, medicineId: r.medicine_id, name: r.name, ingredients: r.ingredients.split('\n'), dose: r.dose, at: r.at,
  givenBy: r.given_by, gapHours: r.gap_hours, maxPerDay: r.max_per_day,
})

/** Health details, so every route here is adults only, which is the default. */
export function registerMedicines(ctx: Ctx): void {
  const { app, db, hub, now } = ctx
  const since = () => new Date(now().getTime() - HISTORY).toISOString()

  app.get('/api/medicines', async (): Promise<MedicinesData> => ({
    medicines: db.all('SELECT * FROM medicines ORDER BY name COLLATE NOCASE').map(toMedicine),
    doses: db.all('SELECT * FROM doses WHERE at > ? ORDER BY at DESC', since()).map(toDose),
  }))

  const zMedicine = z.object({
    name: zText(80), ingredient: z.string().trim().max(300).default(''), dose: z.string().trim().max(80).default(''),
    gapHours: z.number().positive().max(168, 'The longest gap is 168 hours (7 days)').nullable().default(null),
    maxPerDay: z.number().int().min(1).max(24).nullable().default(null),
    tracked: z.boolean().default(true), stock: z.enum(STOCK).default('in'), expiresOn: zDate.nullable().default(null), notes: zNotes.default(''),
  })
  const toRow = (m: z.infer<typeof zMedicine>) => ({
    name: m.name, ingredient: m.ingredient, dose: m.dose, gap_hours: m.gapHours, max_per_day: m.maxPerDay,
    tracked: m.tracked ? 1 : 0, stock: m.stock, expires_on: m.expiresOn, notes: m.notes,
  })
  /** Goes on the shopping list when it first runs low, not on every edit. */
  const restock = (name: string, before: string, after: string, memberId: string | null) => {
    if (before !== 'in' || after === 'in') return false
    addToPharmacy(ctx, name, memberId)
    return true
  }
  const changed = (listed: boolean) => { hub.publish('medicines'); if (listed) hub.publish('shopping'); return { listed } }

  app.post('/api/medicines', async (req) => {
    const body = zMedicine.parse(req.body)
    return changed(db.tx(() => {
      db.insert('medicines', { id: newId(), ...toRow(body) })
      return restock(body.name, 'in', body.stock, req.session!.memberId)
    }))
  })
  app.put('/api/medicines/:id', async (req) => {
    const id = idOf(req.params)
    const body = zMedicine.parse(req.body)
    return changed(db.tx(() => {
      const before = db.get('SELECT stock FROM medicines WHERE id = ?', id)
      if (!before) throw notFound()
      db.update('medicines', id, toRow(body))
      // Corrected limits must apply to doses already given.
      db.run('UPDATE doses SET ingredients = ?, gap_hours = ?, max_per_day = ? WHERE medicine_id = ?', ingredientsOf(body).join('\n'), body.gapHours, body.maxPerDay, id)
      return restock(body.name, before.stock, body.stock, req.session!.memberId)
    }))
  })
  app.post('/api/medicines/:id/stock', async (req) => {
    const id = idOf(req.params)
    const { stock } = z.object({ stock: z.enum(STOCK) }).parse(req.body)
    return changed(db.tx(() => {
      const before = db.get('SELECT name, stock FROM medicines WHERE id = ?', id)
      if (!before) throw notFound()
      db.update('medicines', id, { stock })
      return restock(before.name, before.stock, stock, req.session!.memberId)
    }))
  })
  // Doses keep their own copy of the name and limits, so the log survives.
  app.delete('/api/medicines/:id', async (req) => {
    if (!db.run('DELETE FROM medicines WHERE id = ?', idOf(req.params))) throw notFound()
    return changed(false)
  })

  app.post('/api/doses', async (req) => {
    const body = z.object({
      id: zNewId, medicineId: z.string(), memberId: z.string(), dose: zText(80), at: z.iso.datetime().nullable().default(null),
      /** Set once someone has seen the warning and chosen to go ahead. */
      confirmed: z.boolean().default(false),
    }).parse(req.body)
    const at = body.at ? new Date(body.at) : madeAt(ctx, req)
    if (at.getTime() > now().getTime() + 60_000) throw new HttpError(400, 'That time is in the future')
    if (at.toISOString() <= since()) throw new HttpError(400, 'Doses can be added up to 14 days back')
    // Checked here as well as on screen, so two people giving the same dose at once are caught.
    db.tx(() => {
      const row = db.get('SELECT * FROM medicines WHERE id = ?', body.medicineId)
      if (!row) throw notFound()
      const medicine = toMedicine(row)
      const ingredients = ingredientsOf(medicine)
      const given = db.all('SELECT * FROM doses WHERE member_id = ? AND at > ?', body.memberId, new Date(at.getTime() - HISTORY).toISOString()).map(toDose)
      const problem = problemWith({ ...medicine, ingredients }, given, at.getTime())
      if (problem && !body.confirmed) {
        throw new HttpError(409, `${problem.kind === 'gap' ? 'This is too close to another dose of' : 'This goes over the most allowed in 24 hours for'} ${listOf(problem.ingredients)}. Check the log before giving any more.`)
      }
      db.insert('doses', {
        id: body.id, member_id: body.memberId, medicine_id: medicine.id, name: medicine.name, ingredients: ingredients.join('\n'), dose: body.dose, at: at.toISOString(),
        given_by: req.session!.memberId, gap_hours: medicine.gapHours, max_per_day: medicine.maxPerDay,
      })
    })
    hub.publish('medicines')
    return { ok: true }
  })
  app.delete('/api/doses/:id', async (req) => {
    if (!db.run('DELETE FROM doses WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('medicines')
    return { ok: true }
  })
}
