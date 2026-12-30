import { DateTime } from 'luxon'
import { Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { addDays } from '../../shared/dates.ts'
import { hasLimits, ingredientsOf, listOf, nextAllowed, problemWith } from '../../shared/doses.ts'
import { nameKey } from '../../shared/shopping.ts'
import type { Dose, Medicine, MedicinesData, Stock } from '../../shared/types.ts'
import { act, api, online, refresh, toast, useMembers } from '../api.ts'
import { useMedicines } from '../data.ts'
import { save } from '../offline.ts'
import { uuid } from '../storage.ts'
import { Check, Danger, Dialog, Field, Form, IconButton, Loading, MemberSelect, Panel, STOCK_NAMES, Who, day, relativeDay, useNow, useSession } from '../ui.tsx'

const HOUR = 3_600_000
const when = (ms: number | string, now: DateTime) => {
  const at = (typeof ms === 'number' ? DateTime.fromMillis(ms, { zone: now.zone }) : DateTime.fromISO(ms, { zone: now.zone })).setLocale('en-GB')
  const date = at.toISODate()!
  return date === now.toISODate() ? at.toFormat('HH:mm') : `${relativeDay(date, now.toISODate()!)}, ${at.toFormat('HH:mm')}`.replace(/^\d+ days late/, at.toFormat('d LLL'))
}
/** Rounded up to the minute, so the time shown is never too early. */
const waitUntil = (ms: number, now: DateTime) => `Wait until ${when(Math.ceil(ms / 60_000) * 60_000, now)}`

/** One line for each person and ingredient given in the last day, or still waiting for its gap to pass. */
function recent(data: MedicinesData, now: number) {
  const groups = new Map<string, { ingredients: string[]; doses: Dose[] }>()
  for (const memberId of new Set(data.doses.map((d) => d.memberId))) {
    const theirs = data.doses.filter((d) => d.memberId === memberId)
    for (const ingredient of new Set(theirs.flatMap((d) => d.ingredients))) {
      const doses = theirs.filter((d) => d.ingredients.includes(ingredient))
      // Ingredients that have only ever come together share a line.
      const key = doses.map((d) => d.id).join()
      const group = groups.get(key)
      if (group) group.ingredients.push(ingredient)
      else groups.set(key, { ingredients: [ingredient], doses })
    }
  }
  return [...groups.values()].map(({ ingredients, doses }) => ({
    ingredients, last: doses[0]!, limited: doses.some(hasLimits), next: nextAllowed({ ...doses[0]!, ingredients }, doses, now),
    count: doses.filter((d) => Date.parse(d.at) > now - 24 * HOUR).length,
  })).filter((g) => g.count || g.next > now)
}
const expiry = (m: Medicine, today: string) => (!m.expiresOn ? null : m.expiresOn < today ? 'expired' : m.expiresOn <= addDays(today, 30) ? 'soon' : null)

function Status({ data }: { data: MedicinesData }) {
  const now = useNow()
  return (
    <ul className="rows doses">
      {recent(data, now.toMillis()).map(({ ingredients, last, limited, next, count }) => (
        <li key={last.id + ingredients[0]}>
          <span><b><Who id={last.memberId} /></b> {ingredients[0] === nameKey(last.name) ? last.name : listOf(ingredients)}
            <small>Last: {last.name}, {last.dose}, at {when(last.at, now)} · {count} in 24 hours</small></span>
          <strong className={next > now.toMillis() ? 'wait' : ''}>
            {!limited ? 'No limits entered' : next > now.toMillis() ? waitUntil(next, now) : 'Wait is over'}
          </strong>
        </li>
      ))}
    </ul>
  )
}

/** For adults' Today screen. Takes up no room when there is nothing to know. */
export function MedicinesToday() {
  const { data } = useMedicines()
  const now = useNow()
  const [adding, setAdding] = useState(false)
  if (!data) return null
  const old = data.medicines.filter((m) => m.stock !== 'out' && expiry(m, now.toISODate()!))
  if (!old.length && !recent(data, now.toMillis()).length) return null
  return (
    <Panel title="Medicines" action={<IconButton label="Record a dose" onClick={() => setAdding(true)}><Plus /></IconButton>}>
      <Status data={data} />
      {old.map((m) => <p key={m.id} className="late">{m.name} {expiry(m, now.toISODate()!) === 'expired' ? 'has expired' : `expires ${day(m.expiresOn!).toFormat('d LLL')}`}</p>)}
      {adding && <DoseDialog data={data} onClose={() => setAdding(false)} />}
    </Panel>
  )
}

export function MedicinesPage() {
  const { isAdult } = useSession()
  return isAdult ? <Medicines /> : <p className="quiet">Only adults can see medicines.</p>
}

function Medicines() {
  const { data, error } = useMedicines()
  const now = useNow()
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<{ medicine?: Medicine } | null>(null)
  const [person, setPerson] = useState<string | null>(null)
  if (!data) return <Loading error={error} />
  const today = now.toISODate()!
  const log = data.doses.filter((d) => !person || d.memberId === person)
  const setStock = (m: Medicine, stock: Stock) => void act(['medicines'], async () => {
    const { listed } = await api<{ listed: boolean }>('POST', `/api/medicines/${m.id}/stock`, { stock })
    if (listed) { refresh('shopping'); toast(`${m.name} added to the shopping list`) }
  })
  return (
    <div className="medicines">
      <header className="bar">
        <h1>Medicines</h1>
        {data.medicines.some((m) => m.tracked) && <button className="primary" onClick={() => setAdding(true)}><Plus aria-hidden />Record a dose</button>}
      </header>
      <div className="columns">
        <div className="side">
          <Panel title="Last 24 hours">
            {recent(data, now.toMillis()).length ? <Status data={data} /> : <p className="quiet">No doses recorded.</p>}
            <p className="hint">Worked out from the limits you entered. Always check the packet, and ask a pharmacist or call 111 if you’re unsure.</p>
          </Panel>
          <Panel title="Dose log" action={<div className="narrow"><MemberSelect value={person} onChange={setPerson} none="Everyone" label="Show doses for" /></div>}>
            {!log.length && <p className="quiet">Nothing in the last 14 days.</p>}
            <ul className="rows">{log.map((d) => (
              <li key={d.id}>
                <span><Who id={d.memberId} /> {d.name}, {d.dose}<small>{when(d.at, now)}{d.givenBy && <> · recorded by <Who id={d.givenBy} /></>}</small></span>
                <RemoveDose dose={d} />
              </li>
            ))}</ul>
          </Panel>
        </div>
        <Panel title="Medicine cabinet" action={<button onClick={() => setEditing({})}><Plus aria-hidden />Add medicine</button>}>
          {!data.medicines.length && <p className="quiet">Add what you keep at home, with the limits from the packet, to start recording doses.</p>}
          <ul className="rows">{data.medicines.map((m) => {
            const old = expiry(m, today)
            return (
              <li key={m.id}>
                <span>{m.name}{m.ingredient && <small>{m.ingredient}</small>}
                  {m.tracked && <small>{limitText(m)}</small>}
                  {m.expiresOn && <small className={old ? 'late' : ''}>{old === 'expired' ? 'Expired' : 'Expires'} {day(m.expiresOn).toFormat('d LLL yyyy')}</small>}</span>
                <select className="stock" aria-label={`Stock of ${m.name}`} value={m.stock} onChange={(e) => setStock(m, e.target.value as Stock)}>{STOCK_NAMES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
                <IconButton label={`Edit ${m.name}`} onClick={() => setEditing({ medicine: m })}><Pencil /></IconButton>
              </li>
            )
          })}</ul>
        </Panel>
      </div>
      {adding && <DoseDialog data={data} onClose={() => setAdding(false)} />}
      {editing && <MedicineDialog medicine={editing.medicine} others={data.medicines.filter((m) => m.tracked && m.id !== editing.medicine?.id)} onClose={() => setEditing(null)} />}
    </div>
  )
}

function limitText(m: Medicine): string {
  const parts = [m.gapHours !== null && `${m.gapHours} hours apart`, m.maxPerDay !== null && `most ${m.maxPerDay} in 24 hours`].filter(Boolean)
  return parts.length ? parts.join(', ') : 'No limits entered'
}

/** Two taps, because a dose removed by accident would make the next one look fine. */
function RemoveDose({ dose }: { dose: Dose }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <IconButton label={`Remove ${dose.name} dose`} onClick={() => setAsking(true)}><Trash2 /></IconButton>
  return <span className="group"><button onClick={() => setAsking(false)}>Keep</button><button className="danger" onClick={() => void act(['medicines'], () => api('DELETE', `/api/doses/${dose.id}`))}>Remove</button></span>
}

function DoseDialog({ data, onClose }: { data: MedicinesData; onClose: () => void }) {
  const now = useNow()
  const members = useMembers()
  const isOnline = online.use()
  const medicines = data.medicines.filter((m) => m.tracked)
  const [memberId, setMember] = useState('')
  const [medicineId, setMedicine] = useState('')
  const [dose, setDose] = useState('')
  const [earlier, setEarlier] = useState(false)
  const [date, setDate] = useState(now.toISODate()!)
  const [time, setTime] = useState(now.toFormat('HH:mm'))
  const [confirmed, setConfirmed] = useState('')
  const medicine = medicines.find((m) => m.id === medicineId)

  const at = earlier ? DateTime.fromISO(`${date}T${time}`, { zone: now.zone }) : now
  const given = medicine ? data.doses.filter((d) => d.memberId === memberId) : []
  const checked = medicine && { ...medicine, ingredients: ingredientsOf(medicine) }
  const problem = checked && memberId && at.isValid ? problemWith(checked, given, at.toMillis()) : null
  // Agreeing to one warning does not carry over to another person, medicine or time.
  const warning = problem && `${memberId}/${medicineId}/${problem.kind}/${problem.ingredients}/${earlier && `${date}${time}`}/${given.length}`
  const last = given.find((d) => d.ingredients.some((i) => checked?.ingredients.includes(i)))
  return (
    <Dialog title="Record a dose" onClose={onClose}>
      <Form submit="Record dose" onSave={async () => {
        if (warning && confirmed !== warning) throw new Error('Tick the box to say you have checked, or close this without recording.')
        try {
          await save({ do: 'addDose', id: uuid(), medicineId, memberId, name: medicine!.name, dose: dose.trim(), at: earlier ? at.toUTC().toISO() : null, confirmed: !!warning })
        } finally { refresh('medicines') }
        toast(`Recorded ${medicine!.name} for ${members.find((m) => m.id === memberId)?.name}`)
        onClose()
      }}>
        <Field label="Who is it for?"><select required value={memberId} onChange={(e) => setMember(e.target.value)}><option value="">Choose a person</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        <Field label="Medicine"><select required value={medicineId} onChange={(e) => { setMedicine(e.target.value); setDose(medicines.find((m) => m.id === e.target.value)?.dose ?? '') }}><option value="">Choose a medicine</option>{medicines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        <Field label="How much"><input required maxLength={80} value={dose} onChange={(e) => setDose(e.target.value)} placeholder="5ml, 2 tablets" /></Field>
        <Check label="It was given earlier" checked={earlier} onChange={setEarlier} />
        {earlier && <fieldset className="pair"><legend>When</legend>
          <input type="date" aria-label="Date given" required max={now.toISODate()!} value={date} onChange={(e) => setDate(e.target.value)} />
          <input type="time" aria-label="Time given" required value={time} onChange={(e) => setTime(e.target.value)} />
        </fieldset>}
        {medicine && memberId && (
          <div className={warning ? 'status warn' : 'status'} role="status">
            {!isOnline && <p className="late">Not connected, so doses recorded on other devices may be missing. Ask before giving this.</p>}
            {last && <p>Last had {last.name}, {last.dose}, at {when(last.at, now)}.</p>}
            {warning && <p><TriangleAlert aria-hidden /> <b>{problem!.kind === 'gap' ? 'Too close to another dose of' : 'Over the most allowed in 24 hours for'} {listOf(problem!.ingredients)}.</b>{!earlier && ` ${waitUntil(nextAllowed(checked!, given, now.toMillis()), now)}.`}</p>}
            {!warning && (hasLimits(medicine) ? <p>Within the limits you entered: {limitText(medicine)}.</p> : <p>No limits entered for this medicine, so the hub can’t warn you. Check the packet.</p>)}
            {medicine.expiresOn && medicine.expiresOn < now.toISODate()! && <p className="late">This medicine expired on {day(medicine.expiresOn).toFormat('d LLL yyyy')}.</p>}
            {medicine.notes && <p className="long">{medicine.notes}</p>}
            {warning && <Check label="I’ve checked. Record it anyway." checked={confirmed === warning} onChange={(yes) => setConfirmed(yes ? warning : '')} />}
          </div>
        )}
      </Form>
    </Dialog>
  )
}

function MedicineDialog({ medicine, others, onClose }: { medicine?: Medicine; others: Medicine[]; onClose: () => void }) {
  const [form, setForm] = useState({
    name: medicine?.name ?? '', ingredient: medicine?.ingredient ?? '', dose: medicine?.dose ?? '', gapHours: medicine?.gapHours?.toString() ?? '',
    maxPerDay: medicine?.maxPerDay?.toString() ?? '', expiresOn: medicine?.expiresOn ?? '', notes: medicine?.notes ?? '',
  })
  const [tracked, setTracked] = useState(medicine?.tracked ?? true)
  const bind = (key: keyof typeof form) => ({ value: form[key], onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }) })
  const ingredients = ingredientsOf(form)
  const shared = others.filter((m) => ingredientsOf(m).some((i) => ingredients.includes(i)))
  const number = (text: string) => (text ? Number(text) : null)
  return (
    <Dialog title={medicine ? 'Edit medicine' : 'Add medicine'} onClose={onClose}>
      <Form submit={medicine ? 'Save' : 'Add medicine'} onSave={async () => {
        await api(medicine ? 'PUT' : 'POST', medicine ? `/api/medicines/${medicine.id}` : '/api/medicines', {
          ...form, tracked, stock: medicine?.stock ?? 'in', gapHours: number(form.gapHours), maxPerDay: number(form.maxPerDay), expiresOn: form.expiresOn || null,
        })
        refresh('medicines')
        onClose()
      }} extra={medicine && <Danger label="Delete" confirm="Tap again to delete" onConfirm={() => void act(['medicines'], () => api('DELETE', `/api/medicines/${medicine.id}`)).then((ok) => { if (ok) onClose() })} />}>
        <Field label="Name"><input autoFocus={!medicine} required maxLength={80} {...bind('name')} placeholder="Calpol Six Plus" /></Field>
        <Check label="Record doses of this" checked={tracked} onChange={setTracked} />
        {tracked && <>
          <Field label="Active ingredients" hint="Copy them all from the packet, with commas between.">
            <input maxLength={300} {...bind('ingredient')} placeholder="Paracetamol, caffeine" /></Field>
          {form.ingredient.trim() ? (
            <p className="status" role="status">Counted as {listOf(ingredients)}. {shared.length ? `Shared with ${listOf(shared.map((m) => m.name))}.` : others.length > 0 && 'Not shared with anything else in your cabinet.'}</p>
          ) : form.name.trim() && <p className="status">Without ingredients, this won’t be checked against other medicines.</p>}
          <fieldset className="pair"><legend>Limits from the packet</legend>
            <Field label="Hours between doses"><input type="number" inputMode="decimal" min={0.5} max={168} step={0.5} {...bind('gapHours')} /></Field>
            <Field label="Most doses in 24 hours"><input type="number" inputMode="numeric" min={1} max={24} {...bind('maxPerDay')} /></Field>
          </fieldset>
          <Field label="Usual amount" hint="Filled in for you when recording a dose."><input maxLength={80} {...bind('dose')} placeholder="5ml" /></Field>
        </>}
        <Field label="Expiry date"><input type="date" {...bind('expiresOn')} /></Field>
        <Field label="Notes"><textarea rows={2} maxLength={5000} {...bind('notes')} placeholder="Take with food" /></Field>
      </Form>
    </Dialog>
  )
}
