import { CalendarDays, Ellipsis, House, ListChecks, Package, Pill, Plus, Settings as Cog, ShoppingBasket, UtensilsCrossed, WifiOff } from 'lucide-react'
import { type MouseEvent, type ReactNode, useEffect, useState } from 'react'
import { go, listen, online, toastStore, useAuth, usePath } from './api.ts'
import { QuickAdd } from './QuickAdd.tsx'
import { Loading, Session, colour, useSession } from './ui.tsx'
import { Login, Profiles, Setup } from './pages/SignIn.tsx'
import { CalendarPage } from './pages/Calendar.tsx'
import { MealsPage } from './pages/Meals.tsx'
import { MedicinesPage } from './pages/Medicines.tsx'
import { PantryPage } from './pages/Pantry.tsx'
import { SettingsPage } from './pages/Settings.tsx'
import { ShoppingPage } from './pages/Shopping.tsx'
import { TasksPage } from './pages/Tasks.tsx'
import { TodayPage } from './pages/Today.tsx'

const PAGES = [
  { path: '/', name: 'Today', icon: House, page: TodayPage },
  { path: '/calendar', name: 'Calendar', icon: CalendarDays, page: CalendarPage },
  { path: '/meals', name: 'Meals', icon: UtensilsCrossed, page: MealsPage },
  { path: '/shopping', name: 'Shopping', icon: ShoppingBasket, page: ShoppingPage },
  { path: '/tasks', name: 'To-dos', icon: ListChecks, page: TasksPage },
]

function NavLink({ to, className, also = [], children }: { to: string; className?: string; also?: string[]; children: ReactNode }) {
  const path = usePath()
  const current = path === to || also.includes(path)
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    go(to)
  }
  return <a href={to} className={className} aria-current={current ? 'page' : undefined} onClick={open}>{children}</a>
}

/** What does not fit along the bottom of a phone. Bigger screens list these in the sidebar. */
const MORE = [
  { path: '/pantry', name: 'Pantry', icon: Package, page: PantryPage, adultsOnly: false },
  { path: '/medicines', name: 'Medicines', icon: Pill, page: MedicinesPage, adultsOnly: true },
  { path: '/settings', name: 'Settings', icon: Cog, page: SettingsPage, adultsOnly: false },
]
function MorePage() {
  const { isAdult } = useSession()
  return (
    <div>
      <header className="bar"><h1>More</h1></header>
      <div className="more">{MORE.filter((p) => isAdult || !p.adultsOnly).map(({ path, name, icon: Icon }) => <NavLink key={path} to={path}><Icon aria-hidden />{name}</NavLink>)}</div>
    </div>
  )
}

export function App() {
  const auth = useAuth()
  const path = usePath()
  const [adding, setAdding] = useState(false)
  const isOnline = online.use()
  const message = toastStore.use()
  const ready = auth.data?.state === 'ready'
  const me = auth.data?.state === 'ready' ? auth.data.me.id : null
  useEffect(() => (me ? listen() : undefined), [me])

  if (!auth.data) return <main className="gate"><h1>Family Dash</h1><Loading error={auth.error} />{auth.error && <button className="primary" onClick={() => void auth.refetch()}>Try again</button>}</main>
  if (auth.data.state === 'setup') return <Setup />
  if (auth.data.state === 'login') return <Login />
  if (auth.data.state === 'profile') return <Profiles members={auth.data.members} />

  const { me: member, settings } = auth.data
  const Page = path === '/more' ? MorePage : ([...PAGES, ...MORE].find((p) => p.path === path)?.page ?? TodayPage)
  return (
    <Session value={{ me: member, settings }}>
      <nav aria-label="Main">
        <strong className="house">{settings.householdName}</strong>
        {PAGES.map(({ path: to, name, icon: Icon }) => <NavLink key={to} to={to}><Icon aria-hidden /><span>{name}</span></NavLink>)}
        {MORE.filter((p) => member.role === 'adult' || !p.adultsOnly).map(({ path: to, name, icon: Icon }) => <NavLink key={to} to={to} className={to === '/settings' ? 'big me' : 'big'}><Icon aria-hidden /><span>{name}</span></NavLink>)}
        <NavLink to="/more" className="small" also={MORE.map((p) => p.path)}><Ellipsis aria-hidden /><span>More</span></NavLink>
      </nav>
      <main>
        {!isOnline && <p className="offline" role="status"><WifiOff aria-hidden /> Not connected to the hub. This may be out of date.</p>}
        <Page />
      </main>
      {member.role !== 'guest' && <button className="add" onClick={() => setAdding(true)} style={colour(member.colour)}><Plus aria-hidden /><span>Quick add</span></button>}
      {adding && <QuickAdd onClose={() => setAdding(false)} />}
      <div className="toasts" role="status">
        {ready && message && <div className="toast"><span>{message.text}</span>{message.undo && <button onClick={() => { message.undo!(); toastStore.set(null) }}>Undo</button>}</div>}
      </div>
    </Session>
  )
}
