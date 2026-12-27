import React, { useState, useEffect, useCallback, useRef } from 'react';
import type { AuthenticatedUser, Member, StudioDetails, TenantSession, TenantStatus, ToastMessage } from './types';
import { apiService } from './services/apiService';
import { Header } from './components/Header';
import { useBranding } from './branding/branding';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { MemberPortal } from './components/member/MemberPortal';
import { EnrollmentWizard } from './components/member/EnrollmentWizard';
import { LoginScreen } from './components/LoginScreen';
import { Toast } from './components/Toast';
import { AcceptInvite } from './components/AcceptInvite';
import { inviteToken, isJoinAddress, leaveInviteAddress, showJoinAddress, tenantSlug } from './services/tenantAddress';
import type { EnrollmentResult } from './types';

export const App: React.FC = () => {
  const { isDemo } = useBranding();
  const [user, setUser] = useState<AuthenticatedUser | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [studio, setStudio] = useState<StudioDetails | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [isApiOnline, setIsApiOnline] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  // /t/{slug}/join opens enrollment; the address follows the wizard (see openEnrollment).
  const [isEnrollmentOpen, setIsEnrollmentOpen] = useState(isJoinAddress);
  // Set when the address names no studio, or one that is offboarding or deleted.
  const [unavailable, setUnavailable] = useState<'missing' | 'closed' | null>(null);
  // The signed-in session's studio status: a suspended studio's staff can read but not change (#27).
  const [tenantStatus, setTenantStatus] = useState<TenantStatus>('active');
  // /t/{slug}/invite/{token} opens the invitation, whoever is signed in.
  const [invitation, setInvitation] = useState(inviteToken);
  // Why the signed-in user's data could not be loaded. The app shows this instead of an empty or old list.
  const [loadError, setLoadError] = useState('');
  const toastIdSequence = useRef(0);

  const loadUserData = useCallback(async (authenticatedUser: AuthenticatedUser) => {
    if (authenticatedUser.role !== 'member') {
      setMembers(await apiService.getMembers());
      return;
    }
    const [member, loadedStudio] = await Promise.all([
      authenticatedUser.memberId ? apiService.getMember(authenticatedUser.memberId) : undefined,
      apiService.getStudioDetails()
    ]);
    setMembers(member ? [member] : []);
    setStudio(loadedStudio);
  }, []);

  const showLoadError = useCallback((error: unknown) => {
    console.error('The studio data could not be loaded', error);
    setMembers([]);
    setStudio(null);
    setLoadError(error instanceof Error ? error.message : 'Please try again.');
    setIsApiOnline(apiService.isApiOnline);
  }, []);

  /** Loads the user's data, then shows their view, or the error when it cannot be loaded. */
  const openUserView = useCallback(async (authenticatedUser: AuthenticatedUser) => {
    setIsLoading(true);
    setLoadError('');
    try {
      await loadUserData(authenticatedUser);
    } catch (error) {
      showLoadError(error);
    }
    setUser(authenticatedUser);
    setIsLoading(false);
  }, [loadUserData, showLoadError]);

  const restoreSession = useCallback(async () => {
    const online = await apiService.checkHealth();
    setIsApiOnline(online);
    const availability = await apiService.studioAvailability();
    if (availability !== 'available') {
      setUnavailable(availability);
      setIsLoading(false);
      return;
    }
    try {
      const session = await apiService.getCurrentUser();
      // A session of another studio is not used at this studio's address: its visitor signs in here.
      if (session && session.tenantSlug === tenantSlug()) {
        setTenantStatus(session.tenantStatus);
        await openUserView(session.user);
      } else {
        setUser(null);
      }
    } catch (error) {
      showLoadError(error);
    }
    setIsLoading(false);
  }, [openUserView, showLoadError]);

  useEffect(() => {
    async function start() {
      await restoreSession();
    }

    void start();
  }, [restoreSession]);

  /** Starts over from the server's state, after a failed load or a demo reset. */
  const reload = async () => {
    setIsLoading(true);
    setLoadError('');
    await restoreSession();
  };

  const handleLogin = async (email: string, password: string) => {
    const session = await apiService.login(email, password);
    setIsApiOnline(true);
    setTenantStatus(session.tenantStatus);
    await openUserView(session.user);
  };

  const handleLogout = async () => {
    try {
      await apiService.logout();
      setUser(null);
      setMembers([]);
      setStudio(null);
      setLoadError('');
      setIsApiOnline(true);
    } catch (error) {
      addToast('Sign-out failed', error instanceof Error ? error.message : 'Unable to end the session.', 'error');
    }
  };

  const leaveInvitation = () => {
    leaveInviteAddress();
    setInvitation(null);
  };

  const handleInviteAccepted = async (session: TenantSession) => {
    leaveInvitation();
    setIsApiOnline(true);
    setTenantStatus(session.tenantStatus);
    await openUserView(session.user);
  };

  const openEnrollment = (open: boolean) => {
    setIsEnrollmentOpen(open);
    showJoinAddress(open);
  };

  // Toast Helper
  const addToast = (
    title: string,
    message: string,
    type: 'success' | 'info' | 'warning' | 'error' = 'info'
  ) => {
    const id = `toast-${++toastIdSequence.current}`;
    const newToast: ToastMessage = { id, title, message, type };
    setToasts((prev) => [...prev, newToast]);

    setTimeout(() => {
      setToasts((prev) => prev.filter((toast) => toast.id !== id));
    }, 4000);
  };

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  /** Reloads the directory after a saved change. If that fails, the change stands, and the old list must not stay. */
  const refreshMembers = async () => {
    try {
      setMembers(await apiService.getMembers());
      setIsApiOnline(apiService.isApiOnline);
    } catch (error) {
      showLoadError(error);
    }
  };

  // Admin / Member Handler: Update Member
  const handleUpdateMember = async (id: string, updates: Partial<Member>) => {
    const updated = await apiService.updateMember(id, updates);
    if (user?.role === 'member') setMembers([updated]);
    else await refreshMembers();
  };

  const handleMemberChanged = (member: Member) => {
    // Only the member portal calls this, and a member's list holds just their own record, so the
    // "leave other members unchanged" branch never runs.
    /* v8 ignore next -- @preserve */
    setMembers((current) => current.map((item) => item.id === member.id ? member : item));
    setIsApiOnline(apiService.isApiOnline);
  };

  const handleReviewDuplicate = async (member: Member) => {
    try {
      const updated = await apiService.reviewMemberDuplicate(member.id, 'reviewed');
      setMembers((current) => current.map((item) => item.id === member.id ? updated : item));
      addToast('Duplicate review saved', `${member.name} is marked as reviewed.`, 'success');
    } catch (error) {
      addToast('Duplicate review failed', error instanceof Error ? error.message : 'The review could not be saved.', 'error');
    }
  };

  // Admin Handler: Delete Member
  const handleDeleteMember = async (id: string) => {
    try {
      const target = members.find((m) => m.id === id);
      await apiService.deleteMember(id);
      await refreshMembers();
      addToast(
        'Membership Cancelled',
        `Removed record for ${target?.name || id}.`,
        'warning'
      );
    } catch {
      addToast('Error', 'Failed to delete member.', 'error');
    }
  };

  // Admin Handler: Quick Renew (+1 Month)
  const handleQuickRenew = async (member: Member) => {
    try {
      const updated = await apiService.quickRenew(member.id, 1);
      await refreshMembers();
      addToast(
        'Offline payment recorded',
        `Extended ${member.name}'s membership through ${updated.membership.endDate}.`,
        'success'
      );
    } catch (error) {
      addToast('Renewal failed', error instanceof Error ? error.message : 'Failed to renew membership.', 'error');
    }
  };

  const handleActivateMember = async (member: Member) => {
    try {
      const updated = await apiService.activateMember(member.id);
      setMembers((current) => current.map((item) => item.id === member.id ? updated : item));
      addToast('Membership activated', `${member.name} was activated after offline payment confirmation.`, 'success');
    } catch (error) {
      addToast('Activation failed', error instanceof Error ? error.message : 'Membership could not be activated.', 'error');
    }
  };

  const handleStopAutopay = async (member: Member) => {
    try {
      const updated = await apiService.stopAutopay(member.id);
      setMembers((current) => current.map((item) => item.id === member.id ? updated : item));
      addToast('Automatic renewal turned off', `Razorpay will not charge ${member.name} again. The membership runs to ${updated.membership.endDate}.`, 'success');
    } catch (error) {
      addToast('Automatic renewal is still on', error instanceof Error ? error.message : 'Automatic renewal could not be turned off.', 'error');
    }
  };

  const handleEnrollmentCompleted = (result: EnrollmentResult) => {
    setIsApiOnline(true);
    if (user?.role === 'admin' || user?.role === 'staff') {
      void loadUserData(user).catch((error: unknown) => {
        addToast('Enrollment saved', error instanceof Error ? error.message : 'Member directory refresh failed.', 'warning');
      });
    } else {
      void openUserView(result.user);
    }
  };

  return (
    <div className="app-container">
      {isDemo && (
        <div className="demo-banner" role="note">
          <strong>DEMO</strong> — sample data only. Changes are not kept: the demo can be reset, and it expires.
        </div>
      )}
      <Header
        user={user}
        onLogout={() => { void handleLogout(); }}
        isApiOnline={isApiOnline}
        onStartEnrollment={() => openEnrollment(true)}
        enrollmentOpen={isEnrollmentOpen}
      />

      <main className="main-content">
        {unavailable === 'missing' ? (
          <div className="empty-state">
            <h3>Studio not found</h3>
            <p>No studio is registered at this address. Check the link your studio gave you.</p>
          </div>
        ) : unavailable === 'closed' ? (
          <div className="empty-state">
            <h3>This studio is no longer available</h3>
            <p>Its account has been closed. Contact the studio if you have questions about your membership.</p>
          </div>
        ) : isEnrollmentOpen ? (
          <EnrollmentWizard
            onClose={() => openEnrollment(false)}
            onCompleted={handleEnrollmentCompleted}
          />
        ) : invitation && !isLoading ? (
          <AcceptInvite token={invitation} onAccepted={(accepted) => { void handleInviteAccepted(accepted); }} onLeave={leaveInvitation} />
        ) : isLoading ? (
          <div className="empty-state">
            <h3>Connecting to Gym Studio Database...</h3>
            <p style={{ color: 'var(--text-secondary)', marginTop: '0.5rem' }}>
              Loading member profiles and studio configurations.
            </p>
          </div>
        ) : loadError ? (
          <div className="empty-state" role="alert">
            <h3>The studio's data could not be loaded</h3>
            <p style={{ color: 'var(--text-secondary)', margin: '0.5rem 0 1.25rem' }}>{loadError}</p>
            <button className="btn-primary" onClick={() => { void reload(); }}>Try again</button>
          </div>
        ) : !user ? (
          <LoginScreen onLogin={handleLogin} onJoin={() => openEnrollment(true)} />
        ) : user.role === 'admin' || user.role === 'staff' || user.role === 'franchise-owner' ? (
          <AdminDashboard
            members={members}
            canManageMembers={user.role === 'admin' || user.role === 'staff'}
            canDeleteMembers={user.role === 'admin'}
            canRenewMemberships={user.role === 'admin' || user.role === 'staff'}
            canActivateMembers={user.role === 'admin' || user.role === 'staff'}
            canManageTeam={user.role === 'admin'}
            isSuspended={tenantStatus === 'suspended'}
            onStartEnrollment={() => openEnrollment(true)}
            onUpdateMember={handleUpdateMember}
            onDeleteMember={handleDeleteMember}
            onQuickRenew={handleQuickRenew}
            onActivateMember={handleActivateMember}
            onStopAutopay={(member) => { void handleStopAutopay(member); }}
            onMemberChanged={(member) => setMembers((current) => current.map((item) => item.id === member.id ? member : item))}
            onReviewIdentity={(member) => { void handleReviewDuplicate(member); }}
            onToast={addToast}
          />
        ) : members[0] && studio ? (
          <MemberPortal
            member={members[0]}
            studio={studio}
            onUpdateMember={handleUpdateMember}
            onMemberChanged={handleMemberChanged}
            onToast={addToast}
          />
        ) : (
          <div className="empty-state">
            <h3>Membership not found</h3>
            <p>Your account is not linked to a member record. Contact the studio administrator.</p>
          </div>
        )}
      </main>

      <Toast toasts={toasts} onDismiss={removeToast} />
    </div>
  );
};

export default App;
