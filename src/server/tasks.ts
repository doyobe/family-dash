import { DateTime } from 'luxon'
import { z } from 'zod'
import { nextOccurrence } from '../shared/dates.ts'
import { FREQS, type Chore, type Subtask, type Task } from '../shared/types.ts'
import { type Ctx, HttpError, getSettings, idOf, madeAt, notFound, today, zDate, zNewId, zNotes, zText } from './context.ts'
import { flag, newId } from './db.ts'

export function listTasks({ db }: Pick<Ctx, 'db'>): Task[] {
  const subtasks = new Map<string, Subtask[]>()
  for (const s of db.all('SELECT * FROM subtasks ORDER BY sort')) {
    if (!subtasks.has(s.task_id)) subtasks.set(s.task_id, [])
    subtasks.get(s.task_id)!.push({ id: s.id, title: s.title, done: !!s.done })
  }
  return db.all(`
    SELECT * FROM (SELECT * FROM tasks WHERE done_at IS NULL UNION ALL SELECT * FROM (SELECT * FROM tasks WHERE done_at IS NOT NULL ORDER BY done_at DESC LIMIT 30))
    ORDER BY done_at IS NOT NULL, done_at DESC, due IS NULL, due, priority DESC, created_at`).map((r) => ({
    id: r.id, title: r.title, notes: r.notes, assigneeId: r.assignee_id, due: r.due, priority: !!r.priority, doneAt: r.done_at,
    subtasks: subtasks.get(r.id) ?? [],
  }))
}

export function listChores({ db }: Pick<Ctx, 'db'>): Chore[] {
  return db.all(`
    SELECT c.*, l.done_at, l.done_by FROM chores c
    LEFT JOIN chore_log l ON l.id = (SELECT max(id) FROM chore_log WHERE chore_id = c.id) ORDER BY next_due, title`).map((r) => {
    const rotation: string[] = JSON.parse(r.rotation)
    return {
      id: r.id, title: r.title, freq: r.freq, interval: r.interval, anchor: r.anchor, nextDue: r.next_due, rotation,
      assigneeId: rotation[r.turn] ?? null, lastDone: r.done_at && { at: r.done_at, by: r.done_by },
    }
  })
}

export function addTask({ db, hub, now }: Ctx, task: { id?: string; title: string; due?: string | null; assigneeId?: string | null; notes?: string; priority?: boolean }, subtasks: { id: string; title: string }[] = []): string {
  const id = task.id ?? newId()
  db.tx(() => {
    db.insert('tasks', { id, title: task.title, notes: task.notes ?? '', assignee_id: task.assigneeId ?? null, due: task.due ?? null, priority: task.priority ? 1 : 0, created_at: now().toISOString() })
    subtasks.forEach((s, sort) => db.insert('subtasks', { id: s.id, task_id: id, title: s.title, sort }))
  })
  hub.publish('tasks')
  return id
}

