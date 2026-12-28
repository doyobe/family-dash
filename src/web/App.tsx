import { CalendarDays, House, ListChecks, Plus, Settings as Cog, ShoppingBasket, UtensilsCrossed, WifiOff } from 'lucide-react'
import { type MouseEvent, type ReactNode, useEffect, useState } from 'react'
import { go, listen, online, toastStore, useAuth, usePath } from './api.ts'
import { QuickAdd } from './QuickAdd.tsx'
import { Loading, Session, colour } from './ui.tsx'
import { Login, Profiles, Setup } from './pages/SignIn.tsx'
import { CalendarPage } from './pages/Calendar.tsx'
import { MealsPage } from './pages/Meals.tsx'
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

function NavLink({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  const current = usePath() === to
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    go(to)
  }
  return <a href={to} className={className} aria-current={current ? 'page' : undefined} onClick={open}>{children}</a>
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
  const Page = path === '/settings' ? SettingsPage : (PAGES.find((p) => p.path === path)?.page ?? TodayPage)
  return (
    <Session value={{ me: member, settings }}>
      <nav aria-label="Main">
        <strong className="house">{settings.householdName}</strong>
        {PAGES.map(({ path: to, name, icon: Icon }) => <NavLink key={to} to={to}><Icon aria-hidden /><span>{name}</span></NavLink>)}
        <NavLink to="/settings" className="me"><Cog aria-hidden /><span>Settings</span></NavLink>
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
