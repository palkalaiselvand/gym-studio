import { repositories } from './application/persistence.js';
import type { TenantContext } from './application/tenancy.js';
import type { Branding } from './types.js';

export type { Branding };

// Gym Studio is sold in India only: every studio shows prices in rupees with Indian number formatting (₹1,00,000).
// The country stays a list so the contract keeps its shape.
export const COUNTRIES: Array<{ code: string; name: string; currency: string; locale: string }> = [
  { code: 'IN', name: 'India', currency: 'INR', locale: 'en-IN' }
];
const INDIA = COUNTRIES[0];

export const DEFAULT_BRANDING: Branding = {
  name: 'Gym Studio',
  tagline: 'Gym & Athletic Club',
  logo: null,
  primaryColor: '#10b981',
  theme: 'dark',
  fontFamily: 'modern',
  countryCode: INDIA.code,
  currency: INDIA.currency,
  locale: INDIA.locale
};

const MAX_LOGO_LENGTH = 180_000;
const LOGO_DATA_URL = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export async function getBranding(ctx: TenantContext): Promise<Branding> {
  // A studio that saved another country before the India-only change shows India's currency and formatting now.
  return { ...DEFAULT_BRANDING, ...(await repositories().settings.getBranding(ctx)), countryCode: INDIA.code, currency: INDIA.currency, locale: INDIA.locale };
}

export function formatMoney(amount: number, branding: Branding): string {
  try {
    return new Intl.NumberFormat(branding.locale, { style: 'currency', currency: branding.currency }).format(amount);
  } catch {
    return `${branding.currency} ${amount}`;
  }
}

export function validateBranding(input: any): { value?: Branding; error?: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Branding settings are required' };

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 2 || name.length > 60) return { error: 'Studio name must be 2-60 characters' };

  const tagline = typeof input.tagline === 'string' ? input.tagline.trim() : '';
  if (tagline.length > 80) return { error: 'Tagline must be 80 characters or fewer' };

  const primaryColor = typeof input.primaryColor === 'string' ? input.primaryColor.trim() : '';
  if (!HEX_COLOR.test(primaryColor)) return { error: 'Primary color must be a hex value like #10b981' };

  const theme = input.theme ?? DEFAULT_BRANDING.theme;
  if (theme !== 'dark' && theme !== 'light') return { error: 'Theme must be dark or light' };

  const fontFamily = input.fontFamily ?? DEFAULT_BRANDING.fontFamily;
  if (!['modern', 'system', 'arial', 'georgia'].includes(fontFamily)) {
    return { error: 'Choose a supported font family' };
  }

  let logo: string | null = null;
  if (input.logo !== null && input.logo !== undefined && input.logo !== '') {
    if (typeof input.logo !== 'string') return { error: 'Logo must be an image' };
    if (input.logo.length > MAX_LOGO_LENGTH) return { error: 'Logo is too large (max about 130 KB)' };
    if (!LOGO_DATA_URL.test(input.logo)) return { error: 'Logo must be a PNG, JPEG, WebP or SVG image' };
    logo = input.logo;
  }

  return {
    value: {
      name,
      tagline,
      logo,
      primaryColor: primaryColor.toLowerCase(),
      theme,
      fontFamily,
      countryCode: INDIA.code,
      currency: INDIA.currency,
      locale: INDIA.locale
    }
  };
}
