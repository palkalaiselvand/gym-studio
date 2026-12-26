import type { StudioDetails } from '../types';
import { INITIAL_STUDIO_DETAILS } from '../data/mockData';
import { tenantSlug } from './tenantAddress';

// The browser keeps one thing: a read-only copy of the studio's public details from the last successful
// API read, so the app can still show them while the API is unreachable. Nothing is written here instead of
// the API: member data and every change go through the API or fail visibly (#68).
// Each studio's copy is kept under its own key, so one studio's details never show at another's address.
const studioStorageKey = (): string => `apex_gym_studio_v1:${tenantSlug()}`;

/**
 * The sample studio is shown only when VITE_ENABLE_SAMPLE_DATA is "true" in a development or test build.
 * A production build never shows it, whatever the setting, so visitors never see made-up details as real.
 */
export function sampleDataEnabled(): boolean {
  return !import.meta.env.PROD && import.meta.env.VITE_ENABLE_SAMPLE_DATA === 'true';
}

export const storageService = {
  /** The studio's details from the last successful API read at this address, or null when there are none. */
  getCachedStudioDetails(): StudioDetails | null {
    try {
      const data = localStorage.getItem(studioStorageKey());
      if (data) {
        return JSON.parse(data);
      }
    } catch (err) {
      console.error('Failed to parse studio details', err);
    }
    return null;
  },

  saveStudioDetails(details: StudioDetails): void {
    try {
      localStorage.setItem(studioStorageKey(), JSON.stringify(details));
    } catch (err) {
      console.error('Failed to save studio details', err);
    }
  },

  /** The sample studio, only where sample data is enabled (see sampleDataEnabled). */
  getSampleStudioDetails(): StudioDetails | null {
    return sampleDataEnabled() ? INITIAL_STUDIO_DETAILS : null;
  }
};
