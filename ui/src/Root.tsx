// Picks one of the three entry areas from the address: a studio's app (/t/{slug}), the vendor's platform console
// (/platform), or the landing page. The console has its own session, service module, and styles, and nothing of the
// tenant app is mounted beside it. At a studio's subdomain or own domain (#78) the API first names the studio.
import React, { lazy, Suspense, useEffect, useState } from 'react';
import { App } from './App';
import { BrandingProvider } from './branding/BrandingProvider';
import { LandingPage } from './components/LandingPage';
import { apiService } from './services/apiService';
import { entryArea, needsHostLookup, setHostStudio, showStudio, type EntryArea } from './services/tenantAddress';

const ConsoleMissing: React.FC = () => (
  <div className="empty-state" role="alert">
    <h1>The console could not be loaded</h1>
    <p>Check your connection, then reload the page.</p>
  </div>
);

// Loaded only at /platform, so studios never download the console.
const PlatformApp = lazy(() => import('./components/platform/PlatformApp')
  .then((module) => ({ default: module.PlatformApp }))
  .catch((error: unknown) => {
    console.error('The platform console could not be loaded', error);
    return { default: ConsoleMissing };
  }));

export const Root: React.FC = () => {
  const [area, setArea] = useState<EntryArea | 'looking-up' | 'lookup-failed'>(() => needsHostLookup() ? 'looking-up' : entryArea());

  useEffect(() => {
    if (area !== 'looking-up') return;
    apiService.findHostStudio(window.location.hostname).then(
      (slug) => { setHostStudio(slug); setArea(entryArea()); },
      () => setArea('lookup-failed')
    );
  }, [area]);

  useEffect(() => {
    // Back and forward between the landing page and a studio.
    const follow = () => setArea(entryArea());
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, []);

  if (area === 'looking-up') return <p className="empty-state" role="status">Loading…</p>;
  if (area === 'lookup-failed') {
    return (
      <div className="empty-state" role="alert">
        <h1>The studio could not be loaded</h1>
        <p>Check your connection, then reload the page.</p>
      </div>
    );
  }
  if (area === 'platform') {
    return <Suspense fallback={<p className="empty-state" role="status">Loading the platform console…</p>}><PlatformApp /></Suspense>;
  }
  if (area === 'landing') {
    return <LandingPage onOpenStudio={(slug) => { showStudio(slug); setArea('studio'); }} />;
  }
  return <BrandingProvider><App /></BrandingProvider>;
};
