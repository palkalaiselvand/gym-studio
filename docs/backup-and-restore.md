# Backup and restore

Milestone 6.6 (#41). Targets from Pillar 8 Epic 8.7: **RPO ≤ 24 hours, RTO ≤ 4 hours** for the shared database.
The provider-specific steps wait for the hosting decision; this is the portable reference, which works on any
PostgreSQL. The restore drill is part of the go-live gate and is tracked there.

## What is backed up

Everything is in one PostgreSQL database: every tenant's records, the platform's records (tenants, plans, platform
accounts, audit log, job runs, metrics). There are no data files elsewhere: logos are stored in tenant settings.
The images hold no data.

## Backups

Use both:

1. **Point-in-time recovery (PITR).** Continuous WAL archiving plus a daily base backup. On a managed service, turn
   on its automated backups with PITR and a retention of at least 14 days. Self-managed, use a standard tool such as
   pgBackRest or WAL-G, or PostgreSQL's own `archive_command` with `pg_basebackup`:

   ```conf
   # postgresql.conf
   wal_level = replica
   archive_mode = on
   archive_command = 'test ! -f /backup/wal/%f && cp %p /backup/wal/%f'
   ```

   ```sh
   pg_basebackup --pgdata=/backup/base/$(date +%F) --format=tar --gzip --checkpoint=fast --wal-method=stream
   ```

   Store archives off the database host, encrypted, in another location or region.
2. **A daily logical dump**, which can be restored on any PostgreSQL version and read table by table:

   ```sh
   pg_dump --format=custom --file=gym-$(date +%F).dump "$MIGRATION_DATABASE_URL"
   ```

   Keep 14 daily and 8 weekly dumps. Check each night that the dump exists and that `pg_restore --list` reads it.

Monitor both: alert when no successful base backup or dump is younger than 26 hours, or when WAL archiving fails.

## Restoring the whole service

For loss of the database or a fault that damaged many tenants.

1. Stop the API replicas and the worker, so nothing writes.
2. Restore into a new database server or instance:
   - PITR: restore the latest base backup before the target time, set `restore_command` and
     `recovery_target_time`, and start PostgreSQL so it replays the archived WAL to that time.
   - Dump: `createdb gym && pg_restore --dbname=gym --no-owner --role=gym_owner gym-YYYY-MM-DD.dump`.
3. Recreate the roles if the server is new ([deployment.md](./deployment.md), "Database roles"), then run the
   migration step once: it applies nothing if the restored schema is current, and brings an older one up to date.
4. Point `DATABASE_URL` and `MIGRATION_DATABASE_URL` at the restored database. Start the API and the worker.
5. Check: `GET /api/health`, the platform diagnostics (schema version, job health), a sign-in, and the newest
   records' dates against the target time.
6. Record the times: the RTO is from the decision to restore until step 5 passes.

## Recovering one tenant

One studio's mistake (records deleted or overwritten) is not fixed by rolling back the database, which would undo
every other studio's work since then. Instead:

1. Restore a backup from before the mistake into a **separate** scratch database, as above, but do not point the
   service at it.
2. From the scratch database, take that tenant's export (format version 2), with an API pointed at it or with
   `tenantData.exportAll` for the tenant.
3. Compare it with the tenant's current export and give the studio the records it lost, or put them back by hand
   with the API.

There is no import of an export yet; putting records back is a manual step. Delete the scratch database afterwards.

## Drill

Before go-live and then every quarter: restore the latest backup into a scratch environment by the steps above,
time it, and record the RPO (age of the newest restored record) and the RTO. A drill that misses either target
blocks go-live until fixed.
