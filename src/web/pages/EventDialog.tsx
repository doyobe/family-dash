import { DateTime } from 'luxon'
import { MapPin, Repeat as RepeatIcon, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { addDays, daysBetween } from '../../shared/dates.ts'
import type { CalEvent, Freq } from '../../shared/types.ts'
import { api, refresh, useCalendars, useMembers } from '../api.ts'
import { save as saveChange } from '../offline.ts'
import { uuid } from '../storage.ts'
import { Check, Danger, Dialog, Field, Form, Loading, MemberSelect, Who, clock, colour, day, eventTime, useSession } from '../ui.tsx'

export function EventRow({ event: e, date, past, next, onOpen }: { event: CalEvent; date: string; past?: boolean; next?: boolean; onOpen: () => void }) {
  const { zone } = useSession()
  const owner = useMembers().find((m) => m.id === e.memberId)
  return (
    <li className={`event${past ? ' past' : ''}${next ? ' next' : ''}`} style={colour(owner?.colour)}>
      <button onClick={onOpen}>
        <time>{eventTime(e, date, zone)}</time>
        <strong>{e.title}{e.recurring && <RepeatIcon aria-label="Repeats" />}</strong>
        <span className="meta">
          {owner?.name ?? 'Everyone'}
          {e.location && <span><MapPin aria-hidden />{e.location}</span>}
          {e.clash && <span className="clash"><TriangleAlert aria-hidden />Clash</span>}
        </span>
      </button>
    </li>
  )
}

const REPEATS: Record<string, [label: string, freq: Freq, interval: number]> = {
  d1: ['Every day', 'DAILY', 1], w1: ['Every week', 'WEEKLY', 1], w2: ['Every 2 weeks', 'WEEKLY', 2], w4: ['Every 4 weeks', 'WEEKLY', 4],
  m1: ['Every month', 'MONTHLY', 1], m3: ['Every 3 months', 'MONTHLY', 3], y1: ['Every year', 'YEARLY', 1],
}

/** Creates an event, edits one, or shows the details when it cannot be changed here. */
export function EventDialog({ date, event, onClose }: { date: string; event?: CalEvent; onClose: () => void }) {
  const { isAdult } = useSession()
  const calendars = useCalendars()
  if (event && (!isAdult || !event.editable)) return <Details event={event} onClose={onClose} />
  if (!calendars.data) return <Dialog title="Event" onClose={onClose}><Loading error={calendars.error} /></Dialog>
  return <Editor date={date} event={event} onClose={onClose} />
}

function Details({ event: e, onClose }: { event: CalEvent; onClose: () => void }) {
  const { zone } = useSession()
  const when = e.allDay
    ? [day(e.start), day(addDays(e.end, -1))].map((d) => d.toFormat('ccc d LLL')).filter((d, i, a) => a.indexOf(d) === i).join(' – ')
    : `${DateTime.fromISO(e.start, { zone }).setLocale('en-GB').toFormat('ccc d LLL, HH:mm')} – ${clock(e.end, zone)}`
  return (
    <Dialog title={e.title} onClose={onClose}>
      <p>{when}</p>
      <Who id={e.memberId} fallback="Everyone" />
      {e.location && <p>{e.location}</p>}
      {e.notes && <p className="long">{e.notes}</p>}
    </Dialog>
  )
}

function Editor({ date, event, onClose }: { date: string; event?: CalEvent; onClose: () => void }) {
  const { zone, me } = useSession()
  const members = useMembers()
  const calendars = (useCalendars().data ?? []).filter((c) => c.writable && c.enabled)
  const [form, setForm] = useState(() => {
    const now = DateTime.now().setZone(zone)
    const from = DateTime.fromISO(date, { zone }).set({ hour: Math.min(now.hour + 1, 22) })
    const start = event && !event.allDay ? DateTime.fromISO(event.start, { zone }) : from
    const end = event && !event.allDay ? DateTime.fromISO(event.end, { zone }) : from.plus({ hours: 1 })
    return {
      title: event?.title ?? '', location: event?.location ?? '', notes: event?.notes ?? '', allDay: event?.allDay ?? false,
      startDate: event?.allDay ? event.start : start.toISODate()!, startTime: start.toFormat('HH:mm'),
      endDate: event?.allDay ? addDays(event.end, -1) : end.toISODate()!, endTime: end.toFormat('HH:mm'),
      calendarId: event?.calendarId ?? (calendars.find((c) => c.source === 'google' && c.memberId === me.id) ?? calendars[0])?.id ?? '',
      repeat: '', until: '', memberId: event?.memberId ?? null,
    }
  })
  const isLocal = (event?.source ?? calendars.find((c) => c.id === form.calendarId)?.source) === 'local'
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  // Moving the start keeps the event the same length.
  const moveStart = (startDate: string, startTime: string) => {
    if (!startDate || !startTime) return set({ startDate, startTime })
    if (form.allDay) return set({ startDate, endDate: form.startDate ? addDays(form.endDate, daysBetween(form.startDate, startDate)) : startDate })
    const at = (d: string, t: string) => DateTime.fromISO(`${d}T${t}`, { zone: 'utc' })
    const length = at(form.endDate, form.endTime).diff(at(form.startDate, form.startTime))
    const end = length.isValid ? at(startDate, startTime).plus(length) : at(startDate, startTime).plus({ hours: 1 })
    set({ startDate, startTime, endDate: end.toISODate()!, endTime: end.toFormat('HH:mm') })
  }

  const finish = async (work: Promise<unknown>) => { await work; refresh('calendar'); onClose() }
  // Moving a whole series, or deleting a Google one, needs the hub to work out which dates that affects.
  const remove = (scope: 'one' | 'series') => scope === 'one' ? saveChange({ do: 'removeEvent', id: event!.id, name: event!.title, occurrence: event!.occurrence })
    : api('DELETE', `/api/events/${event!.id}?${new URLSearchParams({ scope, ...(event!.occurrence && { occurrence: event!.occurrence }) })}`)
  const save = async () => {
    const at = (d: string, t: string) => (form.allDay ? d : `${d}T${t}`)
    const body = {
      title: form.title.trim(), location: form.location.trim(), notes: form.notes.trim(), allDay: form.allDay,
      start: at(form.startDate, form.startTime), end: at(form.endDate, form.endTime),
      ...(isLocal && { memberId: form.memberId }),
    }
    if (body.end < body.start) throw new Error('The end is before the start')
    if (event?.occurrence) return finish(api('PUT', `/api/events/${event.id}`, { ...body, occurrence: event.occurrence }))
    if (event) return finish(saveChange({ do: 'editEvent', id: event.id, event: body }))
    const rule = REPEATS[form.repeat]
    return finish(saveChange({ do: 'addEvent', id: uuid(), calendarId: form.calendarId, event: body, repeat: rule ? { freq: rule[1], interval: rule[2], until: form.until || null } : null }))
  }
  const [problem, setProblem] = useState('')
  const tryRemove = (scope: 'one' | 'series') => void finish(remove(scope)).catch((e: Error) => setProblem(e.message))

  return (
    <Dialog title={event ? 'Edit event' : 'Add event'} onClose={onClose}>
      <Form submit={event ? 'Save' : 'Add event'} onSave={save}>
        <Field label="Title"><input autoFocus={!event} required maxLength={200} value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
        <Check label="All day" checked={form.allDay} onChange={(allDay) => set({ allDay })} />
        <fieldset className="pair"><legend>Starts</legend>
          <input type="date" aria-label="Start date" required value={form.startDate} onChange={(e) => moveStart(e.target.value, form.startTime)} />
          {!form.allDay && <input type="time" aria-label="Start time" required value={form.startTime} onChange={(e) => moveStart(form.startDate, e.target.value)} />}
        </fieldset>
        <fieldset className="pair"><legend>Ends</legend>
          <input type="date" aria-label="End date" required min={form.startDate} value={form.endDate} onChange={(e) => set({ endDate: e.target.value })} />
          {!form.allDay && <input type="time" aria-label="End time" required value={form.endTime} onChange={(e) => set({ endTime: e.target.value })} />}
        </fieldset>
        {!event && (
          <>
            <Field label="Calendar">
              <select required value={form.calendarId} onChange={(e) => set({ calendarId: e.target.value })}>
                {calendars.map((c) => {
                  const owner = members.find((m) => m.id === c.memberId)?.name
                  return <option key={c.id} value={c.id}>{c.name}{owner && ` (${owner})`}{c.source === 'google' ? ' · Google' : ''}</option>
                })}
              </select>
            </Field>
            <Field label="Repeats">
              <select value={form.repeat} onChange={(e) => set({ repeat: e.target.value })}>
                <option value="">Does not repeat</option>
                {Object.entries(REPEATS).map(([id, [label]]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </Field>
            {form.repeat && <Field label="Stops after" hint="Leave empty to repeat forever."><input type="date" min={form.startDate} value={form.until} onChange={(e) => set({ until: e.target.value })} /></Field>}
          </>
        )}
        {isLocal && <Field label="Who"><MemberSelect value={form.memberId} onChange={(memberId) => set({ memberId })} none="Everyone" /></Field>}
        <Field label="Location"><input maxLength={500} value={form.location} onChange={(e) => set({ location: e.target.value })} /></Field>
        <Field label="Notes"><textarea rows={2} maxLength={5000} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        {event?.recurring && <p className="hint">{event.source === 'google' ? 'Changes apply to this date only. To change every date, use Google Calendar.' : 'Changes apply to every date in this series.'}</p>}
      </Form>
      {event && (
        <div className="remove">
          {event.recurring ? <><Danger label="Delete this date" confirm="Tap again to delete" onConfirm={() => tryRemove('one')} /><Danger label="Delete whole series" confirm="Tap again to delete all" onConfirm={() => tryRemove('series')} /></>
            : <Danger label="Delete event" confirm="Tap again to delete" onConfirm={() => tryRemove('one')} />}
          {problem && <p className="error" role="alert">{problem}</p>}
        </div>
      )}
    </Dialog>
  )
}
