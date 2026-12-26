import React, { useState } from 'react';
import { platformService } from '../../services/platformService';
import type { Plan, PlanCode, PlanOverrides } from '../../types';
import { useAction, useLoad } from './consoleHooks';
import { ConfirmDialog } from './Dialog';
import { formatNumber, LIMITS, PLAN_NAMES } from './format';
import { ErrorText, LoadState } from './parts';
import { combineLimits, describeFeatureChanges, describeLimitChanges, describeOveruse, NO_OVERRIDES } from './planChanges';
import { usePlatform } from './platformContext';
import type { TenantPanelProps } from './tenantPanels';

interface FormProps extends TenantPanelProps {
  plans: Plan[];
}

const planOf = (plans: Plan[], code: PlanCode): Plan => plans.find((plan) => plan.code === code)!;

const Overuse: React.FC<{ items: string[] }> = ({ items }) => items.length > 0 && (
  <ul className="pc-warning">{items.map((item) => <li key={item}>{item}</li>)}</ul>
);

const PlanForm: React.FC<FormProps> = ({ tenant, plans, onChange }) => {
  const { notify } = usePlatform();
  const [choice, setChoice] = useState(tenant.planCode);
  const [isConfirming, setIsConfirming] = useState(false);

  const next = planOf(plans, choice);
  const limits = combineLimits(next, tenant.overrides);
  const { lost, gained } = describeFeatureChanges(planOf(plans, tenant.planCode).features, next.features);

  const save = async () => {
    onChange(await platformService.changeTenantPlan(tenant.id, choice));
    setIsConfirming(false);
    notify(`${tenant.name} is on the ${PLAN_NAMES[choice]} plan now.`);
  };

  const isSame = choice === tenant.planCode;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!isSame) setIsConfirming(true);
  };

  return (
    <form className="pc-inline-form" onSubmit={submit}>
      <label>
        Plan
        <select value={choice} onChange={(event) => setChoice(event.target.value as PlanCode)}>
          {plans.map(({ code }) => <option key={code} value={code}>{PLAN_NAMES[code]}</option>)}
        </select>
      </label>
      <button type="submit" className="pc-button pc-primary" aria-disabled={isSame}>Change plan</button>
      {isConfirming && (
        <ConfirmDialog
          title={`Move ${tenant.name} to ${PLAN_NAMES[choice]}?`} confirmLabel="Change plan"
          isDanger={lost.length > 0} onConfirm={save} onClose={() => setIsConfirming(false)}
        >
          <p>The change applies at once.</p>
          <ul>
            {describeLimitChanges(tenant.limits, limits).map((change) => <li key={change}>{change}</li>)}
            {gained.length > 0 && <li>Turned on: {gained.join(', ')}</li>}
            {lost.length > 0 && <li>Turned off: {lost.join(', ')}</li>}
          </ul>
          <Overuse items={describeOveruse(tenant, limits)} />
        </ConfirmDialog>
      )}
    </form>
  );
};

const toText = (overrides: PlanOverrides) => ({
  maxSeats: String(overrides.maxSeats ?? ''), maxLocations: String(overrides.maxLocations ?? ''), maxActiveMembers: String(overrides.maxActiveMembers ?? '')
});
const toOverride = (text: string): number | null => text === '' ? null : Number(text);

const LimitsForm: React.FC<FormProps> = ({ tenant, plans, onChange }) => {
  const { notify } = usePlatform();
  const [typed, setTyped] = useState(() => toText(tenant.overrides));
  const [isConfirming, setIsConfirming] = useState(false);
  const { isBusy, error, run } = useAction();

  const plan = planOf(plans, tenant.planCode);
  const planLimits = combineLimits(plan, NO_OVERRIDES);
  const overrides: PlanOverrides = {
    maxSeats: toOverride(typed.maxSeats), maxLocations: toOverride(typed.maxLocations), maxActiveMembers: toOverride(typed.maxActiveMembers)
  };
  const overuse = describeOveruse(tenant, combineLimits(plan, overrides));

  const save = async () => {
    onChange(await platformService.changeTenantLimits(tenant.id, overrides));
    setIsConfirming(false);
    notify(`The limits of ${tenant.name} were saved.`);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (overuse.length > 0) setIsConfirming(true);
    else void run(save);
  };

  return (
    <form onSubmit={submit}>
      <h3>Limits of this tenant</h3>
      <p>Leave a limit empty to use the plan’s.</p>
      <div className="pc-fields">
        {LIMITS.map(({ limit, name }) => (
          <label key={limit}>
            {name} (plan: {formatNumber(planLimits[limit])})
            <input
              type="number" min={1} max={1_000_000} step={1} value={typed[limit]}
              onChange={(event) => setTyped({ ...typed, [limit]: event.target.value })}
            />
          </label>
        ))}
      </div>
      <ErrorText>{error}</ErrorText>
      <button type="submit" className="pc-button pc-primary" aria-disabled={isBusy}>Save limits</button>
      {isConfirming && (
        <ConfirmDialog title="Lower limits below what is in use?" confirmLabel="Save limits" isDanger onConfirm={save} onClose={() => setIsConfirming(false)}>
          <Overuse items={overuse} />
        </ConfirmDialog>
      )}
    </form>
  );
};

/** A tenant's plan, and the limits it has instead of the plan's (#22). */
export const TenantPlanPanel: React.FC<TenantPanelProps> = ({ tenant, onChange }) => {
  const plans = useLoad(platformService.getPlans);
  return (
    <section className="pc-card" aria-labelledby="tenant-plan">
      <h2 id="tenant-plan">Plan and limits</h2>
      {!plans.data ? <LoadState of={plans} what="The plans" /> : (
        <>
          <PlanForm tenant={tenant} plans={plans.data} onChange={onChange} />
          <LimitsForm tenant={tenant} plans={plans.data} onChange={onChange} />
        </>
      )}
    </section>
  );
};
