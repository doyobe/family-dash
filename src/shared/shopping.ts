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
  'Cupboard': 'pasta,rice,flour,sugar,salt,black pepper,oil,vinegar,cereal,porridge,oats,beans,baked beans,tinned tomato,chopped tomato,tomato ketchup,ketchup,mayo,mustard,stock,soup,noodle,sauce,spice,honey,jam,peanut butter,marmite,biscuit,crisp,chocolate,crackers,nuts,lentil,chickpea,tuna,cereal bar,tomato puree,pet food,dog food,cat food,fish sauce,chicken stock,coconut milk',
  'Frozen': 'frozen,ice cream,fish finger,oven chip,frozen pea,ice lolly,pizza,ice cube',
  'Drinks': 'juice,orange juice,apple juice,squash,water,cola,coke,lemonade,wine,beer,tea,teabag,coffee,gin,cider,tonic',
  'Household': 'loo roll,toilet roll,toilet paper,kitchen roll,bin bag,washing up liquid,detergent,washing powder,fabric softener,bleach,dishwasher tablet,sponge,foil,cling film,baking paper,battery,batteries,light bulb,candle,cleaner,tissue',
  'Toiletries & pharmacy': 'shampoo,conditioner,shower gel,soap,toothpaste,toothbrush,deodorant,razor,nappies,wipes,plaster,paracetamol,ibuprofen,calpol,antihistamine,sun cream,suncream,moisturiser,cotton wool,vitamins',
}

const LOOKUP = Object.entries(KEYWORDS)
  .flatMap(([aisle, words]) => words.split(',').map((word) => ({ word, aisle: aisle as Aisle })))
  .sort((a, b) => b.word.length - a.word.length)

export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')

export function guessAisle(name: string): Aisle {
  const key = nameKey(name)
  const hit = LOOKUP.find(({ word }) => new RegExp(`\\b${word.replace(/y$/, '(y|ie)')}(e?s)?\\b`).test(key))
  return hit?.aisle ?? 'Other'
}

/** "2x milk", "2 x milk", "milk x2" → name and quantity. Anything else is left alone. */
export function parseItem(text: string): { name: string; qty: string } {
  const clean = text.trim().replace(/\s+/g, ' ')
  const lead = /^(\d+)\s*x\s+(.+)$/i.exec(clean) ?? /^(\d+)\s+(?!x\b)([a-z].+)$/i.exec(clean)
  if (lead) return { qty: lead[1]!, name: lead[2]! }
  const trail = /^(.+?)\s+x\s*(\d+)$/i.exec(clean)
  if (trail) return { qty: trail[2]!, name: trail[1]! }
  return { name: clean, qty: '' }
}

export const splitItems = (text: string) => text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)
