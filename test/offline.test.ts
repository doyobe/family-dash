import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { test } from 'node:test'
import { type Change, type Entry, toRequest, withDinners, withEvents, withMedicines, withPantry, withRecipes, withShopping, withTasks, withToday } from '../src/shared/changes.ts'
import { hub } from './helpers.ts'

const ZONE = 'Europe/London'
const FROM = '2027-03-01'
const TO = '2027-05-01'

test('what a device shows while offline is what the hub has once it is sent', async (t) => {
  const { adult, me, time, as } = await hub(t)
  const child = await as('child')
  const get = async (path: string) => (await adult('GET', path)).body
  const range = `?from=${FROM}&to=${TO}`
  await adult('PATCH', `/api/calendars/${(await get('/api/calendars'))[0].id}`, { memberId: me })
  const [calendar] = await get('/api/calendars')
  await adult('POST', '/api/shopping', { text: 'milk, 2x bread, gizmo' })
  await adult('POST', '/api/tasks', { title: 'Insurance', due: '2027-03-10', subtasks: [{ title: 'Quotes' }, { title: 'Cancel' }] })
  await adult('POST', '/api/chores', { title: 'Bins', freq: 'WEEKLY', interval: 2, nextDue: '2027-03-09', rotation: [me, child.id] })
  await adult('POST', '/api/chores', { title: 'Dishes', freq: 'DAILY', interval: 1, nextDue: '2027-03-10', rotation: [] })
  await adult('POST', '/api/pantry', { items: [{ name: 'Mince', place: 'freezer' }, { name: 'Rice', place: 'cupboard' }] })
  await adult('POST', '/api/recipes', { title: 'Chilli', url: 'https://example.com/chilli', ingredients: ['mince'] })
  await adult('POST', '/api/medicines', { name: 'Calpol', ingredient: 'Paracetamol 120mg/5ml', dose: '5ml', gapHours: 4, maxPerDay: 4 })
  await adult('POST', '/api/notes', { body: 'Plumber at 2' })
  await adult('POST', '/api/events', { calendarId: calendar.id, title: 'Dentist', allDay: false, start: '2027-03-15T18:30', end: '2027-03-15T18:45' })
  await adult('POST', '/api/events', { calendarId: calendar.id, title: 'Club', allDay: false, start: '2027-03-12T18:00', end: '2027-03-12T19:00', repeat: { freq: 'WEEKLY', interval: 1 } })

  const all = async () => ({
    shopping: await get('/api/shopping'), tasks: await get('/api/tasks'), pantry: await get('/api/pantry'), recipes: await get('/api/recipes'),
    medicines: await get('/api/medicines'), dinners: await get(`/api/dinners${range}`), events: await get(`/api/events${range}`), today: await get('/api/today'),
  })
  type All = Awaited<ReturnType<typeof all>>
  const lay = (d: All, w: Entry[]) => {
    const tasks = withTasks(d.tasks, w, ZONE)
    const recipes = withRecipes(d.recipes, w)
    const dinners = withDinners(d.dinners, w, recipes)
    const at = (from: string, to: string, list: any[]) => withEvents(list, w, { from, to, zone: ZONE, calendars: [calendar] })
    return {
      shopping: withShopping(d.shopping, w), tasks, pantry: withPantry(d.pantry, w), recipes, medicines: withMedicines(d.medicines, w), dinners,
      events: at(FROM, TO, d.events), today: withToday(d.today, w, d.today.date, { tasks, dinners, events: at('2027-03-10', '2027-03-11', d.today.events) }),
    }
  }
  /** Suggestions are only counted by the hub. */
  const plain = (d: any) => JSON.parse(JSON.stringify({ ...d, shopping: { ...d.shopping, suggestions: [] } }))

  const start = await all()
  const item = (name: string) => start.shopping.items.find((i: any) => i.name === name)
  const [bins, dishes] = start.tasks.chores
  const [insurance] = start.tasks.tasks
  const [mince, rice] = start.pantry
  const [chilli] = start.recipes
  const [calpol] = start.medicines.medicines
  const store = start.shopping.stores[0].id
  const [ham, task, step, note, recipe] = [uuid(), uuid(), uuid(), uuid(), uuid()]
  const fields = { notes: '', assigneeId: me, due: '2027-03-10', priority: true, subtasks: [{ id: step, title: 'First', done: false }] }
  const changes: Change[] = [
    { do: 'addItems', ids: [ham, uuid(), uuid()], text: 'ham, 3 Milk, carrots', storeId: store },
    { do: 'editItem', id: ham, name: 'ham', set: { checked: true } },
    { do: 'editItem', id: item('gizmo').id, name: 'gizmo', set: { name: 'Gadget', aisle: 'Household' } },
    { do: 'removeItem', id: item('bread').id, name: 'bread' },
    { do: 'clearTicked', storeId: store, ids: [ham] },
    { do: 'addTask', id: task, task: { title: 'Ring school', ...fields } },
    { do: 'tickStep', id: step, name: 'First', done: true },
    { do: 'editTask', id: task, name: 'Ring school', set: { title: 'Ring the school', subtasks: [{ id: step, title: 'First', done: false }, { id: uuid(), title: 'Second', done: false }] } },
    { do: 'tickTask', id: insurance.id, name: 'Insurance', done: true },
    { do: 'doChore', id: bins.id, name: 'Bins', due: bins.nextDue },
    { do: 'doChore', id: dishes.id, name: 'Dishes', due: dishes.nextDue },
    { do: 'undoChore', id: dishes.id, name: 'Dishes', before: { nextDue: dishes.nextDue, assigneeId: null, lastDone: null } },
    { do: 'addNote', id: note, note: { body: 'Back at 6', adultsOnly: false, expiresOn: null } },
    { do: 'editNote', id: note, note: { body: 'Back at 7', adultsOnly: true, expiresOn: '2027-03-11' } },
    { do: 'removeNote', id: start.today.notes[0].id },
    { do: 'addCountdown', id: uuid(), title: 'Birthday', date: '2020-04-01', yearly: true },
    { do: 'addRecipe', recipe: { id: recipe, title: 'Pie', url: '', ingredients: ['pastry'], method: '', prep: 'Thaw', minutes: 40 } },
    { do: 'setDinner', date: '2027-03-10', dinner: { title: 'Pie', prep: 'Thaw', recipeUrl: '', recipeId: recipe } },
    { do: 'setDinner', date: '2027-03-11', dinner: { title: 'Chilli', prep: '', recipeUrl: '', recipeId: chilli.id } },
    { do: 'editRecipe', recipe: { ...chilli, minutes: 30 } },
    { do: 'addPantry', id: uuid(), name: 'Peas', place: 'freezer' },
    { do: 'setStock', id: mince.id, name: 'Mince', stock: 'low', itemId: uuid(), buy: true },
    { do: 'removePantry', id: rice.id, name: 'Rice' },
    { do: 'addEvent', id: uuid(), calendarId: calendar.id, event: { title: 'Haircut', location: '', notes: '', allDay: false, start: '2027-03-10T10:00', end: '2027-03-10T10:30', memberId: child.id }, repeat: null },
    { do: 'addEvent', id: uuid(), calendarId: calendar.id, event: { title: 'Work', location: '', notes: '', allDay: false, start: '2027-03-26T18:30', end: '2027-03-26T19:30', memberId: null }, repeat: { freq: 'WEEKLY', interval: 2, until: null } },
    { do: 'editEvent', id: start.events.find((e: any) => e.title === 'Dentist').id, event: { title: 'Hygienist', location: 'Town', notes: '', allDay: true, start: '2027-03-15', end: '2027-03-16', memberId: null } },
    { do: 'removeEvent', id: start.events.find((e: any) => e.title === 'Club').id, name: 'Club', occurrence: '2027-03-19' },
    { do: 'addDose', id: uuid(), medicineId: calpol.id, memberId: child.id, name: 'Calpol', dose: '5ml', at: null, confirmed: false },
  ]
  const entries: Entry[] = changes.map((change, seq) => ({ id: uuid(), seq, by: me, at: time.now.getTime(), change }))
  const shown = lay(start, entries)
  for (const { id, change } of entries) {
    const { method, path, body } = toRequest(change)
    const res = await adult(method, path, body as object, { 'x-family-dash': '1', 'x-change-id': id, 'x-change-by': me })
    assert.equal(res.status, 200, `${change.do}: ${res.text}`)
  }
  const after = await all()
  // Order among items added in the same instant is not promised.
  const byName = (d: any) => { d = plain(d); d.shopping.items.sort((a: any, b: any) => a.name.localeCompare(b.name)); return d }
  const [seen, real, twice] = [byName(shown), byName(after), byName(lay(after, entries))]
  for (const key of Object.keys(seen)) {
    assert.deepEqual(seen[key], real[key], `${key} while offline`)
    assert.deepEqual(twice[key], real[key], `${key} is unchanged when laid over again`)
  }
})

