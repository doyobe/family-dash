import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DateTime } from 'luxon'
import { nextOccurrence, occurrences, parseTaskText, toRRule } from '../src/shared/dates.ts'
import { addQty, guessAisle, parseIngredient, parseItem, sameItem } from '../src/shared/shopping.ts'

test('chores on the 31st do not drift', () => {
  assert.equal(nextOccurrence('2027-01-31', 'MONTHLY', 1, '2027-01-31'), '2027-02-28')
  assert.equal(nextOccurrence('2027-01-31', 'MONTHLY', 1, '2027-02-28'), '2027-03-31')
  assert.equal(nextOccurrence('2027-01-04', 'WEEKLY', 2, '2027-01-20'), '2027-02-01')
  assert.equal(nextOccurrence('2027-06-01', 'WEEKLY', 1, '2027-01-01'), '2027-06-01')
})

test('repeating events keep their local time when the clocks change', () => {
  const start = DateTime.fromISO('2027-03-22T18:00', { zone: 'Europe/London' })
  const all = [...occurrences(start, { freq: 'WEEKLY', interval: 1 }, start.plus({ weeks: 3 }))]
  assert.deepEqual(all.map((d) => d.toUTC().hour), [18, 17, 17])
})

test('repeat rules for Google', () => {
  assert.equal(toRRule({ freq: 'WEEKLY', interval: 2, until: '2027-06-30' }, false, 'Europe/London'), 'RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20270630T225959Z')
  assert.equal(toRRule({ freq: 'YEARLY', interval: 1, until: '2030-01-01' }, true, 'Europe/London'), 'RRULE:FREQ=YEARLY;INTERVAL=1;UNTIL=20300101')
})

test('quick-added to-dos pick up a day', () => {
  // 10 March 2027 is a Wednesday.
  assert.deepEqual(parseTaskText('Ring dentist tomorrow', '2027-03-10'), { title: 'Ring dentist', due: '2027-03-11' })
  assert.deepEqual(parseTaskText('Post letter by Wednesday', '2027-03-10'), { title: 'Post letter', due: '2027-03-17' })
  assert.deepEqual(parseTaskText('Fix gate', '2027-03-10'), { title: 'Fix gate', due: null })
})

test('shopping items', () => {
  assert.deepEqual(parseItem('2x milk'), { name: 'milk', qty: '2' })
  assert.deepEqual(parseItem('eggs x 12'), { name: 'eggs', qty: '12' })
  assert.deepEqual(parseItem('7up'), { name: '7up', qty: '' })
  const expected = { 'Semi-skimmed milk': 'Dairy & eggs', 'tomato ketchup': 'Cupboard', Tomatoes: 'Produce', Strawberries: 'Produce', 'frozen peas': 'Frozen', 'Loo roll': 'Household', Widget: 'Other' }
  for (const [name, aisle] of Object.entries(expected)) assert.equal(guessAisle(name), aisle, name)
})

test('recipe lines become things to buy', () => {
  const cases: [string, string, string][] = [
    ['500g beef mince', '500g', 'beef mince'], ['2 onions, finely chopped', '2', 'onions'], ['2 tins of tomatoes', '2', 'tinned tomatoes'],
    ['1 tbsp olive oil', '1 tbsp', 'olive oil'], ['½ tsp salt', '½ tsp', 'salt'], ['1.5 kg potatoes (peeled)', '1.5 kg', 'potatoes'],
    ['3 cloves garlic', '3 cloves', 'garlic'], ['2 lemons', '2', 'lemons'], ['1,5 l milk', '1,5 l', 'milk'], ['Salt and pepper', '', 'Salt and pepper'],
  ]
  for (const [line, qty, name] of cases) assert.deepEqual(parseIngredient(line), { name, qty }, line)
  assert.equal(guessAisle('tinned tomatoes'), 'Cupboard')
})

test('singular and plural are one item', () => {
  for (const [a, b] of [['onion', 'Onions'], ['tomatoes', 'tomato'], ['berries', 'berry']] as const) assert.ok(sameItem(a, b), a)
  for (const [a, b] of [['milk', 'oat milk'], ['peas', 'pears'], ['hummus', 'hummu']] as const) assert.ok(!sameItem(a, b), a)
})

test('amounts add up', () => {
  assert.deepEqual([addQty('', '2'), addQty('2', '3'), addQty('500g', '250 g'), addQty('2', '500g'), addQty('2 tbsp', '1 tbsp')], ['2', '5', '750g', '2 + 500g', '3 tbsp'])
})
