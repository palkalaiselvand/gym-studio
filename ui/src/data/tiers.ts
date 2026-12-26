// How each membership tier is shown (price, colors, description, perks) in the member portal and the admin forms.
export const TIER_CONFIG: Record<
  string,
  { name: string; monthlyPrice: number; badgeColor: string; bgGradient: string; description: string; perks: string[] }
> = {
  Basic: {
    name: 'Basic',
    monthlyPrice: 49,
    badgeColor: '#0ea5e9',
    bgGradient: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
    description: 'Essential gym floor access for independent lifters.',
    perks: [
      'Standard gym floor access (6am - 10pm)',
      'Locker room & shower access',
      'Studio workout tracking app'
    ]
  },
  Silver: {
    name: 'Silver',
    monthlyPrice: 69,
    badgeColor: '#64748b',
    bgGradient: 'linear-gradient(135deg, #64748b 0%, #334155 100%)',
    description: 'Floor access plus group classes & weekend sauna perks.',
    perks: [
      'Gym floor access (all open hours)',
      'Weekend group fitness classes',
      'Sauna access on weekends',
      'Free initial fitness appraisal'
    ]
  },
  Gold: {
    name: 'Gold',
    monthlyPrice: 89,
    badgeColor: '#f59e0b',
    bgGradient: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)',
    description: 'Full studio access with unlimited group classes and sauna.',
    perks: [
      'All-hours Studio access',
      'Unlimited group fitness & spin classes',
      'Daily Finnish sauna access',
      '1 Free trainer consultation per quarter'
    ]
  },
  Platinum: {
    name: 'Platinum',
    monthlyPrice: 129,
    badgeColor: '#8b5cf6',
    bgGradient: 'linear-gradient(135deg, #7c3aed 0%, #4c1d95 100%)',
    description: 'Elite 24/7 access with recovery spa, PT sessions & guest passes.',
    perks: [
      'Unlimited 24/7 Access to all facilities',
      'Finnish Sauna & Cold Plunge Spa suite',
      '2 Free Personal Trainer sessions / mo',
      'Priority studio class booking',
      'Free towel service & locker rental',
      '2 Guest passes per month'
    ]
  },
  VIP: {
    name: 'VIP',
    monthlyPrice: 199,
    badgeColor: '#ec4899',
    bgGradient: 'linear-gradient(135deg, #db2777 0%, #831843 100%)',
    description: 'The all-inclusive sanctuary experience with private coaching.',
    perks: [
      'All-inclusive VIP suite & 24/7 unrestricted access',
      'Dedicated private locker & laundry service',
      'Weekly 1-on-1 Personal Training session',
      'Custom nutrition coaching & bi-weekly body scans',
      'Free smoothie / protein shake after every workout',
      'Unlimited guest passes'
    ]
  }
};
