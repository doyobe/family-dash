import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { PLACES, type PantryItem, type Place, type Stock } from '../../shared/types.ts'
import { toast } from '../api.ts'
import { usePantry } from '../data.ts'
import { tap } from '../offline.ts'
import { uuid } from '../storage.ts'
import { IconButton, Loading, Panel, STOCK_NAMES, useSession } from '../ui.tsx'

export const PLACE_NAMES: Record<Place, string> = { fridge: 'Fridge', freezer: 'Freezer', cupboard: 'Cupboard' }

export function PantryPage() {
  const { canTick } = useSession()
  const { data, error } = usePantry()
  const [name, setName] = useState('')
  const [place, setPlace] = useState<Place>('freezer')
  if (!data) return <Loading error={error} />

  const setStock = (item: PantryItem, stock: Stock) => {
    const buy = item.stock === 'in' && stock !== 'in'
    void tap({ do: 'setStock', id: item.id, name: item.name, stock, itemId: uuid(), buy }).then((ok) => { if (ok && buy) toast(`${item.name} added to the shopping list`) })
  }
  const add = (name: string, place: Place) => tap({ do: 'addPantry', id: uuid(), name, place })
  const remove = (item: PantryItem) => void tap({ do: 'removePantry', id: item.id, name: item.name }).then((ok) => {
    if (ok) toast(`Removed ${item.name}`, () => void add(item.name, item.place))
  })
  return (
    <div>
      <header className="bar"><h1>Pantry</h1></header>
      {canTick && (
        <form className="adder" onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          setName('')
          void add(name.trim(), place).then((ok) => { if (!ok) setName((now) => now || name) })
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
