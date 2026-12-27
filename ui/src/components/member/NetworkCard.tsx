import React, { useEffect, useState } from 'react';
import { MapPin } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { MemberNetwork, MemberNetworkPlace } from '../../types';
import { PartnerWaiverForm } from './PartnerWaiverForm';

/** A fee in the studio's main currency unit, from its smallest unit. */
const feeText = (cents: number): string => (cents / 100).toFixed(2);

function placeText(place: MemberNetworkPlace): string {
  if (!place.allowed) return 'not included in your plan';
  const free = place.freeVisitsLeft === null ? 'visit any time' : `${place.freeVisitsLeft} free ${place.freeVisitsLeft === 1 ? 'visit' : 'visits'} left this month`;
  if (place.freeVisitsLeft === null || place.overQuotaFeeCents === null) return free;
  return `${free}, then ${feeText(place.overQuotaFeeCents)} a visit`;
}

/** Where the member's pass works beyond their home location, and what is left this month (#75). */
export const NetworkCard: React.FC = () => {
  const [network, setNetwork] = useState<MemberNetwork | null>(null);
  const [signing, setSigning] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    let open = true;
    apiService.getMyNetwork().then((found) => { if (open) setNetwork(found); }).catch(() => undefined);
    return () => { open = false; };
  }, [loads]);

  if (!network || network.places.length === 0) return null;
  return (
    <section className="glass-panel" aria-label="Where your pass works" style={{ padding: '1.5rem', marginTop: '1.25rem' }}>
      <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><MapPin size={20} /> Where your pass works</h3>
      <p className="enrollment-muted">Your home is {network.homeLocationName}. Show your pass at the desk of:</p>
      <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
        {network.places.map((place) => (
          <li key={place.id}>
            <strong>{place.name}</strong>{place.kind === 'partner' ? ' (partner studio)' : ''}: {placeText(place)}
            {place.waiverAccepted === false && (
              <>
                {' '}Accept their waiver before your first visit.{' '}
                {signing !== place.id && <button type="button" className="btn-secondary-sm" onClick={() => setSigning(place.id)}>Read {place.name}&apos;s waiver</button>}
                {signing === place.id && (
                  <PartnerWaiverForm agreementId={place.id} onClose={() => setSigning(null)} onAccepted={() => { setSigning(null); setLoads((count) => count + 1); }} />
                )}
              </>
            )}
            {place.waiverAccepted && ' Waiver accepted.'}
          </li>
        ))}
      </ul>
    </section>
  );
};
