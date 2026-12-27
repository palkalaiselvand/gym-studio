// The repository contract suite on the PostgreSQL adapter, plus the adapter's own behavior: migrations,
// configuration checks, a lost connection, and row-level security.
//
// It needs a PostgreSQL server in TEST_DATABASE_URL. scripts/vitest.mjs starts a throwaway one in Docker
// when the variable is unset; CI provides one as a service container. Every store gets its own schema,
// dropped after the file, so the tests never touch each other's data or the database's own tables.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { auditEvent } from '../../src/application/platform.js';
import { DEFAULT_TENANT_ID, systemContext, type TenantContext } from '../../src/application/tenancy.js';
import { APP_ROLE, MIGRATIONS } from '../../src/infrastructure/persistence/postgres/migrations.js';
import { prepareSchema } from '../../src/application/data-setup.js';
import { COLLECTION_TABLES, createPostgresPersistence, TENANT_TABLES_IN_DELETE_ORDER } from '../../src/infrastructure/persistence/postgres/index.js';
import { getStudio } from '../../src/application/studio.js';
import { dropSchemas } from '../helpers/database.js';
import { limitsContract } from './limits-contract.js';
import { templatesContract } from './templates-contract.js';
import { platformContract } from './platform-contract.js';
import { repositoryContract, type ContractAdapter } from './repository-contract.js';
import type { PlanCode } from '../../src/types.js';
import { tenantRecord } from '../helpers/tenants.js';
import { log } from '../../src/logger.js';

const url = process.env.TEST_DATABASE_URL;
const ctx = systemContext('contract');
const schemas: string[] = [];

function newSchema(): string {
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  schemas.push(schema);
  return schema;
}

/** Runs SQL outside the adapter, as the database owner. */
async function admin<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

