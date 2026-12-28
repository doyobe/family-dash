import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { PLACES, type PantryItem, type Place, type Stock } from '../../shared/types.ts'
import { act, api, preview, refresh, toast, usePantry } from '../api.ts'
import { IconButton, Loading, Panel, STOCK_NAMES, useSession } from '../ui.tsx'

export const PLACE_NAMES: Record<Place, string> = { fridge: 'Fridge', freezer: 'Freezer', cupboard: 'Cupboard' }

export function PantryPage() {
  const { canTick } = useSession()
  const { data, error } = usePantry()
  const [name, setName] = useState('')
  const [place, setPlace] = useState<Place>('freezer')
  if (!data) return <Loading error={error} />

  const setStock = (item: PantryItem, stock: Stock) => void act(['pantry'], async () => {
    const { listed } = await api<{ listed: boolean }>('PATCH', `/api/pantry/${item.id}`, { stock })
    if (listed) { refresh('shopping'); toast(`${item.name} added to the shopping list`) }
  }, preview<PantryItem[]>('pantry', (all) => all.map((p) => (p.id === item.id ? { ...p, stock } : p))))
  const remove = (item: PantryItem) => void act(['pantry'], () => api('DELETE', `/api/pantry/${item.id}`)).then((ok) => {
    if (ok) toast(`Removed ${item.name}`, () => void act(['pantry'], () => api('POST', '/api/pantry', { items: [{ name: item.name, place: item.place }] })))
  })
  return (
    <div>
      <header className="bar"><h1>Pantry</h1></header>
      {canTick && (
        <form className="adder" onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) void act(['pantry'], () => api('POST', '/api/pantry', { items: [{ name, place }] })).then((ok) => { if (ok) setName('') })
        }}>
          <input aria-label="What have you got?" placeholder="Beef mince, rice, cheddar…" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} enterKeyHint="done" autoComplete="off" />
          <select aria-label="Where" value={place} onChange={(e) => setPlace(e.target.value as Place)}>{PLACES.map((p) => <option key={p} value={p}>{PLACE_NAMES[p]}</option>)}</select>
          <button className="primary"><Plus aria-hidden />Add</button>
        </form>
      )}
      {!data.length && <p className="quiet">List the things worth knowing about: what’s in the freezer, and staples you rely on. There’s no need to count every tin.</p>}
      <div className="columns three">
        {PLACES.map((p) => {
          const items = data.filter((i) => i.place === p)
          return items.length > 0 && (
            <Panel key={p} title={PLACE_NAMES[p]}>
              <ul className="rows">{items.map((i) => (
                <li key={i.id}><span className={i.stock === 'out' ? 'quiet' : ''}>{i.name}</span>
                  <select className="stock" aria-label={`Stock of ${i.name}`} disabled={!canTick} value={i.stock} onChange={(e) => setStock(i, e.target.value as Stock)}>{STOCK_NAMES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
                  {canTick && <IconButton label={`Remove ${i.name}`} onClick={() => remove(i)}><Trash2 /></IconButton>}</li>
              ))}</ul>
            </Panel>
          )
        })}
      </div>
    </div>
  )
}
