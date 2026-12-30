import {
  Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, ExternalLink, Lock, type LucideIcon, Pencil, Plus, Sun, Trash2, Umbrella,
} from 'lucide-react'
import { useState } from 'react'
import type { CalEvent, Dinner, Note, Today, Weather } from '../../shared/types.ts'
import { go, toast } from '../api.ts'
import { useToday } from '../data.ts'
import { save, tap } from '../offline.ts'
import { uuid } from '../storage.ts'
import { Check, Danger, Dialog, Field, Form, IconButton, Loading, Panel, clock, day, useNow, useSession } from '../ui.tsx'
import { EventDialog, EventRow } from './EventDialog.tsx'
import { DinnerDialog, RecipeView } from './Meals.tsx'
import { MedicinesToday } from './Medicines.tsx'
import { ChoreRow, TaskRow } from './Tasks.tsx'
import { ToBuy, Tomorrow } from './Wall.tsx'

const SKY: [upTo: number, label: string, icon: LucideIcon][] = [
  [0, 'Clear', Sun], [2, 'Partly cloudy', CloudSun], [3, 'Overcast', Cloud], [48, 'Fog', CloudFog], [57, 'Drizzle', CloudDrizzle],
  [67, 'Rain', CloudRain], [77, 'Snow', CloudSnow], [82, 'Showers', CloudRain], [86, 'Snow showers', CloudSnow], [99, 'Thunderstorms', CloudLightning],
]
const sky = (code: number) => SKY.find(([upTo]) => code <= upTo) ?? SKY[2]!

type Open = { kind: 'dinner' } | { kind: 'recipe'; id: string } | { kind: 'note'; note?: Note } | { kind: 'countdown' } | { kind: 'event'; event?: CalEvent } | null

