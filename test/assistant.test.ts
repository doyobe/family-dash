import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchPage, isPublic, readableText } from '../src/server/page.ts'
import { hub } from './helpers.ts'

const meal = (title: string, more = {}) => ({ title, minutes: 25, ingredients: ['500g beef mince', ' 2  onions '], steps: ['Chop', 'Fry'], prep: '', uses: ['Beef mince'], ...more })
const sent = (request: any) => request.input.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n')

test('pantry: no duplicates, and running low goes on the list once', async (t) => {
  const { adult, as } = await hub(t)
  const child = (await as('child')).call
  await child('POST', '/api/pantry', { items: [{ name: 'Beef mince', place: 'freezer' }, { name: 'Onion', place: 'cupboard' }] })
  await adult('POST', '/api/pantry', { items: [{ name: 'onions', place: 'fridge' }] })
  const list = async () => (await adult('GET', '/api/pantry')).body
  assert.deepEqual((await list()).map((p: any) => [p.name, p.place]), [['Beef mince', 'freezer'], ['Onion', 'fridge']])
  const { id } = (await list())[0]
  assert.equal((await child('PATCH', `/api/pantry/${id}`, { stock: 'low' })).body.listed, true)
  assert.equal((await child('PATCH', `/api/pantry/${id}`, { stock: 'out' })).body.listed, false)
  assert.deepEqual((await adult('GET', '/api/shopping')).body.items.map((i: any) => i.name), ['Beef mince'])
  assert.equal((await (await as('guest')).call('DELETE', `/api/pantry/${id}`)).status, 403)
})

test('planning: sends food and rules only, changes nothing until approved', async (t) => {
  const { adult, google, me } = await hub(t)
  await adult('PUT', '/api/gemini/rules', { rules: 'Feeds 3, no mushrooms' })
  await adult('POST', '/api/pantry', { items: [{ name: 'Beef mince', place: 'freezer' }, { name: 'Cod', place: 'freezer' }] })
  const cod = (await adult('GET', '/api/pantry')).body.find((p: any) => p.name === 'Cod')
  await adult('PATCH', `/api/pantry/${cod.id}`, { stock: 'out' })
  await adult('PUT', '/api/dinners/2027-03-09', { title: 'Lasagne' })
  await adult('POST', '/api/medicines', { name: 'Secretol' })
  await adult('POST', '/api/notes', { body: 'Alarm code 9999' })
  const [calendar] = (await adult('GET', '/api/calendars')).body
  await adult('POST', '/api/events', { calendarId: calendar.id, title: 'Clinic', allDay: true, start: '2027-03-10', end: '2027-03-10', memberId: me })

  google.answer = { json: { meals: [{ ...meal('Chilli', { minutes: 9999 }), date: '2027-03-11' }, { ...meal('Tacos'), date: '2027-03-10' }] } }
  const res = await adult('POST', '/api/gemini/plan', { dates: ['2027-03-11', '2027-03-10', '2027-03-12'], wish: 'Something spicy', replacing: { title: 'Fish pie', ingredients: ['spinach'] } })
  assert.deepEqual(res.body.meals.map((m: any) => [m.date, m.title, m.minutes]), [['2027-03-10', 'Tacos', 25], ['2027-03-11', 'Chilli', null]])
  assert.deepEqual([res.body.meals[0].ingredients, res.body.meals[0].method], [['500g beef mince', '2 onions'], '1. Chop\n2. Fry'])

  const [request] = google.asked
  assert.deepEqual([request.model, request.store, request.headers['x-goog-api-key'], request.response_format.mime_type], ['test-model', false, 'gemini-key', 'application/json'])
  assert.deepEqual(request.response_format.schema.properties.meals.items.properties.date.enum, ['2027-03-10', '2027-03-11', '2027-03-12'])
  const text = sent(request)
  for (const expected of ['no mushrooms', 'Beef mince (freezer)', 'Lasagne', 'Something spicy', 'Fish pie', 'spinach', '2027-03-10 (Wednesday)']) assert.ok(text.includes(expected), expected)
  for (const secret of ['Cod', 'Alex', 'Test house', 'Secretol', '9999', 'Clinic']) assert.ok(!JSON.stringify(request).includes(secret), secret)
  assert.equal((await adult('GET', '/api/dinners?from=2027-03-10&to=2027-03-17')).body.length, 0, 'still only a draft')

  const { uses: _, date, ...recipe } = res.body.meals[0]
  assert.equal((await adult('POST', '/api/dinners/plan', { meals: [{ date, recipe }, { date: 'bad', recipe }] })).status, 400)
  assert.equal((await adult('POST', '/api/dinners/plan', { meals: [{ date, recipe }] })).status, 200)
  const [saved] = (await adult('GET', '/api/recipes')).body
  assert.deepEqual([saved.title, saved.minutes], ['Tacos', 25])
  assert.equal((await adult('GET', '/api/today')).body.dinner.recipeId, saved.id)
})

