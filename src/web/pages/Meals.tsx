import { BookOpen, Camera, Check as Tick, ChevronLeft, ChevronRight, ExternalLink, Pencil, Plus, ShoppingBasket, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { addDays } from '../../shared/dates.ts'
import { parseIngredient, sameItem } from '../../shared/shopping.ts'
import type { Dinner, PantryItem, Recipe, RecipeDraft } from '../../shared/types.ts'
import { api, refresh, toast, useGemini } from '../api.ts'
import { useDinners, usePantry, useRecipes } from '../data.ts'
import { save as saveChange, tap } from '../offline.ts'
import { uuid } from '../storage.ts'
import { Danger, Dialog, Field, Form, IconButton, Loading, Panel, day, relativeDay, useNow, useSession } from '../ui.tsx'
import { ImportDialog, PhotoDialog, PlanDialog } from './Assistant.tsx'

type Open =
  | { kind: 'dinner'; date: string; dinner?: Dinner } | { kind: 'edit'; recipe?: Recipe; draft?: RecipeDraft } | { kind: 'view'; id: string } | { kind: 'shop'; dinners: Dinner[] }
  | { kind: 'plan'; swap?: Dinner } | { kind: 'photo' } | { kind: 'import'; recipe?: Recipe } | null

export function MealsPage() {
  const { isAdult } = useSession()
  const today = useNow().toISODate()!
  const [picked, setPicked] = useState<string | null>(null)
  const [open, setOpen] = useState<Open>(null)
  const [search, setSearch] = useState('')
  const from = picked ?? today
  const dinners = useDinners(from, addDays(from, 7))
  const recipes = useRecipes()
  const smart = !!useGemini(isAdult).data?.configured
  const pantry = usePantry().data ?? []
  const close = () => setOpen(null)

  const ingredients = (d: Dinner) => recipes.data?.find((r) => r.id === d.recipeId)?.ingredients ?? []
  const toBuy = (dinners.data ?? []).filter((d) => d.date >= today && !d.shopped && ingredients(d).length)
  const found = recipes.data?.filter((r) => r.title.toLowerCase().includes(search.trim().toLowerCase()))
  return (
    <div className="meals">
      <header className="bar">
        <h1>Meals</h1>
        <div className="group">
          <IconButton label="Earlier" onClick={() => setPicked(addDays(from, -7))}><ChevronLeft /></IconButton>
          <button onClick={() => setPicked(null)}>This week</button>
          <IconButton label="Later" onClick={() => setPicked(addDays(from, 7))}><ChevronRight /></IconButton>
        </div>
        {smart && <div className="group spaced">{addDays(from, 6) >= today && <button onClick={() => setOpen({ kind: 'plan' })}><Sparkles aria-hidden />Plan with Gemini</button>}
          <button onClick={() => setOpen({ kind: 'photo' })}><Camera aria-hidden />Scan fridge</button></div>}
        {isAdult && toBuy.length > 0 && <button className="primary" onClick={() => setOpen({ kind: 'shop', dinners: toBuy })}><ShoppingBasket aria-hidden />Shop for {toBuy.length === 1 ? '1 meal' : `${toBuy.length} meals`}</button>}
      </header>
      <div className="split">
        <Panel title={`${day(from).toFormat('d LLL')} – ${day(addDays(from, 6)).toFormat('d LLL')}`}>
          {!dinners.data ? <Loading error={dinners.error} /> : (
            <ul className="rows week" aria-busy={dinners.isPlaceholderData}>
              {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((date) => {
                const dinner = dinners.data?.find((d) => d.date === date)
                const name = date === today || date === addDays(today, 1) ? relativeDay(date, today) : day(date).toFormat('cccc')
                return (
                  <li key={date} className={date === today ? 'tonight' : ''}>
                    <span className="date"><b>{name}</b><small>{day(date).toFormat('d LLL')}</small></span>
                    <span className={dinner ? 'meal' : 'meal quiet'}>{dinner?.title ?? 'Nothing planned'}
                      {dinner?.prep && <small>{dinner.prep}</small>}
                      {dinner?.shopped && <small><Tick aria-hidden /> On the shopping list</small>}
                    </span>
                    {dinner?.recipeId && <IconButton label={`Recipe for ${dinner.title}`} onClick={() => setOpen({ kind: 'view', id: dinner.recipeId! })}><BookOpen /></IconButton>}
                    {!dinner?.recipeId && dinner?.recipeUrl && <a className="icon-link" href={dinner.recipeUrl} target="_blank" rel="noreferrer" aria-label={`Recipe for ${dinner.title}`}><ExternalLink aria-hidden /></a>}
                    {isAdult && <IconButton label={`${dinner ? 'Change' : 'Choose'} dinner for ${day(date).toFormat('cccc d LLLL')}`} onClick={() => setOpen({ kind: 'dinner', date, dinner })}>{dinner ? <Pencil /> : <Plus />}</IconButton>}
                  </li>
                )
              })}
            </ul>
          )}
        </Panel>
        <Panel title="Recipes" action={isAdult && <button onClick={() => setOpen({ kind: 'edit' })}><Plus aria-hidden />Add recipe</button>}>
          {!found ? <Loading error={recipes.error} /> : <>
            {smart && <button className="link" onClick={() => setOpen({ kind: 'import' })}><Sparkles aria-hidden />Import from a web page, text or photo</button>}
            {recipes.data!.length > 8 && <input type="search" aria-label="Find a recipe" placeholder="Find a recipe" value={search} onChange={(e) => setSearch(e.target.value)} />}
            {!found.length && <p className="quiet">{search ? 'No recipes match.' : 'Save the meals you cook often, with their ingredients.'}</p>}
            <ul className="rows">{found.map((r) => <li key={r.id}><button className="link" onClick={() => setOpen({ kind: 'view', id: r.id })}>{r.title}</button></li>)}</ul>
          </>}
        </Panel>
      </div>
      {open?.kind === 'dinner' && <DinnerDialog date={open.date} dinner={open.dinner} onClose={close} onSwap={smart && open.dinner && open.date >= today ? () => setOpen({ kind: 'plan', swap: open.dinner }) : undefined} />}
      {open?.kind === 'edit' && <RecipeDialog recipe={open.recipe} draft={open.draft} onClose={close} />}
      {open?.kind === 'view' && <RecipeView key={open.id} id={open.id} onClose={close} onEdit={(recipe) => setOpen({ kind: 'edit', recipe })} onAdapt={smart ? (recipe) => setOpen({ kind: 'import', recipe }) : undefined} />}
      {open?.kind === 'plan' && dinners.data && !dinners.isPlaceholderData && <PlanDialog from={from} swap={open.swap} onClose={close} />}
      {open?.kind === 'photo' && <PhotoDialog onClose={close} />}
      {open?.kind === 'import' && <ImportDialog recipe={open.recipe} onClose={close} onDraft={(draft) => setOpen({ kind: 'edit', draft })} />}
      {open?.kind === 'shop' && <ShopDialog dinners={open.dinners} recipes={recipes.data ?? []} pantry={pantry.filter((p) => p.stock === 'in')} onClose={close} />}
    </div>
  )
}

/** Typing the name of a saved recipe links the two. Anything else is just a meal name. */
export function DinnerDialog({ date, dinner, onClose, onSwap }: { date: string; dinner?: Dinner | null; onClose: () => void; onSwap?: () => void }) {
  const recipes = useRecipes().data ?? []
  const today = useNow().toISODate()!
  const [title, setTitle] = useState(dinner?.title ?? '')
  const [prep, setPrep] = useState(dinner?.prep ?? '')
  const [wrotePrep, setWrotePrep] = useState(false)
  const [url, setUrl] = useState(dinner?.recipeId ? '' : dinner?.recipeUrl ?? '')
  const match = (name: string) => (dinner?.recipeId && name === dinner.title ? recipes.find((r) => r.id === dinner.recipeId) : undefined)
    ?? recipes.find((r) => r.title.toLowerCase() === name.trim().toLowerCase())
  const recipe = match(title)
  const save = async (dinner: Pick<Dinner, 'title' | 'prep' | 'recipeUrl' | 'recipeId'>) => { await saveChange({ do: 'setDinner', date, dinner }); onClose() }
  return (
    <Dialog title={date === today ? 'Tonight’s dinner' : `Dinner on ${day(date).toFormat('cccc d LLL')}`} onClose={onClose}>
      <Form submit="Save" onSave={() => save({ title: recipe?.title ?? title.trim(), prep: prep.trim(), recipeUrl: recipe ? '' : url, recipeId: recipe?.id ?? null })}
        extra={dinner && <button type="button" onClick={() => void tap({ do: 'setDinner', date, dinner: { title: '', prep: '', recipeUrl: '', recipeId: null } }).then((ok) => { if (ok) onClose() })}>Clear dinner</button>}>
        {onSwap && <button type="button" onClick={onSwap}><Sparkles aria-hidden />Suggest a swap</button>}
        <Field label="Meal" hint={recipe ? 'Uses your saved recipe.' : 'Pick a saved recipe or type anything.'}>
          <input autoFocus required maxLength={120} value={title} list="recipes" autoComplete="off" placeholder="Fish pie" onChange={(e) => {
            const next = match(e.target.value)
            // The old note was for the old meal, so take the new recipe's, unless one was written just now.
            if (!wrotePrep && next?.id !== recipe?.id && (next || prep === recipe?.prep)) setPrep(next?.prep ?? '')
            setTitle(e.target.value)
          }} />
        </Field>
        <datalist id="recipes">{recipes.map((r) => <option key={r.id} value={r.title} />)}</datalist>
        <Field label="Prep note"><input maxLength={500} value={prep} onChange={(e) => { setPrep(e.target.value); setWrotePrep(true) }} placeholder="Take the fish out of the freezer" /></Field>
        {!recipe && <Field label="Recipe link"><input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" /></Field>}
      </Form>
    </Dialog>
  )
}

export function RecipeView({ id, onClose, onEdit, onAdapt }: { id: string; onClose: () => void; onEdit?: (r: Recipe) => void; onAdapt?: (r: Recipe) => void }) {
  const { isAdult } = useSession()
  const { data, error } = useRecipes()
  const recipe = data?.find((r) => r.id === id)
  if (!recipe) return <Dialog title="Recipe" onClose={onClose}>{data ? <p>This recipe has been deleted.</p> : <Loading error={error} />}</Dialog>
  return (
    <Dialog title={recipe.title} onClose={onClose}>
      {recipe.minutes && <p className="quiet">{recipe.minutes} minutes</p>}
      {recipe.url && <p><a href={recipe.url} target="_blank" rel="noreferrer">Open the original <ExternalLink aria-hidden /></a></p>}
      {recipe.prep && <p><b>Beforehand:</b> {recipe.prep}</p>}
      {recipe.ingredients.length > 0 && <section><h3>Ingredients</h3><ul className="bullets">{recipe.ingredients.map((line, i) => <li key={i}>{line}</li>)}</ul></section>}
      {recipe.method && <section><h3>Method</h3><p className="long">{recipe.method}</p></section>}
      {isAdult && onEdit && <footer className="remove"><button onClick={() => onEdit(recipe)}><Pencil aria-hidden />Edit recipe</button>{onAdapt && <button onClick={() => onAdapt(recipe)}><Sparkles aria-hidden />Adapt with Gemini</button>}</footer>}
    </Dialog>
  )
}

function RecipeDialog({ recipe, draft, onClose }: { recipe?: Recipe; draft?: RecipeDraft; onClose: () => void }) {
  const start = recipe ?? draft
  const [form, setForm] = useState({
    title: start?.title ?? '', ingredients: start?.ingredients.join('\n') ?? '', method: start?.method ?? '', prep: start?.prep ?? '', url: start?.url ?? '',
    minutes: start?.minutes?.toString() ?? '',
  })
  const bind = (key: keyof typeof form) => ({ value: form[key], onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }) })
  return (
    <Dialog title={recipe ? 'Edit recipe' : draft ? 'Check this recipe' : 'Add recipe'} onClose={onClose}>
      <Form submit={recipe ? 'Save' : 'Add recipe'} onSave={async () => {
        const ingredients = form.ingredients.split('\n').map((line) => line.trim()).filter(Boolean)
        await saveChange({ do: recipe ? 'editRecipe' : 'addRecipe', recipe: { ...form, id: recipe?.id ?? uuid(), title: form.title.trim(), ingredients, minutes: form.minutes ? Number(form.minutes) : null } })
        onClose()
      }} extra={recipe && <Danger label="Delete" confirm="Tap again to delete" onConfirm={() => void tap({ do: 'removeRecipe', id: recipe.id, name: recipe.title }).then((ok) => { if (ok) onClose() })} />}>
        <Field label="Name"><input autoFocus={!recipe} required maxLength={120} {...bind('title')} /></Field>
        <Field label="Ingredients" hint="One on each line. You can paste a whole list."><textarea rows={7} {...bind('ingredients')} placeholder={'500g beef mince\n2 onions, chopped\n1 tin of tomatoes'} /></Field>
        <Field label="Minutes to make"><input type="number" inputMode="numeric" min={1} max={2880} {...bind('minutes')} /></Field>
        <Field label="Prep note" hint="Shown on the day, such as what to defrost."><input maxLength={500} {...bind('prep')} /></Field>
        <Field label="Method"><textarea rows={4} maxLength={20000} {...bind('method')} /></Field>
        <Field label="Web link"><input type="url" {...bind('url')} placeholder="https://" /></Field>
      </Form>
    </Dialog>
  )
}

