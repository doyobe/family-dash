import { ArrowDown, Flag, Pencil, Plus, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { Chore, Freq, Subtask, Task, TasksData, Today } from '../../shared/types.ts'
import { act, api, preview, refresh, toast, useMembers, useTasks } from '../api.ts'
import { Check, Danger, Dialog, Field, Form, IconButton, Loading, MemberSelect, Panel, Who, colour, day, relativeDay, useNow, useSession } from '../ui.tsx'

const setDone = (task: Task, done: boolean) => {
  const change = (tasks: Task[]) => tasks.map((t) => (t.id === task.id ? { ...t, doneAt: done ? new Date().toISOString() : null } : t))
  const undo = [
    preview<TasksData>('tasks', (d) => ({ ...d, tasks: change(d.tasks) })),
    preview<Today>('today', (d) => ({ ...d, tasks: change(d.tasks).filter((t) => !t.doneAt) })),
  ]
  return act(['tasks'], () => api('POST', `/api/tasks/${task.id}/done`, { done }), ...undo)
}

function Due({ date, today }: { date: string; today: string }) {
  return <span className={date < today ? 'due late' : 'due'}>{relativeDay(date, today)}</span>
}

export function TaskRow({ task, today, onEdit }: { task: Task; today: string; onEdit?: () => void }) {
  const { canTick } = useSession()
  const [open, setOpen] = useState(false)
  const left = task.subtasks.filter((s) => !s.done).length
  const tickStep = (s: Subtask) => {
    const change = (tasks: Task[]) => tasks.map((t) => (t.id !== task.id ? t : { ...t, subtasks: t.subtasks.map((x) => (x.id === s.id ? { ...x, done: !s.done } : x)) }))
    void act(['tasks'], () => api('POST', `/api/subtasks/${s.id}/done`, { done: !s.done }),
      preview<TasksData>('tasks', (d) => ({ ...d, tasks: change(d.tasks) })), preview<Today>('today', (d) => ({ ...d, tasks: change(d.tasks) })))
  }
  return (
    <li className="item">
      <label className={task.doneAt ? 'tick done' : 'tick'}>
        <input type="checkbox" checked={!!task.doneAt} disabled={!canTick} onChange={() => {
          const done = !task.doneAt
          void setDone(task, done).then((ok) => { if (ok && done) toast(`Done: ${task.title}`, () => void setDone(task, false)) })
        }} />
        <span>{task.priority && <Flag className="flag" aria-label="Priority" />}{task.title}
          <span className="meta">{task.due && !task.doneAt && <Due date={task.due} today={today} />}<Who id={task.assigneeId} /></span>
        </span>
      </label>
      {task.subtasks.length > 0 && <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>{left ? `${left} of ${task.subtasks.length} steps left` : 'All steps done'}</button>}
      {onEdit && <IconButton label={`Edit ${task.title}`} onClick={onEdit}><Pencil /></IconButton>}
      {open && <ul className="steps">{task.subtasks.map((s) => <li key={s.id}><label className={s.done ? 'tick done' : 'tick'}><input type="checkbox" checked={s.done} disabled={!canTick} onChange={() => tickStep(s)} /><span>{s.title}</span></label></li>)}</ul>}
      {open && task.notes && <p className="long">{task.notes}</p>}
    </li>
  )
}

const UNITS: Record<Freq, [one: string, many: string]> = { DAILY: ['day', 'days'], WEEKLY: ['week', 'weeks'], MONTHLY: ['month', 'months'], YEARLY: ['year', 'years'] }
const every = (c: Chore) => (c.interval === 1 ? `Every ${UNITS[c.freq][0]}` : `Every ${c.interval} ${UNITS[c.freq][1]}`)

export function ChoreRow({ chore, today, onEdit }: { chore: Chore; today: string; onEdit?: () => void }) {
  const { canTick } = useSession()
  const [ticked, setTicked] = useState(false)
  const complete = async () => {
    setTicked(true)
    const ok = await act(['tasks'], () => api('POST', `/api/chores/${chore.id}/done`, { due: chore.nextDue }))
    setTicked(false)
    if (ok) toast(`Done: ${chore.title}`, () => void act(['tasks'], () => api('POST', `/api/chores/${chore.id}/undo`)))
  }
  return (
    <li className="item">
      <label className={ticked ? 'tick done' : 'tick'}>
        <input type="checkbox" checked={ticked} disabled={!canTick || ticked} onChange={() => void complete()} />
        <span>{chore.title}<span className="meta"><Due date={chore.nextDue} today={today} /><Who id={chore.assigneeId} /><span>{every(chore)}</span></span></span>
      </label>
      {onEdit && <IconButton label={`Edit ${chore.title}`} onClick={onEdit}><Pencil /></IconButton>}
    </li>
  )
}

type Open = { kind: 'task'; task?: Task } | { kind: 'chore'; chore?: Chore } | null

export function TasksPage() {
  const { data, error } = useTasks()
  const { isAdult } = useSession()
  const members = useMembers()
  const [person, setPerson] = useState('')
  const [open, setOpen] = useState<Open>(null)
  if (!data) return <Loading error={error} />

  const mine = (id: string | null) => !person || id === person
  const tasks = data.tasks.filter((t) => mine(t.assigneeId))
  const todo = tasks.filter((t) => !t.doneAt)
  const done = tasks.filter((t) => t.doneAt)
  const chores = data.chores.filter((c) => mine(c.assigneeId))
  const adder = (label: string, kind: 'task' | 'chore'): ReactNode => isAdult && <button onClick={() => setOpen({ kind })}><Plus aria-hidden />{label}</button>
  return (
    <div className="tasks">
      <header className="bar">
        <h1>To-dos and chores</h1>
        <div className="chips" role="group" aria-label="Show whose jobs">
          <button aria-pressed={!person} onClick={() => setPerson('')}>Everyone</button>
          {members.map((m) => <button key={m.id} aria-pressed={person === m.id} style={colour(m.colour)} onClick={() => setPerson(person === m.id ? '' : m.id)}><i className="dot" />{m.name}</button>)}
        </div>
      </header>
      <div className="columns">
        <Panel title="To-dos" action={adder('Add to-do', 'task')}>
          {!todo.length && <p className="quiet">Nothing to do.</p>}
          <ul className="rows">{todo.map((t) => <TaskRow key={t.id} task={t} today={data.today} onEdit={isAdult ? () => setOpen({ kind: 'task', task: t }) : undefined} />)}</ul>
          {done.length > 0 && <details><summary>Recently done ({done.length})</summary><ul className="rows">{done.map((t) => <TaskRow key={t.id} task={t} today={data.today} />)}</ul></details>}
        </Panel>
        <Panel title="Chores" action={adder('Add chore', 'chore')}>
          {!chores.length && <p className="quiet">No repeating chores{person ? ' for this person right now' : ' yet'}.</p>}
          <ul className="rows">{chores.map((c) => <ChoreRow key={c.id} chore={c} today={data.today} onEdit={isAdult ? () => setOpen({ kind: 'chore', chore: c }) : undefined} />)}</ul>
        </Panel>
      </div>
      {open?.kind === 'task' && <TaskDialog task={open.task} onClose={() => setOpen(null)} />}
      {open?.kind === 'chore' && <ChoreDialog chore={open.chore} onClose={() => setOpen(null)} />}
    </div>
  )
}

function TaskDialog({ task, onClose }: { task?: Task; onClose: () => void }) {
  const { me } = useSession()
  const [title, setTitle] = useState(task?.title ?? '')
  const [notes, setNotes] = useState(task?.notes ?? '')
  const [assigneeId, setAssignee] = useState(task ? task.assigneeId : me.id)
  const [due, setDue] = useState(task?.due ?? '')
  const [priority, setPriority] = useState(task?.priority ?? false)
  const [steps, setSteps] = useState<{ key: string; id?: string; title: string }[]>(() => (task?.subtasks ?? []).map((s) => ({ key: s.id, id: s.id, title: s.title })))
  return (
    <Dialog title={task ? 'Edit to-do' : 'Add to-do'} onClose={onClose}>
      <Form submit={task ? 'Save' : 'Add to-do'} onSave={async () => {
        const subtasks = steps.filter((s) => s.title.trim()).map((s) => ({ id: s.id, title: s.title }))
        await api(task ? 'PATCH' : 'POST', task ? `/api/tasks/${task.id}` : '/api/tasks', { title, notes, assigneeId, due: due || null, priority, subtasks })
        refresh('tasks')
        onClose()
      }} extra={task && <Danger label="Delete" confirm="Tap again to delete" onConfirm={() => void act(['tasks'], () => api('DELETE', `/api/tasks/${task.id}`)).then((ok) => { if (ok) onClose() })} />}>
        <Field label="What needs doing?"><input autoFocus={!task} required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Who"><MemberSelect value={assigneeId} onChange={setAssignee} none="Anyone" /></Field>
        <Field label="Due"><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Check label="Priority" checked={priority} onChange={setPriority} />
        <fieldset><legend>Steps</legend>
          {steps.map((s, i) => (
            <div className="line" key={s.key}>
              <input aria-label={`Step ${i + 1}`} maxLength={200} value={s.title} onChange={(e) => setSteps(steps.map((x) => (x === s ? { ...x, title: e.target.value } : x)))} />
              <IconButton label={`Remove step ${i + 1}`} onClick={() => setSteps(steps.filter((x) => x !== s))}><X /></IconButton>
            </div>
          ))}
          <button type="button" onClick={() => setSteps([...steps, { key: String(Math.random()), title: '' }])}><Plus aria-hidden />Add step</button>
        </fieldset>
        <Field label="Notes"><textarea rows={2} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </Form>
    </Dialog>
  )
}

function ChoreDialog({ chore, onClose }: { chore?: Chore; onClose: () => void }) {
  const today = useNow().toISODate()!
  const members = useMembers()
  const [title, setTitle] = useState(chore?.title ?? '')
  const [freq, setFreq] = useState<Freq>(chore?.freq ?? 'WEEKLY')
  const [interval, setIntervalCount] = useState(String(chore?.interval ?? 1))
  const [nextDue, setNextDue] = useState(chore?.nextDue ?? today)
  const [rotation, setRotation] = useState<string[]>(chore?.rotation ?? [])
  const inRota = rotation.map((id) => members.find((m) => m.id === id)).filter((m) => m !== undefined)
  return (
    <Dialog title={chore ? 'Edit chore' : 'Add chore'} onClose={onClose}>
      <Form submit={chore ? 'Save' : 'Add chore'} onSave={async () => {
        await api(chore ? 'PUT' : 'POST', chore ? `/api/chores/${chore.id}` : '/api/chores', { title, freq, interval: Number(interval), nextDue, rotation })
        refresh('tasks')
        onClose()
      }} extra={chore && <Danger label="Delete" confirm="Tap again to delete" onConfirm={() => void act(['tasks'], () => api('DELETE', `/api/chores/${chore.id}`)).then((ok) => { if (ok) onClose() })} />}>
        <Field label="Chore"><input autoFocus={!chore} required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Put the recycling out" /></Field>
        <fieldset className="pair"><legend>Repeats every</legend>
          <input aria-label="How many" type="number" required min={1} max={99} value={interval} onChange={(e) => setIntervalCount(e.target.value)} />
          <select aria-label="Unit" value={freq} onChange={(e) => setFreq(e.target.value as Freq)}>{Object.entries(UNITS).map(([id, [one, many]]) => <option key={id} value={id}>{interval === '1' ? one : many}</option>)}</select>
        </fieldset>
        <Field label="Next due" hint={nextDue ? day(nextDue).toFormat('cccc') : undefined}><input type="date" required value={nextDue} onChange={(e) => setNextDue(e.target.value)} /></Field>
        <fieldset><legend>Who takes turns</legend>
          {!inRota.length && <p className="hint">Anyone can do it. Add people to share it out in turn.</p>}
          <ol className="rota">
            {inRota.map((m, i) => (
              <li key={m.id}><Who id={m.id} />
                {i < inRota.length - 1 && <IconButton label={`Move ${m.name} later`} onClick={() => { const next = inRota.map((x) => x.id); [next[i], next[i + 1]] = [next[i + 1]!, next[i]!]; setRotation(next) }}><ArrowDown /></IconButton>}
                <IconButton label={`Take ${m.name} off`} onClick={() => setRotation(rotation.filter((x) => x !== m.id))}><X /></IconButton>
              </li>
            ))}
          </ol>
          <div className="chips">{members.filter((m) => !rotation.includes(m.id)).map((m) => <button type="button" key={m.id} style={colour(m.colour)} onClick={() => setRotation([...rotation, m.id])}><Plus aria-label="Add" />{m.name}</button>)}</div>
        </fieldset>
      </Form>
    </Dialog>
  )
}