test('photos and recipes come back as drafts', async (t) => {
  const { adult, google } = await hub(t)
  google.answer = { json: { items: [{ name: ' Cheddar ', place: 'fridge' }], meals: [1, 2, 3, 4].map((n) => meal(`Idea ${n}`)) } }
  const image = { data: Buffer.alloc(600_000, 1).toString('base64'), mime_type: 'image/jpeg' }
  const photo = await adult('POST', '/api/gemini/photo', { images: [image] })
  assert.equal(photo.status, 200, 'bigger than the usual limit')
  assert.deepEqual([photo.body.items, photo.body.meals.length], [[{ name: 'Cheddar', place: 'fridge' }], 3])
  assert.deepEqual(google.asked[0].input[0], { type: 'image', ...image })
  assert.equal((await adult('POST', '/api/gemini/photo', { images: [{ ...image, mime_type: 'image/svg+xml' }] })).status, 400)

  google.answer = { json: { found: true, recipe: meal('Omelette') } }
  const recipe = await adult('POST', '/api/gemini/recipe', { url: 'https://example.com/omelette', change: 'for 6' })
  assert.deepEqual([recipe.body.title, recipe.body.url], ['Omelette', 'https://example.com/omelette'])
  const text = sent(google.asked[1])
  assert.ok(text.includes('2 eggs') && text.includes('for 6') && !text.includes('Menu'))
  google.answer = { json: { found: false, recipe: meal('') } }
  assert.equal((await adult('POST', '/api/gemini/recipe', { text: 'hello' })).status, 400)
  assert.equal((await adult('POST', '/api/gemini/recipe', { url: 'file:///etc/passwd' })).status, 400)
  assert.equal((await adult('GET', '/api/recipes')).body.length, 0)
})

test('problems with Gemini are explained, and only adults can use it', async (t) => {
  const { adult, google, as } = await hub(t)
  const ask = async () => adult('POST', '/api/gemini/plan', { dates: ['2027-03-10'] })
  for (const [answer, message] of [
    [{ status: 401, raw: { error: { code: 'authentication', message: 'x' } } }, /key/], [{ status: 429, raw: {} }, /limit/], [{ status: 503, raw: {} }, /busy/],
    [{ raw: { status: 'incomplete', steps: [] } }, /fewer/], [{ raw: { status: 'failed' } }, /could not be used/], [{ json: { meals: 'no' } }, /could not be used/], [{ json: { meals: [] } }, /did not suggest/],
  ] as const) {
    google.answer = answer
    const res = await ask()
    assert.equal(res.status, 502)
    assert.match(res.body.error, message)
  }
  const before = google.asked.length
  for (const role of ['child', 'guest'] as const) {
    const { call } = await as(role)
    assert.equal((await call('GET', '/api/gemini')).status, 403)
    assert.equal((await call('POST', '/api/gemini/plan', { dates: ['2027-03-10'] })).status, 403)
  }
  assert.equal(google.asked.length, before)
})

test('without a key it is simply off', async (t) => {
  const { adult } = await hub(t, undefined, null)
  assert.equal((await adult('GET', '/api/gemini')).body.configured, false)
  assert.equal((await adult('POST', '/api/gemini/plan', { dates: ['2027-03-10'] })).status, 400)
})

test('recipe links cannot reach the home network', async () => {
  for (const a of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '172.20.0.1', '169.254.169.254', '100.100.100.100', '0.0.0.0', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:192.168.1.1', '2002:c0a8:0101::', 'nonsense']) assert.ok(!isPublic(a), a)
  for (const a of ['8.8.8.8', '151.101.0.81', '2a00:1450:4009::200e']) assert.ok(isPublic(a), a)
  for (const url of ['http://127.0.0.1/', 'http://[::1]/', 'http://2130706433/', 'http://localhost/', 'https://example.com:8443/', 'http://user@example.com/', 'ftp://example.com/']) {
    await assert.rejects(fetchPage(url), /not a public web page/, url)
  }
})

test('pages: recipe data if there is any, otherwise the words', () => {
  const data = { '@graph': [{ '@type': 'WebPage' }, { '@type': ['Recipe'], name: 'Pie', recipeIngredient: ['1 egg'], review: 'long' }] }
  assert.deepEqual(JSON.parse(readableText(`<script type="application/ld+json">${JSON.stringify(data)}</script>`)), { name: 'Pie', recipeIngredient: ['1 egg'] })
  assert.equal(readableText('<script type="application/ld+json">{bad</script><style>x</style><h1>Pie</h1><p>1 egg &amp; milk</p>'), 'Pie\n1 egg & milk')
})
