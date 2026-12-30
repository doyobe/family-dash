import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { AISLES, nameKey } from '../../shared/shopping.ts'
import type { ShoppingData, ShoppingItem } from '../../shared/types.ts'
import { api, refresh, useMembers } from '../api.ts'
import { useShopping } from '../data.ts'
import { save, tap } from '../offline.ts'
import { Danger, Dialog, Field, Form, IconButton, Loading, Tabs, addItems, useSession } from '../ui.tsx'

export function ShoppingPage() {
  const { data, error } = useShopping()
  const { isAdult, canTick } = useSession()
  const members = useMembers()
  const [picked, setPicked] = useState('')
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<ShoppingItem | null>(null)
  const [managing, setManaging] = useState(false)
  if (!data) return <Loading error={error} />

  const store = data.stores.find((s) => s.id === picked) ?? data.stores[0]!
  const items = data.items.filter((i) => i.storeId === store.id)
  const open = items.filter((i) => !i.checked)
  const done = items.filter((i) => i.checked)
  const onList = new Set(open.map((i) => nameKey(i.name)))
  const staples = data.suggestions.filter((s) => s.storeId === store.id && !onList.has(nameKey(s.name)))
  const add = (value: string) => tap(addItems(value, store.id))
  const tick = (item: ShoppingItem) => void tap({ do: 'editItem', id: item.id, name: item.name, set: { checked: !item.checked } })
  const row = (item: ShoppingItem) => (
    <li key={item.id}>
      <label className={item.checked ? 'tick done' : 'tick'}>
        <input type="checkbox" checked={item.checked} disabled={!canTick} onChange={() => tick(item)} />
        <span>{item.name}{item.qty && <b className="qty">{/^\d+$/.test(item.qty) ? `× ${item.qty}` : item.qty}</b>}</span>
        {members.length > 1 && <small>{members.find((m) => m.id === item.addedBy)?.name}</small>}
      </label>
      {canTick && <IconButton label={`Edit ${item.name}`} onClick={() => setEditing(item)}><Pencil /></IconButton>}
    </li>
  )

  return (
    <div className="shopping">
      <header className="bar">
        <h1>Shopping</h1>
        <Tabs label="Shop" value={store.id} onChange={setPicked}
          options={data.stores.map((s) => { const n = data.items.filter((i) => i.storeId === s.id && !i.checked).length; return [s.id, n ? `${s.name} (${n})` : s.name] as const })} />
        {isAdult && <button onClick={() => setManaging(true)}>Edit shops</button>}
      </header>

      {canTick && (
        <form className="adder" onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return; setText(''); void add(text).then((ok) => { if (!ok) setText((now) => now || text) }) }}>
          <input aria-label={`Add to ${store.name}`} placeholder="Add milk, 2x bread…" value={text} onChange={(e) => setText(e.target.value)} list="known" maxLength={2000} enterKeyHint="done" autoComplete="off" />
          <datalist id="known">{data.suggestions.map((s) => <option key={s.name} value={s.name} />)}</datalist>
          <button className="primary">Add</button>
        </form>
      )}

      <div className="split">
        <div className="aisles">
          {!open.length && <p className="quiet">{done.length ? 'Everything is in the trolley.' : `Nothing to get from ${store.name}.`}</p>}
          {AISLES.map((aisle) => {
            const list = open.filter((i) => i.aisle === aisle)
            return list.length > 0 && <section key={aisle} className="panel"><h2>{aisle}</h2><ul className="rows">{list.map(row)}</ul></section>
          })}
          {done.length > 0 && (
            <section className="panel trolley">
              <header><h2>In the trolley</h2>{canTick && <button onClick={() => void tap({ do: 'clearTicked', storeId: store.id, ids: done.map((i) => i.id) })}>Clear ticked</button>}</header>
              <ul className="rows">{done.map(row)}</ul>
            </section>
          )}
        </div>
        {canTick && staples.length > 0 && (
          <aside className="panel">
            <h2>Frequently bought</h2>
            <div className="chips">{staples.slice(0, 16).map((s) => <button key={s.name} onClick={() => void add(s.name)}><Plus aria-label="Add" />{s.name}</button>)}</div>
          </aside>
        )}
      </div>
      {editing && <ItemDialog item={editing} onClose={() => setEditing(null)} />}
      {managing && <StoresDialog data={data} onClose={() => setManaging(false)} />}
    </div>
  )
}

function ItemDialog({ item, onClose }: { item: ShoppingItem; onClose: () => void }) {
  const [name, setName] = useState(item.name)
  const [qty, setQty] = useState(item.qty)
  const [aisle, setAisle] = useState(item.aisle)
  return (
    <Dialog title="Edit item" onClose={onClose}>
      <Form submit="Save" onSave={async () => {
        // Only what was altered, so nothing changed on another device meanwhile is put back.
        const set = { ...(name !== item.name && { name }), ...(qty !== item.qty && { qty }), ...(aisle !== item.aisle && { aisle }) }
        if (Object.keys(set).length) await save({ do: 'editItem', id: item.id, name: item.name, set })
        onClose()
      }} extra={<button type="button" className="danger" onClick={() => void tap({ do: 'removeItem', id: item.id, name: item.name }).then((ok) => { if (ok) onClose() })}>Remove</button>}>
        <Field label="Item"><input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Quantity"><input maxLength={40} value={qty} onChange={(e) => setQty(e.target.value)} placeholder="2, 500g, a big bag" /></Field>
        <Field label="Aisle" hint="Remembered for next time."><select value={aisle} onChange={(e) => setAisle(e.target.value)}>{AISLES.map((a) => <option key={a}>{a}</option>)}</select></Field>
      </Form>
    </Dialog>
  )
}

function StoresDialog({ data, onClose }: { data: ShoppingData; onClose: () => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const remove = async (id: string) => {
    try { await api('DELETE', `/api/stores/${id}`); refresh('shopping') } catch (e) { setError((e as Error).message) }
  }
  return (
    <Dialog title="Shops" onClose={onClose}>
      <ul className="rows">
        {data.stores.map((s) => <li key={s.id}><span>{s.name}</span>{data.stores.length > 1 && <Danger label="Remove" confirm="Remove shop and its list?" onConfirm={() => void remove(s.id)} />}</li>)}
      </ul>
      {error && <p className="error" role="alert">{error}</p>}
      <Form submit="Add shop" onSave={async () => { await api('POST', '/api/stores', { name }); setName(''); refresh('shopping') }}>
        <Field label="New shop"><input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Garden centre" /></Field>
      </Form>
    </Dialog>
  )
}