function ShopDialog({ dinners, recipes, pantry, onClose }: { dinners: Dinner[]; recipes: Recipe[]; pantry: PantryItem[]; onClose: () => void }) {
  const inStock = (line: string) => pantry.find((p) => sameItem(p.name, parseIngredient(line).name))
  const meals = dinners.map((d) => ({ ...d, lines: (recipes.find((r) => r.id === d.recipeId)?.ingredients ?? []).map((text, i) => ({ key: `${d.date}/${i}`, text, stock: inStock(text) })) }))
  // Things the pantry says are in stock start unticked.
  const [have, setHave] = useState<ReadonlySet<string>>(() => new Set(meals.flatMap((m) => m.lines).filter((l) => l.stock).map((l) => l.key)))
  const lines = meals.flatMap((m) => m.lines).filter((l) => !have.has(l.key))
  const toggle = (key: string) => setHave((old) => { const next = new Set(old); if (!next.delete(key)) next.add(key); return next })
  return (
    <Dialog title="Add to shopping list" onClose={onClose}>
      <Form submit={lines.length ? `Add ${lines.length} ${lines.length === 1 ? 'item' : 'items'}` : 'I have everything'} onSave={async () => {
        await api('POST', '/api/dinners/shop', { dates: meals.map((m) => m.date), lines: lines.map((l) => l.text) })
        refresh('home', 'shopping')
        toast(lines.length ? 'Added to the shopping list' : 'Marked as shopped for')
        onClose()
      }}>
        <p className="hint">Untick anything you already have.</p>
        {meals.map((m) => (
          <fieldset key={m.date}><legend>{m.title} <small>{day(m.date).toFormat('cccc')}</small></legend>
            {m.lines.map((l) => <label key={l.key} className="check"><input type="checkbox" checked={!have.has(l.key)} onChange={() => toggle(l.key)} /><span>{l.text}{l.stock && <small> in the {l.stock.place}</small>}</span></label>)}
          </fieldset>
        ))}
      </Form>
    </Dialog>
  )
}
