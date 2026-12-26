# Tenant export, format version 2

Milestone 6.6 (#39). One JSON document with all of one studio's data. A studio admin downloads it from
`GET /api/support/export`; a platform admin downloads it, without browsing it, from
`GET /api/platform/tenants/:id/export` while the studio is offboarding. Each platform download is audited.

```json
{
  "format": "gym-studio-tenant-export",
  "schemaVersion": 2,
  "generatedAt": "2027-01-04T10:00:00.000Z",
  "applicationVersion": "1.0.0",
  "tenant": { "id": "…", "slug": "iron-works", "name": "Iron Works", "status": "active", "planCode": "GROWTH", "isDemo": false, "createdAt": "…" },
  "data": { "members": [], "locations": [], "…": [] },
  "excluded": ["password hashes", "the access-pass signing key", "sessions", "open invitations and their links", "access-pass tokens"]
}
```

## `data`

Each list holds the records as the API returns them elsewhere (`contract/api-contract.d.ts`).

| Key | Holds |
| --- | --- |
| `members` | Members, with their membership, lifecycle history, and staff notes |
| `locations` | The studio's locations |
| `studioProfile` | The studio's description, amenities, trainers, and the like, or `null` |
| `branding` | Name, colors, logo, theme, country, or `null` |
| `setupProgress` | The first-run checklist, or `null` |
| `classes`, `rooms`, `instructors`, `classSubstitutions` | The class schedule |
| `classBookings`, `classWaitlist` | Reservations and waiting lists |
| `enrollments` | Signed enrollments, with their contract snapshots |
| `facilityAssets`, `maintenanceTickets` | Equipment and its maintenance history |
| `orientationRequests` | Orientation requests |
| `userAccounts` | Staff and member sign-ins: id, email, role, member, studio, active, created. Never a password hash. |

## Left out

Listed in `excluded`: password hashes, sessions, open invitations and their links, access-pass tokens, and the
access-pass signing key. They let someone in, and are worth nothing outside this deployment.

## How it stays complete

The export is built from every collection the tenant owns (`TENANT_COLLECTIONS` in
`api/src/application/persistence.ts`). `api/src/application/export.ts` must say for each collection where it goes
or why it stays out, or the build fails. The contract suite fills every collection and checks that the export
holds each one and nothing of another tenant, and on PostgreSQL that every table with a `tenant_id` column is
exported.

## Versions

| Version | Change |
| --- | --- |
| 2 (6.6) | Adds `format` and `tenant`; `studios` (the profile merged with the main location and classes) is replaced by `studioProfile`, `locations`, and `classes`; adds `setupProgress`. |
| 1 (6.1) | First version. |
