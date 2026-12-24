import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { BrandingProvider } from './branding/BrandingProvider.tsx'
import { storageService } from './services/storageService.ts'
import { ensureTenantAddress } from './services/tenantAddress.ts'

// Before anything loads: the address decides which studio's branding and data the app shows.
ensureTenantAddress()
storageService.removeLegacyData()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrandingProvider>
      <App />
    </BrandingProvider>
  </StrictMode>,
)
