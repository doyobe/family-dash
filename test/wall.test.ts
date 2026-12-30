import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { isNight } from '../src/shared/dates.ts'
import { PASSWORD, hub } from './helpers.ts'

const DISPLAY = { textSize: 'large', dim: { from: '22:00', to: '06:30' } }

test('a wall display belongs to nobody, ticks and shops, and never shows what is for adults', async (t) => {
  const { adult, device, me, as } = await hub(t)
  await adult('POST', '/api/notes', { body: 'Present in loft', adultsOnly: true })
  await adult('POST', '/api/notes', { body: 'Plumber at 2' })
  const { id: task } = (await adult('POST', '/api/tasks', { title: 'Tidy', due: '2027-03-10' })).body
  const child = (await as('child')).call

  const tablet = device()
  await tablet('POST', '/api/auth/login', { password: PASSWORD })
  const own = (await adult('GET', '/api/devices')).body.find((d: any) => d.memberId === null)
  for (const call of [tablet, child]) assert.equal((await call('PATCH', `/api/devices/${own.id}`, { display: DISPLAY })).status, 403, 'only an adult can set one up')
  assert.equal((await tablet('GET', '/api/today')).status, 403)

  await tablet('POST', '/api/auth/profile', { memberId: me, pin: '1234' })
  assert.equal((await tablet('PATCH', `/api/devices/${own.id}`, { display: { ...DISPLAY, dim: { from: '25:00', to: '06:30' } } })).status, 400)
  assert.equal((await tablet('PATCH', `/api/devices/${own.id}`, { display: DISPLAY })).status, 200)
  const auth = async () => (await tablet('GET', '/api/auth')).body
  assert.deepEqual([(await auth()).state, (await auth()).me.role, (await auth()).display], ['ready', 'display', DISPLAY], 'the adult profile is closed')

  assert.deepEqual((await tablet('GET', '/api/today')).body.notes.map((n: any) => n.body), ['Plumber at 2'])
  for (const path of ['/api/medicines', '/api/devices', '/api/export', '/api/gemini']) assert.equal((await tablet('GET', path)).status, 403, path)
  assert.equal((await tablet('PATCH', `/api/devices/${own.id}`, { display: null })).status, 403)
  assert.equal((await tablet('POST', '/api/tasks', { title: 'x' })).status, 403)
  const change = () => ({ 'x-family-dash': '1', 'x-change-id': randomUUID(), 'x-change-by': 'display' })
  assert.equal((await tablet('POST', `/api/tasks/${task}/done`, { done: true }, change())).status, 200)
  assert.equal((await tablet('POST', '/api/shopping', { text: 'milk' }, change())).status, 200)
  assert.equal((await tablet('POST', '/api/shopping', { text: 'eggs' }, { ...change(), 'x-change-by': me })).status, 401)

  // Someone uses their own profile on it, then it goes back.
  assert.equal((await tablet('POST', '/api/auth/profile', { memberId: me, pin: '0000' })).status, 403)
  await tablet('POST', '/api/auth/profile', { memberId: me, pin: '1234' })
  assert.deepEqual([(await auth()).me.name, (await auth()).display], ['Alex', DISPLAY])
  await tablet('POST', '/api/auth/leave-profile')
  assert.equal((await auth()).me.role, 'display')

  // Adjusted and then stopped from another device.
  await adult('PATCH', `/api/devices/${own.id}`, { display: { textSize: 'largest', dim: null } })
  assert.equal((await auth()).display.textSize, 'largest')
  await adult('PATCH', `/api/devices/${own.id}`, { display: null })
  assert.equal((await auth()).state, 'profile')
  assert.equal((await tablet('GET', '/api/today')).status, 403)
})

test('dimming hours can run past midnight', () => {
  assert.deepEqual(['21:59', '22:00', '03:00', '06:29', '06:30'].map((time) => isNight(time, '22:00', '06:30')), [false, true, true, true, false])
  assert.deepEqual(['00:59', '01:00', '05:00'].map((time) => isNight(time, '01:00', '05:00')), [false, true, false])
})
