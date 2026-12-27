// Versioned schema migrations of the PostgreSQL adapter, applied in order by init() and recorded in
// schema_migrations. They are SQL kept in a TypeScript module, so they ship inside the compiled adapter
// (dist/ and the container image) without a copy step.
//
// Rules: never edit or reorder a migration that has been merged; add a new one with the next version.
// Every migration runs in the same transaction as the others that are pending, so a failure applies none.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

// 0001: one table per collection (docs/solution-architecture.md §7.5).
// - Every tenant-owned table starts with tenant_id. Migration 2 adds the tenants table and the foreign
//   keys to it.
// - `data` holds the whole domain record as JSONB, exactly as the ports pass it. The columns that keys,
//   constraints, and lookups need are generated from it, so the record is the one source of truth.
// - Unique keys are per tenant: they all lead with tenant_id.
const INITIAL_SCHEMA = `
CREATE TABLE members (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);

-- The studio profile has no id of its own; 6.3 replaces it with tenants and locations.
CREATE TABLE studios (
  row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL
);
CREATE INDEX studios_tenant_idx ON studios (tenant_id, row_id);

CREATE TABLE classes (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE class_bookings (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  booking_key text GENERATED ALWAYS AS (data->>'bookingKey') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, booking_key)
);
CREATE INDEX class_bookings_member_idx ON class_bookings (tenant_id, member_id);

CREATE TABLE class_waitlist (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  waitlist_key text GENERATED ALWAYS AS (data->>'waitlistKey') STORED,
  class_id text GENERATED ALWAYS AS (data->>'classId') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, waitlist_key)
);
CREATE INDEX class_waitlist_class_idx ON class_waitlist (tenant_id, class_id);
CREATE INDEX class_waitlist_member_idx ON class_waitlist (tenant_id, member_id);

CREATE TABLE enrollments (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, member_id)
);

CREATE TABLE tenant_users (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  email text GENERATED ALWAYS AS (data->>'email') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, email)
);
CREATE INDEX tenant_users_member_idx ON tenant_users (tenant_id, member_id);

CREATE TABLE tenant_sessions (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  token_hash text GENERATED ALWAYS AS (data->>'tokenHash') STORED,
  user_id text GENERATED ALWAYS AS (data->>'userId') STORED,
  PRIMARY KEY (tenant_id, token_hash)
);
CREATE INDEX tenant_sessions_user_idx ON tenant_sessions (tenant_id, user_id);

-- Per-tenant settings and secrets, one row per key (branding, the access-pass signing key).
CREATE TABLE tenant_settings (
  tenant_id uuid NOT NULL,
  key text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (tenant_id, key)
);

-- Deployment-wide state of the retired license model; removed with the license code in milestone 6.6.
CREATE TABLE deployment_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  imported_at timestamptz
);

-- One current pass per member.
CREATE TABLE access_passes (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, member_id)
);

CREATE TABLE facility_assets (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  tag_code text GENERATED ALWAYS AS (data->>'tagCode') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, tag_code)
);

CREATE TABLE maintenance_tickets (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  asset_id text GENERATED ALWAYS AS (data->>'assetId') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX maintenance_tickets_asset_idx ON maintenance_tickets (tenant_id, asset_id);

CREATE TABLE orientation_requests (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX orientation_requests_member_idx ON orientation_requests (tenant_id, member_id);
`;

// 0002: the tenants table (milestone 6.3). A platform table: not tenant-owned, metadata only.
// - Every tenant-owned table gets a foreign key to it, so no row can belong to a tenant that does not exist.
// - Rows written before this migration belong to tenants that were never recorded (in practice only the
//   default tenant, 00000000-0000-4000-8000-000000000001); each of them gets a tenant row first.
// The table list is the set of tenant-owned tables at versions 2 and 3; it must not change.
const TENANT_OWNED_AT_V2 = [
  'members', 'studios', 'classes', 'class_bookings', 'class_waitlist', 'enrollments', 'tenant_users',
  'tenant_sessions', 'tenant_settings', 'access_passes', 'facility_assets', 'maintenance_tickets', 'orientation_requests'
];
const TENANTS = `
CREATE TABLE tenants (
  data jsonb NOT NULL,
  id uuid GENERATED ALWAYS AS ((data->>'id')::uuid) STORED,
  slug text GENERATED ALWAYS AS (data->>'slug') STORED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (slug)
);

INSERT INTO tenants (data)
SELECT jsonb_build_object(
  'id', tenant_id::text,
  'slug', CASE WHEN tenant_id = '00000000-0000-4000-8000-000000000001' THEN 'studio'
               ELSE 'tenant-' || replace(tenant_id::text, '-', '') END,
  'name', CASE WHEN tenant_id = '00000000-0000-4000-8000-000000000001' THEN 'Default studio'
               ELSE 'Tenant ' || tenant_id::text END,
  'status', 'active',
  'createdAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
)
FROM (${TENANT_OWNED_AT_V2.map((table) => `SELECT tenant_id FROM ${table}`).join(' UNION ')}) AS existing;

${TENANT_OWNED_AT_V2.map((table) =>
  `ALTER TABLE ${table} ADD CONSTRAINT ${table}_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants (id);`).join('\n')}
`;

