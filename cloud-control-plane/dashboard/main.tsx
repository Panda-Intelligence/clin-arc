import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './app.css'
import { AdminApp } from './AdminApp.tsx'

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(
    <StrictMode>
      <AdminApp />
    </StrictMode>
  )
}
