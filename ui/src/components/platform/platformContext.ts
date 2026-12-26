import { createContext, useContext } from 'react';
import type { PlatformUser } from '../../types';

export interface PlatformContextValue {
  /** The signed-in account. */
  user: PlatformUser;
  /** Replaces the signed-in account after it changed itself. */
  setUser: (user: PlatformUser) => void;
  /** The console address shown: the path and query, such as /platform/audit?tenantId=... */
  address: string;
  navigate: (address: string) => void;
  /** Shows and announces that something was done. It stays until the next message or screen. */
  notify: (message: string) => void;
}

/** Null only outside the signed-in console, where nothing reads it. */
export const PlatformContext = createContext<PlatformContextValue | null>(null);

export const usePlatform = (): PlatformContextValue => useContext(PlatformContext)!;