// 0003: row-level security (milestone 6.3 step (b)), a second isolation layer behind the repositories'
// tenant filters (docs/solution-architecture.md §7.4).
// - APP_ROLE is a NOLOGIN role that owns no tables and lacks BYPASSRLS. The adapter switches to it at the
//   start of every transaction (SET LOCAL ROLE), so RLS applies even when DATABASE_URL names a superuser or
//   the tables' owner. Role names are cluster-wide and schemas share it: it is created only when missing,
//   and a concurrent creator (another schema migrating at the same moment) is tolerated. A connecting user
//   that cannot switch to the role yet is granted it; that needs a superuser or CREATEROLE (and, from
//   PostgreSQL 16, ADMIN on a role someone else created), or a DBA who granted the role beforehand.
// - Every tenant-owned table gets ENABLE and FORCE ROW LEVEL SECURITY and a policy that admits only the rows
//   of the tenant in app.tenant_id, which the adapter sets per transaction. With app.tenant_id unset or
//   empty, no tenant row can be read or written.
// - The role can read and write the tables the repositories use, and not schema_migrations.
// From version 3 on, a migration that adds a table grants it to APP_ROLE and, when it is tenant-owned, also
// enables and forces RLS with the same policy (the adapter tests check every table). Migrations run as the
// connecting user; FORCE applies RLS to the tables' owner too (superusers excepted), so a later migration
// that rewrites tenant rows must set app.tenant_id for each tenant or lift FORCE while it runs.
export const APP_ROLE = 'gym_studio_app';
const TENANT_OWNED_AT_V3 = TENANT_OWNED_AT_V2;
const IS_CURRENT_TENANT = `tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const ROW_LEVEL_SECURITY = `
DO $$
DECLARE
  can_switch boolean;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
    BEGIN
      CREATE ROLE ${APP_ROLE} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN
      NULL; -- created by another schema's migration in the meantime
    END;
  END IF;
  -- Always true for a superuser. From PostgreSQL 16 on, membership alone does not allow SET ROLE.
  IF current_setting('server_version_num')::int >= 160000 THEN
    can_switch := pg_has_role(current_user, '${APP_ROLE}', 'SET');
  ELSE
    can_switch := pg_has_role(current_user, '${APP_ROLE}', 'MEMBER');
  END IF;
  IF NOT can_switch THEN
    EXECUTE format('GRANT ${APP_ROLE} TO %I', current_user);
  END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO ${APP_ROLE}', current_schema());
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON ${[...TENANT_OWNED_AT_V3, 'tenants', 'deployment_settings'].join(', ')} TO ${APP_ROLE};
GRANT USAGE ON SEQUENCE studios_row_id_seq TO ${APP_ROLE};

