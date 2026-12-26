import React, { useState } from 'react';
import { Plus, Save, X } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { FacilityAsset, FacilityAssetCategory, FacilityAssetDetails, FacilityAssetStatus } from '../../../types';
import type { SectionProps } from './work';

const CATEGORIES: readonly FacilityAssetCategory[] = ['Cardio', 'Strength', 'Recovery', 'Infrastructure', 'Access Control'];
const STATUSES: readonly FacilityAssetStatus[] = ['Operational', 'Degraded', 'Out of Service', 'Under Maintenance', 'Decommissioned'];

const blank = (locationId: string | undefined): FacilityAssetDetails => ({
  locationId, tagCode: '', category: 'Cardio', make: '', model: '', serialNumber: '', commissionDate: '', warrantyExpiration: '',
  locationZone: '', locationFloor: '', hasIoT: false
});

const detailsOf = ({ locationId, tagCode, category, make, model, serialNumber, commissionDate, warrantyExpiration, locationZone, locationFloor, hasIoT, status }: FacilityAsset): FacilityAssetDetails =>
  ({ locationId, tagCode, category, make, model, serialNumber, commissionDate, warrantyExpiration, locationZone, locationFloor, hasIoT, status });

/** The asset registry (Epic 1.1): every asset, and one form that adds an asset or edits the one chosen. */
export const AssetsSection: React.FC<SectionProps> = ({ work, canEdit, isSaving, run }) => {
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<FacilityAssetDetails>(blank(work.locations[0]?.id));
  const several = work.locations.length > 1;
  const set = <K extends keyof FacilityAssetDetails>(key: K, value: FacilityAssetDetails[K]) => setForm((current) => ({ ...current, [key]: value }));
  const reset = () => { setEditing(null); setForm(blank(work.locations[0]?.id)); };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const change = editing === null ? () => apiService.createFacilityAsset(form) : () => apiService.updateFacilityAsset(editing, form);
    if (await run(`${form.tagCode} was ${editing === null ? 'added' : 'saved'}.`, change)) reset();
  };

  const field = (label: string, key: 'tagCode' | 'make' | 'model' | 'serialNumber' | 'locationZone' | 'locationFloor', required = true) => (
    <label className="form-group"><span className="form-label">{label}</span>
      <input className="form-input" value={form[key]} onChange={(event) => set(key, event.target.value)} required={required} maxLength={100} />
    </label>
  );

  return (
    <section aria-label="Assets" style={{ marginBottom: '2rem' }}>
      <h3>Assets</h3>
      {canEdit && (
        <form onSubmit={submit} aria-label={editing ? 'Edit asset' : 'New asset'} className="login-form" style={{ maxWidth: '760px', margin: '0.75rem 0 1rem' }}>
          <div className="form-row">{field('Tag', 'tagCode')}{field('Make', 'make')}{field('Model', 'model')}</div>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Category</span>
              <select className="form-select" value={form.category} onChange={(event) => set('category', event.target.value as FacilityAssetCategory)}>
                {CATEGORIES.map((category) => <option key={category}>{category}</option>)}
              </select>
            </label>
            {field('Serial number', 'serialNumber', false)}{field('Zone', 'locationZone')}{field('Floor', 'locationFloor', false)}
          </div>
          <div className="form-row">
            <label className="form-group"><span className="form-label">In service since</span>
              <input className="form-input" type="date" value={form.commissionDate} onChange={(event) => set('commissionDate', event.target.value)} required />
            </label>
            <label className="form-group"><span className="form-label">Warranty ends</span>
              <input className="form-input" type="date" value={form.warrantyExpiration} onChange={(event) => set('warrantyExpiration', event.target.value)} required />
            </label>
            {several && (
              <label className="form-group"><span className="form-label">Asset location</span>
                <select className="form-select" value={form.locationId} onChange={(event) => set('locationId', event.target.value)}>
                  {work.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
                </select>
              </label>
            )}
            {editing && (
              <label className="form-group"><span className="form-label">Status</span>
                <select className="form-select" value={form.status} onChange={(event) => set('status', event.target.value as FacilityAssetStatus)}>
                  {STATUSES.map((status) => <option key={status}>{status}</option>)}
                </select>
              </label>
            )}
          </div>
          <label className="form-checkbox-label">
            <input type="checkbox" checked={form.hasIoT} onChange={(event) => set('hasIoT', event.target.checked)} />
            <span>Reports its own use</span>
          </label>
          <div className="table-actions" style={{ marginTop: '0.75rem' }}>
            <button className="btn-secondary" type="submit" disabled={isSaving}>
              {editing ? <><Save size={16} /><span>Save asset</span></> : <><Plus size={16} /><span>Add asset</span></>}
            </button>
            {editing && <button className="btn-secondary-sm" type="button" onClick={reset}><X size={14} /> Stop editing</button>}
          </div>
        </form>
      )}
      {work.assets.length === 0 ? <p className="enrollment-muted">There are no assets yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Tag</th><th>Asset</th><th>Zone</th>{several && <th>Location</th>}<th>Status</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {work.assets.map((asset) => (
                <tr key={asset.id}>
                  <td>{asset.tagCode}</td>
                  <td>{asset.make} {asset.model}</td>
                  <td>{asset.locationZone}</td>
                  {several && <td>{work.locations.find((location) => location.id === asset.locationId)?.name}</td>}
                  <td>{asset.status}</td>
                  {canEdit && (
                    <td><button className="btn-secondary-sm" aria-label={`Edit ${asset.tagCode}`} onClick={() => { setEditing(asset.id); setForm(detailsOf(asset)); }}>Edit</button></td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
