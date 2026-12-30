import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hub } from './helpers.ts'

test('signing in: setup once, password, PIN, lockout', async (t) => {
  const { adult, device, me } = await hub(t)
  assert.equal((await adult('POST', '/api/auth/setup', { code: 'SETUPCODE1', householdName: 'x', password: 'another long one', name: 'x', pin: '1111', timezone: 'UTC' })).status, 409)

  const tablet = device()
  assert.equal((await tablet('GET', '/api/auth')).body.state, 'login')
  assert.equal((await tablet('GET', '/api/today')).status, 401)
  assert.equal((await tablet('POST', '/api/auth/login', { password: 'nope' })).status, 403)
  await tablet('POST', '/api/auth/login', { password: 'correct horse battery' })
  assert.equal((await tablet('GET', '/api/today')).status, 403, 'no data before a profile is chosen')
  for (let i = 0; i < 5; i++) assert.equal((await tablet('POST', '/api/auth/profile', { memberId: me, pin: '0000' })).status, 403)
  assert.equal((await tablet('POST', '/api/auth/profile', { memberId: me, pin: '1234' })).status, 429)
})

test('changes need our header, so another website cannot make them', async (t) => {
  const { adult } = await hub(t)
  assert.equal((await adult('POST', '/api/shopping', { text: 'milk' }, {})).status, 403)
})

test('children tick and shop, guests only look, and adults-only things stay hidden', async (t) => {
  const { adult, as } = await hub(t)
  await adult('POST', '/api/notes', { body: 'Present hidden in loft', adultsOnly: true })
  await adult('POST', '/api/notes', { body: 'Plumber at 2' })
  const [calendar] = (await adult('GET', '/api/calendars')).body
  await adult('POST', '/api/events', { calendarId: calendar.id, title: 'Surprise', allDay: true, start: '2027-03-10', end: '2027-03-10' })
  await adult('PATCH', `/api/calendars/${calendar.id}`, { adultsOnly: true })
  const { id } = (await adult('POST', '/api/tasks', { title: 'Tidy', due: '2027-03-10' })).body

  const child = (await as('child')).call
  const guest = (await as('guest')).call
  for (const call of [child, guest]) {
    const today = (await call('GET', '/api/today')).body
    assert.deepEqual(today.notes.map((n: any) => n.body), ['Plumber at 2'])
    assert.equal(today.events.length, 0)
    assert.equal((await call('GET', '/api/export')).status, 403)
    assert.equal((await call('POST', '/api/tasks', { title: 'x' })).status, 403)
  }
  assert.equal((await guest('POST', `/api/tasks/${id}/done`, { done: true })).status, 403)
  assert.equal((await child('POST', `/api/tasks/${id}/done`, { done: true })).status, 200)
  assert.equal((await child('POST', '/api/capture', { text: 'crisps' })).status, 200)
  assert.equal((await child('POST', '/api/capture', { text: 'hello', type: 'note' })).status, 403)
})

test('shopping: no duplicates, remembers aisles, clears what is ticked', async (t) => {
  const { adult } = await hub(t)
  await adult('POST', '/api/shopping', { text: 'milk, 2x bread, gizmo' })
  await adult('POST', '/api/shopping', { text: '3 Milk' })
  let { items, stores } = (await adult('GET', '/api/shopping')).body
  assert.deepEqual(items.map((i: any) => [i.name, i.qty]).sort(), [['bread', '2'], ['gizmo', ''], ['milk', '3']])
  const gizmo = items.find((i: any) => i.name === 'gizmo')
  await adult('PATCH', `/api/shopping/${gizmo.id}`, { aisle: 'Household' })
  await adult('PATCH', `/api/shopping/${gizmo.id}`, { checked: true })
  await adult('POST', '/api/shopping/clear', { storeId: stores[0].id })
  await adult('POST', '/api/shopping', { text: 'Gizmo' })
  items = (await adult('GET', '/api/shopping')).body.items
  assert.equal(items.length, 3)
  assert.equal(items.find((i: any) => i.name === 'Gizmo').aisle, 'Household')
})

