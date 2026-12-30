import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './app/App'
import TeamGate from './features/team/TeamGate'
import { uiLanguage } from './shared/i18n.ts'
import './shared/desktop.ts'
import './style.css'
import './pages.css'
import './dropdown.css'

document.documentElement.lang = uiLanguage

// Mount the console under React Strict Mode.
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <TeamGate><App /></TeamGate>
  </React.StrictMode>,
)