export function TodayPage() {
  const { data, error } = useToday()
  const { isAdult, zone, me } = useSession()
  const onWall = me.role === 'display'
  const now = useNow()
  const [open, setOpen] = useState<Open>(null)
  const close = () => setOpen(null)
  if (!data) return <Loading error={error} />

  const instant = now.toUTC().toISO()!
  const isPast = (e: CalEvent) => !e.allDay && e.end <= instant
  // A wall display is for what is still to come.
  const events = onWall ? data.events.filter((e) => !isPast(e)) : data.events
  const next = events.findIndex((e) => !e.allDay && !isPast(e))
  const due = data.tasks.length + data.chores.length
  return (
    <div className="today">
      <header className="now">
        <h1><time>{now.toFormat('HH:mm')}</time><span>{day(data.date).toFormat('cccc d LLLL')}</span></h1>
        <WeatherStrip weather={data.weather} zone={zone} />
      </header>

      <DinnerBanner dinner={data.dinner} onRecipe={(id) => setOpen({ kind: 'recipe', id })} onEdit={isAdult ? () => setOpen({ kind: 'dinner' }) : undefined} />

      <Panel title="Today’s plans" className="plans" action={isAdult && <IconButton label="Add event" onClick={() => setOpen({ kind: 'event' })}><Plus /></IconButton>}>
        {!events.length && <p className="quiet">{data.events.length ? 'Nothing else today.' : 'Nothing in the calendar today.'}</p>}
        <ul className="events">
          {events.map((e, i) => (
            <EventRow key={e.id + e.start} event={e} date={data.date} past={isPast(e)} next={i === next} onOpen={() => setOpen({ kind: 'event', event: e })} />
          ))}
        </ul>
      </Panel>

      <div className="side">
        <Panel title="Due today" action={due > 0 && <b className="count">{due}</b>}>
          {!due && <p className="quiet">All done for today.</p>}
          <ul className="rows">
            {data.tasks.map((t) => <TaskRow key={t.id} task={t} today={data.date} />)}
            {data.chores.map((c) => <ChoreRow key={c.id} chore={c} today={data.date} />)}
          </ul>
        </Panel>
        {onWall && <Tomorrow date={data.date} />}
      </div>

      <div className="side">
        {isAdult && <MedicinesToday />}
        {onWall && <ToBuy />}
        <Panel title="Noticeboard" action={isAdult && <IconButton label="Pin a note" onClick={() => setOpen({ kind: 'note' })}><Plus /></IconButton>}>
          {!data.notes.length && <p className="quiet">No notes pinned.</p>}
          <ul className="notes">
            {data.notes.map((n) => (
              <li key={n.id}>
                <p>{n.adultsOnly && <Lock aria-label="Adults only" />}{n.body}</p>
                {isAdult && <IconButton label="Edit note" onClick={() => setOpen({ kind: 'note', note: n })}><Pencil /></IconButton>}
              </li>
            ))}
          </ul>
        </Panel>
        {(isAdult || data.countdowns.length > 0) && (
          <Panel title="Counting down" action={isAdult && <IconButton label="Add countdown" onClick={() => setOpen({ kind: 'countdown' })}><Plus /></IconButton>}>
            {!data.countdowns.length && <p className="quiet">Add a holiday, birthday or MOT date.</p>}
            <ul className="countdowns">
              {data.countdowns.map((c) => (
                <li key={c.id}>
                  <b>{c.days === 0 ? 'Today' : c.days}</b>
                  <span>{c.title}<small>{c.days > 0 && (c.days === 1 ? 'day to go · ' : 'days to go · ')}{day(c.nextDate).toFormat('ccc d LLL')}</small></span>
                  {isAdult && <IconButton label={`Remove ${c.title}`} onClick={() => removeCountdown(c)}><Trash2 /></IconButton>}
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>

      {open?.kind === 'dinner' && <DinnerDialog date={data.date} dinner={data.dinner} onClose={close} />}
      {open?.kind === 'recipe' && <RecipeView id={open.id} onClose={close} />}
      {open?.kind === 'note' && <NoteDialog note={open.note} onClose={close} />}
      {open?.kind === 'countdown' && <CountdownDialog onClose={close} />}
      {open?.kind === 'event' && <EventDialog date={data.date} event={open.event} onClose={close} />}
    </div>
  )
}

function removeCountdown(c: Today['countdowns'][number]) {
  void tap({ do: 'removeCountdown', id: c.id, name: c.title }).then((ok) => {
    if (ok) toast(`Removed ${c.title}`, () => void tap({ do: 'addCountdown', id: uuid(), title: c.title, date: c.date, yearly: c.yearly }))
  })
}

function WeatherStrip({ weather, zone }: { weather: Weather | null; zone: string }) {
  const { settings, isAdult } = useSession()
  if (!weather) {
    if (settings.lat !== null) return <p className="quiet">Weather isn’t available right now.</p>
    return isAdult ? <button className="link" onClick={() => go('/settings')}>Set your location to see the weather</button> : null
  }
  const [, label, Icon] = sky(weather.code)
  return (
    <div className="weather" aria-label={`Weather in ${weather.place}`} role="group">
      <div className="current"><Icon aria-hidden /><b>{weather.temp}°</b><span>{label}<small>High {weather.high}° · Low {weather.low}°</small></span></div>
      <ol aria-label="Next 3 hours">
        {weather.hours.map((h) => {
          const [, name, HourIcon] = sky(h.code)
          return <li key={h.time}><time>{clock(h.time, zone)}</time><HourIcon aria-label={name} /><b>{h.temp}°</b><small><Umbrella aria-label="Chance of rain" />{h.rain}%</small></li>
        })}
      </ol>
    </div>
  )
}

function DinnerBanner({ dinner, onRecipe, onEdit }: { dinner: Dinner | null; onRecipe: (id: string) => void; onEdit?: () => void }) {
  return (
    <section className="dinner" aria-label="Dinner">
      <div>
        <h2>What’s for dinner?</h2>
        <p className={dinner ? 'dish' : 'dish none'}>{dinner?.title ?? 'Nothing decided yet'}</p>
        {dinner?.prep && <p className="prep">{dinner.prep}</p>}
      </div>
      {dinner?.recipeId ? <button onClick={() => onRecipe(dinner.recipeId!)}>Recipe</button> : dinner?.recipeUrl && <a href={dinner.recipeUrl} target="_blank" rel="noreferrer">Recipe <ExternalLink aria-hidden /></a>}
      {onEdit && <button onClick={onEdit}>{dinner ? 'Change' : 'Choose dinner'}</button>}
    </section>
  )
}

function NoteDialog({ note, onClose }: { note?: Note; onClose: () => void }) {
  const [body, setBody] = useState(note?.body ?? '')
  const [adultsOnly, setAdultsOnly] = useState(note?.adultsOnly ?? false)
  const [expiresOn, setExpires] = useState(note?.expiresOn ?? '')
  return (
    <Dialog title={note ? 'Edit note' : 'Pin a note'} onClose={onClose}>
      <Form submit={note ? 'Save' : 'Pin note'} onSave={async () => {
        await save({ do: note ? 'editNote' : 'addNote', id: note?.id ?? uuid(), note: { body: body.trim(), adultsOnly, expiresOn: expiresOn || null } })
        onClose()
      }} extra={note && <Danger label="Remove note" confirm="Tap again to remove" onConfirm={() => void tap({ do: 'removeNote', id: note.id }).then((ok) => { if (ok) onClose() })} />}>
        <Field label="Note"><textarea autoFocus required rows={3} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <Field label="Take down after" hint="Leave empty to keep it until you remove it."><input type="date" value={expiresOn} onChange={(e) => setExpires(e.target.value)} /></Field>
        <Check label="Only adults can see this" checked={adultsOnly} onChange={setAdultsOnly} />
      </Form>
    </Dialog>
  )
}

function CountdownDialog({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('')
  const [date, setDate] = useState('')
  const [yearly, setYearly] = useState(false)
  return (
    <Dialog title="Add countdown" onClose={onClose}>
      <Form submit="Add countdown" onSave={async () => { await save({ do: 'addCountdown', id: uuid(), title: title.trim(), date, yearly }); onClose() }}>
        <Field label="What are you counting down to?"><input autoFocus required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Summer holiday" /></Field>
        <Field label="Date"><input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Check label="Repeats every year" checked={yearly} onChange={setYearly} />
      </Form>
    </Dialog>
  )
}
