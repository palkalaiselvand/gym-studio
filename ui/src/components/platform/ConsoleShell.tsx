import React from 'react';
import { LogOut } from 'lucide-react';
import { ROLE_NAMES } from './format';
import { ConsoleLink, ErrorText, PageHeading } from './parts';
import { usePlatform } from './platformContext';
import { findSection, sectionLabel, SECTIONS } from './sections';

interface ConsoleShellProps {
  /** What was just done. */
  message: string;
  error: string;
  onSignOut: () => void;
}

const Screen: React.FC = () => {
  const { user, address } = usePlatform();
  const found = findSection(address);
  if (!found) {
    return (
      <>
        <PageHeading>Page not found</PageHeading>
        <p>The console has no page at this address.</p>
        <ConsoleLink to="/platform">Go to the start page</ConsoleLink>
      </>
    );
  }
  const { section, section: { Component }, rest } = found;
  if (!section.roles.includes(user.role)) {
    return (
      <>
        <PageHeading>You cannot open this page</PageHeading>
        <p>“{sectionLabel(section, user.role)}” is not available to your role, {ROLE_NAMES[user.role]}. Ask a platform administrator if you need it.</p>
        <ConsoleLink to="/platform">Go to the start page</ConsoleLink>
      </>
    );
  }
  return <Component rest={rest} />;
};

/** The signed-in console: navigation for the account's role, messages, and the screen the address names. */
export const ConsoleShell: React.FC<ConsoleShellProps> = ({ message, error, onSignOut }) => {
  const { user, address } = usePlatform();
  const current = findSection(address)?.section;

  return (
    <div className="pc-shell">
      <a className="pc-skip" href="#console-content">Skip to content</a>
      <header className="pc-side">
        <p className="pc-brand">Gym Studio <span>Platform console</span></p>
        <nav aria-label="Console">
          <ul>
            {SECTIONS.filter((section) => section.roles.includes(user.role) && !section.isHidden).map((section) => (
              <li key={section.path}>
                <ConsoleLink to={`/platform/${section.path}`} isCurrent={section === current}>
                  <section.icon size={18} aria-hidden="true" />{sectionLabel(section, user.role)}
                </ConsoleLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="pc-account">
          <p><strong>{user.email}</strong>{ROLE_NAMES[user.role]}</p>
          <ConsoleLink to="/platform/password">Change password</ConsoleLink>
          <button type="button" className="pc-button" onClick={onSignOut}><LogOut size={16} aria-hidden="true" />Sign out</button>
        </div>
      </header>
      <main id="console-content" className="pc-main" tabIndex={-1}>
        {/* Always there, so that a new message is announced. */}
        <div role="status" className={message ? 'pc-notice' : undefined}>{message}</div>
        <ErrorText>{error}</ErrorText>
        {/* Another address is another screen, so nothing typed or loaded carries over. */}
        <Screen key={address} />
      </main>
    </div>
  );
};