test('a change sent twice counts once, and only for the person who made it', async (t) => {
  const { adult, me, as } = await hub(t)
  const id = uuid()
  const change = { 'x-family-dash': '1', 'x-change-id': id, 'x-change-by': me }
  const first = await adult('POST', '/api/tasks', { title: 'Once' }, change)
  const again = await adult('POST', '/api/tasks', { title: 'Once' }, change)
  assert.equal(first.status, 200)
  assert.deepEqual(again.body, first.body)
  assert.equal((await adult('GET', '/api/tasks')).body.tasks.length, 1)
  const child = await as('child')
  assert.equal((await child.call('POST', '/api/shopping', { text: 'sweets' }, { ...change, 'x-change-id': uuid() })).status, 401, 'made under another profile')
  // Refused changes are not remembered, so a corrected one can use the same id.
  const other = { ...change, 'x-change-id': uuid() }
  assert.equal((await adult('POST', '/api/tasks', { title: '' }, other)).status, 400)
  assert.equal((await adult('POST', '/api/tasks', { title: 'Fixed' }, other)).status, 200)
})

test('late changes count from when they were made', async (t) => {
  const { adult, me, time } = await hub(t)
  const { id } = (await adult('POST', '/api/chores', { title: 'Dishes', freq: 'DAILY', interval: 1, nextDue: '2027-03-08', rotation: [] })).body
  const twoDays = String(2 * 86_400_000)
  await adult('POST', `/api/chores/${id}/done`, { due: '2027-03-08' }, { 'x-family-dash': '1', 'x-change-age': twoDays })
  const [chore] = (await adult('GET', '/api/tasks')).body.chores
  assert.deepEqual([chore.nextDue, chore.lastDone.at], ['2027-03-09', '2027-03-08T09:00:00.000Z'], 'still due since')
  await adult('POST', `/api/chores/${id}/undo`, { due: '2027-03-01' })
  assert.equal((await adult('GET', '/api/tasks')).body.chores[0].nextDue, '2027-03-09', 'only the turn it names is taken back')

  await adult('POST', '/api/medicines', { name: 'Calpol', gapHours: 4 })
  const { medicines } = (await adult('GET', '/api/medicines')).body
  await adult('POST', '/api/doses', { medicineId: medicines[0].id, memberId: me, dose: '5ml' }, { 'x-family-dash': '1', 'x-change-age': String(3_600_000) })
  assert.equal((await adult('GET', '/api/medicines')).body.doses[0].at, new Date(time.now.getTime() - 3_600_000).toISOString())
  assert.equal((await adult('POST', '/api/doses', { medicineId: medicines[0].id, memberId: me, dose: '5ml' })).status, 409)
})

