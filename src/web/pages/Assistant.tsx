import { RefreshCw } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { addDays } from '../../shared/dates.ts'
import type { Dinner, MealIdea, Place, Recipe, RecipeDraft } from '../../shared/types.ts'
import { api, client, refresh, toast, useGemini } from '../api.ts'
import { useDinners, useRecipes } from '../data.ts'
import { Check, Dialog, Field, Form, Tabs, day, relativeDay, useNow } from '../ui.tsx'
import { PLACE_NAMES } from './Pantry.tsx'

/** Gemini can take a while to think, so allow longer than usual. */
const ask = <T,>(path: string, body: unknown) => api<T>('POST', `/api/gemini/${path}`, body, 100_000)
const CHECK = 'Gemini can make mistakes. Check for allergies, and that meat and fish are cooked properly.'
const toRecipe = ({ uses: _, ...recipe }: MealIdea): RecipeDraft => recipe
/** "Today", "Tomorrow" or "Mon 4 Jan", with a warning if a dinner is already planned. */
const dayName = (date: string, today: string, planned: Dinner[]) => {
  const dinner = planned.find((p) => p.date === date)
  return `${date <= addDays(today, 1) ? relativeDay(date, today) : day(date).toFormat('ccc d LLL')}${dinner ? ` (replaces ${dinner.title})` : ''}`
}
const mealsPlanned = (n: number) => `${n} ${n === 1 ? 'meal' : 'meals'}`

