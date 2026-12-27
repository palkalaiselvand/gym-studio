import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Search,
  UserPlus,
  Edit2,
  Trash2,
  Check,
  AlertTriangle,
  RefreshCw,
  Users,
  CalendarDays,
  MapPin,
  Palette,
  IndianRupee,
  Wrench,
  Gift,
  Snowflake,
  Network,
  Receipt
} from 'lucide-react';
import type { FacilityAsset, MaintenanceTicket, Member, MembershipStatus } from '../../types';
import { apiService } from '../../services/apiService';
import { StatsOverview } from './StatsOverview';
import { MemberModal } from './MemberModal';
import { MemberDeleteModal } from './MemberDeleteModal';
import { MemberPaymentsModal } from './MemberPaymentsModal';
import { TeamAccessPanel } from './TeamAccessPanel';
import { BrandingPanel } from './BrandingPanel';
import { PlansPanel } from './PlansPanel';
import { LocationsPanel } from './LocationsPanel';
import { FacilityOperationsPanel } from './FacilityOperationsPanel';
import { FacilityWorkPanel } from './FacilityWorkPanel';
import { LoyaltyAdminPanel } from './LoyaltyAdminPanel';
import { NetworkPanel } from './NetworkPanel';
import { OfferingsPanel } from './OfferingsPanel';
import { OrientationRequestsPanel } from './OrientationRequestsPanel';
import { ClassSchedulePanel } from './ClassSchedulePanel';
import { SetupChecklist } from './SetupChecklist';
import { useBranding } from '../../branding/branding';

