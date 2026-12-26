import React, { useState } from 'react';
import { platformService } from '../../services/platformService';
import type { Plan, PlanFeature } from '../../types';
import { useAction, useLoad } from './consoleHooks';
import { ConfirmDialog, Dialog } from './Dialog';
import { FEATURE_NAMES, FEATURES, formatNumber, LIMITS, PLAN_NAMES } from './format';
import { ErrorText, LoadState, PageHeading } from './parts';
import { combineLimits, describeFeatureChanges, NO_OVERRIDES } from './planChanges';
import { usePlatform } from './platformContext';

/** What the change takes away from the tenants on the plan. */
function describeReductions(before: Plan, after: Plan): string[] {
  const [old, next] = [combineLimits(before, NO_OVERRIDES), combineLimits(after, NO_OVERRIDES)];
  return [
    ...LIMITS.filter(({ limit }) => next[limit] < old[limit]).map(({ limit, name }) =>
      `${name}: ${formatNumber(old[limit])} → ${formatNumber(next[limit])}. Tenants above it keep what they have, but cannot add more.`),
    ...describeFeatureChanges(before.features, after.features).lost.map((feature) => `${feature}: turned off for every tenant on this plan.`)
  ];
}

const LIMIT_FIELDS = [
  { key: 'includedSeats', name: 'Staff seats' }, { key: 'maxLocations', name: 'Locations' }, { key: 'maxActiveMembers', name: 'Members' }
] as const;

const EditPlanDialog: React.FC<{ plan: Plan; onSaved: (plan: Plan) => void; onClose: () => void }> = ({ plan, onSaved, onClose }) => {
  const [limits, setLimits] = useState({
    includedSeats: String(plan.includedSeats), maxLocations: String(plan.maxLocations), maxActiveMembers: String(plan.maxActiveMembers)
  });
  const [features, setFeatures] = useState<readonly PlanFeature[]>(plan.features);
  const [isReviewing, setIsReviewing] = useState(false);
  const { isBusy, error, run } = useAction();

  const edited: Plan = {
    code: plan.code,
    includedSeats: Number(limits.includedSeats),
    maxLocations: Number(limits.maxLocations),
    maxActiveMembers: Number(limits.maxActiveMembers),
    features: FEATURES.filter((feature) => features.includes(feature))
  };
  const reductions = describeReductions(plan, edited);

  const save = async () => {
    const { code, ...definition } = edited;
    onSaved(await platformService.savePlan(code, definition));
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (reductions.length > 0) setIsReviewing(true);
    else void run(save);
  };

  if (isReviewing) {
    // Closing it goes back to the form, with everything still as it was typed.
    return (
      <ConfirmDialog title={`Reduce the ${PLAN_NAMES[plan.code]} plan?`} confirmLabel="Save plan" isDanger onConfirm={save} onClose={() => setIsReviewing(false)}>
        <ul className="pc-warning">{reductions.map((reduction) => <li key={reduction}>{reduction}</li>)}</ul>
      </ConfirmDialog>
    );
  }
  return (
    <Dialog title={`Edit the ${PLAN_NAMES[plan.code]} plan`} onClose={onClose}>
      <form onSubmit={submit}>
        <p>The change applies at once to every tenant on this plan. A tenant’s own limits still win over the plan’s.</p>
        <fieldset className="pc-fields">
          <legend>Limits</legend>
          {LIMIT_FIELDS.map(({ key, name }) => (
            <label key={key}>
              {name}
              <input type="number" min={1} max={1_000_000} step={1} value={limits[key]} onChange={(event) => setLimits({ ...limits, [key]: event.target.value })} required />
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Features</legend>
          {FEATURES.map((feature) => (
            <label key={feature} className="pc-check">
              <input
                type="checkbox" checked={features.includes(feature)}
                onChange={(event) => setFeatures(event.target.checked ? [...features, feature] : features.filter((kept) => kept !== feature))}
              />
              {FEATURE_NAMES[feature]}
            </label>
          ))}
        </fieldset>
        <ErrorText>{error}</ErrorText>
        <div className="pc-dialog-actions">
          <button type="button" className="pc-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="pc-button pc-primary" aria-disabled={isBusy}>Save plan</button>
        </div>
      </form>
    </Dialog>
  );
};

/** The plan definitions (#22). Tenants with their own limits are changed on the tenant's page. */
export const PlansSection: React.FC = () => {
  const { notify } = usePlatform();
  const plans = useLoad(platformService.getPlans);
  const [editing, setEditing] = useState<Plan | null>(null);

  return (
    <>
      <PageHeading>Plans</PageHeading>
      {!plans.data ? <LoadState of={plans} what="Plans" /> : (
        <div className="pc-plans">
          {plans.data.map((plan) => {
            const limits = combineLimits(plan, NO_OVERRIDES);
            return (
              <section key={plan.code} className="pc-card" aria-labelledby={`plan-${plan.code}`}>
                <h2 id={`plan-${plan.code}`}>{PLAN_NAMES[plan.code]}</h2>
                <dl className="pc-facts">
                  {LIMITS.map(({ limit, name }) => <div key={limit}><dt>{name}</dt><dd>{formatNumber(limits[limit])}</dd></div>)}
                </dl>
                <h3>Features</h3>
                {plan.features.length === 0 ? <p>None</p> : <ul>{plan.features.map((feature) => <li key={feature}>{FEATURE_NAMES[feature]}</li>)}</ul>}
                <button type="button" className="pc-button" aria-label={`Edit the ${PLAN_NAMES[plan.code]} plan`} onClick={() => setEditing(plan)}>Edit</button>
              </section>
            );
          })}
        </div>
      )}
      {editing && (
        <EditPlanDialog
          plan={editing} onClose={() => setEditing(null)}
          onSaved={(saved) => {
            plans.setData(plans.data!.map((plan) => plan.code === saved.code ? saved : plan));
            setEditing(null);
            notify(`The ${PLAN_NAMES[saved.code]} plan was saved.`);
          }}
        />
      )}
    </>
  );
};
