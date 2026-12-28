import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hub } from './helpers.ts'

test('meals: plan from a recipe, shop for it on top of the list, once', async (t) => {
  const { adult } = await hub(t)
  const recipe = { title: 'Chilli', url: 'https://example.com/chilli', ingredients: ['500g beef mince', '', '2 onions, chopped', '1 tin kidney beans'], prep: 'Defrost the mince' }
  const { id } = (await adult('POST', '/api/recipes', recipe)).body
  assert.deepEqual((await adult('GET', '/api/recipes')).body[0].ingredients, ['500g beef mince', '2 onions, chopped', '1 tin kidney beans'])

  await adult('PUT', '/api/dinners/2027-03-10', { title: 'Chilli', recipeId: id, prep: 'Defrost the mince' })
  await adult('PUT', '/api/dinners/2027-03-12', { title: 'Takeaway' })
  const { dinner } = (await adult('GET', '/api/today')).body
  assert.deepEqual([dinner.title, dinner.recipeUrl, dinner.recipeId, dinner.shopped], ['Chilli', 'https://example.com/chilli', id, false])

  await adult('POST', '/api/shopping', { text: '3 onions' })
  await adult('POST', '/api/dinners/shop', { dates: ['2027-03-10'], lines: ['500g beef mince', '2 onions, chopped'] })
  const { items } = (await adult('GET', '/api/shopping')).body
  assert.deepEqual(items.map((i: any) => [i.name, i.qty, i.aisle]), [['beef mince', '500g', 'Butcher & fish'], ['onions', '5', 'Produce']])

  const week = async () => (await adult('GET', '/api/dinners?from=2027-03-10&to=2027-03-17')).body
  assert.deepEqual((await week()).map((d: any) => [d.title, d.shopped]), [['Chilli', true], ['Takeaway', false]])
  await adult('PUT', '/api/dinners/2027-03-10', { title: 'Chilli', recipeId: id, prep: 'New note' })
  assert.equal((await week())[0].shopped, true, 'editing the note keeps it')
  await adult('PUT', '/api/dinners/2027-03-10', { title: 'Soup' })
  assert.equal((await week())[0].shopped, false, 'a different meal needs shopping')
})

test('meals: deleting a recipe keeps the plan, and only adults change either', async (t) => {
  const { adult, as } = await hub(t)
  const { id } = (await adult('POST', '/api/recipes', { title: 'Pie' })).body
  await adult('PUT', '/api/dinners/2027-03-10', { title: 'Pie', recipeId: id })
  const child = (await as('child')).call
  assert.equal((await child('GET', '/api/recipes')).body.length, 1)
  assert.equal((await child('PUT', '/api/dinners/2027-03-10', { title: 'Sweets' })).status, 403)
  assert.equal((await child('DELETE', `/api/recipes/${id}`)).status, 403)
  assert.equal((await adult('POST', '/api/recipes', { title: 'x', url: 'javascript:alert(1)' })).status, 400)
  assert.equal((await adult('PUT', '/api/dinners/2027-03-11', { title: 'x', recipeId: 'gone' })).status, 400)
  await adult('DELETE', `/api/recipes/${id}`)
  const { dinner } = (await adult('GET', '/api/today')).body
  assert.deepEqual([dinner.title, dinner.recipeId], ['Pie', null])
  assert.equal((await adult('GET', '/api/export')).body.dinners.length, 1)
})
