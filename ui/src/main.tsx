import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { Root } from './Root.tsx'
import { storageService } from './services/storageService.ts'
import { skipLandingPage } from './services/tenantAddress.ts'

// Before anything loads: the address decides which area, and which studio's branding and data, the UI shows.
skipLandingPage()
storageService.removeLegacyData()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