/** Shrinks photos before they leave the phone. Redrawing also drops hidden details such as where they were taken. */
async function shrink(file: File): Promise<{ data: string; mime_type: string }> {
  const picture = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} is not a photo this browser can read`) })
  const scale = Math.min(1, 1600 / Math.max(picture.width, picture.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(picture.width * scale)
  canvas.height = Math.round(picture.height * scale)
  canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height)
  picture.close()
  return { data: canvas.toDataURL('image/jpeg', 0.8).split(',')[1]!, mime_type: 'image/jpeg' }
}
function Photos({ label, onChange }: { label: string; onChange: (files: File[]) => void }) {
  return <Field label={label} hint="Up to 4 photos."><input type="file" accept="image/*" multiple required onChange={(e) => onChange([...(e.target.files ?? [])].slice(0, 4))} /></Field>
}

function Idea({ meal, children }: { meal: MealIdea; children?: ReactNode }) {
  return (
    <div className="idea">
      <h3>{meal.title}{meal.minutes && <small> {meal.minutes} min</small>}</h3>
      {meal.uses.length > 0 && <p className="hint">Uses your {meal.uses.join(', ')}</p>}
      <details><summary>Recipe</summary><ul className="bullets">{meal.ingredients.map((line, i) => <li key={i}>{line}</li>)}</ul><p className="long">{meal.method}</p></details>
      {children}
    </div>
  )
}

/** Plans several days, or suggests a swap for one. */
export function PlanDialog({ from, swap, onClose }: { from: string; swap?: Dinner; onClose: () => void }) {
  const today = useNow().toISODate()!
  const gemini = useGemini().data
  const recipes = useRecipes().data ?? []
  const planned = useDinners(from, addDays(from, 7)).data ?? []
  const week = Array.from({ length: 7 }, (_, i) => addDays(from, i)).filter((d) => d >= today)
  const [dates, setDates] = useState<string[]>(() => (swap ? [swap.date] : week.filter((d) => !planned.some((p) => p.date === d))))
  const [rules, setRules] = useState(gemini?.rules ?? '')
  const [wish, setWish] = useState('')
  const [draft, setDraft] = useState<(MealIdea & { date: string; chosen: boolean })[] | null>(null)
  const [swapping, setSwapping] = useState('')
  const [error, setError] = useState('')

  const existing = (skip: string[]) => planned.filter((d) => !skip.includes(d.date)).map((d) => ({ title: d.title, ingredients: recipes.find((r) => r.id === d.recipeId)?.ingredients ?? [] }))
  const suggest = async (days: string[], replacing: { title: string; ingredients: string[] } | null, keep: MealIdea[] = []) =>
    (await ask<{ meals: (MealIdea & { date: string })[] }>('plan', {
      dates: days, wish, replacing, others: [...existing([...days, ...(draft ?? []).map((m) => m.date)]), ...keep.map((m) => ({ title: m.title, ingredients: m.ingredients }))].slice(0, 14),
    })).meals.map((m) => ({ ...m, chosen: true }))

  if (!draft) {
    return (
      <Dialog title={swap ? `Swap ${swap.title}` : 'Plan with Gemini'} onClose={onClose}>
        <Form submit={swap ? 'Suggest a swap' : 'Suggest meals'} busyText="Thinking…" onSave={async () => {
          if (!dates.length) throw new Error('Choose at least one day')
          if (rules !== gemini?.rules) {
            await api('PUT', '/api/gemini/rules', { rules })
            await client.invalidateQueries({ queryKey: ['gemini'] })
          }
          setDraft(await suggest(dates, swap ? { title: swap.title, ingredients: recipes.find((r) => r.id === swap.recipeId)?.ingredients ?? [] } : null))
        }}>
          {!swap && <fieldset className="day-picks"><legend>Which days?</legend>
            {week.map((d) => <Check key={d} label={dayName(d, today, planned)} checked={dates.includes(d)} onChange={(on) => setDates(on ? [...dates, d] : dates.filter((x) => x !== d))} />)}
          </fieldset>}
          <Field label="House rules" hint="Remembered for next time. Leave out names and medical details."><textarea rows={3} maxLength={1000} value={rules} onChange={(e) => setRules(e.target.value)} placeholder="Feeds 4. Under 30 minutes on weeknights. No mushrooms." /></Field>
          <Field label="Anything you fancy?"><input maxLength={500} value={wish} onChange={(e) => setWish(e.target.value)} placeholder="Something with fish" /></Field>
          <p className="hint">Sends your pantry list, recent and planned meals and house rules to Google. Nothing is saved until you approve it.</p>
        </Form>
      </Dialog>
    )
  }
  const chosen = draft.filter((m) => m.chosen)
  return (
    <Dialog title="Gemini’s suggestions" onClose={onClose}>
      <Form submit={`Add ${mealsPlanned(chosen.length)} to the plan`} onSave={async () => {
        if (!chosen.length) throw new Error('Tick at least one meal')
        await api('POST', '/api/dinners/plan', { meals: chosen.map(({ date, chosen: _, ...meal }) => ({ date, recipe: toRecipe(meal) })) })
        refresh('home', 'meals')
        toast('Added to your plan. Use “Shop for meals” when you’re ready.')
        onClose()
      }}>
        <p className="hint">{CHECK}</p>
        {draft.map((m) => (
          <Idea key={m.date} meal={m}>
            <div className="group">
              <Check label={dayName(m.date, today, planned)} checked={m.chosen} onChange={(on) => setDraft(draft.map((x) => (x === m ? { ...x, chosen: on } : x)))} />
              <button type="button" disabled={!!swapping} onClick={async () => {
                setSwapping(m.date)
                setError('')
                try {
                  const [next] = await suggest([m.date], m, draft.filter((x) => x !== m))
                  setDraft((old) => old!.map((x) => (x.date === m.date ? next! : x)))
                } catch (e) { setError((e as Error).message) } finally { setSwapping('') }
              }}><RefreshCw aria-hidden />{swapping === m.date ? 'Thinking…' : 'Swap'}</button>
            </div>
          </Idea>
        ))}
        {error && <p className="error" role="alert">{error}</p>}
      </Form>
    </Dialog>
  )
}

interface Found { items: { name: string; place: Place }[]; meals: MealIdea[] }
export function PhotoDialog({ onClose }: { onClose: () => void }) {
  const today = useNow().toISODate()!
  const planned = useDinners(today, addDays(today, 7)).data ?? []
  const [files, setFiles] = useState<File[]>([])
  const [found, setFound] = useState<Found | null>(null)
  const [skip, setSkip] = useState<ReadonlySet<number>>(new Set())
  const [days, setDays] = useState<Record<number, string>>({})
  if (!found) {
    return (
      <Dialog title="What can we make?" onClose={onClose}>
        <Form submit="Look inside" busyText="Looking…" onSave={async () => {
          setFound(await ask<Found>('photo', { images: await Promise.all(files.map(shrink)) }))
        }}>
          <Photos label="Photos of the fridge or cupboard" onChange={setFiles} />
          <p className="hint">Photos go to Google along with your pantry list and house rules. Keep people, letters and medicines out of the picture. The hub doesn’t keep the photos.</p>
        </Form>
      </Dialog>
    )
  }
  const items = found.items.filter((_, i) => !skip.has(i))
  const chosen = found.meals.flatMap((meal, i) => (days[i] ? [{ date: days[i], recipe: toRecipe(meal) }] : []))
  return (
    <Dialog title="Here’s what Gemini found" onClose={onClose}>
      <Form submit="Save" onSave={async () => {
        if (new Set(chosen.map((p) => p.date)).size < chosen.length) throw new Error('Two meals are on the same day')
        // Harmless to repeat if the second step fails, because the pantry never lists anything twice.
        if (items.length) await api('POST', '/api/pantry', { items })
        if (chosen.length) await api('POST', '/api/dinners/plan', { meals: chosen })
        refresh('pantry', 'home', 'meals')
        toast([items.length && 'Pantry updated', chosen.length && `${mealsPlanned(chosen.length)} planned`].filter(Boolean).join('. ') || 'Nothing saved')
        onClose()
      }}>
        <fieldset><legend>Add to your pantry</legend>
          {!found.items.length && <p className="hint">Nothing could be made out. Try a brighter or closer photo.</p>}
          {found.items.map((item, i) => <Check key={i} label={`${item.name} (${PLACE_NAMES[item.place].toLowerCase()})`} checked={!skip.has(i)} onChange={(on) => setSkip((old) => { const next = new Set(old); if (on) next.delete(i); else next.add(i); return next })} />)}
        </fieldset>
        <section><h3>Dinner ideas</h3><p className="hint">{CHECK}</p></section>
        {found.meals.map((meal, i) => (
          <Idea key={i} meal={meal}>
            <select aria-label={`Day for ${meal.title}`} value={days[i] ?? ''} onChange={(e) => setDays({ ...days, [i]: e.target.value })}>
              <option value="">Don’t plan this</option>
              {Array.from({ length: 7 }, (_, n) => addDays(today, n)).map((d) => <option key={d} value={d}>{dayName(d, today, planned)}</option>)}
            </select>
          </Idea>
        ))}
      </Form>
    </Dialog>
  )
}

type Source = 'url' | 'text' | 'photo'
/** Reads a recipe from somewhere, or adapts a saved one, then hands over a draft to check. */
export function ImportDialog({ recipe, onDraft, onClose }: { recipe?: Recipe; onDraft: (draft: RecipeDraft) => void; onClose: () => void }) {
  const [source, setSource] = useState<Source>(recipe ? 'text' : 'url')
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [change, setChange] = useState('')
  return (
    <Dialog title={recipe ? `Adapt ${recipe.title}` : 'Import a recipe'} onClose={onClose}>
      {!recipe && <Tabs label="Where is it?" value={source} options={[['url', 'Web page'], ['text', 'Text'], ['photo', 'Photo']]} onChange={setSource} />}
      <Form submit={recipe ? 'Adapt' : 'Read recipe'} busyText="Reading…" onSave={async () => {
        const saved = recipe && [recipe.title, ...recipe.ingredients, recipe.method, recipe.prep].join('\n')
        onDraft(await ask<RecipeDraft>('recipe', {
          url: source === 'url' ? url : null, text: saved ?? (source === 'text' ? text : ''), images: source === 'photo' ? await Promise.all(files.map(shrink)) : [], change,
        }))
      }}>
        {source === 'url' && <Field label="Web address"><input type="url" autoFocus required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" /></Field>}
        {source === 'text' && !recipe && <Field label="Recipe or rough idea"><textarea autoFocus required rows={7} maxLength={40000} value={text} onChange={(e) => setText(e.target.value)} /></Field>}
        {source === 'photo' && <Photos label="Photos of the recipe" onChange={setFiles} />}
        <Field label={recipe ? 'What should change?' : 'Change anything?'}><input required={!!recipe} autoFocus={!!recipe} maxLength={300} value={change} onChange={(e) => setChange(e.target.value)} placeholder="Make it for 6, in the slow cooker" /></Field>
        <p className="hint">The recipe goes to Google{change || recipe ? ' with your house rules' : ''}. You can check it before saving.</p>
      </Form>
    </Dialog>
  )
}
