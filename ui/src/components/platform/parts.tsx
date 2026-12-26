// Small pieces the console's screens share.
import React, { useEffect, useRef } from 'react';
import type { TenantStatus } from '../../types';
import type { Loaded } from './consoleHooks';
import { formatNumber, STATUS_NAMES } from './format';
import { usePlatform } from './platformContext';

/** A screen's heading. It names the page, and takes the focus when the screen opens, so a screen reader starts there. */
export const PageHeading: React.FC<{ children: string }> = ({ children }) => {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current!.focus(); }, []);
  useEffect(() => { document.title = `${children} – Platform console`; }, [children]);
  return <h1 ref={heading} tabIndex={-1}>{children}</h1>;
};

/** A message that is announced as soon as it appears. */
export const ErrorText: React.FC<{ children: string }> = ({ children }) =>
  children ? <p className="pc-error" role="alert">{children}</p> : null;

/** What a screen shows while its data is not there: that it is loading, or why it could not be loaded. */
export const LoadState: React.FC<{ of: Pick<Loaded<unknown>, 'error' | 'retry'>; what: string }> = ({ of: { error, retry }, what }) =>
  error ? (
    <div className="pc-card" role="alert">
      <h2>{what} could not be loaded</h2>
      <p>{error}</p>
      <button type="button" className="pc-button" onClick={retry}>Try again</button>
    </div>
  ) : <p role="status">Loading {what.toLowerCase()}…</p>;

/** A link to another console screen: it changes the address without reloading the page. */
export const ConsoleLink: React.FC<{ to: string; className?: string; isCurrent?: boolean; children: React.ReactNode }> = ({ to, className, isCurrent, children }) => {
  const { navigate } = usePlatform();
  const follow = (event: React.MouseEvent) => {
    // A modified click opens a tab or window, as on any link.
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    navigate(to);
  };
  return <a href={to} className={className} aria-current={isCurrent ? 'page' : undefined} onClick={follow}>{children}</a>;
};

const STATUS_TONES: Record<TenantStatus, string> = { active: 'good', suspended: 'problem', offboarding: 'careful', deleted: 'plain' };

export const StatusBadge: React.FC<{ status: TenantStatus }> = ({ status }) =>
  <span className={`pc-badge pc-${STATUS_TONES[status]}`}>{STATUS_NAMES[status]}</span>;

/** "2 of 3", and in words when nothing more can be added. */
export const Usage: React.FC<{ used: number; limit: number }> = ({ used, limit }) => (
  <>
    {formatNumber(used)} of {formatNumber(limit)}
    {used >= limit && <> <span className={`pc-badge pc-${used > limit ? 'problem' : 'careful'}`}>{used > limit ? 'Over limit' : 'Full'}</span></>}
  </>
);

/** A wide table that scrolls inside the page, also with the keyboard. */
export const TableBox: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="pc-table" role="region" aria-label={label} tabIndex={0}><table>{children}</table></div>
);