test('adding what someone else has added joins theirs, and clearing leaves what was ticked since', async (t) => {
  const { adult } = await hub(t)
  await adult('POST', '/api/shopping', { text: 'milk, eggs' })
  const list = async () => (await adult('GET', '/api/shopping')).body
  const { items, stores } = await list()
  const milk = items.find((i: any) => i.name === 'milk')
  const eggs = items.find((i: any) => i.name === 'eggs')
  const [mine, bread] = [uuid(), uuid()]
  assert.deepEqual((await adult('POST', '/api/shopping', { text: '2 Milk, bread', ids: [mine, bread] })).body.ids, { [mine]: milk.id })
  for (const id of [milk.id, eggs.id]) await adult('PATCH', `/api/shopping/${id}`, { checked: true })
  await adult('POST', '/api/shopping/clear', { storeId: stores[0].id, ids: [milk.id] })
  assert.deepEqual((await list()).items.map((i: any) => i.name).sort(), ['bread', 'eggs'])
})

test('a new day away from the hub', async (t) => {
  const { adult } = await hub(t)
  await adult('POST', '/api/tasks', { title: 'Tomorrow', due: '2027-03-11' })
  await adult('POST', '/api/notes', { body: 'Today only', expiresOn: '2027-03-10' })
  await adult('POST', '/api/countdowns', { title: 'Trip', date: '2027-03-13' })
  await adult('PUT', '/api/dinners/2027-03-11', { title: 'Soup' })
  const get = async (path: string) => (await adult('GET', path)).body
  const shown = withToday(await get('/api/today'), [], '2027-03-11', { tasks: await get('/api/tasks'), dinners: await get('/api/dinners?from=2027-03-01&to=2027-04-01'), events: [] })
  assert.deepEqual([shown.date, shown.tasks[0]?.title, shown.notes.length, shown.countdowns[0]?.days, shown.dinner?.title, shown.weather], ['2027-03-11', 'Tomorrow', 0, 2, 'Soup', null])
})