test('chores: move on when ticked, take turns, count once, undo', async (t) => {
  const { adult, me, as } = await hub(t)
  const child = await as('child')
  const { id } = (await adult('POST', '/api/chores', { title: 'Bins', freq: 'WEEKLY', interval: 2, nextDue: '2027-03-09', rotation: [me, child.id] })).body
  const chore = async () => (await adult('GET', '/api/tasks')).body.chores[0]
  await child.call('POST', `/api/chores/${id}/done`, { due: '2027-03-09' })
  await adult('POST', `/api/chores/${id}/done`, { due: '2027-03-09' })
  assert.deepEqual([(await chore()).nextDue, (await chore()).assigneeId], ['2027-03-23', child.id])
  await adult('POST', `/api/chores/${id}/undo`)
  assert.deepEqual([(await chore()).nextDue, (await chore()).assigneeId], ['2027-03-09', me])
  await adult('DELETE', `/api/members/${child.id}`)
  assert.deepEqual((await chore()).rotation, [me])
})

test('hub calendar: repeats, skipping one date, moving a series, clashes', async (t) => {
  const { adult, me } = await hub(t)
  const [calendar] = (await adult('GET', '/api/calendars')).body
  await adult('PATCH', `/api/calendars/${calendar.id}`, { memberId: me })
  const event = { calendarId: calendar.id, title: 'Club', allDay: false, start: '2027-03-15T18:00', end: '2027-03-15T19:00' }
  assert.equal((await adult('POST', '/api/events', { ...event, repeat: { freq: 'WEEKLY', interval: 1 } })).status, 200)
  await adult('POST', '/api/events', { ...event, title: 'Dentist', start: '2027-03-15T18:30', end: '2027-03-15T18:45' })
  const list = async () => (await adult('GET', '/api/events?from=2027-03-15&to=2027-04-06')).body as any[]
  let events = await list()
  assert.deepEqual(events.map((e) => [e.title, e.start.slice(0, 16), e.clash]), [
    ['Club', '2027-03-15T18:00', true], ['Dentist', '2027-03-15T18:30', true], ['Club', '2027-03-22T18:00', false],
    ['Club', '2027-03-29T17:00', false], ['Club', '2027-04-05T17:00', false],
  ])
  const club = events[2]
  await adult('DELETE', `/api/events/${club.id}?scope=one&occurrence=2027-03-22`)
  await adult('PUT', `/api/events/${club.id}`, { ...event, start: '2027-03-29T19:00', end: '2027-03-29T20:00', occurrence: '2027-03-29' })
  events = (await list()).filter((e) => e.title === 'Club')
  assert.deepEqual(events.map((e) => e.start.slice(0, 16)), ['2027-03-15T19:00', '2027-03-29T18:00', '2027-04-05T18:00'])
  await adult('DELETE', `/api/events/${club.id}?scope=series`)
  assert.equal((await list()).length, 1)
})

test('hub events can belong to one person', async (t) => {
  const { adult, me, as } = await hub(t)
  const child = await as('child')
  const [calendar] = (await adult('GET', '/api/calendars')).body
  const event = { calendarId: calendar.id, title: 'Swimming', allDay: false, start: '2027-03-10T17:00', end: '2027-03-10T18:00', memberId: child.id }
  await adult('POST', '/api/events', event)
  await adult('POST', '/api/events', { ...event, title: 'Work call', memberId: me })
  const list = async () => (await adult('GET', '/api/today')).body.events
  assert.deepEqual((await list()).map((e: any) => [e.title, e.memberId, e.clash]), [['Swimming', child.id, false], ['Work call', me, false]])
  await adult('PUT', `/api/events/${(await list())[0].id}`, { ...event, memberId: me })
  assert.deepEqual((await list()).map((e: any) => e.clash), [true, true])
  await adult('PUT', `/api/events/${(await list())[0].id}`, { ...event, memberId: child.id })
  await adult('DELETE', `/api/members/${child.id}`)
  assert.equal((await list())[0].memberId, null, 'kept, for everyone')
})

