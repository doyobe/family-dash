import { useState } from 'react'
import { api, refresh, toast, useToday } from './api.ts'
import { EventDialog } from './pages/EventDialog.tsx'
import { Dialog, Field, Form, Tabs, useSession } from './ui.tsx'

type Kind = 'shopping' | 'task' | 'event' | 'note'
const KINDS = [['shopping', 'Shopping'], ['task', 'To-do'], ['event', 'Event'], ['note', 'Note']] as const
const HELP: Record<Exclude<Kind, 'event'>, { label: string; hint: string; example: string }> = {
  shopping: { label: 'What do you need?', hint: 'Separate items with commas.', example: 'milk, 2x bread, bananas' },
  task: { label: 'What needs doing?', hint: 'End with a day to give it a due date. It is assigned to you.', example: 'Ring the dentist tomorrow' },
  note: { label: 'What should everyone know?', hint: 'Pinned to the Today screen until you remove it.', example: 'Plumber arriving at 2pm' },
}

export function QuickAdd({ onClose }: { onClose: () => void }) {
  const { isAdult } = useSession()
  const today = useToday().data?.date
  const [kind, setKind] = useState<Kind>('shopping')
  const [text, setText] = useState('')
  if (kind === 'event' && today) return <EventDialog date={today} onClose={onClose} />
  const help = HELP[kind === 'event' ? 'shopping' : kind]
  return (
    <Dialog title="Quick add" onClose={onClose}>
      {isAdult && <Tabs label="What to add" value={kind} options={KINDS} onChange={setKind} />}
      <Form submit="Add" onSave={async () => {
        const { message } = await api<{ message: string }>('POST', '/api/capture', { type: kind, text })
        refresh(kind === 'shopping' ? 'shopping' : kind === 'task' ? 'tasks' : 'home')
        toast(message)
        onClose()
      }}>
        <Field label={help.label} hint={help.hint}>
          <input autoFocus required value={text} onChange={(e) => setText(e.target.value)} placeholder={help.example} maxLength={1000} enterKeyHint="done" />
        </Field>
      </Form>
    </Dialog>
  )
}
