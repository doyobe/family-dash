import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextAllowed, problemWith } from '../src/shared/doses.ts'
import { hub } from './helpers.ts'

const at = (hhmm: string, date = '2027-03-10') => `${date}T${hhmm}:00.000Z`
const ms = (iso: string) => Date.parse(iso)
const limits = { gapHours: 4, maxPerDay: 4 }
const doses = (...times: string[]) => times.map((t) => ({ ...limits, at: t }))
const next = (given: ReturnType<typeof doses>, now: string, l: { gapHours: number | null; maxPerDay: number | null } = limits) => new Date(nextAllowed(l, given, ms(now))).toISOString()

test('next dose: the gap, then the daily most', () => {
  assert.equal(next([], at('09:00')), at('09:00'))
  assert.equal(next(doses(at('08:00')), at('09:00')), at('12:00'))
  assert.equal(next(doses(at('08:00')), at('13:00')), at('13:00'))
  // Four given: the gap ends at 00:00, but the first dose only drops out 24 hours after 08:00.
  assert.equal(next(doses(at('08:00'), at('12:00'), at('16:00'), at('20:00')), at('21:00')), at('08:00', '2027-03-11'))
  // Five given, one too many: two have to drop out.
  assert.equal(next(doses(at('06:00'), at('08:00'), at('12:00'), at('16:00'), at('20:00')), at('21:00')), at('08:00', '2027-03-11'))
  assert.equal(next(doses(at('08:00')), at('09:00'), { gapHours: null, maxPerDay: null }), at('12:00'), 'the longer gap of the two medicines counts')
})

test('a dose is checked against those before and after it', () => {
  const day = doses(at('08:00'), at('12:00'), at('16:00'), at('20:00'))
  assert.equal(problemWith(limits, doses(at('08:00')), ms(at('11:59'))), 'gap')
  assert.equal(problemWith(limits, doses(at('08:00')), ms(at('12:00'))), null)
  assert.equal(problemWith(limits, doses(at('12:00')), ms(at('09:00'))), 'gap', 'written down late')
  assert.equal(problemWith(limits, day, ms(at('00:00', '2027-03-11'))), 'max')
  assert.equal(problemWith(limits, day, ms(at('04:00'))), 'max', 'would make five in a day after it')
  assert.equal(problemWith(limits, day, ms(at('08:00', '2027-03-11'))), null)
})

test('dose log: brands sharing an ingredient count together, per person, and warnings can be overridden', async (t) => {
  const { adult, me, as, time } = await hub(t)
  const child = await as('child')
  const add = async (name: string, ingredient: string) => {
    await adult('POST', '/api/medicines', { name, ingredient, dose: '5ml', gapHours: 4, maxPerDay: 4 })
    return (await adult('GET', '/api/medicines')).body.medicines.find((m: any) => m.name === name).id
  }
  const calpol = await add('Calpol', 'Paracetamol')
  const own = await add('Own brand', ' paracetamol ')
  const ibuprofen = await add('Nurofen', 'Ibuprofen')
  const give = (medicineId: string, memberId: string, more = {}) => adult('POST', '/api/doses', { medicineId, memberId, dose: '5ml', ...more })

  assert.equal((await give(calpol, child.id)).status, 200)
  time.now = new Date('2027-03-10T11:00:00Z')
  const clash = await give(own, child.id)
  assert.equal(clash.status, 409)
  assert.match(clash.body.error, /too close/)
  assert.equal((await give(ibuprofen, child.id)).status, 200)
  assert.equal((await give(own, me)).status, 200, 'someone else is separate')
  assert.equal((await give(own, child.id, { confirmed: true })).status, 200)
  assert.equal((await give(own, me, { at: '2027-03-10T15:00:00Z' })).status, 400, 'not in the future')

  // Limits corrected afterwards apply to doses already given, and the log outlives the medicine.
  time.now = new Date('2027-03-10T15:30:00Z')
  const medicine = { name: 'Own brand', ingredient: 'Paracetamol', gapHours: 6, maxPerDay: 4 }
  await adult('PUT', `/api/medicines/${own}`, medicine)
  assert.equal((await give(calpol, child.id)).status, 409)
  await adult('DELETE', `/api/medicines/${own}`)
  assert.equal((await give(calpol, child.id)).status, 409)
  const { doses: log } = (await adult('GET', '/api/medicines')).body
  assert.equal(log.length, 4)
  await adult('DELETE', `/api/doses/${log.find((d: any) => d.name === 'Own brand' && d.memberId === child.id).id}`)
  assert.equal((await give(calpol, child.id)).status, 200)
})

test('medicines are for adults only', async (t) => {
  const { as } = await hub(t)
  for (const role of ['child', 'guest'] as const) {
    const { call } = await as(role)
    assert.equal((await call('GET', '/api/medicines')).status, 403)
    assert.equal((await call('POST', '/api/doses', {})).status, 403)
  }
})

test('running low goes on the pharmacy list once', async (t) => {
  const { adult } = await hub(t)
  await adult('POST', '/api/medicines', { name: 'Plasters', tracked: false })
  const { id } = (await adult('GET', '/api/medicines')).body.medicines[0]
  assert.equal((await adult('POST', `/api/medicines/${id}/stock`, { stock: 'low' })).body.listed, true)
  assert.equal((await adult('POST', `/api/medicines/${id}/stock`, { stock: 'out' })).body.listed, false)
  const { items, stores } = (await adult('GET', '/api/shopping')).body
  assert.deepEqual(items.map((i: any) => [i.name, stores.find((s: any) => s.id === i.storeId).name]), [['Plasters', 'Pharmacy']])
})
