// How each membership tier looks (its colors) in the member portal and the pass. Names, prices, descriptions, and
// perks are the studio's own: read them from GET /api/membership-plans.
export const TIER_CONFIG: Record<string, { badgeColor: string; bgGradient: string }> = {
  Basic: { badgeColor: '#0ea5e9', bgGradient: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' },
  Silver: { badgeColor: '#64748b', bgGradient: 'linear-gradient(135deg, #64748b 0%, #334155 100%)' },
  Gold: { badgeColor: '#f59e0b', bgGradient: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)' },
  Platinum: { badgeColor: '#8b5cf6', bgGradient: 'linear-gradient(135deg, #7c3aed 0%, #4c1d95 100%)' },
  VIP: { badgeColor: '#ec4899', bgGradient: 'linear-gradient(135deg, #db2777 0%, #831843 100%)' }
};
