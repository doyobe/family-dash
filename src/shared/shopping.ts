export const AISLES = [
  'Produce', 'Bakery', 'Dairy & eggs', 'Butcher & fish', 'Cupboard', 'Frozen', 'Drinks', 'Household', 'Toiletries & pharmacy', 'Other',
] as const
export type Aisle = (typeof AISLES)[number]

// Checked in order; the longest matching phrase wins, so "tomato ketchup" is Cupboard, not Produce.
const KEYWORDS: Record<Exclude<Aisle, 'Other'>, string> = {
  'Produce': 'apple,banana,orange,lemon,lime,grape,berry,strawberry,raspberry,blueberry,pear,melon,avocado,tomato,potato,onion,garlic,ginger,carrot,broccoli,cauliflower,pepper,cucumber,lettuce,salad,spinach,kale,cabbage,mushroom,courgette,aubergine,leek,celery,sweetcorn,parsnip,herb,coriander,basil,parsley,satsuma,mango,pineapple,plum,peach',
  'Bakery': 'bread,roll,bagel,wrap,pitta,naan,croissant,crumpet,muffin,baguette,bun,cake,loaf',
  'Dairy & eggs': 'milk,egg,butter,cheese,cheddar,mozzarella,feta,yoghurt,yogurt,cream,margarine,spread,creme fraiche,oat milk',
  'Butcher & fish': 'chicken,beef,mince,pork,lamb,sausage,bacon,ham,steak,turkey,salmon,cod,prawn,fish,gammon,chorizo',
  'Cupboard': 'pasta,spaghetti,penne,macaroni,lasagne,couscous,passata,curry paste,stock cube,rice,flour,sugar,salt,black pepper,oil,vinegar,cereal,porridge,oats,beans,baked beans,tinned tomato,chopped tomato,tomato ketchup,ketchup,mayo,mustard,stock,soup,noodle,sauce,spice,honey,jam,peanut butter,marmite,biscuit,crisp,chocolate,crackers,nuts,lentil,chickpea,tuna,cereal bar,tomato puree,pet food,dog food,cat food,fish sauce,chicken stock,coconut milk',
  'Frozen': 'frozen,ice cream,fish finger,oven chip,frozen pea,ice lolly,pizza,ice cube',
  'Drinks': 'juice,orange juice,apple juice,squash,water,cola,coke,lemonade,wine,beer,tea,teabag,coffee,gin,cider,tonic',
  'Household': 'loo roll,toilet roll,toilet paper,kitchen roll,bin bag,washing up liquid,detergent,washing powder,fabric softener,bleach,dishwasher tablet,sponge,foil,cling film,baking paper,battery,batteries,light bulb,candle,cleaner,tissue',
  'Toiletries & pharmacy': 'shampoo,conditioner,shower gel,soap,toothpaste,toothbrush,deodorant,razor,nappies,wipes,plaster,paracetamol,ibuprofen,calpol,antihistamine,sun cream,suncream,moisturiser,cotton wool,vitamins',
}

const LOOKUP = Object.entries(KEYWORDS)
  .flatMap(([aisle, words]) => words.split(',').map((word) => ({ word, aisle: aisle as Aisle })))
  .sort((a, b) => b.word.length - a.word.length)

export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')

/** Whether two names mean the same thing to buy, so "onion" joins "onions". */
export const sameItem = (a: string, b: string) => singular(nameKey(a)) === singular(nameKey(b))
const singular = (key: string) => key.replace(/ies$/, 'y').replace(/oes$/, 'o').replace(/([^su])s$/, '$1')

export function guessAisle(name: string): Aisle {
  const key = nameKey(name)
  const hit = LOOKUP.find(({ word }) => new RegExp(`\\b${word.replace(/y$/, '(y|ie)')}(e?s)?\\b`).test(key))
  return hit?.aisle ?? 'Other'
}

const AMOUNT = String.raw`\d+(?:[.,/]\d+)?(?:\s*[½¼¾⅓⅔])?|[½¼¾⅓⅔]`
const MEASURE = new RegExp(String.raw`^((?:${AMOUNT})\s*(?:kg|g|ml|cl|l|litres?|pints?|lb|oz|tbsps?|tsps?|tablespoons?|teaspoons?|cloves?|packs?|packets?|bags?|jars?|bottles?|bunch(?:es)?|slices?|cans?)\b\.?)\s+(?:of\s+)?(.+)$`, 'i')
const PLAIN = new RegExp(String.raw`^(${AMOUNT})\s+(?!x\b)([a-z].+)$`, 'i')

/** "2x milk", "500g mince", "2 tins of tomatoes", "milk x2" → name and quantity. Anything else is left alone. */
export function parseItem(text: string): { name: string; qty: string } {
  const clean = text.trim().replace(/\s+/g, ' ')
  const lead = /^(\d+)\s*x\s+(.+)$/i.exec(clean) ?? MEASURE.exec(clean) ?? PLAIN.exec(clean)
  // "2 tins of tomatoes" belongs with the tinned food, not the fresh.
  if (lead) return { qty: lead[1]!, name: lead[2]!.replace(/^tins?\s+(?:of\s+)?/i, 'tinned ') }
  const trail = /^(.+?)\s+x\s*(\d+)$/i.exec(clean)
  if (trail) return { qty: trail[2]!, name: trail[1]! }
  return { name: clean, qty: '' }
}

/** What to buy for a recipe line: "2 onions, finely chopped" → 2 onions. */
export const parseIngredient = (line: string) => parseItem(line.replace(/\s*\([^)]*\)/g, '').replace(/,(?!\d).*$/, '').trim() || line)

/** Adds two amounts: "2" and "3" → "5", "500g" and "250 g" → "750g", "2" and "500g" → "2 + 500g". */
export function addQty(a: string, b: string): string {
  if (!a || !b) return a || b
  const [x, y] = [a, b].map((q) => /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i.exec(q))
  if (x && y && x[2]!.toLowerCase() === y[2]!.toLowerCase()) return `${Number((Number(x[1]) + Number(y[1])).toFixed(2))}${x[2] && a.includes(' ') ? ' ' : ''}${x[2]}`
  return `${a} + ${b}`
}

export const splitItems = (text: string) => text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)
