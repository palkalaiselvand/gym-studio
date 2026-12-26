import { createContext, useContext } from 'react';
import type { Branding } from '../types';

// Gym Studio is sold in India only: prices show in rupees with Indian number formatting (₹1,00,000).
export const COUNTRIES = [
  { code: 'IN', name: 'India', currency: 'INR', locale: 'en-IN' }
];

export const DEFAULT_BRANDING: Branding = {
  name: 'Gym Studio',
  tagline: 'Gym & Athletic Club',
  logo: null,
  primaryColor: '#10b981',
  theme: 'dark',
  fontFamily: 'modern',
  countryCode: 'IN',
  currency: 'INR',
  locale: 'en-IN'
};

export function formatMoney(amount: number, branding: Branding): string {
  try {
    return new Intl.NumberFormat(branding.locale, {
      style: 'currency',
      currency: branding.currency,
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2
    }).format(amount);
  } catch {
    return `${branding.currency} ${amount}`;
  }
}

export function applyBranding(branding: Branding): void {
  const root = document.documentElement;
  const hex = branding.primaryColor;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const darker = [r, g, b].map((c) => Math.round(c * 0.8).toString(16).padStart(2, '0')).join('');
  root.style.setProperty('--accent-primary', hex);
  root.style.setProperty('--accent-primary-hover', `#${darker}`);
  root.style.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
  root.dataset.theme = branding.theme;
  const fontStacks = {
    modern: {
      main: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
      heading: "'Space Grotesk', system-ui, sans-serif"
    },
    system: {
      main: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      heading: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    },
    arial: {
      main: "Arial, Helvetica, sans-serif",
      heading: "Arial, Helvetica, sans-serif"
    },
    georgia: {
      main: "Georgia, 'Times New Roman', serif",
      heading: "Georgia, 'Times New Roman', serif"
    }
  } as const;
  root.style.setProperty('--font-main', fontStacks[branding.fontFamily].main);
  root.style.setProperty('--font-heading', fontStacks[branding.fontFamily].heading);
  document.title = `${branding.name} - Membership Management`;
  let favicon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (branding.logo) {
    if (!favicon) {
      favicon = document.createElement('link');
      favicon.rel = 'icon';
      document.head.appendChild(favicon);
    }
    favicon.href = branding.logo;
  }
}

export interface BrandingContextValue {
  branding: Branding;
  /** The studio is a sales demo with sample data only (#34). */
  isDemo: boolean;
  setBranding: (branding: Branding) => void;
  money: (amount: number) => string;
}

export const BrandingContext = createContext<BrandingContextValue>({
  branding: DEFAULT_BRANDING,
  isDemo: false,
  setBranding: () => undefined,
  money: (amount) => formatMoney(amount, DEFAULT_BRANDING)
});

export const useBranding = (): BrandingContextValue => useContext(BrandingContext);
