import { DateTime } from 'luxon'
import { Pencil, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { type ApiToken, CATEGORIES, type CalendarInfo, type Device, type DisplaySettings, type GoogleAccount, MEMBER_COLOURS, type Member, ROLES, type Role } from '../../shared/types.ts'
import { act, api, client, go, refresh, toast, useAdmin, useCalendars, useMembers } from '../api.ts'
import { Check, Danger, Dialog, Field, Form, IconButton, Loading, MemberSelect, Panel, Who, colour, useSession } from '../ui.tsx'
import { forget, settle } from '../offline.ts'
import { signInChanged } from './SignIn.tsx'

const reload = () => client.invalidateQueries({ queryKey: ['admin'] })
const ago = (iso: string | null) => (iso ? DateTime.fromISO(iso).setLocale('en-GB').toRelative() : 'never')
const GOOGLE_RESULT: Record<string, string> = {
  connected: 'Google Calendar connected. Choose which calendars to show below.', expired: 'That took too long. Try connecting again.',
  cancelled: 'Google Calendar was not connected.', failed: 'Google Calendar could not be connected. Check that you ticked both calendar permissions, then try again.',
}

export function SettingsPage() {
  const { me, isAdult, display } = useSession()
  useEffect(() => {
    const result = new URLSearchParams(location.search).get('google')
    if (!result) return
    toast(GOOGLE_RESULT[result] ?? '')
    history.replaceState(null, '', '/settings')
  }, [])
  const leave = async (path: string) => {
    if (!(await settle())) return toast('Some changes on this device haven’t been sent yet. Connect to the hub first.')
    let next: string | null | undefined
    if (!(await act([], async () => { next = (await api<{ next?: string | null }>('POST', path)).next }))) return
    // Clears this device's copy first, whatever Cloudflare shows after.
    await forget()
    if (next) location.href = next
    else await signInChanged()
  }
  return (
    <div className="settings">
      <header className="bar">
        <h1>Settings</h1>
        {me.role === 'display' ? <span>Wall display</span> : <span>Using as <Who id={me.id} /></span>}
        <button onClick={() => (display ? go('/who') : void leave('/api/auth/leave-profile'))}>{me.role === 'display' ? 'Use your own profile' : 'Switch profile'}</button>
        {!display && <button onClick={() => void leave('/api/auth/logout')}>Sign out this device</button>}
      </header>
      {isAdult ? <div className="columns">
        <Household /><People /><Google /><Displays /><Devices /><Shortcuts /><Password /><Backups />
      </div> : <p className="quiet">{me.role === 'display' ? 'Open an adult profile to change settings, including for this display.' : 'Ask an adult to change household settings.'}</p>}
    </div>
  )
}

interface Place { place: string; region: string; lat: number; lon: number }
function Household() {
  const { settings } = useSession()
  const [name, setName] = useState(settings.householdName)
  const [query, setQuery] = useState('')
  const [places, setPlaces] = useState<Place[] | null>(null)
  const save = async (body: object) => { await api('PATCH', '/api/settings', body); refresh('settings', 'home') }
  return (
    <Panel title="Household">
      <Form submit="Save name" onSave={() => save({ householdName: name })}>
        <Field label="Household name"><input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      </Form>
      <Form submit="Find place" onSave={async () => setPlaces(await api<Place[]>('GET', `/api/places?${new URLSearchParams({ q: query })}`))}>
        <Field label="Weather location" hint={settings.place ? `Showing weather for ${settings.place}. Search to change it.` : 'Search for your town or postcode area.'}>
          <input required maxLength={80} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Town or city" />
        </Field>
      </Form>
      {places && (places.length ? (
        <ul className="rows">{places.map((p) => <li key={`${p.lat},${p.lon}`}><span>{p.place}<small>{p.region}</small></span>
          <button onClick={() => void act([], () => save({ place: p.place, lat: p.lat, lon: p.lon })).then((ok) => { if (ok) { setPlaces(null); setQuery('') } })}>Use this</button></li>)}</ul>
      ) : <p className="quiet">No matching places. Try a nearby town.</p>)}
    </Panel>
  )
}

const ROLE_HELP: Record<Role, string> = {
  adult: 'Can change everything. Needs a PIN.', child: 'Can tick off jobs and add shopping.', guest: 'Can look but not change anything.',
}
const COLOUR_NAMES = ['Red', 'Blue', 'Green', 'Magenta', 'Orange', 'Teal', 'Violet', 'Olive']

function People() {
  const members = useMembers()
  const [open, setOpen] = useState<{ member?: Member } | null>(null)
  return (
    <Panel title="People" action={<button onClick={() => setOpen({})}><Plus aria-hidden />Add person</button>}>
      <ul className="rows">{members.map((m) => (
        <li key={m.id}><span><Who id={m.id} /><small>{m.role}{m.hasPin ? ' · has a PIN' : ''}{m.email && ` · ${m.email}`}</small></span>
          <IconButton label={`Edit ${m.name}`} onClick={() => setOpen({ member: m })}><Pencil /></IconButton></li>
      ))}</ul>
      {open && <PersonDialog member={open.member} onClose={() => setOpen(null)} />}
    </Panel>
  )
}

function PersonDialog({ member, onClose }: { member?: Member; onClose: () => void }) {
  const { me } = useSession()
  const members = useMembers()
  const [name, setName] = useState(member?.name ?? '')
  const [role, setRole] = useState<Role>(member?.role ?? 'child')
  const [picked, setColour] = useState<string>(member?.colour ?? MEMBER_COLOURS.find((c) => !members.some((m) => m.colour === c)) ?? MEMBER_COLOURS[0])
  const [email, setEmail] = useState(member?.email ?? '')
  const [pin, setPin] = useState('')
  const [dropPin, setDropPin] = useState(false)
  return (
    <Dialog title={member ? `Edit ${member.name}` : 'Add person'} onClose={onClose}>
      <Form submit={member ? 'Save' : 'Add person'} onSave={async () => {
        await api(member ? 'PATCH' : 'POST', member ? `/api/members/${member.id}` : '/api/members', {
          name, colour: picked, ...(email !== (member?.email ?? '') && { email }), ...(role !== member?.role && { role }), ...(pin ? { pin } : dropPin && role !== 'adult' ? { pin: null } : {}),
        })
        refresh('members')
        onClose()
      }} extra={member && member.id !== me.id && <Danger label="Remove" confirm="Tap again to remove" onConfirm={() => void act(['members', 'tasks', 'calendar'], () => api('DELETE', `/api/members/${member.id}`)).then((ok) => { if (ok) onClose() })} />}>
        <Field label="Name"><input autoFocus={!member} required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Role" hint={ROLE_HELP[role]}><select value={role} onChange={(e) => setRole(e.target.value as Role)}>{ROLES.map((r) => <option key={r} value={r}>{r[0]!.toUpperCase() + r.slice(1)}</option>)}</select></Field>
        <Field label="Email" hint="Optional. Signing in to Cloudflare with this email opens this profile, without its PIN."><input type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></Field>
        <fieldset className="swatches"><legend>Colour</legend>
          {MEMBER_COLOURS.map((c, i) => <label key={c} style={colour(c)} title={COLOUR_NAMES[i]}><input type="radio" name="colour" aria-label={COLOUR_NAMES[i]} checked={picked === c} onChange={() => setColour(c)} /></label>)}
        </fieldset>
        <Field label={member?.hasPin ? 'New PIN' : 'PIN'} hint={member?.hasPin ? 'Leave empty to keep the current one.' : role === 'adult' ? '4 to 12 digits.' : 'Optional. 4 to 12 digits.'}>
          <input type="password" inputMode="numeric" pattern="\d{4,12}" required={role === 'adult' && !member?.hasPin} value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="off" />
        </Field>
        {member?.hasPin && role !== 'adult' && <Check label="Remove the PIN" checked={dropPin} onChange={setDropPin} />}
      </Form>
    </Dialog>
  )
}

function Google() {
  const google = useAdmin<{ configured: boolean; accounts: GoogleAccount[] }>('/api/google')
  const calendars = useCalendars().data ?? []
  const [syncing, setSyncing] = useState(false)
  const connect = () => void act([], async () => { location.href = (await api<{ url: string }>('POST', '/api/google/start')).url })
  return (
    <Panel title="Calendars" className="wide" action={google.data?.configured && <button onClick={connect}><Plus aria-hidden />Connect Google account</button>}>
      {!google.data ? <Loading error={google.error} /> : <>
        {!google.data.configured && <p className="hint">Google Calendar isn’t set up on the server yet. The README explains how to do it. The Household calendar works without it.</p>}
        {google.data.accounts.length > 0 && (
          <ul className="rows">{google.data.accounts.map((a) => (
            <li key={a.id}><span>{a.email}{a.lastError && <small className="error">{a.lastError}</small>}</span>
              <Danger label="Disconnect" confirm="Tap again to disconnect" onConfirm={() => void act(['calendar'], () => api('DELETE', `/api/google/${a.id}`))} /></li>
          ))}</ul>
        )}
        {google.data.accounts.length > 0 && <button disabled={syncing} onClick={() => { setSyncing(true); void act(['calendar'], () => api('POST', '/api/google/sync')).then(() => setSyncing(false)) }}>{syncing ? 'Syncing…' : 'Sync now'}</button>}
        <ul className="calendars">{calendars.map((c) => <CalendarRow key={c.id} calendar={c} />)}</ul>
      </>}
    </Panel>
  )
}

function CalendarRow({ calendar: c }: { calendar: CalendarInfo }) {
  const save = (body: object) => void act(['calendar'], () => api('PATCH', `/api/calendars/${c.id}`, body))
  return (
    <li>
      <Check label={c.name} checked={c.enabled} onChange={(enabled) => save({ enabled })} />
      <small className={c.lastError ? 'error' : ''}>{c.lastError ?? (c.source === 'local' ? 'Kept in this hub' : !c.enabled ? 'Not shown' : `${c.writable ? 'Google' : 'Google, view only'} · synced ${ago(c.syncedAt)}`)}</small>
      {c.enabled && <div className="options">
        <Field label="Belongs to"><MemberSelect value={c.memberId} onChange={(memberId) => save({ memberId })} none="Everyone" /></Field>
        <Field label="Category"><select value={c.category} onChange={(e) => save({ category: e.target.value })}>{CATEGORIES.map((x) => <option key={x} value={x}>{x[0]!.toUpperCase() + x.slice(1)}</option>)}</select></Field>
        <Check label="Adults only" checked={c.adultsOnly} onChange={(adultsOnly) => save({ adultsOnly })} />
      </div>}
    </li>
  )
}

const SIZE_NAMES: Record<DisplaySettings['textSize'], string> = { normal: 'Normal', large: 'Large', largest: 'Largest' }
function Displays() {
  const devices = useAdmin<Device[]>('/api/devices').data ?? []
  const [open, setOpen] = useState<Device | null>(null)
  const displays = devices.filter((d) => d.display)
  const here = devices.find((d) => d.current && !d.display)
  return (
    <Panel title="Wall displays">
      <p className="hint">For a tablet that stays in the kitchen. It belongs to nobody, so anyone can tick things off and add shopping without a PIN, and nothing marked adults only is shown.</p>
      {displays.length > 0 && <ul className="rows">{displays.map((d) => (
        <li key={d.id}><span>{d.label}<small>{d.current ? 'This device · ' : ''}{SIZE_NAMES[d.display!.textSize]} text{d.display!.dim && ` · dims ${d.display!.dim.from} to ${d.display!.dim.to}`}</small></span>
          <IconButton label={`Edit display on ${d.label}`} onClick={() => setOpen(d)}><Pencil /></IconButton></li>
      ))}</ul>}
      {here && <button onClick={() => setOpen(here)}>Make this device a wall display</button>}
      {open && <DisplayDialog device={open} onClose={() => setOpen(null)} />}
    </Panel>
  )
}

function DisplayDialog({ device, onClose }: { device: Device; onClose: () => void }) {
  const old = device.display
  const [textSize, setTextSize] = useState(old?.textSize ?? 'large')
  const [dims, setDims] = useState(!old || !!old.dim)
  const [from, setFrom] = useState(old?.dim?.from ?? '22:00')
  const [to, setTo] = useState(old?.dim?.to ?? '06:30')
  const save = (display: DisplaySettings | null) => api('PATCH', `/api/devices/${device.id}`, { display })
  return (
    <Dialog title={old ? 'Wall display' : 'Make this a wall display'} onClose={onClose}>
      <Form submit={old ? 'Save' : 'Start wall display'} onSave={async () => {
        if (!old && !(await settle())) throw new Error('Some changes on this device haven’t been sent yet. Connect to the hub first.')
        await save({ textSize, dim: dims ? { from, to } : null })
        if (old) { await reload(); return onClose() }
        await signInChanged()
        go('/')
      }} extra={old && <Danger label="Stop using as a display" confirm="Tap again to stop" onConfirm={() => void act(['settings'], () => save(null)).then((ok) => { if (ok) { void reload(); onClose() } })} />}>
        <Field label="Text size"><select value={textSize} onChange={(e) => setTextSize(e.target.value as DisplaySettings['textSize'])}>{Object.entries(SIZE_NAMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></Field>
        <Check label="Dim at night" checked={dims} onChange={setDims} />
        {dims && <fieldset className="pair"><legend>From and until</legend>
          <input type="time" aria-label="Dim from" required value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="time" aria-label="Dim until" required value={to} onChange={(e) => setTo(e.target.value)} />
        </fieldset>}
        {!old && <p className="hint">Your profile closes on this device. To change this later, use these settings on your phone, or open your profile here.</p>}
      </Form>
    </Dialog>
  )
}

function Devices() {
  const devices = useAdmin<Device[]>('/api/devices')
  return (
    <Panel title="Signed-in devices">
      {!devices.data ? <Loading error={devices.error} /> : <ul className="rows">{devices.data.map((d) => (
        <li key={d.id}><span>{d.label}<small>{d.display && 'Wall display · '}{d.current ? 'This device' : `Last used ${ago(d.lastSeen)}`}</small></span>
          {!d.current && <Danger label="Sign out" confirm="Tap again to sign out" onConfirm={() => void act([], () => api('DELETE', `/api/devices/${d.id}`)).then(reload)} />}</li>
      ))}</ul>}
    </Panel>
  )
}

function Shortcuts() {
  const { me } = useSession()
  const tokens = useAdmin<ApiToken[]>('/api/tokens')
  const [label, setLabel] = useState('')
  const [memberId, setMember] = useState<string | null>(me.id)
  const [made, setMade] = useState('')
  return (
    <Panel title="Siri and Shortcuts">
      <p className="hint">Make a key for each phone, then use it in the Shortcuts app to add items without opening the hub.</p>
      {!tokens.data ? <Loading error={tokens.error} /> : <ul className="rows">{tokens.data.map((t) => (
        <li key={t.id}><span>{t.label}<small><Who id={t.memberId} /> Used {ago(t.lastUsed)}</small></span>
          <Danger label="Revoke" confirm="Tap again to revoke" onConfirm={() => void act([], () => api('DELETE', `/api/tokens/${t.id}`)).then(reload)} /></li>
      ))}</ul>}
      <Form submit="Make key" onSave={async () => { setMade((await api<{ token: string }>('POST', '/api/tokens', { label, memberId })).token); setLabel(''); await reload() }}>
        <Field label="Name for this key"><input required maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="My iPhone" /></Field>
        <Field label="Adds things as"><MemberSelect value={memberId} onChange={(v) => setMember(v ?? me.id)} none="Me" /></Field>
      </Form>
      {made && <Dialog title="Your new key" onClose={() => setMade('')}>
        <p>Copy this now. It won’t be shown again.</p>
        <code>{made}</code>
        <p>In the Shortcuts app:</p>
        <ol className="long">
          <li>Add “Ask for Input” (text).</li>
          <li>Add “Get Contents of URL” with the address <code>{location.origin}/api/capture</code> and method POST.</li>
          <li>Add a header named <code>Authorization</code> with the value <code>Bearer</code>, a space, then the key.</li>
          <li>Set the body to JSON with <code>text</code> as the provided input and <code>type</code> as <code>shopping</code>, <code>task</code> or <code>note</code>.</li>
        </ol>
      </Dialog>}
    </Panel>
  )
}

function Password() {
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  return (
    <Panel title="Household password">
      <Form submit="Change password" onSave={async () => {
        await api('POST', '/api/auth/password', { current, password })
        setCurrent('')
        setPassword('')
        toast('Password changed. Other devices have been signed out.')
        await reload()
      }}>
        <Field label="Current password"><input type="password" required value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" /></Field>
        <Field label="New password" hint="At least 12 characters. Signs out every other device."><input type="password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
      </Form>
    </Panel>
  )
}

const TABLES = [['events', 'Events'], ['tasks', 'To-dos'], ['chores', 'Chores'], ['shopping_items', 'Shopping'], ['notes', 'Notes'], ['dinners', 'Dinners'], ['recipes', 'Recipes'], ['pantry', 'Pantry'], ['medicines', 'Medicines'], ['doses', 'Dose log'], ['countdowns', 'Countdowns']]
function Backups() {
  const backups = useAdmin<{ name: string; size: number }[]>('/api/backups')
  return (
    <Panel title="Your data" action={<button onClick={() => void act([], () => api('POST', '/api/backups')).then((ok) => { if (ok) toast('Backup saved'); return reload() })}>Back up now</button>}>
      <p className="hint">A backup is saved on the server every day and the last 14 are kept.{backups.data?.[0] && ` Latest: ${backups.data[0].name}.`}</p>
      <p><a href="/api/export" download>Download everything (JSON)</a></p>
      <p className="links">Spreadsheets: {TABLES.map(([id, name]) => <a key={id} href={`/api/export/${id}`} download>{name}</a>)}</p>
    </Panel>
  )
}
