import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toasty } from '@cloudflare/kumo'
import './app.css'
import { ControlPlaneDashboard } from './ControlPlaneDashboard.tsx'

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(
    <StrictMode>
      <Toasty>
        <ControlPlaneDashboard />
      </Toasty>
    </StrictMode>
  )
}
