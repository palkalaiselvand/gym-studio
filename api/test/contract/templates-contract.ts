// Every demo template loads on every adapter (#29, #36), in one unit of work scoped to the demo tenant.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_TEMPLATE_IDS, loadTemplate, readTemplate } from '../../src/application/demo-templates.js';
import type { Persistence } from '../../src/application/persistence.js';
import { systemContext } from '../../src/application/tenancy.js';
import { tenantRecord } from '../helpers/tenants.js';
import type { ContractAdapter } from './repository-contract.js';

const demo = systemContext('contract', '00000000-0000-4000-8000-0000000000d7');

export function templatesContract(adapter: ContractAdapter): void {
  describe('demo templates', () => {
    let persistence: Persistence;

    beforeEach(async () => {
      persistence = await adapter.create();
      await persistence.init();
      await persistence.repositories.tenants.insert(tenantRecord(demo.tenantId, 'demo-template', { isDemo: true, planCode: 'ENTERPRISE' }));
    });

    afterEach(async () => {
      await persistence.close();
    });

    it.each(DEMO_TEMPLATE_IDS)('loads %s whole, with its dates moved to the day it is loaded', async (id) => {
      const template = readTemplate(id);
      const now = new Date('2027-03-01T12:00:00.000Z');
      const members = await persistence.unitOfWork.run(demo, (repos) => loadTemplate(demo, repos, template, now));
      const repos = persistence.repositories;
      expect(members).toEqual(template.members.map((member) => member.id));
      expect(await repos.members.count(demo)).toBe(template.members.length);
      expect(await repos.classes.count(demo)).toBe(template.studio.classes.length);
      expect((await repos.facilityAssets.list(demo)).length).toBe(template.studio.facilityAssets!.length);
      expect((await repos.maintenanceTickets.list(demo)).length).toBe(template.studio.maintenanceTickets!.length);

      const locations = await repos.locations.list(demo);
      expect(locations.map((location) => location.name)).toEqual(template.locations.map((location) => location.name));
      // Classes and equipment are spread over every location.
      const used = new Set([...(await repos.classes.list(demo)).map((cls) => cls.locationId), ...(await repos.facilityAssets.list(demo)).map((asset) => asset.locationId)]);
      expect(used.size).toBe(locations.length);
      const tickets = await repos.maintenanceTickets.list(demo);
      for (const ticket of tickets) expect(ticket.locationId).toBe((await repos.facilityAssets.findById(demo, ticket.assetId))!.locationId);

      // 2026-12-14 (the anchor) to 2027-03-01 is 77 days.
      const [first] = template.members;
      const loaded = (await repos.members.findById(demo, first.id))!;
      const moved = (date: string) => new Date(Date.parse(`${date}T00:00:00.000Z`) + 77 * 86_400_000).toISOString().slice(0, 10);
      expect(loaded.joinDate).toBe(moved(first.joinDate));
      expect(loaded.membership.endDate).toBe(moved(first.membership.endDate));
      expect((await repos.settings.getBranding(demo))!.name).toBe(template.studioName ?? template.studio.name);
    });

    it('loads nothing when the unit of work fails', async () => {
      await expect(persistence.unitOfWork.run(demo, async (repos) => {
        await loadTemplate(demo, repos, readTemplate('multi-location-chain'));
        throw new Error('stop');
      })).rejects.toThrow('stop');
      expect(await persistence.repositories.members.count(demo)).toBe(0);
      expect(await persistence.repositories.locations.list(demo)).toEqual([]);
    });
  });
}
