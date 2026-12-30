import { type ReactNode, useEffect, useRef, useState } from 'react'
import { addDays, isNight } from '../../shared/dates.ts'
import type { DisplaySettings } from '../../shared/types.ts'
import { act, api, go, toast } from '../api.ts'
import { useEvents, useShopping } from '../data.ts'
import { settle } from '../offline.ts'
import { Panel, useNow, useSession } from '../ui.tsx'
import { EventRow } from './EventDialog.tsx'
import { signInChanged } from './SignIn.tsx'

const MINUTE = 60_000
/** How long a wall display is left alone before it goes back to the Today screen, or back from someone's own profile. */
const HOME_AFTER = 5 * MINUTE
const PERSON_AFTER = 3 * MINUTE
/** An open recipe may be in use by someone with their hands full. */
const DIALOG_AFTER = 60 * MINUTE
const DIM_AFTER = 2 * MINUTE

/** Asks the device not to sleep. Needs asking again each time the app comes back into view. */
function useAwake(): void {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined
    let asking = false
    const ask = async () => {
      if (asking || document.visibilityState !== 'visible' || (lock && !lock.released)) return
      asking = true
      try { lock = await navigator.wakeLock?.request('screen') } catch { /* refused, such as in Low Power Mode: a later touch tries again */ } finally { asking = false }
    }
    void ask()
    document.addEventListener('visibilitychange', ask)
    document.addEventListener('click', ask)
    return () => {
      document.removeEventListener('visibilitychange', ask)
      document.removeEventListener('click', ask)
      void lock?.release().catch(() => {})
    }
  }, [])
}

export async function backToWall(): Promise<void> {
  if (!(await settle())) return toast('Some changes haven’t been sent yet. This will go back once the hub can be reached.')
  if (await act([], () => api('POST', '/api/auth/leave-profile'))) { await signInChanged(); go('/') }
}

/** Wraps every screen on a wall display: larger text, stays awake, dims at night and tidies up after people. */
export function Wall({ display, children }: { display: DisplaySettings; children: ReactNode }) {
  const { me } = useSession()
  const now = useNow()
  const isPerson = me.role !== 'display'
  const touched = useRef(Date.now())
  const [visit, setVisit] = useState(0)
  const [dim, setDim] = useState(false)
  useAwake()

  useEffect(() => {
    document.documentElement.dataset.wall = display.textSize
    return () => { delete document.documentElement.dataset.wall }
  }, [display.textSize])
  useEffect(() => {
    const touch = () => { touched.current = Date.now() }
    const kinds = ['pointerdown', 'keydown', 'scroll'] as const
    touch()
    for (const kind of kinds) addEventListener(kind, touch, { capture: true, passive: true })
    return () => { for (const kind of kinds) removeEventListener(kind, touch, { capture: true }) }
  }, [])

  const tick = now.toMillis()
  const night = !!display.dim && isNight(now.toFormat('HH:mm'), display.dim.from, display.dim.to)
  useEffect(() => {
    const idle = Date.now() - touched.current
    const open = !!document.querySelector('dialog[open]')
    setDim(night && !open && !isPerson && idle > DIM_AFTER)
    if (isPerson ? idle > PERSON_AFTER : idle > (open ? DIALOG_AFTER : HOME_AFTER)) {
      touched.current = Date.now() - DIM_AFTER - 1
      if (isPerson) void backToWall()
      // Only when someone has left it somewhere else, so an untouched screen is never redrawn.
      else if (open || location.pathname !== '/' || scrollY > 0) { go('/'); setVisit((n) => n + 1) }
    }
  }, [tick, night, isPerson])

  return (
    <>
      <div key={visit} inert={dim}>{children}</div>
      {/* Woken by a finished tap, so the tap cannot also press something underneath. */}
      {dim && (
        <button className="night" autoFocus aria-label="Wake the screen" onClick={() => { touched.current = Date.now(); setDim(false) }}>
          {/* Moves a little each minute, so nothing is burnt into the screen. */}
          <span style={{ transform: `translate(${(now.minute % 7) * 4 - 12}px, ${(now.minute % 5) * 6 - 12}px)` }}><time>{now.toFormat('HH:mm')}</time>{now.toFormat('cccc d LLLL')}</span>
        </button>
      )}
    </>
  )
}

/** Shown to someone using their own profile on a wall display. */
export function OnTheWall() {
  const { me } = useSession()
  return <div className="offline problems using"><span>Using this display as {me.name}.</span><button onClick={() => void backToWall()}>Back to wall display</button></div>
}

/** The extra panels a wall display has room for. */
export function Tomorrow({ date }: { date: string }) {
  const next = addDays(date, 1)
  const { data = [] } = useEvents(next, addDays(date, 2))
  return (
    <Panel title="Tomorrow">
      {!data.length && <p className="quiet">Nothing in the calendar.</p>}
      <ul className="events">{data.map((e) => <EventRow key={e.id + e.start} event={e} date={next} onOpen={() => go('/calendar')} />)}</ul>
    </Panel>
  )
}
export function ToBuy() {
  const items = useShopping().data?.items.filter((i) => !i.checked) ?? []
  const names = items.slice(0, 8).map((i) => i.name).join(', ')
  return (
    <Panel title="Shopping" action={<button onClick={() => go('/shopping')}>Open list</button>}>
      <p className={items.length ? '' : 'quiet'}>{items.length ? names + (items.length > 8 ? ` and ${items.length - 8} more` : '') : 'Nothing on the list.'}</p>
    </Panel>
  )
}
