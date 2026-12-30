import { DateTime } from 'luxon'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { useState } from 'react'
import { addDays } from '../../shared/dates.ts'
import { CATEGORIES, type CalEvent, type Category } from '../../shared/types.ts'
import { useMembers } from '../api.ts'
import { useEvents } from '../data.ts'
import { IconButton, Loading, Tabs, clock, colour, day, isOn, useNow, useSession } from '../ui.tsx'
import { EventDialog, EventRow } from './EventDialog.tsx'

type View = 'day' | 'week' | 'month'
const CATEGORY_NAMES: Record<Category, string> = { family: 'Family', work: 'Work', school: 'School', other: 'Other' }

export function CalendarPage() {
  const { isAdult, zone } = useSession()
  const today = useNow().toISODate()!
  const members = useMembers()
  const [view, setView] = useState<View>('week')
  const [picked, setPicked] = useState<string | null>(null)
  const [person, setPerson] = useState('')
  const [category, setCategory] = useState('')
  const [open, setOpen] = useState<{ date: string; event?: CalEvent } | null>(null)

  // Until someone moves to another date, stay on today, even past midnight.
  const cursor = picked ?? today
  const month = day(cursor).startOf('month')
  const from = view === 'month' ? month.startOf('week').toISODate()! : cursor
  const count = view === 'day' ? 1 : view === 'week' ? 7 : 42
  const dates = Array.from({ length: count }, (_, i) => addDays(from, i))
  const { data, error, isPlaceholderData } = useEvents(from, addDays(from, count))
  const events = data?.filter((e) => (!person || e.memberId === person) && (!category || e.category === category))

  const move = (by: number) => setPicked(view === 'month' ? month.plus({ months: by }).toISODate()! : addDays(cursor, by * count))
  const title = view === 'month' ? month.toFormat('LLLL yyyy') : view === 'day' ? day(cursor).toFormat('cccc d LLLL')
    : `${day(from).toFormat('d LLL')} – ${day(addDays(from, 6)).toFormat('d LLL yyyy')}`
  return (
    <div className="calendar">
      <header className="bar">
        <h1>{title}</h1>
        <div className="group">
          <IconButton label="Earlier" onClick={() => move(-1)}><ChevronLeft /></IconButton>
          <button onClick={() => setPicked(null)}>Today</button>
          <IconButton label="Later" onClick={() => move(1)}><ChevronRight /></IconButton>
        </div>
        <Tabs label="View" value={view} options={[['day', 'Day'], ['week', 'Week'], ['month', 'Month']]} onChange={setView} />
      </header>
      <div className="filters">
        <div className="chips" role="group" aria-label="Show whose events">
          <button aria-pressed={!person} onClick={() => setPerson('')}>Whole house</button>
          {members.map((m) => <button key={m.id} aria-pressed={person === m.id} style={colour(m.colour)} onClick={() => setPerson(person === m.id ? '' : m.id)}><i className="dot" />{m.name}</button>)}
        </div>
        <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_NAMES[c]}</option>)}
        </select>
      </div>
      {!events ? <Loading error={error} /> : view === 'month' ? (
        <div className="month" aria-busy={isPlaceholderData}>
          {dates.slice(0, 7).map((d) => <b key={d}>{day(d).toFormat('ccc')}</b>)}
          {dates.map((d) => {
            const list = events.filter((e) => isOn(e, d, zone))
            const names = list.length ? `${list.length} ${list.length === 1 ? 'event' : 'events'}` : 'no events'
            return (
              <button key={d} className={day(d).month === month.month ? '' : 'outside'} aria-current={d === today ? 'date' : undefined}
                aria-label={`${day(d).toFormat('cccc d LLLL')}, ${names}`} onClick={() => { setPicked(d); setView('day') }}>
                <span className="number">{day(d).day}</span>
                {list.slice(0, 3).map((e) => (
                  <span key={e.id + e.start} className="chip" style={colour(members.find((m) => m.id === e.memberId)?.colour)}>
                    {!e.allDay && DateTime.fromISO(e.start, { zone }).toISODate() === d && <time>{clock(e.start, zone)}</time>} {e.title}
                  </span>
                ))}
                {list.length > 3 && <small>+{list.length - 3} more</small>}
              </button>
            )
          })}
        </div>
      ) : (
        <div className={`days by-${view}`} aria-busy={isPlaceholderData}>
          {dates.map((d) => {
            const list = events.filter((e) => isOn(e, d, zone))
            return (
              <section key={d} className={d === today ? 'day current-day' : 'day'}>
                <header>
                  <h2>{day(d).toFormat('ccc')} <b>{day(d).day}</b></h2>
                  {isAdult && <IconButton label={`Add event on ${day(d).toFormat('cccc d LLLL')}`} onClick={() => setOpen({ date: d })}><Plus /></IconButton>}
                </header>
                {!list.length && <p className="quiet">Nothing on</p>}
                <ul className="events">{list.map((e) => <EventRow key={e.id + e.start} event={e} date={d} onOpen={() => setOpen({ date: d, event: e })} />)}</ul>
              </section>
            )
          })}
        </div>
      )}
      {open && <EventDialog {...open} onClose={() => setOpen(null)} />}
    </div>
  )
}
