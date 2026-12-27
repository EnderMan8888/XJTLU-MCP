import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './style.css'
import './layout.css'
import { setLanguage } from '../../shared/i18n'

async function start(): Promise<void> {
  try { setLanguage(await window.campus.settings.getLanguage()) } catch { setLanguage('zh-CN') }
  createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
}
void start()
