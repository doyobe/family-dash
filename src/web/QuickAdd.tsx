import { useState } from 'react'
import { parseTaskText } from '../shared/dates.ts'
import { parseItem, splitItems } from '../shared/shopping.ts'
import { toast } from './api.ts'
import { useToday } from './data.ts'
import { save } from './offline.ts'
import { uuid } from './storage.ts'
import { EventDialog } from './pages/EventDialog.tsx'
import { Dialog, Field, Form, Tabs, addItems, day, useSession } from './ui.tsx'

type Kind = 'shopping' | 'task' | 'event' | 'note'
const KINDS = [['shopping', 'Shopping'], ['task', 'To-do'], ['event', 'Event'], ['note', 'Note']] as const
const HELP: Record<Exclude<Kind, 'event'>, { label: string; hint: string; example: string }> = {
  shopping: { label: 'What do you need?', hint: 'Separate items with commas.', example: 'milk, 2x bread, bananas' },
  task: { label: 'What needs doing?', hint: 'End with a day to give it a due date. It is assigned to you.', example: 'Ring the dentist tomorrow' },
  note: { label: 'What should everyone know?', hint: 'Pinned to the Today screen until you remove it.', example: 'Plumber arriving at 2pm' },
}

export function QuickAdd({ onClose }: { onClose: () => void }) {
  const { isAdult, me } = useSession()
  const today = useToday().data?.date
  const [kind, setKind] = useState<Kind>('shopping')
  const [text, setText] = useState('')
  if (kind === 'event' && today) return <EventDialog date={today} onClose={onClose} />
  const help = HELP[kind === 'event' ? 'shopping' : kind]
  return (
    <Dialog title="Quick add" onClose={onClose}>
      {isAdult && <Tabs label="What to add" value={kind} options={KINDS} onChange={setKind} />}
      <Form submit="Add" onSave={async () => {
        if (kind === 'task') {
          // Worked out now, so "tomorrow" means the day after it was typed even if it is sent later.
          const { title, due } = parseTaskText(text, today!)
          await save({ do: 'addTask', id: uuid(), task: { title, due, notes: '', assigneeId: me.id, priority: false, subtasks: [] } })
          toast(`Added “${title}” to your to-dos${due ? `, due ${day(due).toFormat('cccc d LLLL')}` : ''}`)
        } else if (kind === 'note') {
          await save({ do: 'addNote', id: uuid(), note: { body: text.trim(), adultsOnly: false, expiresOn: null } })
          toast('Pinned to the noticeboard')
        } else {
          await save(addItems(text, null))
          toast(`Added ${splitItems(text).map((t) => parseItem(t).name).join(', ')} to the shopping list`)
        }
        onClose()
      }}>
        <Field label={help.label} hint={help.hint}>
          <input autoFocus required value={text} onChange={(e) => setText(e.target.value)} placeholder={help.example} maxLength={1000} enterKeyHint="done" />
        </Field>
      </Form>
    </Dialog>
  )
}
