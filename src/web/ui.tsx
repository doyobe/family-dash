import { DateTime } from 'luxon'
import { X } from 'lucide-react'
import { type CSSProperties, type ReactNode, createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import type { CalEvent, DisplaySettings, Settings, Stock, Viewer } from '../shared/types.ts'
import type { Change } from '../shared/changes.ts'
import { splitItems } from '../shared/shopping.ts'
import { useMembers } from './api.ts'
import { uuid } from './storage.ts'

export const Session = createContext<{ me: Viewer; settings: Settings; display: DisplaySettings | null } | null>(null)
export function useSession() {
  const { me, settings, display } = useContext(Session)!
  return { me, settings, display, zone: settings.timezone, isAdult: me.role === 'adult', canTick: me.role !== 'guest' }
}

export function useNow(): DateTime {
  const { zone } = useSession()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(t) }, [])
  return DateTime.fromMillis(now, { zone }).setLocale('en-GB')
}

/** Every item gets its id here, so it can be ticked or edited before the hub has it. */
export const addItems = (text: string, storeId: string | null): Change => ({ do: 'addItems', ids: splitItems(text).slice(0, 50).map(uuid), text, storeId })

export const STOCK_NAMES: [Stock, string][] = [['in', 'In stock'], ['low', 'Running low'], ['out', 'Out']]

export const day = (iso: string) => DateTime.fromISO(iso, { zone: 'utc' }).setLocale('en-GB')
export function relativeDay(date: string, today: string): string {
  const days = Math.round(day(date).diff(day(today), 'days').days)
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  if (days === -1) return 'Yesterday'
  if (days < 0) return `${-days} days late`
  return days < 7 ? day(date).toFormat('cccc') : day(date).toFormat('d LLL')
}
export const clock = (iso: string, zone: string) => DateTime.fromISO(iso, { zone }).toFormat('HH:mm')

/** Whether an event falls on a household date. */
export function isOn(e: CalEvent, date: string, zone: string): boolean {
  if (e.allDay) return e.start <= date && date < e.end
  const start = DateTime.fromISO(e.start, { zone })
  const end = DateTime.fromISO(e.end, { zone })
  return start.toISODate()! <= date && (end > DateTime.fromISO(date, { zone }) || start.toISODate() === date)
}
export function eventTime(e: CalEvent, date: string, zone: string): string {
  if (e.allDay) return 'All day'
  const startsHere = DateTime.fromISO(e.start, { zone }).toISODate() === date
  const endsHere = DateTime.fromISO(e.end, { zone }).toISODate() === date
  if (startsHere && (endsHere || e.start === e.end)) return e.start === e.end ? clock(e.start, zone) : `${clock(e.start, zone)}–${clock(e.end, zone)}`
  if (startsHere) return `From ${clock(e.start, zone)}`
  return endsHere ? `Until ${clock(e.end, zone)}` : 'All day'
}

export const colour = (c: string | undefined) => ({ '--c': c ?? 'var(--quiet)' }) as CSSProperties

export function Who({ id, fallback }: { id: string | null; fallback?: string }) {
  const member = useMembers().find((m) => m.id === id)
  if (!member) return fallback ? <span className="who">{fallback}</span> : null
  return <span className="who" style={colour(member.colour)}><i className="dot" />{member.name}</span>
}

export function Panel({ title, action, children, className = '' }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`panel ${className}`}><header><h2>{title}</h2>{action}</header>{children}</section>
}

export function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="icon" aria-label={label} title={label} onClick={onClick}>{children}</button>
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => { const el = ref.current!; if (!el.open) el.showModal() }, [])
  return (
    <dialog ref={ref} aria-labelledby={heading} onClose={onClose}>
      <header><h2 id={heading}>{title}</h2><IconButton label="Close" onClick={() => ref.current!.close()}><X /></IconButton></header>
      {children}
    </dialog>
  )
}

/** A form that shows its own errors and cannot be sent twice. */
export function Form({ onSave, submit, busyText = 'Saving…', children, extra }: { onSave: () => Promise<unknown>; submit: string; busyText?: string; children: ReactNode; extra?: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form onSubmit={async (e) => {
      e.preventDefault()
      if (busy) return
      setBusy(true)
      setError('')
      try { await onSave() } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
    }}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <footer>{extra}<button className="primary" disabled={busy}>{busy ? busyText : submit}</button></footer>
    </form>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}
export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>
}

/** Asks for a second tap before doing something that cannot be undone. */
export function Danger({ label, confirm, onConfirm }: { label: string; confirm: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t) }, [armed])
  return <button type="button" className={armed ? 'danger armed' : 'danger'} onClick={() => (armed ? onConfirm() : setArmed(true))}>{armed ? confirm : label}</button>
}

export function Tabs<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {options.map(([id, text]) => <button type="button" key={id} aria-pressed={id === value} onClick={() => onChange(id)}>{text}</button>)}
    </div>
  )
}

export function MemberSelect({ value, onChange, none, label }: { value: string | null; onChange: (v: string | null) => void; none: string; label?: string }) {
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{none}</option>
      {useMembers().map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select>
  )
}

export function Loading({ error }: { error: Error | null }) {
  return error ? <p className="error" role="alert">{error.message}</p> : <p className="quiet" role="status">Loading…</p>
}
