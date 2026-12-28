import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ingredientsOf, listOf, nextAllowed, problemWith } from '../src/shared/doses.ts'
import { hub } from './helpers.ts'

const at = (hhmm: string, date = '2027-03-10') => `${date}T${hhmm}:00.000Z`
const ms = (iso: string) => Date.parse(iso)
const limits = { gapHours: 4, maxPerDay: 4, ingredients: ['paracetamol'] }
const doses = (...times: string[]) => times.map((t) => ({ ...limits, at: t }))
const next = (given: ReturnType<typeof doses>, now: string, l: { gapHours: number | null; maxPerDay: number | null } = limits) => new Date(nextAllowed({ ...limits, ...l }, given, ms(now))).toISOString()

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

const kind = (given: ReturnType<typeof doses>, when: number) => problemWith(limits, given, when)?.kind ?? null
test('a dose is checked against those before and after it', () => {
  const day = doses(at('08:00'), at('12:00'), at('16:00'), at('20:00'))
  assert.equal(kind(doses(at('08:00')), ms(at('11:59'))), 'gap')
  assert.equal(kind(doses(at('08:00')), ms(at('12:00'))), null)
  assert.equal(kind(doses(at('12:00')), ms(at('09:00'))), 'gap', 'written down late')
  assert.equal(kind(day, ms(at('00:00', '2027-03-11'))), 'max')
  assert.equal(kind(day, ms(at('04:00'))), 'max', 'would make five in a day after it')
  assert.equal(kind(day, ms(at('08:00', '2027-03-11'))), null)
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

test('ingredients are read the way packets print them', () => {
  const cases: [string, string[]][] = [
    ['Paracetamol', ['paracetamol']], ['paracetamol and caffeine', ['paracetamol', 'caffeine']],
    ['Paracetamol 500mg, Caffeine 65 mg', ['paracetamol', 'caffeine']], ['Paracetamol 120mg/5ml', ['paracetamol']],
    ['Ibuprofen 200mg + Pseudoephedrine hydrochloride 30mg', ['ibuprofen', 'pseudoephedrine hydrochloride']],
    ['Paracetamol; PARACETAMOL.', ['paracetamol']], ['Ibuprofen 5%', ['ibuprofen']], ['Codeine phosphate (hemihydrate) 8 mg & Paracetamol', ['codeine phosphate', 'paracetamol']],
    ['Mandragora', ['mandragora']], ['', ['cold & flu']],
  ]
  for (const [ingredient, expected] of cases) assert.deepEqual(ingredientsOf({ name: 'Cold & Flu', ingredient }), expected, ingredient)
  assert.equal(listOf(['a', 'b', 'c']), 'a, b and c')
})

test('combined products are checked one ingredient at a time', () => {
  const both = { gapHours: 4, maxPerDay: 2, ingredients: ['paracetamol', 'caffeine'] }
  const had = (time: string, ...ingredients: string[]) => ({ gapHours: 4, maxPerDay: null, at: time, ingredients })
  const apart = [had(at('06:00'), 'paracetamol'), had(at('07:00'), 'caffeine')]
  // One of each is not two of either.
  assert.equal(problemWith(both, apart, ms(at('11:00'))), null)
  assert.deepEqual(problemWith(both, apart, ms(at('10:30'))), { kind: 'gap', ingredients: ['caffeine'] })
  assert.equal(new Date(nextAllowed(both, apart, ms(at('08:00')))).toISOString(), at('11:00'), 'waits for the later one')
  const twice = [...apart, had(at('11:00'), 'paracetamol')]
  assert.deepEqual(problemWith(both, twice, ms(at('16:00'))), { kind: 'max', ingredients: ['paracetamol'] })
  assert.equal(new Date(nextAllowed(both, twice, ms(at('16:00')))).toISOString(), at('06:00', '2027-03-11'))
})

test('dose log: a cold remedy and paracetamol are caught, both ways round', async (t) => {
  const { adult, me, time } = await hub(t)
  const add = async (name: string, ingredient: string) => {
    await adult('POST', '/api/medicines', { name, ingredient, gapHours: 4, maxPerDay: 4 })
    return (await adult('GET', '/api/medicines')).body.medicines.find((m: any) => m.name === name).id
  }
  const flu = await add('Cold & Flu Max', 'Paracetamol 500mg, caffeine 25mg and phenylephrine 6.1mg')
  const plain = await add('Paracetamol tablets', 'paracetamol')
  const pro = await add('Pro Plus', 'Caffeine')
  const unknown = await add('Herbs & Honey', '')
  const give = (medicineId: string) => adult('POST', '/api/doses', { medicineId, memberId: me, dose: '1' })
  assert.equal((await give(flu)).status, 200)
  assert.match((await give(plain)).body.error, /another dose of paracetamol\./)
  assert.match((await give(pro)).body.error, /another dose of caffeine\./)
  assert.equal((await give(unknown)).status, 200)
  assert.equal((await give(unknown)).status, 409, 'a name with "&" in it still matches itself')
  time.now = new Date('2027-03-10T13:00:00Z')
  assert.equal((await give(plain)).status, 200)
  assert.match((await give(flu)).body.error, /another dose of paracetamol\./)
})
