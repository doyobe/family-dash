import '@fontsource-variable/bricolage-grotesque/wght.css'
import './styles.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { client, watchConnection } from './api.ts'
import { startOffline } from './offline.ts'
import { keepApp } from './update.ts'

keepApp()
await startOffline()
watchConnection()
createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={client}><App /></QueryClientProvider></StrictMode>,
)
