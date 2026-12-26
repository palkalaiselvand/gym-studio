import React, { useState } from 'react';
import { MapPin } from 'lucide-react';
import type { StaffAccount, StudioLocation } from '../../types';

type Choice = Pick<StudioLocation, 'id' | 'name'>;

interface LocationChoiceProps {
  label: string;
  locations: Choice[];
  /** Null: all locations. */
  value: string[] | null;
  onChange: (value: string[] | null) => void;
}

/** Which locations an account works at (#76): all of them, or the ones ticked. */
export const LocationChoice: React.FC<LocationChoiceProps> = ({ label, locations, value, onChange }) => (
  <fieldset className="location-choice">
    <legend className="form-label">{label}</legend>
    <label className="form-checkbox-label">
      <input type="checkbox" checked={value === null} onChange={(event) => onChange(event.target.checked ? null : [])} />
      <span>All locations</span>
    </label>
    {locations.map((location) => (
      <label key={location.id} className="form-checkbox-label">
        <input
          type="checkbox"
          disabled={value === null}
          checked={value?.includes(location.id) ?? false}
          onChange={(event) => onChange(event.target.checked ? [...value!, location.id] : value!.filter((id) => id !== location.id))}
        />
        <span>{location.name}</span>
      </label>
    ))}
  </fieldset>
);

/** Whether two assignments name the same locations. */
function sameLocations(left: string[] | null, right: string[] | null): boolean {
  if (left === null || right === null) return left === right;
  return left.length === right.length && left.every((id) => right.includes(id));
}

interface StaffLocationsProps {
  account: StaffAccount;
  locations: Choice[];
  disabled: boolean;
  onSave: (locationIds: string[] | null) => void;
}

/** An account's locations, saved with its own button once changed. */
export const StaffLocations: React.FC<StaffLocationsProps> = ({ account, locations, disabled, onSave }) => {
  const [draft, setDraft] = useState<string[] | null>(account.locationIds);
  return (
    <div>
      <LocationChoice label="Works at" locations={locations} value={draft} onChange={setDraft} />
      {!sameLocations(draft, account.locationIds) && (
        <button
          className="btn-secondary-sm"
          disabled={disabled || draft?.length === 0}
          onClick={() => onSave(draft)}
          title={draft?.length === 0 ? 'Choose at least one location, or all of them' : undefined}
        >
          <MapPin size={14} /> Save locations
        </button>
      )}
    </div>
  );
};
