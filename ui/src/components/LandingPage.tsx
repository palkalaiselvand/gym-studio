import React, { useEffect, useState } from 'react';
import { ArrowRight, Dumbbell } from 'lucide-react';
import { applyBranding, DEFAULT_BRANDING } from '../branding/branding';
import { readStudioAddress } from '../services/tenantAddress';

interface LandingPageProps {
  onOpenStudio: (slug: string) => void;
}

/** What an address that names no studio shows (#20). It never lists the studios: who uses the platform is not public. */
export const LandingPage: React.FC<LandingPageProps> = ({ onOpenStudio }) => {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    // Coming back from a studio must not leave its colors and name here.
    applyBranding(DEFAULT_BRANDING);
    document.title = DEFAULT_BRANDING.name;
  }, []);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const slug = readStudioAddress(typed);
    if (slug) onOpenStudio(slug);
    else setError('Enter the name from your studio’s link. It has only letters, digits, and hyphens.');
  };

  return (
    <main className="main-content">
      <section className="login-shell glass-panel">
        <div className="enrollment-success-icon"><Dumbbell size={28} aria-hidden="true" /></div>
        <p className="enrollment-eyebrow">{DEFAULT_BRANDING.name}</p>
        <h1>Find your studio</h1>
        <p className="enrollment-lead">Members and staff sign in at their own studio’s address.</p>
        {error && <div className="enrollment-error" role="alert">{error}</div>}
        <form onSubmit={submit} className="login-form">
          <label className="form-group">
            <span className="form-label">Studio name or link</span>
            <input
              className="form-input" value={typed} onChange={(event) => setTyped(event.target.value)}
              autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="studio-address-hint" required
            />
          </label>
          <p id="studio-address-hint" className="enrollment-muted">For the link …/t/iron-works, enter iron-works.</p>
          <button className="btn-primary" type="submit"><span>Open studio</span><ArrowRight size={17} aria-hidden="true" /></button>
        </form>
        <div className="login-divider" />
        <p className="enrollment-muted">Do you run the platform? <a href="/platform" style={{ color: 'var(--accent-primary)' }}>Open the platform console</a></p>
      </section>
    </main>
  );
};