${TENANT_OWNED_AT_V3.map((table) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ${table} USING (${IS_CURRENT_TENANT}) WITH CHECK (${IS_CURRENT_TENANT});`).join('\n')}
`;

// 0004: locations and the studio split (milestone 6.3 step (c)).
// - locations: the tenant's sites, tenant-owned (grants, RLS, and the policy, as migration 3 requires). The
//   tenant-owned tables are now those of version 3 without studios, plus locations.
// - The single studio record of each tenant becomes its main location (the address, contact details, and
//   hours: LOCATION_FIELDS in persistence.ts) plus a studio profile in tenant_settings (everything else).
//   A tenant with classes, assets, or tickets but no studio record gets a main location too.
// - Classes, facility assets, and maintenance tickets name their location (data.locationId, filled with the
//   main location for existing rows): a NOT NULL column with a foreign key that includes tenant_id, so a row
//   cannot name another tenant's location.
// - The studios table is dropped.
// FORCE would hide every row from a table owner that is not a superuser, so it is lifted while rows move and
// restored before the migration commits (migrations run in one transaction).
const LOCATED = ['classes', 'facility_assets', 'maintenance_tickets'];
const MOVED = ['studios', 'tenant_settings', 'locations', ...LOCATED];
const LOCATION_FIELD_NAMES = `'address', 'cityStateZip', 'phone', 'email', 'hours'`;
const LOCATIONS = `
CREATE TABLE locations (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON locations TO ${APP_ROLE};
ALTER TABLE locations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON locations USING (${IS_CURRENT_TENANT}) WITH CHECK (${IS_CURRENT_TENANT});

${MOVED.map((table) => `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`).join('\n')}

INSERT INTO locations (tenant_id, data)
SELECT owners.tenant_id,
  jsonb_build_object(
    'id', 'LOC-' || gen_random_uuid(),
    'name', 'Main location',
    'createdAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ) || COALESCE((SELECT jsonb_object_agg(field.key, field.value) FROM jsonb_each(studio.data) AS field
                 WHERE field.key IN (${LOCATION_FIELD_NAMES})), '{}'::jsonb)
FROM (${['studios', ...LOCATED].map((table) => `SELECT tenant_id FROM ${table}`).join(' UNION ')}) AS owners
LEFT JOIN LATERAL (
  SELECT data FROM studios WHERE studios.tenant_id = owners.tenant_id ORDER BY row_id LIMIT 1
) AS studio ON true;

INSERT INTO tenant_settings (tenant_id, key, value)
SELECT DISTINCT ON (tenant_id) tenant_id, 'studio-profile', data - ARRAY[${LOCATION_FIELD_NAMES}]
FROM studios ORDER BY tenant_id, row_id
ON CONFLICT (tenant_id, key) DO NOTHING;

${LOCATED.map((table) => `UPDATE ${table} SET data = ${table}.data || jsonb_build_object('locationId', locations.id)
FROM locations WHERE locations.tenant_id = ${table}.tenant_id;
ALTER TABLE ${table} ADD COLUMN location_id text GENERATED ALWAYS AS (data->>'locationId') STORED NOT NULL;
ALTER TABLE ${table} ADD CONSTRAINT ${table}_location_fk FOREIGN KEY (tenant_id, location_id) REFERENCES locations (tenant_id, id);
CREATE INDEX ${table}_location_idx ON ${table} (tenant_id, location_id);`).join('\n')}

DROP TABLE studios;

${MOVED.filter((table) => table !== 'studios').map((table) => `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`).join('\n')}
`;

// 0005: references between tenant-owned records (milestone 6.3, issue #12). Each foreign key includes
// tenant_id, so a record can only name a record of its own tenant:
// - class_bookings → members and classes (a new generated class_id column); class_waitlist → members and
//   classes; access_passes and orientation_requests → members; maintenance_tickets → facility_assets.
// - DEFERRABLE INITIALLY DEFERRED: checked when the transaction commits, so a unit of work may delete a member
//   before its bookings, or a demo reset may replace classes before clearing their bookings.
// - Rows that already name a missing member or class (left behind by member deletions before this version)
//   are deleted first: bookings, waitlist entries, access passes, and orientation requests of members that no
//   longer exist cannot be used. Tickets are maintenance history and are never deleted here; one that names
//   a missing asset makes the migration fail.
// - Enrollments and member accounts get no foreign key to members: member deletion keeps them on purpose.
// FORCE is lifted on the tables rows are deleted from while that runs, as in migration 4.
const REFERENCES: ReadonlyArray<readonly [table: string, column: string, parent: string]> = [
  ['class_bookings', 'member_id', 'members'],
  ['class_bookings', 'class_id', 'classes'],
  ['class_waitlist', 'member_id', 'members'],
  ['class_waitlist', 'class_id', 'classes'],
  ['access_passes', 'member_id', 'members'],
  ['orientation_requests', 'member_id', 'members'],
  ['maintenance_tickets', 'asset_id', 'facility_assets']
];
const PRUNED = ['class_bookings', 'class_waitlist', 'access_passes', 'orientation_requests'];
const references = (table: string) => REFERENCES.filter(([child, , parent]) => child === table && parent !== 'facility_assets');
const RECORD_REFERENCES = `
ALTER TABLE class_bookings ADD COLUMN class_id text GENERATED ALWAYS AS (data->>'classId') STORED;
CREATE INDEX class_bookings_class_idx ON class_bookings (tenant_id, class_id);

${PRUNED.map((table) => `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`).join('\n')}
${PRUNED.map((table) => `DELETE FROM ${table} AS child WHERE ${references(table).map(([, column, parent]) =>
  `NOT EXISTS (SELECT FROM ${parent} WHERE ${parent}.tenant_id = child.tenant_id AND ${parent}.id = child.${column})`).join(' OR ')};`).join('\n')}
${PRUNED.map((table) => `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`).join('\n')}

${REFERENCES.map(([table, column, parent]) => `ALTER TABLE ${table} ADD CONSTRAINT ${table}_${column.replace('_id', '')}_fk
  FOREIGN KEY (tenant_id, ${column}) REFERENCES ${parent} (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;`).join('\n')}
`;

// 0006: a member can rejoin a class waitlist (issue #57). waitlist_key was unique over every entry, so one that
// was cancelled or promoted kept the member off the list for good. Only waiting entries are unique now.
const WAITLIST_REJOIN = `
ALTER TABLE class_waitlist DROP CONSTRAINT class_waitlist_tenant_id_waitlist_key_key;
CREATE UNIQUE INDEX class_waitlist_waiting_key_idx ON class_waitlist (tenant_id, waitlist_key) WHERE data->>'status' = 'waiting';
`;

// 0007: the vendor's accounts and sessions (milestone 6.4, issue #18). Platform tables: they hold no tenant rows, so
// they have no tenant_id and no row-level security. The runtime role gets only the statements the adapter uses:
// accounts are disabled, never deleted (audit events name them), and a session is never changed.
const PLATFORM_USERS = `
CREATE TABLE platform_users (
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  email text GENERATED ALWAYS AS (data->>'email') STORED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (email)
);

CREATE TABLE platform_sessions (
  data jsonb NOT NULL,
  token_hash text GENERATED ALWAYS AS (data->>'tokenHash') STORED,
  user_id text GENERATED ALWAYS AS (data->>'userId') STORED NOT NULL,
  PRIMARY KEY (token_hash)
);
CREATE INDEX platform_sessions_user_idx ON platform_sessions (user_id);

GRANT SELECT, INSERT, UPDATE ON platform_users TO ${APP_ROLE};
GRANT SELECT, INSERT, DELETE ON platform_sessions TO ${APP_ROLE};
`;

// 0008: the platform audit log (issue #19). Append-only: the runtime role may read and add events, nothing else.
// target_tenant_id is no foreign key, because events outlive their tenant, and is not called tenant_id, because the
// events belong to the platform, not to that tenant. `position` is the order they were stored in.
const PLATFORM_AUDIT = `
CREATE TABLE platform_audit_events (
  position bigint GENERATED ALWAYS AS IDENTITY,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  action text GENERATED ALWAYS AS (data->>'action') STORED NOT NULL,
  target_tenant_id text GENERATED ALWAYS AS (data->>'tenantId') STORED,
  PRIMARY KEY (id),
  UNIQUE (position)
);
CREATE INDEX platform_audit_events_tenant_idx ON platform_audit_events (target_tenant_id, position);
CREATE INDEX platform_audit_events_action_idx ON platform_audit_events (action, position);

GRANT SELECT, INSERT ON platform_audit_events TO ${APP_ROLE};
`;

// 0009: plans, and each tenant's plan (issue #22). `plans` is a platform table whose three codes are fixed, so the
// runtime role may read and edit it only. A tenant names its plan (a foreign key) and may override its limits.
// Existing tenants keep the features they had: they take the plan of the license this deployment stored, or STARTER,
// which a deployment without one ran with. The values must not change here; INITIAL_PLANS in application/plans.ts
// repeats them for the in-memory adapter.
const PLANS = `
CREATE TABLE plans (
  data jsonb NOT NULL,
  code text GENERATED ALWAYS AS (data->>'code') STORED,
  PRIMARY KEY (code)
);
INSERT INTO plans (data) VALUES
  ('{"code": "STARTER", "maxLocations": 1, "includedSeats": 3, "maxActiveMembers": 500,
     "features": ["member-directory", "class-booking", "brand-customization"]}'),
  ('{"code": "GROWTH", "maxLocations": 3, "includedSeats": 10, "maxActiveMembers": 5000,
     "features": ["member-directory", "class-booking", "brand-customization", "facility-ops", "network-roaming"]}'),
  ('{"code": "ENTERPRISE", "maxLocations": 25, "includedSeats": 50, "maxActiveMembers": 25000,
     "features": ["member-directory", "class-booking", "brand-customization", "facility-ops", "network-roaming", "advanced-admin", "support-portal"]}');
GRANT SELECT, UPDATE ON plans TO ${APP_ROLE};

UPDATE tenants SET data = data || jsonb_build_object(
  'isDemo', false,
  'planCode', COALESCE(
    (SELECT code FROM plans JOIN deployment_settings ON key = 'signed-license' AND value->'payload'->>'sku' = code),
    (SELECT code FROM plans JOIN deployment_settings ON key = 'license' AND value->>'sku' = code),
    'STARTER'),
  'overrides', '{"maxSeats": null, "maxLocations": null, "maxActiveMembers": null}'::jsonb
);
ALTER TABLE tenants ADD COLUMN plan_code text GENERATED ALWAYS AS (data->>'planCode') STORED NOT NULL;
ALTER TABLE tenants ADD CONSTRAINT tenants_plan_fk FOREIGN KEY (plan_code) REFERENCES plans (code);
`;

// 0010: every location has a time zone (issue #24). FORCE is lifted because the migration runs as the tables' owner,
// without a tenant.
const LOCATION_TIME_ZONES = `
ALTER TABLE locations NO FORCE ROW LEVEL SECURITY;
UPDATE locations SET data = '{"timezone": "Asia/Kolkata"}'::jsonb || data;
ALTER TABLE locations FORCE ROW LEVEL SECURITY;
`;

/** The grants, row-level security, and policy every new tenant-owned table needs. `FORCE` is separate: see migration 4. */
const tenantOwned = (table: string) => `
GRANT SELECT, INSERT, UPDATE, DELETE ON ${table} TO ${APP_ROLE};
ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ${table} USING (${IS_CURRENT_TENANT}) WITH CHECK (${IS_CURRENT_TENANT});`;
const NOW_TEXT = `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

// 0011: class times the server can compare (issue #69). Classes had only a text such as "07:00 AM - 07:50 AM";
// startTime ("07:00") and durationMinutes are read from it. A text in another form, or one that ends before it
// starts, is left as it is: that class has no known time until staff edit it.
const MINUTES = (hour: number) => `((part[${hour}]::int % 12) + CASE part[${hour + 2}] WHEN 'PM' THEN 12 ELSE 0 END) * 60 + part[${hour + 1}]::int`;
const CLASS_TIMES = `
ALTER TABLE classes NO FORCE ROW LEVEL SECURITY;
UPDATE classes SET data = classes.data || jsonb_build_object(
  'startTime', lpad((times.starts / 60)::text, 2, '0') || ':' || lpad((times.starts % 60)::text, 2, '0'),
  'durationMinutes', times.ends - times.starts)
FROM (
  SELECT tenant_id, id, ${MINUTES(1)} AS starts,
    -- A class that ends at midnight ends with the day.
    COALESCE(NULLIF(${MINUTES(4)}, 0), 1440) AS ends
  FROM (
    SELECT tenant_id, id, regexp_match(data->>'time',
      '^(0?[1-9]|1[0-2]):([0-5][0-9]) (AM|PM) - (0?[1-9]|1[0-2]):([0-5][0-9]) (AM|PM)$') AS part
    FROM classes
  ) AS parsed WHERE part IS NOT NULL
) AS times
WHERE times.tenant_id = classes.tenant_id AND times.id = classes.id AND times.ends > times.starts;
ALTER TABLE classes FORCE ROW LEVEL SECURITY;
`;

// 0012: the instructor roster and substitute requests (issue #70).
// - Every trainer name on a class becomes one instructor of that tenant, who teaches the categories of those classes,
//   and the classes name them (data.instructorId). A class without a trainer name gets none.
// - An instructor who already teaches two classes at once keeps both: the clash check applies to later changes.
// - One request that is not cancelled per class and date.
const INSTRUCTORS = `
CREATE TABLE instructors (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);
${tenantOwned('instructors')}

CREATE TABLE class_substitutions (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  class_id text GENERATED ALWAYS AS (data->>'classId') STORED,
  instructor_id text GENERATED ALWAYS AS (data->>'instructorId') STORED,
  substitute_id text GENERATED ALWAYS AS (data->>'substituteId') STORED,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT class_substitutions_class_fk FOREIGN KEY (tenant_id, class_id)
    REFERENCES classes (tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT class_substitutions_instructor_fk FOREIGN KEY (tenant_id, instructor_id)
    REFERENCES instructors (tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT class_substitutions_substitute_fk FOREIGN KEY (tenant_id, substitute_id)
    REFERENCES instructors (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX class_substitutions_date_key ON class_substitutions (tenant_id, class_id, (data->>'date'))
  WHERE data->>'status' <> 'cancelled';
${tenantOwned('class_substitutions')}

ALTER TABLE classes NO FORCE ROW LEVEL SECURITY;
INSERT INTO instructors (tenant_id, data)
SELECT tenant_id, jsonb_build_object(
  'id', 'INS-' || gen_random_uuid(),
  'name', btrim(data->>'trainer'),
  'specialties', COALESCE(jsonb_agg(DISTINCT data->'category') FILTER (WHERE data ? 'category'), '[]'),
  'active', true,
  'createdAt', ${NOW_TEXT})
FROM classes WHERE btrim(data->>'trainer') <> '' GROUP BY tenant_id, btrim(data->>'trainer');

UPDATE classes SET data = classes.data || jsonb_build_object('instructorId', instructors.id)
FROM instructors
WHERE instructors.tenant_id = classes.tenant_id AND instructors.data->>'name' = btrim(classes.data->>'trainer');

ALTER TABLE classes ADD COLUMN instructor_id text GENERATED ALWAYS AS (data->>'instructorId') STORED;
ALTER TABLE classes ADD CONSTRAINT classes_instructor_fk FOREIGN KEY (tenant_id, instructor_id)
  REFERENCES instructors (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX classes_instructor_idx ON classes (tenant_id, instructor_id);

${['classes', 'instructors', 'class_substitutions'].map((table) => `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`).join('\n')}
`;

// 0013: rooms, and no two active classes in one room at the same time (issue #71).
// - The database itself refuses the overlap, however many writers there are: the exclusion constraint
//   classes_room_free compares classes.room_use, the times of the week the class occupies its room.
// - No extension is needed (btree_gist would be, to combine "same room" with "overlapping time", and a managed host or
//   the migration user may not allow it). Instead tenant and room are part of the range itself: each period runs from
//   "<tenant>/<length>:<room id>/<minute of the week>" to the same with the end minute, as text in byte order. The
//   length keeps one room's key from being the start of another's, so periods of different rooms never overlap.
//   Multirange types need PostgreSQL 14 or later. The function has a standard SQL body, which is bound to the type
//   when it is created, so a restored dump works without a search_path.
// - A class occupies nothing (NULL) when it has no room, is cancelled, or has no known time.
// - Every room text on a class becomes one room of its location (ignoring case), and the class reserves it. Where
//   stored classes already overlap in a room, the first by id gets it. The others keep their room text, bookings, and
//   place in the class list, but reserve no room (no data.roomId) until staff move them: the schedule shows them so.
const ROOMS = `
-- Runs the deferred checks of the rows earlier migrations changed: a table with checks waiting cannot be altered.
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

CREATE TABLE rooms (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  location_id text GENERATED ALWAYS AS (data->>'locationId') STORED NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, location_id, id),
  CONSTRAINT rooms_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT rooms_location_fk FOREIGN KEY (tenant_id, location_id) REFERENCES locations (tenant_id, id)
);
CREATE UNIQUE INDEX rooms_name_key ON rooms (tenant_id, location_id, lower(data->>'name'));
${tenantOwned('rooms')}

CREATE TYPE room_period AS RANGE (subtype = text, collation = "C", multirange_type_name = room_periods);
CREATE FUNCTION class_room_use(tenant uuid, class jsonb) RETURNS room_periods LANGUAGE sql IMMUTABLE PARALLEL SAFE
BEGIN ATOMIC
  SELECT range_agg(room_period(
    room.key || lpad(starts.minute::text, 5, '0'),
    room.key || lpad((starts.minute + (class->>'durationMinutes')::int)::text, 5, '0')))
  FROM (SELECT tenant::text || '/' || length(class->>'roomId') || ':' || (class->>'roomId') || '/' AS key) AS room,
    jsonb_array_elements_text(class->'days') AS day,
    LATERAL (SELECT (array_position(ARRAY['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], day) - 1) * 1440
      + left(class->>'startTime', 2)::int * 60 + right(class->>'startTime', 2)::int AS minute) AS starts
  WHERE room.key IS NOT NULL AND NOT class ? 'cancelledAt' AND starts.minute IS NOT NULL AND class ? 'durationMinutes';
END;

ALTER TABLE classes ADD COLUMN room_id text GENERATED ALWAYS AS (data->>'roomId') STORED;
ALTER TABLE classes ADD COLUMN room_use room_periods GENERATED ALWAYS AS (class_room_use(tenant_id, data)) STORED;
ALTER TABLE classes ADD CONSTRAINT classes_room_free EXCLUDE USING gist (room_use WITH &&);
ALTER TABLE classes ADD CONSTRAINT classes_room_fk FOREIGN KEY (tenant_id, location_id, room_id)
  REFERENCES rooms (tenant_id, location_id, id);
CREATE INDEX classes_room_idx ON classes (tenant_id, location_id, room_id);

ALTER TABLE classes NO FORCE ROW LEVEL SECURITY;
INSERT INTO rooms (tenant_id, data)
SELECT tenant_id, jsonb_build_object(
  'id', 'ROOM-' || gen_random_uuid(),
  'locationId', location_id,
  'name', min(btrim(data->>'room')),
  'active', true,
  'createdAt', ${NOW_TEXT})
FROM classes WHERE btrim(data->>'room') <> '' GROUP BY tenant_id, location_id, lower(btrim(data->>'room'));

DO $$
DECLARE
  link record;
BEGIN
  FOR link IN
    SELECT classes.tenant_id, classes.id, rooms.id AS room_id FROM classes
    JOIN rooms ON rooms.tenant_id = classes.tenant_id AND rooms.location_id = classes.location_id
      AND lower(rooms.data->>'name') = lower(btrim(classes.data->>'room'))
    ORDER BY classes.tenant_id, classes.id
  LOOP
    BEGIN
      UPDATE classes SET data = data || jsonb_build_object('roomId', link.room_id)
      WHERE classes.tenant_id = link.tenant_id AND classes.id = link.id;
    EXCEPTION WHEN exclusion_violation THEN
      RAISE NOTICE 'Class % overlaps another class in room %: it reserves no room', link.id, link.room_id;
    END;
  END LOOP;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

ALTER TABLE classes FORCE ROW LEVEL SECURITY;
ALTER TABLE rooms FORCE ROW LEVEL SECURITY;
`;

// 0014: single-use invitations to tenant accounts (issues #25, #26). Only the token's hash is stored, and it is unique
// within the tenant, where the invitation page looks it up.
const TENANT_INVITES = `
CREATE TABLE tenant_invites (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  token_hash text GENERATED ALWAYS AS (data->>'tokenHash') STORED NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, token_hash)
);
${tenantOwned('tenant_invites')}
ALTER TABLE tenant_invites FORCE ROW LEVEL SECURITY;
`;

// Version 15 (6.6, #43): the retired self-hosted license is gone, and so is the table that held it. Version 9
// read it once, to give tenants that existed then their deployment's plan.
const DROP_DEPLOYMENT_SETTINGS = `
DROP TABLE deployment_settings;
`;

// Version 16 (6.6, #45): each scheduled job's latest run, for the platform's diagnostics. The runtime role may
// also read which migrations are applied, so an API that does not migrate can check that the schema is current.
const JOB_RUNS = `
CREATE TABLE job_runs (
  data jsonb NOT NULL,
  name text GENERATED ALWAYS AS (data->>'name') STORED,
  PRIMARY KEY (name)
);
GRANT SELECT, INSERT, UPDATE ON job_runs TO ${APP_ROLE};
GRANT SELECT ON schema_migrations TO ${APP_ROLE};
`;

// Version 17 (6.6, #38): counters every API instance shares, for rate limits and sign-in throttling, and each
// tenant's requests per hour. Platform tables: they hold keys and counts, never member data, so no row-level
// security, and the metrics name their tenant in a column called "tenant", since "tenant_id" marks a tenant-owned
// table. A tenant's metrics go with the tenant.
const RATE_LIMITS_AND_METRICS = `
CREATE TABLE rate_limit_counters (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL,
  PRIMARY KEY (key, window_start)
);
CREATE INDEX rate_limit_counters_window ON rate_limit_counters (window_start);
CREATE TABLE tenant_request_metrics (
  tenant uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  hour timestamptz NOT NULL,
  requests integer NOT NULL,
  errors integer NOT NULL,
  PRIMARY KEY (tenant, hour)
);
CREATE INDEX tenant_request_metrics_hour ON tenant_request_metrics (hour);
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_counters, tenant_request_metrics TO ${APP_ROLE};
`;

// Version 18 (#73): preventive maintenance schedules for assets, and the areas staff clean on a round with a log
// of each clean. Each belongs to one location, like the assets and tickets.
const located = (table: string) => `
  location_id text GENERATED ALWAYS AS (data->>'locationId') STORED NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT ${table}_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT ${table}_location_fk FOREIGN KEY (tenant_id, location_id) REFERENCES locations (tenant_id, id)`;
const FACILITY_DEPTH = `
CREATE TABLE maintenance_schedules (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  asset_id text GENERATED ALWAYS AS (data->>'assetId') STORED NOT NULL,${located('maintenance_schedules')},
  CONSTRAINT maintenance_schedules_asset_fk FOREIGN KEY (tenant_id, asset_id)
    REFERENCES facility_assets (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX maintenance_schedules_asset_idx ON maintenance_schedules (tenant_id, asset_id);

CREATE TABLE hygiene_areas (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,${located('hygiene_areas')}
);
CREATE UNIQUE INDEX hygiene_areas_name_key ON hygiene_areas (tenant_id, location_id, lower(data->>'name'));

CREATE TABLE hygiene_logs (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  area_id text GENERATED ALWAYS AS (data->>'areaId') STORED NOT NULL,${located('hygiene_logs')},
  CONSTRAINT hygiene_logs_area_fk FOREIGN KEY (tenant_id, area_id) REFERENCES hygiene_areas (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX hygiene_logs_area_idx ON hygiene_logs (tenant_id, area_id);
${['maintenance_schedules', 'hygiene_areas', 'hygiene_logs'].map((table) => `${tenantOwned(table)}
ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`).join('\n')}
`;

// Version 19 (#74): loyalty points, perk coupons, and referrals, each of one member, and the perk catalog. The
// perks that were part of the studio record move to the catalog, and the studio record's made-up loyalty summary
// goes: each member's points are now their own.
const memberOwned = (table: string, column = 'member_id', field = 'memberId') => `
  ${column} text GENERATED ALWAYS AS (data->>'${field}') STORED NOT NULL,
  CONSTRAINT ${table}_${column.replace('_id', '')}_fk FOREIGN KEY (tenant_id, ${column})
    REFERENCES members (tenant_id, id) DEFERRABLE INITIALLY DEFERRED`;
const LOYALTY = `
CREATE TABLE perks (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE loyalty_entries (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id),${memberOwned('loyalty_entries')}
);
CREATE INDEX loyalty_entries_member_idx ON loyalty_entries (tenant_id, member_id);

CREATE TABLE perk_coupons (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  code text GENERATED ALWAYS AS (data->>'code') STORED NOT NULL,
  perk_id text GENERATED ALWAYS AS (data->>'perkId') STORED NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),${memberOwned('perk_coupons')},
  CONSTRAINT perk_coupons_perk_fk FOREIGN KEY (tenant_id, perk_id) REFERENCES perks (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX perk_coupons_member_idx ON perk_coupons (tenant_id, member_id);

CREATE TABLE referral_codes (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id),${memberOwned('referral_codes')},
  UNIQUE (tenant_id, member_id)
);

CREATE TABLE referrals (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id),${memberOwned('referrals', 'referrer_id', 'referrerId')},${memberOwned('referrals', 'referred_id', 'referredId')},
  UNIQUE (tenant_id, referred_id)
);
CREATE INDEX referrals_referrer_idx ON referrals (tenant_id, referrer_id);
${['perks', 'loyalty_entries', 'perk_coupons', 'referral_codes', 'referrals'].map((table) => `${tenantOwned(table)}
ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`).join('\n')}

ALTER TABLE perks NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_settings NO FORCE ROW LEVEL SECURITY;
INSERT INTO perks (tenant_id, data)
SELECT tenant_id, jsonb_build_object(
  'id', 'PRK-' || gen_random_uuid(),
  'merchantName', COALESCE(perk->>'merchantName', ''),
  'category', CASE WHEN perk->>'category' IN ('Coffee', 'Recovery', 'Retail', 'Nutrition') THEN perk->>'category' ELSE 'Retail' END,
  'offer', COALESCE(perk->>'offer', ''),
  'benefit', COALESCE(perk->>'benefit', ''),
  'pointsCost', CASE WHEN jsonb_typeof(perk->'pointsCost') = 'number' THEN round((perk->>'pointsCost')::numeric)::int ELSE 0 END,
  'validDays', 30,
  'limitPerMember', NULL,
  'active', true,
  'createdAt', ${NOW_TEXT})
FROM tenant_settings, jsonb_array_elements(CASE WHEN jsonb_typeof(value->'merchantPerks') = 'array' THEN value->'merchantPerks' ELSE '[]' END) AS perk
WHERE key = 'studio-profile';
UPDATE tenant_settings SET value = value - 'merchantPerks' - 'loyaltySummary' WHERE key = 'studio-profile';
ALTER TABLE perks FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_settings FORCE ROW LEVEL SECURITY;
`;

// Version 20 (#72): recovery amenities booked in time slices, and personal-training credits and sessions. The
// database keeps a unit of a slot to one booking that is not cancelled, so two members booking the last pod at once
// cannot both get it.
const OFFERINGS = `
CREATE TABLE recovery_services (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,${located('recovery_services')}
);

CREATE TABLE recovery_bookings (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  service_id text GENERATED ALWAYS AS (data->>'serviceId') STORED NOT NULL,${located('recovery_bookings')},${memberOwned('recovery_bookings')},
  CONSTRAINT recovery_bookings_service_fk FOREIGN KEY (tenant_id, service_id)
    REFERENCES recovery_services (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX recovery_bookings_slot_key ON recovery_bookings
  (tenant_id, service_id, (data->>'date'), (data->>'startTime'), (data->>'unit')) WHERE data->>'status' <> 'cancelled';
CREATE INDEX recovery_bookings_member_idx ON recovery_bookings (tenant_id, member_id);

CREATE TABLE pt_credit_entries (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id),${memberOwned('pt_credit_entries')}
);
CREATE INDEX pt_credit_entries_member_idx ON pt_credit_entries (tenant_id, member_id);

CREATE TABLE pt_sessions (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  instructor_id text GENERATED ALWAYS AS (data->>'instructorId') STORED NOT NULL,${located('pt_sessions')},${memberOwned('pt_sessions')},
  CONSTRAINT pt_sessions_instructor_fk FOREIGN KEY (tenant_id, instructor_id) REFERENCES instructors (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX pt_sessions_member_idx ON pt_sessions (tenant_id, member_id);
${['recovery_services', 'recovery_bookings', 'pt_credit_entries', 'pt_sessions'].map((table) => `${tenantOwned(table)}
ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`).join('\n')}
`;

// Network (#75): roaming rules between a tenant's locations, the usage ledger, and each tenant's copy of its agreements with
// other tenants. Ledger entries name no other row, so they outlast a rule or an agreement.
const NETWORK = `
CREATE TABLE roaming_rules (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  from_location_id text GENERATED ALWAYS AS (data->>'fromLocationId') STORED NOT NULL,
  to_location_id text GENERATED ALWAYS AS (data->>'toLocationId') STORED NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT roaming_rules_from_fk FOREIGN KEY (tenant_id, from_location_id) REFERENCES locations (tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT roaming_rules_to_fk FOREIGN KEY (tenant_id, to_location_id) REFERENCES locations (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX roaming_rules_route_key ON roaming_rules (tenant_id, from_location_id, to_location_id);

CREATE TABLE network_visits (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX network_visits_month_idx ON network_visits (tenant_id, (data->>'month'));

CREATE TABLE network_agreements (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX network_agreements_partner_key ON network_agreements (tenant_id, (data->>'partnerTenantId')) WHERE data->>'status' <> 'ended';
${['roaming_rules', 'network_visits', 'network_agreements'].map((table) => `${tenantOwned(table)}
ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`).join('\n')}
`;

// Online payments (Phase 7): one row per Razorpay order. A payment names its member but keeps no reference to it, so
// the financial record outlasts the member.
const MEMBER_PAYMENTS = `
CREATE TABLE member_payments (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX member_payments_order_key ON member_payments (tenant_id, (data->>'providerOrderId'));
CREATE INDEX member_payments_member_idx ON member_payments (tenant_id, (data->>'memberId'));
${tenantOwned('member_payments')}
ALTER TABLE member_payments FORCE ROW LEVEL SECURITY;
`;

// Outgoing messages (#77): one row per message, its dedupe key unique so a reminder is never queued twice. A message
// names its member but keeps no reference to it.
const NOTIFICATIONS = `
CREATE TABLE notifications (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX notifications_dedupe_key ON notifications (tenant_id, (data->>'dedupeKey'));
CREATE INDEX notifications_status_idx ON notifications (tenant_id, (data->>'status'));
${tenantOwned('notifications')}
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
`;

// Version 24 (#78): each studio's own domains. A platform table, like the request metrics: a domain names its
// studio before there is any session, so no row-level security, and the column is "tenant", not "tenant_id",
// since "tenant_id" marks a tenant-owned table. A studio's domains go with it.
const TENANT_DOMAINS = `
CREATE TABLE tenant_domains (
  data jsonb NOT NULL,
  domain text GENERATED ALWAYS AS (data->>'domain') STORED,
  tenant uuid GENERATED ALWAYS AS ((data->>'tenantId')::uuid) STORED NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  PRIMARY KEY (domain)
);
CREATE INDEX tenant_domains_tenant_idx ON tenant_domains (tenant);
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_domains TO ${APP_ROLE};
`;

// Version 25: orientation times trainers offer, at most one confirmed booking of each, and partner studios' members
// who accepted this studio's waiver before a first visit (one per agreement and member reference).
const ORIENTATION_SLOTS_AND_PARTNER_WAIVERS = `
CREATE TABLE orientation_slots (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);
${tenantOwned('orientation_slots')}
ALTER TABLE orientation_slots FORCE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX orientation_requests_slot_booked ON orientation_requests (tenant_id, (data->>'slotId'))
  WHERE data->>'status' = 'confirmed' AND data ? 'slotId';

CREATE TABLE partner_waivers (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX partner_waivers_visitor ON partner_waivers (tenant_id, (data->>'agreementId'), (data->>'memberRef'));
${tenantOwned('partner_waivers')}
ALTER TABLE partner_waivers FORCE ROW LEVEL SECURITY;
`;

// Version 26 (#84): members' Apple and Google Wallet passes, which go with their member.
const WALLET_PASSES = `
CREATE TABLE wallet_passes (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id),${memberOwned('wallet_passes')}
);
CREATE INDEX wallet_passes_member_idx ON wallet_passes (tenant_id, member_id);
${tenantOwned('wallet_passes')}
ALTER TABLE wallet_passes FORCE ROW LEVEL SECURITY;
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial schema', sql: INITIAL_SCHEMA },
  { version: 2, name: 'tenants', sql: TENANTS },
  { version: 3, name: 'row-level security', sql: ROW_LEVEL_SECURITY },
  { version: 4, name: 'locations', sql: LOCATIONS },
  { version: 5, name: 'record references', sql: RECORD_REFERENCES },
  // Name and index as main released them (PR #107), so databases that already applied version 6 stay in step.
  { version: 6, name: 'waiting entries unique', sql: WAITLIST_REJOIN },
  { version: 7, name: 'platform users', sql: PLATFORM_USERS },
  { version: 8, name: 'platform audit log', sql: PLATFORM_AUDIT },
  { version: 9, name: 'plans', sql: PLANS },
  { version: 10, name: 'location time zones', sql: LOCATION_TIME_ZONES },
  { version: 11, name: 'class times', sql: CLASS_TIMES },
  { version: 12, name: 'instructors', sql: INSTRUCTORS },
  { version: 13, name: 'rooms', sql: ROOMS },
  { version: 14, name: 'tenant invites', sql: TENANT_INVITES },
  { version: 15, name: 'retired license storage removed', sql: DROP_DEPLOYMENT_SETTINGS },
  { version: 16, name: 'job runs', sql: JOB_RUNS },
  { version: 17, name: 'rate limits and request metrics', sql: RATE_LIMITS_AND_METRICS },
  { version: 18, name: 'maintenance schedules and cleaning logs', sql: FACILITY_DEPTH },
  { version: 19, name: 'loyalty points, perk coupons, and referrals', sql: LOYALTY },
  { version: 20, name: 'recovery bookings and personal-training credits', sql: OFFERINGS },
  { version: 21, name: 'roaming rules, usage ledger, and network agreements', sql: NETWORK },
  { version: 22, name: 'member payments', sql: MEMBER_PAYMENTS },
  { version: 23, name: 'notifications', sql: NOTIFICATIONS },
  { version: 24, name: 'tenant domains', sql: TENANT_DOMAINS },
  { version: 25, name: 'orientation slots and partner waivers', sql: ORIENTATION_SLOTS_AND_PARTNER_WAIVERS },
  { version: 26, name: 'wallet passes', sql: WALLET_PASSES }
];
