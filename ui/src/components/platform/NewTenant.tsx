import React, { useState } from 'react';
import { COUNTRIES } from '../../branding/branding';
import { platformService } from '../../services/platformService';
import type { CreatedTenant, PlanCode, PlanLimits } from '../../types';
import { DEFAULT_TIME_ZONE, timeZones } from '../../utils/timeZones';
import { useAction } from './consoleHooks';
import { Dialog } from './Dialog';
import { LIMITS, PLAN_CODES, PLAN_NAMES, slugFrom } from './format';
import { ConsoleLink, ErrorText, PageHeading } from './parts';
import { usePlatform } from './platformContext';

/** The only time the first admin's link can be read. It is answered with its own button, so it is not lost by accident. */
const InviteLinkDialog: React.FC<{ created: CreatedTenant; onClose: () => void }> = ({ created, onClose }) => {
  const [copied, setCopied] = useState('');
  const link = `${window.location.origin}${created.invite.url}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied('Copied.');
    } catch {
      setCopied('The browser did not allow copying. Select the link and copy it yourself.');
    }
  };
  return (
    <Dialog title={`${created.tenant.name} is ready`}>
      <p>Send this link to {created.invite.email}. It opens the studio’s page, where they choose a password and become its first administrator.</p>
      <p className="pc-warning">It is shown only this once, works once, and expires in 72 hours. No email is sent.</p>
      <label>Invitation link<input className="pc-secret" value={link} readOnly onFocus={(event) => event.target.select()} /></label>
      <p role="status">{copied}</p>
      <div className="pc-dialog-actions">
        <button type="button" className="pc-button" onClick={() => { void copy(); }}>Copy</button>
        <button type="button" className="pc-button pc-primary" onClick={onClose}>I have saved it</button>
      </div>
    </Dialog>
  );
};

/** Onboards a studio (#25): the tenant, its plan, its first location, and an invitation for its first administrator. */
export const NewTenant: React.FC = () => {
  const { navigate, notify } = usePlatform();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [isSlugTyped, setIsSlugTyped] = useState(false);
  const [planCode, setPlanCode] = useState<PlanCode>('STARTER');
  const [locationName, setLocationName] = useState('Main studio');
  const [address, setAddress] = useState('');
  const [timezone, setTimezone] = useState(DEFAULT_TIME_ZONE);
  const [countryCode, setCountryCode] = useState('IN');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [limits, setLimits] = useState<Record<keyof PlanLimits, string>>({ maxSeats: '', maxLocations: '', maxActiveMembers: '' });
  const [created, setCreated] = useState<CreatedTenant | null>(null);
  const { isBusy, error, run } = useAction();

  const studioAddress = isSlugTyped ? slug : slugFrom(name);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const limit = (text: string) => text === '' ? null : Number(text);
      setCreated(await platformService.createTenant({
        name, slug: studioAddress, planCode, ownerEmail, location: { name: locationName, address, timezone, countryCode },
        overrides: { maxSeats: limit(limits.maxSeats), maxLocations: limit(limits.maxLocations), maxActiveMembers: limit(limits.maxActiveMembers) }
      }));
    });
  };

  const finish = () => {
    navigate(`/platform/tenants/${created!.tenant.id}`);
    notify(`${created!.tenant.name} was created.`);
  };

  return (
    <>
      <p><ConsoleLink to="/platform/tenants">← All tenants</ConsoleLink></p>
      <PageHeading>New studio</PageHeading>
      <form className="pc-card" onSubmit={submit}>
        <h2>The studio</h2>
        <div className="pc-fields">
          <label>Studio name<input value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={60} required /></label>
          <label>
            Address: /t/{studioAddress || '…'}
            <input
              value={studioAddress} onChange={(event) => { setIsSlugTyped(true); setSlug(event.target.value.toLowerCase()); }}
              pattern="[a-z0-9][a-z0-9\-]{1,48}[a-z0-9]" title="3 to 50 lower-case letters, digits, and hyphens" required
            />
          </label>
          <label>
            Plan
            <select value={planCode} onChange={(event) => setPlanCode(event.target.value as PlanCode)}>
              {PLAN_CODES.map((code) => <option key={code} value={code}>{PLAN_NAMES[code]}</option>)}
            </select>
          </label>
        </div>
        <p>Leave a limit empty to use the plan’s.</p>
        <div className="pc-fields">
          {LIMITS.map(({ limit, name }) => (
            <label key={limit}>
              {name}
              <input type="number" min={1} max={1_000_000} step={1} value={limits[limit]} onChange={(event) => setLimits({ ...limits, [limit]: event.target.value })} />
            </label>
          ))}
        </div>
        <h2>First location</h2>
        <div className="pc-fields">
          <label>Location name<input value={locationName} onChange={(event) => setLocationName(event.target.value)} minLength={2} maxLength={100} required /></label>
          <label>Street address<input value={address} onChange={(event) => setAddress(event.target.value)} maxLength={200} /></label>
          <label>
            Country
            <select value={countryCode} onChange={(event) => setCountryCode(event.target.value)}>
              {COUNTRIES.map((country) => <option key={country.code} value={country.code}>{country.name} ({country.currency})</option>)}
            </select>
          </label>
          <label>
            Time zone
            <select value={timezone} onChange={(event) => setTimezone(event.target.value)}>
              {timeZones(timezone).map((zone) => <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}</option>)}
            </select>
          </label>
        </div>
        <h2>First administrator</h2>
        <label>Email address<input type="email" autoComplete="off" value={ownerEmail} onChange={(event) => setOwnerEmail(event.target.value)} maxLength={254} required /></label>
        <p>You get a link to give them. It takes one of the plan’s seats until it is used or expires.</p>
        <ErrorText>{error}</ErrorText>
        <button type="submit" className="pc-button pc-primary" aria-disabled={isBusy}>Create studio</button>
      </form>
      {created && <InviteLinkDialog created={created} onClose={finish} />}
    </>
  );
};