export function registerTasks(ctx: Ctx): void {
  const { app, db, hub } = ctx

  app.get('/api/tasks', { config: { access: 'view' } }, async () => ({ today: today(ctx), tasks: listTasks(ctx), chores: listChores(ctx) }))

  const zTask = z.object({ title: zText(), notes: zNotes, assigneeId: z.string().nullable(), due: zDate.nullable(), priority: z.boolean() })
  const zSubtasks = z.array(z.object({ id: zNewId, title: zText() })).max(50)

  app.post('/api/tasks', async (req) => {
    const body = zTask.partial().required({ title: true }).extend({ id: zNewId, subtasks: zSubtasks.default([]) }).parse(req.body)
    return { id: addTask(ctx, body, body.subtasks) }
  })

  app.patch('/api/tasks/:id', async (req) => {
    const id = idOf(req.params)
    const body = zTask.partial().extend({ subtasks: zSubtasks.optional() }).parse(req.body)
    db.tx(() => {
      if (!db.update('tasks', id, { title: body.title, notes: body.notes, assignee_id: body.assigneeId, due: body.due, priority: flag(body.priority) })) throw notFound()
      if (!body.subtasks) return
      const before = new Map(db.all('SELECT id, done FROM subtasks WHERE task_id = ?', id).map((s) => [s.id, s.done]))
      db.run('DELETE FROM subtasks WHERE task_id = ?', id)
      body.subtasks.forEach((s, sort) => db.insert('subtasks', { id: s.id, task_id: id, title: s.title, done: before.get(s.id) ?? 0, sort }))
    })
    hub.publish('tasks')
    return { ok: true }
  })

  app.post('/api/tasks/:id/done', { config: { access: 'contribute' } }, async (req) => {
    const { done } = z.object({ done: z.boolean() }).parse(req.body)
    if (!db.update('tasks', idOf(req.params), { done_at: done ? madeAt(ctx, req).toISOString() : null, done_by: done ? req.session!.memberId : null })) throw notFound()
    hub.publish('tasks')
    return { ok: true }
  })
  app.post('/api/subtasks/:id/done', { config: { access: 'contribute' } }, async (req) => {
    const { done } = z.object({ done: z.boolean() }).parse(req.body)
    if (!db.update('subtasks', idOf(req.params), { done: done ? 1 : 0 })) throw notFound()
    hub.publish('tasks')
    return { ok: true }
  })
  app.delete('/api/tasks/:id', async (req) => {
    if (!db.run('DELETE FROM tasks WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('tasks')
    return { ok: true }
  })

  // ---- Chores: one row each. Ticking one off moves it to its next date and the next person.

  const zChore = z.object({
    title: zText(), freq: z.enum(FREQS), interval: z.number().int().min(1).max(99), nextDue: zDate, rotation: z.array(z.string()).max(20),
  }).refine((c) => c.rotation.every((id) => db.get('SELECT 1 FROM members WHERE id = ?', id)), 'Someone in the rota no longer exists')

  app.post('/api/chores', async (req) => {
    const { nextDue, rotation, ...body } = zChore.parse(req.body)
    const id = newId()
    db.insert('chores', { id, ...body, anchor: nextDue, next_due: nextDue, rotation: JSON.stringify(rotation) })
    hub.publish('tasks')
    return { id }
  })
  app.put('/api/chores/:id', async (req) => {
    const id = idOf(req.params)
    const { nextDue, rotation, ...body } = zChore.parse(req.body)
    db.tx(() => {
      const old = db.get('SELECT * FROM chores WHERE id = ?', id)
      if (!old) throw notFound()
      const sameSchedule = old.next_due === nextDue && old.freq === body.freq && old.interval === body.interval
      const current = JSON.parse(old.rotation)[old.turn]
      db.update('chores', id, {
        ...body, anchor: sameSchedule ? undefined : nextDue, next_due: nextDue,
        rotation: JSON.stringify(rotation), turn: Math.max(0, rotation.indexOf(current)),
      })
    })
    hub.publish('tasks')
    return { ok: true }
  })
  app.delete('/api/chores/:id', async (req) => {
    if (!db.run('DELETE FROM chores WHERE id = ?', idOf(req.params))) throw notFound()
    hub.publish('tasks')
    return { ok: true }
  })

  app.post('/api/chores/:id/done', { config: { access: 'contribute' } }, async (req) => {
    const id = idOf(req.params)
    // The due date the screen was showing, so two people ticking the same chore count once.
    const { due } = z.object({ due: zDate }).parse(req.body)
    db.tx(() => {
      const c = db.get('SELECT * FROM chores WHERE id = ?', id)
      if (!c) throw notFound()
      if (c.next_due !== due) return
      const at = madeAt(ctx, req)
      const day = DateTime.fromJSDate(at, { zone: getSettings(db).timezone }).toISODate()!
      const people = JSON.parse(c.rotation).length
      db.insert('chore_log', { chore_id: id, done_at: at.toISOString(), done_by: req.session!.memberId, prev_due: c.next_due, prev_turn: c.turn })
      db.update('chores', id, {
        next_due: nextOccurrence(c.anchor, c.freq, c.interval, c.next_due > day ? c.next_due : day), turn: people ? (c.turn + 1) % people : 0,
      })
    })
    hub.publish('tasks')
    return { ok: true }
  })
  app.post('/api/chores/:id/undo', { config: { access: 'contribute' } }, async (req) => {
    const id = idOf(req.params)
    // Which turn to take back. One already taken back is left alone.
    const { due } = z.object({ due: zDate.optional() }).parse(req.body ?? {})
    db.tx(() => {
      const last = db.get('SELECT * FROM chore_log WHERE chore_id = ? ORDER BY id DESC', id)
      if (due && last?.prev_due !== due) return
      if (!last) throw new HttpError(404, 'Nothing to undo')
      const people = JSON.parse(db.get('SELECT rotation FROM chores WHERE id = ?', id)!.rotation).length
      db.update('chores', id, { next_due: last.prev_due, turn: people ? last.prev_turn % people : 0 })
      db.run('DELETE FROM chore_log WHERE id = ?', last.id)
    })
    hub.publish('tasks')
    return { ok: true }
  })
}