if (!url) {
  describe('PostgreSQL adapter', () => {
    it('needs a PostgreSQL server', () => {
      throw new Error('Set TEST_DATABASE_URL, or run the tests through npm (scripts/vitest.mjs) with Docker available');
    });
  });
} else {
  // Each test's schemas are dropped once it ends (after the contract suite's own afterEach has closed its store), one
  // schema per statement: one drop of every schema would lock all their objects at once (see dropSchemas). Dropping
  // them all at the end of the file instead took one hook past its time limit on a busy CI runner (about 400 schemas).
  afterEach(async () => {
    await dropSchemas(schemas.splice(0));
  });
  afterAll(async () => {
    await dropSchemas(schemas.splice(0));
  });

  describe('repository contract: PostgreSQL adapter', () => {
    const adapter: ContractAdapter = { create: async () => createPostgresPersistence({ connectionString: url, schema: newSchema() }) };
    repositoryContract(adapter);
    platformContract(adapter);
    limitsContract(adapter);
    templatesContract(adapter);
  });

  describe('the PostgreSQL adapter', () => {
    it('describes itself without the password', async () => {
      const persistence = createPostgresPersistence({
        connectionString: 'postgresql://app:secret-password@db.example.test:5433/studio',
        schema: 'public'
      });
      expect(persistence).toMatchObject({
        name: 'PostgreSQL',
        description: 'PostgreSQL database',
        location: 'postgresql://db.example.test:5433/studio (schema public)'
      });
      await persistence.close();
    });

    it('accepts only plain lower-case schema names', () => {
      for (const schema of ['', 'Public', 'a-b', 'x; DROP TABLE members', '1abc', 'a'.repeat(64)]) {
        expect(() => createPostgresPersistence({ connectionString: url, schema })).toThrow(`Invalid PostgreSQL schema name: ${schema}`);
      }
    });

    it('creates its schema and records each migration once', async () => {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString: url, schema, maxConnections: 2 });
      await persistence.init();
      await persistence.init();
      const applied = await admin<{ version: number; name: string }>(`SELECT version, name FROM ${schema}.schema_migrations ORDER BY version`);
      expect(applied).toEqual(MIGRATIONS.map(({ version, name }) => ({ version, name })));
      expect(await persistence.schemaVersion()).toEqual({ applied: MIGRATIONS.length, latest: MIGRATIONS.length });
      await persistence.close();
    });

    it('reports a schema the release step has not migrated yet (#42)', async () => {
      const schema = newSchema();
      await admin(`CREATE SCHEMA ${schema}; SET search_path TO ${schema};
        ${MIGRATIONS.slice(0, 15).map((migration) => migration.sql).join('\n')}
        CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
        GRANT SELECT ON schema_migrations TO ${APP_ROLE};
        INSERT INTO schema_migrations (version, name) SELECT n, 'earlier' FROM generate_series(1, 15) AS n;`);
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      expect(await persistence.schemaVersion()).toEqual({ applied: 15, latest: MIGRATIONS.length });
      await expect(prepareSchema(persistence, false)).rejects.toThrow(
        `The database schema is at version 15, and this build needs version ${MIGRATIONS.length}. Run the migrations first (npm run migrate).`);
      await prepareSchema(persistence, true);
      await prepareSchema(persistence, false);
      await admin(`TRUNCATE ${schema}.schema_migrations`);
      expect(await persistence.schemaVersion()).toEqual({ applied: 0, latest: MIGRATIONS.length });
      await persistence.close();
    });

    it('lets concurrent starts migrate the same schema once', async () => {
      const schema = newSchema();
      const starts = Array.from({ length: 3 }, () => createPostgresPersistence({ connectionString: url, schema }));
      await Promise.all(starts.map((persistence) => persistence.init()));
      expect(await admin(`SELECT version FROM ${schema}.schema_migrations`)).toHaveLength(MIGRATIONS.length);
      await Promise.all(starts.map((persistence) => persistence.close()));
    });

    it('applies none of the pending migrations when one fails', async () => {
      const schema = newSchema();
      // A table in the way makes the first migration fail part-way through.
      await admin(`CREATE SCHEMA ${schema}; CREATE TABLE ${schema}.class_bookings (blocking boolean)`);
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await expect(persistence.init()).rejects.toThrow(/already exists/);
      const tables = await admin<{ table_name: string }>(
        'SELECT table_name FROM information_schema.tables WHERE table_schema = $1', [schema]);
      expect(tables).toEqual([{ table_name: 'class_bookings' }]);
      await persistence.close();
    });

    it('gives the rows of a version 1 database a tenant before linking them to it', async () => {
      const schema = newSchema();
      const otherTenant = '00000000-0000-4000-8000-0000000000b2';
      await admin(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}; ${MIGRATIONS[0].sql}
        CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
        INSERT INTO schema_migrations (version, name) VALUES (1, 'initial schema');
        INSERT INTO members (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"id": "MEM-1"}');
        INSERT INTO studios (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"name": "Studio"}');
        INSERT INTO tenant_settings (tenant_id, key, value) VALUES ('${otherTenant}', 'branding', '{}');`);
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();

      const tenants = await persistence.repositories.tenants.list();
      expect(tenants.sort((a, b) => a.slug.localeCompare(b.slug))).toEqual([
        tenantRecord(DEFAULT_TENANT_ID, 'studio', { name: 'Default studio', createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) as unknown as string }),
        tenantRecord(otherTenant, 'tenant-000000000000400080000000000000b2', { name: `Tenant ${otherTenant}`, createdAt: expect.any(String) as unknown as string })
      ]);
      expect(await persistence.repositories.members.findById(ctx, 'MEM-1')).toEqual({ id: 'MEM-1' });
      await expect(admin(`INSERT INTO ${schema}.members (tenant_id, data) VALUES ('00000000-0000-4000-8000-0000000000ff', '{"id": "MEM-2"}')`))
        .rejects.toThrow(/foreign key/);
      await persistence.close();
    });

    /** A version 4 database in a new schema, with `sql` run after the migrations (as the superuser: RLS does not bind it). */
    async function version4(sql: string): Promise<string> {
      const schema = newSchema();
      await admin(`CREATE SCHEMA ${schema}; SET search_path TO ${schema};
        ${MIGRATIONS.slice(0, 4).map((migration) => migration.sql).join('\n')}
        CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
        INSERT INTO schema_migrations (version, name) VALUES (1, 'initial schema'), (2, 'tenants'), (3, 'row-level security'), (4, 'locations');
        INSERT INTO tenants (data) VALUES ('{"id": "${DEFAULT_TENANT_ID}", "slug": "studio", "name": "Studio", "status": "active", "createdAt": "2026-12-01T10:00:00.000Z"}');
        INSERT INTO locations (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"id": "LOC-1", "name": "Main", "createdAt": "2026-12-01T10:00:00.000Z"}');
        INSERT INTO members (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"id": "MEM-KEPT"}');
        INSERT INTO classes (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"id": "CLS-KEPT", "locationId": "LOC-1"}');
        INSERT INTO facility_assets (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"id": "AST-KEPT", "tagCode": "T-1", "locationId": "LOC-1"}');
        ${sql}`);
      return schema;
    }

    it('removes records of deleted members or classes before linking records to them', async () => {
      const row = (table: string, data: object) => `INSERT INTO ${table} (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '${JSON.stringify(data)}');`;
      const schema = await version4([
        row('class_bookings', { id: 'BKG-KEPT', bookingKey: 'k1', memberId: 'MEM-KEPT', classId: 'CLS-KEPT' }),
        row('class_bookings', { id: 'BKG-GONE-MEMBER', bookingKey: 'k2', memberId: 'MEM-GONE', classId: 'CLS-KEPT' }),
        row('class_bookings', { id: 'BKG-GONE-CLASS', bookingKey: 'k3', memberId: 'MEM-KEPT', classId: 'CLS-GONE' }),
        row('class_waitlist', { id: 'WL-KEPT', waitlistKey: 'w1', memberId: 'MEM-KEPT', classId: 'CLS-KEPT' }),
        row('class_waitlist', { id: 'WL-GONE', waitlistKey: 'w2', memberId: 'MEM-GONE', classId: 'CLS-KEPT' }),
        row('access_passes', { memberId: 'MEM-KEPT', tokenHash: 'p1' }),
        row('access_passes', { memberId: 'MEM-GONE', tokenHash: 'p2' }),
        row('orientation_requests', { id: 'ORI-KEPT', memberId: 'MEM-KEPT' }),
        row('orientation_requests', { id: 'ORI-GONE', memberId: 'MEM-GONE' }),
        row('maintenance_tickets', { id: 'TKT-KEPT', assetId: 'AST-KEPT', locationId: 'LOC-1' })
      ].join('\n'));
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      const kept = async (table: string, key = "data->>'id'") =>
        (await admin<{ key: string }>(`SELECT ${key} AS key FROM ${schema}.${table} ORDER BY 1`)).map((found) => found.key);
      expect(await kept('class_bookings')).toEqual(['BKG-KEPT']);
      expect(await kept('class_waitlist')).toEqual(['WL-KEPT']);
      expect(await kept('access_passes', "data->>'memberId'")).toEqual(['MEM-KEPT']);
      expect(await kept('orientation_requests')).toEqual(['ORI-KEPT']);
      expect(await kept('maintenance_tickets')).toEqual(['TKT-KEPT']);
      // Every reference is a deferred foreign key that includes tenant_id.
      const keys = await admin<{ name: string; deferred: boolean; columns: string }>(
        `SELECT conname AS name, condeferred AS deferred, pg_get_constraintdef(oid) AS columns FROM pg_constraint
         WHERE connamespace = $1::regnamespace AND contype = 'f' AND condeferrable ORDER BY 1`, [schema]);
      expect(keys.map((key) => key.name)).toEqual([
        'access_passes_member_fk', 'class_bookings_class_fk', 'class_bookings_member_fk', 'class_substitutions_class_fk',
        'class_substitutions_instructor_fk', 'class_substitutions_substitute_fk', 'class_waitlist_class_fk',
        'class_waitlist_member_fk', 'classes_instructor_fk', 'hygiene_logs_area_fk', 'loyalty_entries_member_fk', 'maintenance_schedules_asset_fk',
        'maintenance_tickets_asset_fk', 'orientation_requests_member_fk', 'perk_coupons_member_fk', 'perk_coupons_perk_fk',
        'pt_credit_entries_member_fk', 'pt_sessions_instructor_fk', 'pt_sessions_member_fk', 'recovery_bookings_member_fk',
        'recovery_bookings_service_fk', 'referral_codes_member_fk', 'referrals_referred_fk', 'referrals_referrer_fk', 'roaming_rules_from_fk',
        'roaming_rules_to_fk', 'wallet_passes_member_fk'
      ]);
      for (const key of keys) {
        expect(key.deferred).toBe(true);
        expect(key.columns).toMatch(/^FOREIGN KEY \(tenant_id, \w+\) REFERENCES (\w+\.)?\w+\(tenant_id, id\) DEFERRABLE INITIALLY DEFERRED$/);
      }
      await persistence.close();
    });

    it('lets members rejoin a waitlist they left before version 6, but not wait twice', async () => {
      const entry = (id: string, status: string) => ({
        id, waitlistKey: 'MEM-KEPT:CLS-KEPT', memberId: 'MEM-KEPT', classId: 'CLS-KEPT', status, position: 1, createdAt: '2026-12-01T10:00:00.000Z'
      }) as never;
      const schema = await version4(
        `INSERT INTO class_waitlist (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '${JSON.stringify(entry('WL-LEFT', 'cancelled'))}');`);
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      const { classWaitlist } = persistence.repositories;
      await classWaitlist.insert(ctx, entry('WL-AGAIN', 'waiting'));
      await expect(classWaitlist.insert(ctx, entry('WL-TWICE', 'waiting'))).rejects.toThrow(/class_waitlist_waiting_key_idx/);
      expect(await classWaitlist.count(ctx)).toBe(2);
      await persistence.close();
    });

    it('stops, applying nothing, when a maintenance ticket names an asset that does not exist', async () => {
      const schema = await version4(
        `INSERT INTO maintenance_tickets (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"id": "TKT-ORPHAN", "assetId": "AST-GONE", "locationId": "LOC-1"}');`);
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await expect(persistence.init()).rejects.toThrow(/maintenance_tickets_asset_fk/);
      expect(await admin(`SELECT max(version) AS version FROM ${schema}.schema_migrations`)).toEqual([{ version: 4 }]);
      expect(await admin(`SELECT count(*)::int AS count FROM ${schema}.maintenance_tickets`)).toEqual([{ count: 1 }]);
      await persistence.close();
    });

    it.each([
      ['no license', [], 'STARTER'],
      ['an unsigned license', [['license', { sku: 'GROWTH' }]], 'GROWTH'],
      ['a signed license, which wins over an unsigned one', [['license', { sku: 'STARTER' }], ['signed-license', { payload: { sku: 'ENTERPRISE' }, signature: 's' }]], 'ENTERPRISE'],
      ['a license for no plan', [['license', { sku: 'CUSTOM' }]], 'STARTER']
    ] as Array<[string, Array<[string, unknown]>, string]>)('gives an earlier tenant the plan of its deployment\'s license: %s', async (_label, settings, planCode) => {
      const schema = newSchema();
      await admin(`CREATE SCHEMA ${schema}; SET search_path TO ${schema};
        ${MIGRATIONS.slice(0, 8).map((migration) => migration.sql).join('\n')}
        CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
        INSERT INTO schema_migrations (version, name) SELECT n, 'earlier' FROM generate_series(1, 8) AS n;
        INSERT INTO tenants (data) VALUES ('{"id": "${ctx.tenantId}", "slug": "studio", "name": "Tenant studio", "status": "active", "createdAt": "2026-12-01T10:00:00.000Z"}');
        ${settings.map(([key, value]) => `INSERT INTO deployment_settings (key, value) VALUES ('${key}', '${JSON.stringify(value)}');`).join('\n')}`);
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      expect(await persistence.repositories.tenants.list()).toEqual([tenantRecord(ctx.tenantId, 'studio', { planCode: planCode as PlanCode })]);
      await persistence.close();
    });

    it('lets repository calls inside a unit of work join its transaction', async () => {
      const persistence = createPostgresPersistence({ connectionString: url, schema: newSchema() });
      await persistence.init();
      const { members, tenants } = persistence.repositories;
      await tenants.insert(tenantRecord(ctx.tenantId, 'studio'));
      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        expect(tx).toBe(persistence.repositories);
        await members.insert(ctx, { id: 'MEM-JOINED' } as never);
        // Visible inside the transaction...
        expect(await members.findById(ctx, 'MEM-JOINED')).toEqual({ id: 'MEM-JOINED' });
        throw new Error('work failed');
      })).rejects.toThrow('work failed');
      // ...and rolled back with it.
      expect(await members.count(ctx)).toBe(0);
      await persistence.close();
    });


    it('rejects a tenant id that is not a UUID instead of reading another tenant', async () => {
      const persistence = createPostgresPersistence({ connectionString: url, schema: newSchema() });
      await persistence.init();
      await expect(persistence.repositories.members.list({ ...ctx, tenantId: 'not-a-uuid' })).rejects.toThrow(/uuid/);
      await persistence.close();
    });

    it('survives losing an idle connection', async () => {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      const errors = vi.spyOn(log, 'error').mockImplementation(() => {});
      const terminated = await admin(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1',
        [`gym-studio-api:${schema}`]
      );
      expect(terminated).toHaveLength(1);
      await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('PostgreSQL connection lost', expect.any(Error)));
      errors.mockRestore();
      // The pool replaces the lost connection.
      expect(await persistence.repositories.members.count(ctx)).toBe(0);
      await persistence.close();
    });
  });

  describe('row-level security', () => {
    const tenantB: TenantContext = { ...ctx, tenantId: '00000000-0000-4000-8000-0000000000b2' };

    /** A migrated store with tenants A (ctx) and B, each holding one member. */
    async function storeWithTwoTenants(connectionString = url!) {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString, schema });
      await persistence.init();
      const { tenants, members } = persistence.repositories;
      for (const [tenant, slug] of [[ctx, 'tenant-a'], [tenantB, 'tenant-b']] as const) {
        await tenants.insert(tenantRecord(tenant.tenantId, slug));
      }
      await members.insert(ctx, { id: 'MEM-A' } as never);
      await members.insert(tenantB, { id: 'MEM-B' } as never);
      return { schema, persistence };
    }

    /**
     * A login that owns the tables it creates but is not a superuser, set up as a DBA would: it may create
     * schemas and is granted the runtime role. A superuser start comes first, so the shared role exists (as it
     * would after the first deployment).
     */
    async function createOwner() {
      const setup = createPostgresPersistence({ connectionString: url!, schema: newSchema() });
      await setup.init();
      await setup.close();
      const owner = `test_owner_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const ownerUrl = new URL(url!);
      ownerUrl.username = owner;
      ownerUrl.password = 'owner-password';
      await admin(`CREATE ROLE ${owner} LOGIN PASSWORD 'owner-password'; GRANT CREATE ON DATABASE ${ownerUrl.pathname.slice(1)} TO ${owner}; GRANT ${APP_ROLE} TO ${owner}`);
      return { owner, ownerUrl, dropOwner: () => admin(`DROP OWNED BY ${owner}; DROP ROLE ${owner}`) };
    }

    /** Runs one statement as the runtime role, with app.tenant_id set to `tenantId` (or unset), and rolls it back. */
    async function asRuntimeRole(schema: string, tenantId: string | null, sql: string) {
      const client = new pg.Client({ connectionString: url, options: `-c search_path=${schema}` });
      await client.connect();
      try {
        await client.query(`BEGIN; SET LOCAL ROLE ${APP_ROLE}`);
        if (tenantId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
        return await client.query(sql);
      } finally {
        await client.query('ROLLBACK');
        await client.end();
      }
    }

    it('forces it on every tenant-owned table, and grants the runtime role only the tables it uses', async () => {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      const tables = await admin<{ name: string; tenant_owned: boolean; enabled: boolean; forced: boolean; granted: boolean[] }>(
        `SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
           EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS tenant_owned,
           ARRAY[has_table_privilege($2, c.oid, 'SELECT'), has_table_privilege($2, c.oid, 'INSERT'),
                 has_table_privilege($2, c.oid, 'UPDATE'), has_table_privilege($2, c.oid, 'DELETE')] AS granted
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relkind = 'r' ORDER BY c.relname`,
        [schema, APP_ROLE]
      );
      const tenantOwned = tables.filter((table) => table.tenant_owned);
      // Export (#39) and removal (#33, #40) cover every tenant-owned table, including any a later migration adds.
      expect(Object.values(COLLECTION_TABLES).sort()).toEqual(tenantOwned.map((table) => table.name));
      expect([...TENANT_TABLES_IN_DELETE_ORDER].sort()).toEqual(tenantOwned.map((table) => table.name));
      expect(tenantOwned.map((table) => table.name)).toEqual([
        'access_passes', 'class_bookings', 'class_substitutions', 'class_waitlist', 'classes', 'enrollments', 'facility_assets',
        'hygiene_areas', 'hygiene_logs', 'instructors', 'locations', 'loyalty_entries', 'maintenance_schedules', 'maintenance_tickets', 'member_payments', 'members',
        'network_agreements', 'network_visits', 'notifications', 'orientation_requests', 'orientation_slots', 'partner_waivers', 'perk_coupons', 'perks', 'pt_credit_entries', 'pt_sessions', 'recovery_bookings', 'recovery_services',
        'referral_codes', 'referrals', 'roaming_rules', 'rooms', 'tenant_invites', 'tenant_sessions',
        'tenant_settings', 'tenant_users', 'wallet_passes'
      ]);
      // Every table the repositories use, including any a later migration adds, follows the rules: all four
      // statements, except on the platform tables, which get only the ones the adapter runs.
      const LIMITED: Record<string, boolean[]> = {
        // Read only, so an API that does not migrate can check the schema is current (#42).
        schema_migrations: [true, false, false, false],
        job_runs: [true, true, true, false],
        platform_users: [true, true, true, false],
        platform_sessions: [true, true, false, true],
        platform_audit_events: [true, true, false, false],
        plans: [true, false, true, false]
      };
      for (const table of tables) {
        expect(table, table.name).toMatchObject({
          enabled: table.tenant_owned,
          forced: table.tenant_owned,
          granted: LIMITED[table.name] ?? [true, true, true, true]
        });
      }
      const policies = await admin<{ tablename: string; qual: string; with_check: string }>(
        'SELECT tablename, qual, with_check FROM pg_policies WHERE schemaname = $1', [schema]);
      expect(policies.map((policy) => policy.tablename).sort()).toEqual(tenantOwned.map((table) => table.name));
      for (const policy of policies) {
        expect(policy.qual).toBe("(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)");
        expect(policy.with_check).toBe(policy.qual);
      }
      await persistence.close();
    });

    it('lets the runtime role add audit events, but never change or remove one', async () => {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      await persistence.repositories.platformAudit.insert(auditEvent({ action: 'tenant.viewed', outcome: 'denied', actorPlatformUserId: 'PLU-1' }));
      for (const sql of ["UPDATE platform_audit_events SET data = '{}'", 'DELETE FROM platform_audit_events', 'TRUNCATE platform_audit_events']) {
        await expect(asRuntimeRole(schema, null, sql), sql).rejects.toThrow(/permission denied/);
      }
      expect(await persistence.repositories.platformAudit.list({ limit: 10 })).toHaveLength(1);
      await persistence.close();
    });

    it('runs as a role that cannot sign in, owns nothing, and cannot bypass it', async () => {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      expect(await admin('SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1', [APP_ROLE]))
        .toEqual([{ rolcanlogin: false, rolsuper: false, rolbypassrls: false }]);
      expect(await admin(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND pg_get_userbyid(c.relowner) = $2`, [schema, APP_ROLE])).toEqual([]);
      await persistence.close();
    });

    it('lets a session see and change only the rows of the tenant in app.tenant_id', async () => {
      const { schema, persistence } = await storeWithTwoTenants();
      const ids = async (tenantId: string | null) =>
        (await asRuntimeRole(schema, tenantId, "SELECT data->>'id' AS id FROM members")).rows.map((row) => row.id);
      expect(await ids(tenantB.tenantId)).toEqual(['MEM-B']);
      expect(await ids(ctx.tenantId)).toEqual(['MEM-A']);
      // Without a tenant, no tenant's rows.
      expect(await ids(null)).toEqual([]);

      // Tenant B's session can neither change nor remove tenant A's rows, even when the statement names them...
      expect((await asRuntimeRole(schema, tenantB.tenantId, `UPDATE members SET data = data || '{"name": "x"}' WHERE id = 'MEM-A'`)).rowCount).toBe(0);
      expect((await asRuntimeRole(schema, tenantB.tenantId, `DELETE FROM members WHERE tenant_id = '${ctx.tenantId}'`)).rowCount).toBe(0);
      // ...nor write rows for tenant A, or move its own rows to tenant A.
      await expect(asRuntimeRole(schema, tenantB.tenantId, `INSERT INTO members (tenant_id, data) VALUES ('${ctx.tenantId}', '{"id": "MEM-X"}')`))
        .rejects.toThrow(/row-level security/);
      await expect(asRuntimeRole(schema, tenantB.tenantId, `UPDATE members SET tenant_id = '${ctx.tenantId}' WHERE id = 'MEM-B'`))
        .rejects.toThrow(/row-level security/);
      // The migration record can be read, never changed.
      await expect(asRuntimeRole(schema, tenantB.tenantId, "INSERT INTO schema_migrations (version, name) VALUES (999, 'x')")).rejects.toThrow(/permission denied/);

      expect(await admin(`SELECT data->>'id' AS id FROM ${schema}.members ORDER BY 1`)).toEqual([{ id: 'MEM-A' }, { id: 'MEM-B' }]);
      await persistence.close();
    });

    it('applies to the adapter\'s own statements, inside and outside units of work', async () => {
      const { schema, persistence } = await storeWithTwoTenants();
      const { members } = persistence.repositories;
      // A policy that admits nothing: only row-level security can now hide rows the tenant filter would return.
      await admin(`ALTER POLICY tenant_isolation ON ${schema}.members USING (false) WITH CHECK (false)`);
      expect(await members.list(ctx)).toEqual([]);
      expect(await members.findById(ctx, 'MEM-A')).toBeNull();
      expect(await persistence.unitOfWork.run(ctx, (tx) => tx.members.count(ctx))).toBe(0);
      await expect(members.insert(ctx, { id: 'MEM-NEW' } as never)).rejects.toThrow(/row-level security/);
      await expect(persistence.unitOfWork.run(ctx, (tx) => tx.members.insert(ctx, { id: 'MEM-NEW' } as never)))
        .rejects.toThrow(/row-level security/);
      // Platform tables have no tenant policy and stay usable.
      expect(await persistence.repositories.tenants.list()).toHaveLength(2);
      expect(await admin(`SELECT count(*)::int AS count FROM ${schema}.members`)).toEqual([{ count: 2 }]);
      await persistence.close();
    });

    it('works, and binds the tables\' owner too, when the connecting user is not a superuser', async () => {
      const { owner, ownerUrl, dropOwner } = await createOwner();
      try {
        const { schema, persistence } = await storeWithTwoTenants(ownerUrl.toString());
        expect(await persistence.repositories.members.list(tenantB)).toEqual([{ id: 'MEM-B' }]);
        expect(await admin(`SELECT DISTINCT pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relkind = 'r'`, [schema])).toEqual([{ owner }]);
        // The owner itself, without switching roles and without a tenant, sees no tenant's rows (FORCE).
        const client = new pg.Client({ connectionString: ownerUrl.toString(), options: `-c search_path=${schema}` });
        await client.connect();
        expect((await client.query('SELECT count(*)::int AS count FROM members')).rows).toEqual([{ count: 0 }]);
        await client.end();
        await persistence.close();
        await dropSchemas([schema]);
      } finally {
        await dropOwner();
      }
    });

    it('serves through a runtime login that owns nothing, once the release step has migrated as the owner (#42)', async () => {
      const { ownerUrl, dropOwner } = await createOwner();
      const runtime = `test_runtime_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const runtimeUrl = new URL(url!);
      runtimeUrl.username = runtime;
      runtimeUrl.password = 'runtime-password';
      await admin(`CREATE ROLE ${runtime} LOGIN PASSWORD 'runtime-password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS IN ROLE ${APP_ROLE}`);
      try {
        const schema = newSchema();
        const release = createPostgresPersistence({ connectionString: ownerUrl.toString(), schema });
        await release.init();
        await release.close();
        const app = createPostgresPersistence({ connectionString: runtimeUrl.toString(), schema });
        await prepareSchema(app, false);
        await app.repositories.tenants.insert(tenantRecord(ctx.tenantId, 'studio'));
        await app.repositories.members.insert(ctx, { id: 'MEM-RUNTIME' } as never);
        expect(await app.repositories.members.count(ctx)).toBe(1);
        await app.close();
        // It cannot change the schema.
        const client = new pg.Client({ connectionString: runtimeUrl.toString(), options: `-c search_path=${schema}` });
        await client.connect();
        await expect(client.query('CREATE TABLE intruder (id integer)')).rejects.toThrow(/permission denied/);
        await client.end();
      } finally {
        await admin(`DROP OWNED BY ${runtime}; DROP ROLE ${runtime}`);
        await dropOwner();
      }
    });

    it('moves a version 3 studio into a profile and a main location, even for an owner that is not a superuser', async () => {
      const { ownerUrl, dropOwner } = await createOwner();
      const schema = newSchema();
      const studioA = {
        name: 'Studio A', tagline: 'Strong', address: '1 Main Street', cityStateZip: 'Anytown, ST 00000', phone: '555-0100',
        email: 'a@example.test', hours: { weekdays: '6-22', saturday: '8-20', sunday: 'closed' }, classes: [{ id: 'CLS-1' }]
      };
      const tenantRow = (id: string, slug: string) =>
        `INSERT INTO tenants (data) VALUES ('${JSON.stringify({ id, slug, name: slug, status: 'active', createdAt: '2026-12-01T10:00:00.000Z' })}');`;
      try {
        // A version 3 database, built and filled by the owner. FORCE binds it, so it names each tenant first.
        const client = new pg.Client({ connectionString: ownerUrl.toString() });
        await client.connect();
        await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema};
          ${MIGRATIONS.slice(0, 3).map((migration) => migration.sql).join('\n')}
          CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
          INSERT INTO schema_migrations (version, name) VALUES (1, 'initial schema'), (2, 'tenants'), (3, 'row-level security');
          ${tenantRow(ctx.tenantId, 'tenant-a')} ${tenantRow(tenantB.tenantId, 'tenant-b')}
          SET app.tenant_id = '${ctx.tenantId}';
          INSERT INTO studios (tenant_id, data) VALUES ('${ctx.tenantId}', '${JSON.stringify(studioA)}');
          INSERT INTO studios (tenant_id, data) VALUES ('${ctx.tenantId}', '{"name": "A later, second studio row"}');
          INSERT INTO tenant_settings (tenant_id, key, value) VALUES ('${ctx.tenantId}', 'branding', '{"name": "Brand A"}');
          INSERT INTO classes (tenant_id, data) VALUES ('${ctx.tenantId}', '{"id": "CLS-1", "name": "Spin"}');
          INSERT INTO facility_assets (tenant_id, data) VALUES ('${ctx.tenantId}', '{"id": "AST-1", "tagCode": "T-1"}');
          INSERT INTO maintenance_tickets (tenant_id, data) VALUES ('${ctx.tenantId}', '{"id": "TKT-1", "assetId": "AST-1"}');
          SET app.tenant_id = '${tenantB.tenantId}';
          INSERT INTO classes (tenant_id, data) VALUES ('${tenantB.tenantId}', '{"id": "CLS-B", "name": "Yoga"}');`);
        await client.end();

        const persistence = createPostgresPersistence({ connectionString: ownerUrl.toString(), schema });
        await persistence.init();
        const repos = persistence.repositories;

        // Tenant A: the first studio row becomes the profile plus the main location; its records name that location.
        expect(await getStudio(ctx, repos)).toEqual(studioA);
        const [mainA, ...othersA] = await repos.locations.list(ctx);
        expect(othersA).toEqual([]);
        expect(mainA).toEqual({
          id: expect.stringMatching(/^LOC-[0-9a-f-]{36}$/), name: 'Main location', timezone: 'Asia/Kolkata', createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          address: studioA.address, cityStateZip: studioA.cityStateZip, phone: studioA.phone, email: studioA.email, hours: studioA.hours
        });
        expect(await repos.settings.getStudioProfile(ctx)).toEqual({ name: 'Studio A', tagline: 'Strong', classes: [{ id: 'CLS-1' }] });
        expect(await repos.settings.getBranding(ctx)).toEqual({ name: 'Brand A' });
        expect(await repos.classes.findById(ctx, 'CLS-1')).toEqual({ id: 'CLS-1', name: 'Spin', locationId: mainA.id });
        expect(await repos.facilityAssets.findById(ctx, 'AST-1')).toEqual({ id: 'AST-1', tagCode: 'T-1', locationId: mainA.id });
        expect(await repos.maintenanceTickets.findById(ctx, 'TKT-1')).toEqual({ id: 'TKT-1', assetId: 'AST-1', locationId: mainA.id });

        // Tenant B had a class but no studio: a bare main location, and no studio record.
        const [mainB] = await repos.locations.list(tenantB);
        expect(mainB).toEqual({ id: expect.stringMatching(/^LOC-/), name: 'Main location', timezone: 'Asia/Kolkata', createdAt: expect.any(String) });
        expect(await getStudio(tenantB, repos)).toBeNull();
        expect(await repos.classes.findById(tenantB, 'CLS-B')).toEqual({ id: 'CLS-B', name: 'Yoga', locationId: mainB.id });

        // The studios table is gone, and FORCE is back on every table the migration lifted it from.
        expect(await admin<{ name: string; forced: boolean }>(
          `SELECT c.relname AS name, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relname IN ('studios', 'tenant_settings', 'locations', 'classes', 'facility_assets', 'maintenance_tickets')
           ORDER BY 1`, [schema])).toEqual(
          ['classes', 'facility_assets', 'locations', 'maintenance_tickets', 'tenant_settings'].map((name) => ({ name, forced: true })));
        await persistence.close();
        await dropSchemas([schema]);
      } finally {
        await dropOwner();
      }
    });

    it('reads times, instructors, and rooms from the text of stored classes, even for an owner that is not a superuser', async () => {
      const { ownerUrl, dropOwner } = await createOwner();
      const schema = newSchema();
      const stored = (id: string, overrides: object) => ({
        id, name: id, category: 'Yoga', trainer: 'Asha Rao', time: '07:00 AM - 07:50 AM', days: ['Mon', 'Wed'], room: 'Studio A', locationId: 'LOC-1', ...overrides
      });
      const insert = (table: string, tenantId: string, data: object) =>
        `INSERT INTO ${table} (tenant_id, data) VALUES ('${tenantId}', '${JSON.stringify(data)}');`;
      const before = MIGRATIONS.slice(0, 6);
      try {
        const client = new pg.Client({ connectionString: ownerUrl.toString() });
        await client.connect();
        await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema};
          ${before.map((migration) => migration.sql).join('\n')}
          CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
          ${before.map(({ version, name }) => `INSERT INTO schema_migrations (version, name) VALUES (${version}, '${name}');`).join('\n')}
          ${[ctx, tenantB].map(({ tenantId }, index) => `
            INSERT INTO tenants (data) VALUES ('${JSON.stringify({ id: tenantId, slug: `t-${index}`, name: 'T', status: 'active', createdAt: '2026-12-01T10:00:00.000Z' })}');
            SET app.tenant_id = '${tenantId}';
            ${insert('locations', tenantId, { id: 'LOC-1', name: 'Main', createdAt: '2026-12-01T10:00:00.000Z' })}
            ${insert('classes', tenantId, stored('CLS-1', {}))}`).join('\n')}
          SET app.tenant_id = '${ctx.tenantId}';
          ${[
            stored('CLS-2', { category: 'Pilates', time: '07:30 AM - 08:30 AM', days: ['Wed'], room: ' studio a ', trainer: 'Jordan Cruz ' }),
            stored('CLS-3', { category: 'Pilates', time: '11:00 PM - 12:00 AM' }),
            stored('CLS-4', { time: '12:15 PM - 1:00 PM', room: 'Loft' }),
            stored('CLS-5', { time: '11:30 PM - 12:30 AM', trainer: ' ', room: '' }),
            stored('CLS-6', { time: 'Mornings', category: undefined, trainer: 'Sam Okafor' })
          ].map((cls) => insert('classes', ctx.tenantId, cls)).join('\n')}
          ${insert('members', ctx.tenantId, { id: 'MEM-1' })}
          ${insert('class_bookings', ctx.tenantId, { id: 'BKG-1', bookingKey: 'k', memberId: 'MEM-1', classId: 'CLS-2' })}`);
        await client.end();

        const persistence = createPostgresPersistence({ connectionString: ownerUrl.toString(), schema });
        await persistence.init();
        const repos = persistence.repositories;
        const classes = new Map((await repos.classes.list(ctx)).map((cls) => [cls.id, cls]));
        const times = [...classes.values()].sort((a, b) => a.id.localeCompare(b.id)).map((cls) => [cls.id, cls.startTime, cls.durationMinutes]);
        expect(times).toEqual([
          ['CLS-1', '07:00', 50], ['CLS-2', '07:30', 60], ['CLS-3', '23:00', 60], ['CLS-4', '12:15', 45],
          // Past midnight, or not a time: left for staff to set.
          ['CLS-5', undefined, undefined], ['CLS-6', undefined, undefined]
        ]);

        const instructors = await repos.instructors.list(ctx);
        const named = (name: string) => instructors.find((found) => found.name === name)!;
        expect(instructors).toHaveLength(3);
        expect(named('Asha Rao')).toEqual({
          id: expect.stringMatching(/^INS-[0-9a-f-]{36}$/), name: 'Asha Rao', specialties: ['Yoga', 'Pilates'].sort(), active: true,
          createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
        });
        expect(named('Sam Okafor').specialties).toEqual([]);
        expect(classes.get('CLS-2')!.instructorId).toBe(named('Jordan Cruz').id);
        expect(classes.get('CLS-5')).not.toHaveProperty('instructorId');

        const rooms = await repos.rooms.list(ctx);
        expect(rooms.map((found) => found.name).sort()).toEqual(['Loft', expect.stringMatching(/^studio a$/i)]);
        const studioA = rooms.find((found) => found.name !== 'Loft')!;
        expect(studioA).toMatchObject({ id: expect.stringMatching(/^ROOM-/), locationId: 'LOC-1', active: true });
        expect(['CLS-1', 'CLS-3', 'CLS-6'].map((id) => classes.get(id)!.roomId)).toEqual([studioA.id, studioA.id, studioA.id]);
        // CLS-2 overlapped CLS-1: it keeps its text and its booking, and reserves no room.
        expect(classes.get('CLS-2')).toMatchObject({ room: ' studio a ' });
        expect(classes.get('CLS-2')).not.toHaveProperty('roomId');
        expect(classes.get('CLS-5')).not.toHaveProperty('roomId');
        expect(await repos.classBookings.count(ctx)).toBe(1);
        // The other tenant has a room and an instructor of its own.
        expect(await repos.rooms.list(tenantB)).toHaveLength(1);
        expect((await repos.rooms.list(tenantB))[0].id).not.toBe(studioA.id);
        expect(await repos.instructors.list(tenantB)).toHaveLength(1);
        await persistence.close();
        await dropSchemas([schema]);
      } finally {
        await dropOwner();
      }
    });

    it('refuses a tenant id that is not a UUID before it reaches SQL', async () => {
      const persistence = createPostgresPersistence({ connectionString: url, schema: newSchema() });
      await persistence.init();
      const injected = { ...ctx, tenantId: "x'; RESET ROLE; SELECT '" };
      await expect(persistence.repositories.members.list(injected)).rejects.toThrow('Tenant id must be a uuid');
      await expect(persistence.unitOfWork.run(injected, async () => 'never')).rejects.toThrow('Tenant id must be a uuid');
      await persistence.close();
    });
  });
}
