import { useState } from 'react'
import type { Member } from '../../shared/types.ts'
import { api, client } from '../api.ts'
import { Dialog, Field, Form, colour } from '../ui.tsx'

/** Starts from an empty cache, so nothing from the last profile can show under the next one. */
export async function signInChanged(): Promise<void> {
  client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' })
  await client.invalidateQueries({ queryKey: ['auth'] })
}

export function Setup() {
  const [form, setForm] = useState({ code: '', householdName: '', name: '', password: '', pin: '' })
  const input = (key: keyof typeof form) => ({ value: form[key], required: true, onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }) })
  return (
    <main className="gate">
      <h1>Set up your family hub</h1>
      <Form submit="Create hub" onSave={async () => {
        await api('POST', '/api/auth/setup', { ...form, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
        await signInChanged()
      }}>
        <Field label="Setup code" hint="Printed in the terminal where the server is running."><input {...input('code')} autoFocus autoComplete="off" autoCapitalize="characters" /></Field>
        <Field label="Household name"><input {...input('householdName')} maxLength={60} placeholder="The Oak Road house" /></Field>
        <Field label="Your first name"><input {...input('name')} maxLength={40} autoComplete="given-name" /></Field>
        <Field label="Household password" hint="Signs in a new phone or tablet. At least 12 characters."><input {...input('password')} type="password" minLength={12} autoComplete="new-password" /></Field>
        <Field label="Your PIN" hint="4 to 12 digits. Opens your adult profile on a shared screen."><input {...input('pin')} type="password" inputMode="numeric" pattern="\d{4,12}" autoComplete="off" /></Field>
      </Form>
    </main>
  )
}

export function Login() {
  const [password, setPassword] = useState('')
  return (
    <main className="gate">
      <h1>Family Dash</h1>
      <Form submit="Sign in" onSave={async () => { await api('POST', '/api/auth/login', { password }); await signInChanged() }}>
        <Field label="Household password"><input type="password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
      </Form>
    </main>
  )
}

export function Profiles({ members, onDone }: { members: Member[]; /** On a wall display, which can be left as it is. */ onDone?: () => void }) {
  const [asking, setAsking] = useState<Member | null>(null)
  const [error, setError] = useState('')
  const [pin, setPin] = useState('')
  const enter = async (memberId: string, code?: string) => { await api('POST', '/api/auth/profile', { memberId, pin: code }); await signInChanged(); onDone?.() }
  return (
    <main className="gate">
      <h1>Who’s using this?</h1>
      <div className="profiles">
        {members.map((m) => (
          <button key={m.id} style={colour(m.colour)} onClick={() => {
            setPin('')
            setError('')
            if (m.hasPin) setAsking(m)
            else enter(m.id).catch((e: Error) => setError(e.message))
          }}><i aria-hidden>{[...m.name][0]}</i>{m.name}</button>
        ))}
      </div>
      {onDone && <button onClick={onDone}>Back to wall display</button>}
      {error && <p className="error" role="alert">{error}</p>}
      {asking && (
        <Dialog title={`${asking.name}’s PIN`} onClose={() => setAsking(null)}>
          <Form submit="Open" onSave={() => enter(asking.id, pin)}>
            <Field label="PIN"><input type="password" inputMode="numeric" autoFocus required value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="off" /></Field>
          </Form>
        </Dialog>
      )}
    </main>
  )
}