test('Google: connects, reads, writes back, and follows changes made on a phone', async (t) => {
  const { adult, google, calendar, db, device, time } = await hub(t)
  google.put({ id: 'dentist', summary: 'Dentist', start: { dateTime: '2027-03-10T14:00:00+01:00' }, end: { dateTime: '2027-03-10T14:30:00+01:00' } })

  const state = new URL((await adult('POST', '/api/google/start')).body.url).searchParams.get('state')
  assert.equal((await device()('GET', `/api/google/callback?state=${state}&code=x`)).status, 401)
  const done = await adult('GET', `/api/google/callback?state=${state}&code=x`)
  assert.equal(done.headers.location, '/settings?google=connected')
  await calendar.syncAll()
  assert.ok(!JSON.stringify(db.all('SELECT * FROM google_accounts')).includes('refresh-secret'), 'token is encrypted at rest')

  const titles = async () => (await adult('GET', '/api/today')).body.events.map((e: any) => [e.title, e.start.slice(11, 16)])
  assert.deepEqual(await titles(), [['Dentist', '13:00']])

  const calendars = (await adult('GET', '/api/calendars')).body
  const main = calendars.find((c: any) => c.name === 'Alex')
  const work = calendars.find((c: any) => c.name === 'Work')
  assert.deepEqual([main.enabled, work.enabled, work.writable], [true, false, false])

  // Hub → Google
  const body = { title: 'Pick up cake', allDay: false, start: '2027-03-10T16:00', end: '2027-03-10T16:15' }
  const asked = '0b8f2f5e-4c58-4a53-9d3c-5a1f1f0f7a11'
  const { ids } = (await adult('POST', '/api/events', { ...body, id: asked, calendarId: main.id })).body
  assert.equal((await adult('POST', '/api/events', { ...body, calendarId: work.id })).status, 403)
  const made = [...google.events.values()].find((e) => e.summary === 'Pick up cake')
  assert.ok(made)
  assert.deepEqual(await titles(), [['Dentist', '13:00'], ['Pick up cake', '16:00']])
  const event = (await adult('GET', '/api/today')).body.events[1]
  assert.deepEqual(ids, { [asked]: event.id }, 'a device learns the id the event ended up with')
  await adult('PUT', `/api/events/${event.id}`, { ...body, title: 'Collect cake' })
  assert.equal(made.summary, 'Collect cake')

  // Google → hub
  google.events.get('dentist').summary = 'Dentist (moved)'
  google.changes.push(google.events.get('dentist'))
  await calendar.syncAll()
  assert.equal((await titles())[0][0], 'Dentist (moved)')
  await adult('DELETE', `/api/events/${event.id}?scope=one`)
  assert.ok(!google.events.has(made.id))
  assert.equal((await titles()).length, 1)

  // Google forgets our place, having dropped an event we never heard about
  google.events.delete('dentist')
  google.expireToken = true
  time.now = new Date(time.now.getTime() + 60_000)
  await calendar.syncAll()
  assert.equal((await titles()).length, 0)
})

test('Shortcuts key: adds things as its owner, and only that', async (t) => {
  const { adult, me, device } = await hub(t)
  const { token } = (await adult('POST', '/api/tokens', { label: 'iPhone', memberId: me })).body
  const phone = device()
  const auth = { authorization: `Bearer ${token}` }
  const res = await phone('POST', '/api/capture', { text: 'Ring school tomorrow', type: 'task' }, auth)
  assert.equal(res.status, 200)
  const [task] = (await adult('GET', '/api/tasks')).body.tasks
  assert.deepEqual([task.title, task.due, task.assigneeId], ['Ring school', '2027-03-11', me])
  assert.equal((await phone('GET', '/api/today', undefined, auth)).status, 401)
  await adult('DELETE', `/api/tokens/${(await adult('GET', '/api/tokens')).body[0].id}`)
  assert.equal((await phone('POST', '/api/capture', { text: 'x' }, auth)).status, 401)
})

test('exports carry the data but no secrets; backups are written', async (t) => {
  const { adult, db } = await hub(t)
  await adult('POST', '/api/tasks', { title: '=HYPERLINK("x")' })
  const all = await adult('GET', '/api/export')
  assert.equal(all.body.tasks.length, 1)
  assert.ok(!all.text.includes('_hash') && !all.text.includes(db.setting('passwordHash')!))
  assert.match((await adult('GET', '/api/export/tasks')).text, /"'=HYPERLINK/)
  assert.equal((await adult('GET', '/api/export/sessions')).status, 404)
  await adult('POST', '/api/backups')
  assert.equal((await adult('GET', '/api/backups')).body[0].name, 'family-2027-03-10.db')
})

test('dinner links must be web addresses', async (t) => {
  const { adult } = await hub(t)
  assert.equal((await adult('PUT', '/api/dinners/2027-03-10', { title: 'Pie', recipeUrl: 'javascript:alert(1)' })).status, 400)
  assert.equal((await adult('PUT', '/api/dinners/2027-03-10', { title: 'Pie', recipeUrl: 'https://example.com/pie' })).status, 200)
  assert.equal((await adult('GET', '/api/today')).body.dinner.title, 'Pie')
})