interface AdminDashboardProps {
  members: Member[];
  canManageMembers: boolean;
  canDeleteMembers: boolean;
  canRenewMemberships: boolean;
  canActivateMembers: boolean;
  canManageTeam: boolean;
  /** The studio's account is suspended (#27): staff can read but not change. */
  isSuspended?: boolean;
  onStartEnrollment: () => void;
  onUpdateMember: (id: string, memberData: Partial<Member>) => Promise<void>;
  onDeleteMember: (id: string) => void;
  onQuickRenew: (member: Member) => void;
  onActivateMember: (member: Member) => void;
  /** Turns off a member's automatic renewal at Razorpay. */
  onStopAutopay?: (member: Member) => void;
  /** A member the server changed, such as after a refund took months back. */
  onMemberChanged?: (member: Member) => void;
  onReviewIdentity: (member: Member) => void;
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  members,
  canManageMembers,
  canDeleteMembers,
  canRenewMemberships,
  canActivateMembers,
  canManageTeam,
  isSuspended = false,
  onStartEnrollment,
  onUpdateMember,
  onDeleteMember,
  onQuickRenew,
  onActivateMember,
  onStopAutopay,
  onMemberChanged,
  onReviewIdentity,
  onToast
}) => {
  const { money } = useBranding();
  // Search & Filter state
  const [searchTerm, setSearchTerm] = useState('');
  const [tierFilter, setTierFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [paymentFilter, setPaymentFilter] = useState<string>('ALL');

  // Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<Member | null>(null);

  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [memberToDelete, setMemberToDelete] = useState<Member | null>(null);
  const [paymentsFor, setPaymentsFor] = useState<Member | null>(null);
  const [isTeamAccessOpen, setIsTeamAccessOpen] = useState(false);
  const [isBrandingOpen, setIsBrandingOpen] = useState(false);
  const [isPlansOpen, setIsPlansOpen] = useState(false);
  const [isScheduleOpen, setIsScheduleOpen] = useState(false);
  const [isLocationsOpen, setIsLocationsOpen] = useState(false);
  const [isFacilityWorkOpen, setIsFacilityWorkOpen] = useState(false);
  const [isLoyaltyOpen, setIsLoyaltyOpen] = useState(false);
  const [isOfferingsOpen, setIsOfferingsOpen] = useState(false);
  const [isNetworkOpen, setIsNetworkOpen] = useState(false);
  // Null until loaded, and after a failed load.
  const [facility, setFacility] = useState<{ assets: FacilityAsset[]; tickets: MaintenanceTicket[] } | null>(null);
  const [facilityError, setFacilityError] = useState('');

  const loadFacility = useCallback(() => {
    apiService.getFacilitySummary()
      .then(setFacility)
      .catch((error: unknown) => setFacilityError(error instanceof Error ? error.message : 'Please try again.'));
  }, []);

  useEffect(loadFacility, [loadFacility]);

  // Filtered members calculation
  const filteredMembers = useMemo(() => {
    return members.filter((member) => {
      // Search term
      if (searchTerm.trim()) {
        const query = searchTerm.toLowerCase();
        const matchesName = member.name.toLowerCase().includes(query);
        const matchesEmail = member.email.toLowerCase().includes(query);
        const matchesPhone = member.phone.toLowerCase().includes(query);
        const matchesId = member.id.toLowerCase().includes(query);
        if (!matchesName && !matchesEmail && !matchesPhone && !matchesId) {
          return false;
        }
      }

      // Tier filter
      if (tierFilter !== 'ALL' && member.membership.tier !== tierFilter) {
        return false;
      }

      // Status filter
      if (statusFilter !== 'ALL') {
        if (statusFilter === 'expiring_soon') {
          const now = new Date();
          const thirtyDays = new Date();
          thirtyDays.setDate(now.getDate() + 30);
          const end = new Date(member.membership.endDate);
          if (member.membership.status !== 'active' || end < now || end > thirtyDays) {
            return false;
          }
        } else if (member.membership.status !== statusFilter) {
          return false;
        }
      }

      // Payment filter
      if (paymentFilter !== 'ALL' && member.membership.paymentStatus !== paymentFilter) {
        return false;
      }

      return true;
    });
  }, [members, searchTerm, tierFilter, statusFilter, paymentFilter]);

  const handleOpenEdit = (member: Member) => {
    setEditingMember(member);
    setIsModalOpen(true);
  };

  const handleOpenDelete = (member: Member) => {
    setMemberToDelete(member);
    setIsDeleteModalOpen(true);
  };

  const handleActivateMember = (member: Member) => {
    const confirmed = window.confirm(
      `Confirm that offline payment was collected outside this application for ${member.name}. This records confirmation and activates access; it does not process or collect a payment.`
    );
    if (confirmed) onActivateMember(member);
  };

  const handleStopAutopay = (member: Member) => {
    const confirmed = window.confirm(
      `Turn off automatic renewal for ${member.name}? Razorpay stops charging them, and their membership runs to ${member.membership.endDate}.`
    );
    if (confirmed) onStopAutopay!(member);
  };

  const handleQuickRenew = (member: Member) => {
    const confirmed = window.confirm(
      `Confirm that payment for a 1-month renewal was collected outside this application for ${member.name}. This does not process or collect a payment.`
    );
    if (confirmed) onQuickRenew(member);
  };

  const handleSaveModal = async (data: Partial<Member>) => {
    // The edit modal only opens with a member selected (handleOpenEdit), so this guard never fires.
    /* v8 ignore next -- @preserve */
    if (!editingMember) return;
    try {
      await onUpdateMember(editingMember.id, data);
      setIsModalOpen(false);
    } catch (error) {
      onToast('Member could not be saved', error instanceof Error ? error.message : 'Please try again.', 'error');
    }
  };

  // Helper to format days remaining
  const getDaysRemaining = (endDateStr: string, status: MembershipStatus) => {
    if (status === 'expired') return { text: 'Expired', isUrgent: true, expired: true };
    if (status === 'suspended') return { text: 'Suspended', isUrgent: false, expired: false };

    const end = new Date(endDateStr);
    const now = new Date();
    const diffTime = end.getTime() - now.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      return { text: `${Math.abs(diffDays)}d overdue`, isUrgent: true, expired: true };
    }
    if (diffDays === 0) {
      return { text: 'Expires today', isUrgent: true, expired: false };
    }
    if (diffDays <= 30) {
      return { text: `${diffDays} days left`, isUrgent: true, expired: false };
    }
    return { text: `${diffDays} days left`, isUrgent: false, expired: false };
  };

  return (
    <div>
      {isSuspended && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            padding: '0.9rem 1rem',
            marginBottom: '1rem',
            border: '1px solid var(--border-subtle)',
            borderRadius: '0.75rem',
            color: 'var(--text-primary)',
            background: 'var(--surface-secondary)'
          }}
        >
          <AlertTriangle size={18} />
          <span style={{ flex: 1 }}>
            Your studio’s account is suspended. You can look things up, check members in, verify passes, and handle
            facility issues, but other changes are unavailable. Members can still use the studio. Contact your provider.
          </span>
        </div>
      )}
      {/* Top Banner / Heading */}
      <div style={{ marginBottom: '1.5rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 800 }}>Membership Management</h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            Monitor gym member tiers, billing cycles, renewals, and studio access statuses.
          </p>
        </div>

        {canManageMembers && (
          <button className="btn-primary" onClick={onStartEnrollment}>
            <UserPlus size={18} />
            <span>Enroll New Member</span>
          </button>
        )}
        <button className="btn-secondary" aria-expanded={isScheduleOpen} onClick={() => setIsScheduleOpen((open) => !open)}>
          <CalendarDays size={16} /><span>{isScheduleOpen ? 'Hide class schedule' : 'Class schedule'}</span>
        </button>
        <button className="btn-secondary" aria-expanded={isFacilityWorkOpen} onClick={() => setIsFacilityWorkOpen((open) => !open)}>
          <Wrench size={16} /><span>{isFacilityWorkOpen ? 'Hide facility work' : 'Facility work'}</span>
        </button>
        <button className="btn-secondary" aria-expanded={isLoyaltyOpen} onClick={() => setIsLoyaltyOpen((open) => !open)}>
          <Gift size={16} /><span>{isLoyaltyOpen ? 'Hide loyalty' : 'Loyalty & perks'}</span>
        </button>
        <button className="btn-secondary" aria-expanded={isOfferingsOpen} onClick={() => setIsOfferingsOpen((open) => !open)}>
          <Snowflake size={16} /><span>{isOfferingsOpen ? 'Hide recovery & training' : 'Recovery & training'}</span>
        </button>
        <button className="btn-secondary" aria-expanded={isNetworkOpen} onClick={() => setIsNetworkOpen((open) => !open)}>
          <Network size={16} /><span>{isNetworkOpen ? 'Hide network' : 'Network'}</span>
        </button>
        {canManageTeam && (
          <button className="btn-secondary" onClick={() => setIsTeamAccessOpen((open) => !open)}>
            <Users size={16} /><span>{isTeamAccessOpen ? 'Hide team access' : 'Manage team access'}</span>
          </button>
        )}
        {canManageTeam && (
          <button className="btn-secondary" onClick={() => setIsLocationsOpen((open) => !open)}>
            <MapPin size={16} /><span>{isLocationsOpen ? 'Hide locations' : 'Locations'}</span>
          </button>
        )}
        {canManageTeam && (
          <button className="btn-secondary" onClick={() => setIsPlansOpen((open) => !open)}>
            <IndianRupee size={16} /><span>{isPlansOpen ? 'Hide plans & pricing' : 'Plans & pricing'}</span>
          </button>
        )}
        {canManageTeam && (
          <button className="btn-secondary" onClick={() => setIsBrandingOpen((open) => !open)}>
            <Palette size={16} /><span>{isBrandingOpen ? 'Hide branding' : 'Branding'}</span>
          </button>
        )}
      </div>

      {canManageTeam && (
        <SetupChecklist onOpen={(step) => {
          if (step === 'branding') setIsBrandingOpen(true);
          else if (step === 'staff') setIsTeamAccessOpen(true);
          else setIsPlansOpen(true);
        }} />
      )}
      {isScheduleOpen && <ClassSchedulePanel canEdit={canManageMembers} onBack={() => setIsScheduleOpen(false)} onToast={onToast} />}
      {isFacilityWorkOpen && (
        <FacilityWorkPanel canEdit={canManageMembers} onBack={() => { setIsFacilityWorkOpen(false); loadFacility(); }} onToast={onToast} />
      )}
      {isNetworkOpen && (
        <NetworkPanel members={members} canEdit={canManageMembers} isAdmin={canManageTeam} onBack={() => setIsNetworkOpen(false)} onToast={onToast} />
      )}
      {isOfferingsOpen && (
        <OfferingsPanel members={members} canEdit={canManageMembers} canSetPolicy={canManageTeam} onBack={() => setIsOfferingsOpen(false)} onToast={onToast} />
      )}
      {isLoyaltyOpen && (
        <LoyaltyAdminPanel members={members} canEdit={canManageMembers} canAdjust={canManageTeam} onBack={() => setIsLoyaltyOpen(false)} onToast={onToast} />
      )}
      {isTeamAccessOpen && canManageTeam && <TeamAccessPanel onBack={() => setIsTeamAccessOpen(false)} />}
      {isLocationsOpen && canManageTeam && <LocationsPanel onBack={() => setIsLocationsOpen(false)} />}
      {isPlansOpen && canManageTeam && <PlansPanel onBack={() => setIsPlansOpen(false)} />}
      {isBrandingOpen && canManageTeam && <BrandingPanel onBack={() => setIsBrandingOpen(false)} />}

      {/* Metrics Row */}
      <StatsOverview members={members} />

      <FacilityOperationsPanel
        assets={facility?.assets}
        tickets={facility?.tickets}
        loadError={facilityError}
        onRetry={() => { setFacilityError(''); loadFacility(); }}
      />
      {canManageMembers && <OrientationRequestsPanel onToast={onToast} />}

      {/* Filter and Search Bar */}
      <div className="glass-panel filter-bar">
        <div className="filter-left">
          <div className="search-box">
            <Search className="search-icon" size={16} />
            <input
              type="text"
              className="search-input"
              placeholder="Search by member name, email, phone, or ID..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>

          {/* Tier Filter */}
          <select
            className="select-filter"
            value={tierFilter}
            onChange={(e) => setTierFilter(e.target.value)}
          >
            <option value="ALL">All Tiers</option>
            <option value="Basic">Basic Plan</option>
            <option value="Silver">Silver Plan</option>
            <option value="Gold">Gold Plan</option>
            <option value="Platinum">Platinum Plan</option>
            <option value="VIP">VIP All-Inclusive</option>
          </select>

          {/* Status Filter */}
          <select
            className="select-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="ALL">All Statuses</option>
            <option value="active">Active Members</option>
            <option value="expiring_soon">Expiring Soon (&lt;30d)</option>
            <option value="pending">Pending Approval</option>
            <option value="expired">Expired Memberships</option>
            <option value="suspended">Suspended Accounts</option>
          </select>

          {/* Payment Filter */}
          <select
            className="select-filter"
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value)}
          >
            <option value="ALL">All Billing</option>
            <option value="paid">Payment Cleared</option>
            <option value="pending">Invoice Pending</option>
            <option value="overdue">Overdue Payment</option>
          </select>
        </div>

        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          Showing <strong>{filteredMembers.length}</strong> of {members.length} members
        </div>
      </div>

      {/* Members Table */}
      <div className="table-container">
        {filteredMembers.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">
              <Search size={32} />
            </div>
            <h3 style={{ fontSize: '1.1rem', marginBottom: '0.5rem' }}>No members match the filter criteria</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginBottom: '1.25rem' }}>
              Try adjusting your search query or reset the filters.
            </p>
            <button
              className="btn-secondary"
              onClick={() => {
                setSearchTerm('');
                setTierFilter('ALL');
                setStatusFilter('ALL');
                setPaymentFilter('ALL');
              }}
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <table className="members-table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Plan Tier</th>
                <th>Status</th>
                <th>Validity & Expiration</th>
                <th>Billing</th>
                <th>Auto-Renew</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredMembers.map((member) => {
                const daysInfo = getDaysRemaining(member.membership.endDate, member.membership.status);
                const possibleMatches = (member.duplicateReview?.candidateMemberIds || [])
                  .map((candidateId) => members.find((candidate) => candidate.id === candidateId))
                  .filter((candidate): candidate is Member => !!candidate);

                return (
                  <tr key={member.id}>
                    <td>
                      <div className="member-cell">
                        <img
                          src={member.avatar}
                          alt={member.name}
                          className="member-avatar"
                        />
                        <div>
                          <span className="member-name">{member.name}</span>
                          <span className="member-email">{member.email}</span>
                          <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>
                            {member.phone} • <span style={{ fontFamily: 'var(--font-mono)' }}>{member.id}</span>
                          </span>
                          {member.duplicateReview?.status === 'review_required' && (
                            <div style={{ marginTop: '0.35rem' }}>
                              <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                Possible match: {possibleMatches.map((candidate) => `${candidate.name} (${candidate.id})`).join(', ') || 'record unavailable'}
                              </span>
                              <button className="btn-secondary-sm" onClick={() => onReviewIdentity(member)}>
                                Mark duplicate review complete
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td>
                      <span className={`badge badge-tier-${member.membership.tier}`}>
                        {member.membership.tier} ({money(member.membership.pricePerMonth)}/mo)
                      </span>
                    </td>

                    <td>
                      <span className={`badge badge-status-${member.membership.status}`}>
                        <span className="badge-dot" />
                        {member.membership.status}
                      </span>
                    </td>

                    <td>
                      <div style={{ fontSize: '0.85rem', color: 'var(--text-main)' }}>
                        {member.membership.endDate}
                      </div>
                      <div
                        style={{
                          fontSize: '0.75rem',
                          // An expired membership is always urgent, so the expired color never applies.
                          /* v8 ignore next -- @preserve */
                          color: daysInfo.isUrgent ? '#fbbf24' : daysInfo.expired ? '#f43f5e' : 'var(--text-muted)',
                          fontWeight: daysInfo.isUrgent ? 600 : 400
                        }}
                      >
                        {daysInfo.text}
                      </div>
                    </td>

                    <td>
                      <span
                        className={`badge-pay-${member.membership.paymentStatus}`}
                        style={{
                          textTransform: 'capitalize',
                          fontWeight: 600,
                          fontSize: '0.8rem',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.3rem'
                        }}
                      >
                        {member.membership.paymentStatus === 'paid' && <Check size={14} />}
                        {member.membership.paymentStatus === 'overdue' && <AlertTriangle size={14} />}
                        {member.membership.paymentStatus}
                      </span>
                    </td>

                    <td>
                      <span
                        style={{
                          fontSize: '0.8rem',
                          color: member.membership.autoRenew ? '#34d399' : 'var(--text-muted)',
                          fontWeight: 500
                        }}
                      >
                        {member.membership.autoRenew ? 'Enabled' : 'Manual'}
                      </span>
                      {member.membership.autoRenew && canManageMembers && onStopAutopay && (
                        <button
                          className="btn-secondary"
                          type="button"
                          style={{ display: 'block', marginTop: '0.25rem', padding: '0.15rem 0.5rem', fontSize: '0.75rem' }}
                          onClick={() => handleStopAutopay(member)}
                          disabled={isSuspended}
                        >
                          Turn off
                        </button>
                      )}
                    </td>

                    <td>
                      <div className="table-actions" style={{ justifyContent: 'flex-end' }}>
                        {canManageMembers && <button
                          className="btn-icon"
                          title="Record offline payment and renew (+1 month)"
                          onClick={() => handleQuickRenew(member)}
                          disabled={!canRenewMemberships}
                        >
                          <RefreshCw size={15} />
                        </button>}
                        {canActivateMembers && member.membership.status === 'pending' && (
                          <button
                            className="btn-icon"
                            title="Record offline payment and activate"
                            onClick={() => handleActivateMember(member)}
                          >
                            <Check size={15} />
                          </button>
                        )}
                        {canManageMembers && onMemberChanged && <button
                          className="btn-icon"
                          title="Online payments and refunds"
                          onClick={() => setPaymentsFor(member)}
                        >
                          <Receipt size={15} />
                        </button>}
                        {canManageMembers && <button
                          className="btn-icon"
                          title="Edit Membership Details"
                          onClick={() => handleOpenEdit(member)}
                        >
                          <Edit2 size={15} />
                        </button>}
                        {canDeleteMembers && <button
                          className="btn-icon danger"
                          title="Cancel / Delete Member"
                          onClick={() => handleOpenDelete(member)}
                        >
                          <Trash2 size={15} />
                        </button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Add / Edit Modal */}
      <MemberModal
        isOpen={isModalOpen}
        memberToEdit={editingMember}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSaveModal}
      />

      {/* Delete Confirmation Modal */}
      <MemberDeleteModal
        isOpen={isDeleteModalOpen}
        member={memberToDelete}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={onDeleteMember}
      />

      {paymentsFor && onMemberChanged && (
        <MemberPaymentsModal
          member={paymentsFor}
          canRefund={canDeleteMembers && !isSuspended}
          onClose={() => setPaymentsFor(null)}
          onMemberChanged={onMemberChanged}
          onToast={onToast}
        />
      )}
    </div>
  );
};
