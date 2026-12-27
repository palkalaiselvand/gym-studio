# Tenant isolation review (#46), first pass

**Status:** an internal review by the engineering assistant on 2026-12-27, of the code at the merge of PR #125 plus
the wallet passes (PR #126). It is not the independent review the exit gate asks for; an outside reviewer still has to
do that and sign it off. This page lists what was checked, what was found, and where a reviewer should look first.

**Result:** no Critical or High findings. Two Medium and four Low findings, listed below; none is a way to read or
change another studio's data.

## Scope and what was checked

| Area | What protects it | Checked |
| --- | --- | --- |
| Tenant context | A signed-in request takes its tenant from the session cookie (`{tenantId}.{token}`); the session is looked up only inside that tenant, so a cookie cannot name another tenant's session. Public requests take the tenant from `/api/public/t/{slug}` only. | `auth.ts` `requireAuth`, `routes/public.ts` (including `sessionOfThisTenant` for front-desk enrollment) |
| Repositories | Every tenant repository call takes a `TenantContext`; units of work are bound to one tenant and refuse another's. | `application/persistence.ts`, both adapters' `createRepositories` |
| Row-level security | Every tenant-owned table has `ENABLE` and `FORCE ROW LEVEL SECURITY` and one policy (`tenant_id = app.tenant_id`). Each statement runs as `gym_studio_app` (no BYPASSRLS, owns nothing) with `SET LOCAL app.tenant_id`; platform statements set no tenant, so they see no tenant rows. | migrations 3 onwards; `postgres.test.ts` checks every table, including later ones |
| Composite foreign keys | References between tenant records are `(tenant_id, id)` pairs, so a record cannot point at another tenant's. | migrations 5, 18–26 |
| Platform and tenant sessions | Separate cookies (`gym_session`, `gym_platform_session` on `/api/platform`), separate tables, and platform routes refuse tenant sessions. | `platform-auth.ts`, `platform-auth.test.ts` |
| Jobs | Each scheduled job runs per tenant with its own system context. | `scheduled-jobs.ts`, `membershipLifecycle.ts`, `notifications/service.ts` |
| Exports | A studio's export reads only its own collections, and the contract suite checks every collection is in it and nothing of another tenant. | `application/export.ts`, contract suite |
| Files | Logos are stored in the tenant's settings; nothing of a tenant is kept in files. | `branding.ts` |
| Routes | The isolation suite lists every route the API mounts and fails when a new one has no entry; each case runs with RLS on and off. | `api/test/unit/isolation.test.ts` |

## Cross-tenant paths (where one request touches two tenants)

These are deliberate, and are where a reviewer should start.

1. **Partner visits** (`routes/access.ts`): a visited studio's desk reads the member's home studio's access-pass key and
   member record, under an agreement both studios hold. The pass's HMAC is checked with the home studio's key before
   the member is read, and the visited studio learns only a reference and "Member of {studio}".
2. **Agreements** (`routes/network.ts`): proposing, accepting, changing and ending write each studio's own copy, each
   in its own tenant's scope.
3. **Partner waivers** (`routes/network.ts`, new): a member writes an accepted waiver into the partner studio, under
   the partner's copy of an active agreement and the member's reference.
4. **Studio domains** (`routes/hosts.ts`, new): public lookups answer only a studio's slug, and only for its subdomain
   or a verified domain.
5. **The platform console**: platform routes act on any tenant by design, behind platform sessions and roles, and each
   action is audited.

## Findings

| # | Severity | Finding | Recommendation |
| --- | --- | --- | --- |
| 1 | Medium | Partner visits read another tenant's member record and pass key from a request of the visited tenant (path 1). The checks hold today, but any change there crosses tenants. | Keep this code small and covered; the reviewer should read it line by line. A test already refuses passes without an agreement both studios hold. |
| 2 | Medium | Platform tables have no row-level security (`tenants`, `tenant_domains`, `tenant_request_metrics`, platform accounts and audit). Code that reads them from a tenant request must filter by tenant itself (as `domains.listForTenant(ctx.tenantId)` does). | Keep such reads in named repository methods that take the tenant id; the isolation suite covers the routes that use them. |
| 3 | Low | A wallet pass's code does not rotate, so a photo of it works until it is replaced or withdrawn (refused again within a minute of use). | Staff compare the name on the desk screen; consider member photos on passes. |
| 4 | Low | A partner waiver keeps the name the visitor signed with at the visited studio. The member types it themselves, but it is personal data crossing studios. | Name it in the privacy policy and DPA (#53). |
| 5 | Low | `GET /api/public/hosts/:host` and `tls-check` tell anyone whether a host belongs to a studio. Slugs are public addresses already. | Accept; they are rate-limited like other public calls (the TLS check is meant for the proxy only and could be kept off the public internet). |
| 6 | Low | The in-memory adapter, used in tests, has no row-level security; isolation there rests on the application filter. | Accept: production runs PostgreSQL only, and the isolation suite runs both ways. |

## For the independent reviewer

Start with the cross-tenant paths above, then `auth.ts`, `infrastructure/persistence/postgres/index.ts` (`scopeTo`,
`run`) and the migrations' policies. Run `npm run test:api` (PostgreSQL) and `node scripts/drills.mjs suspension`.
File each finding as a GitHub issue; Critical and High ones must be closed before the Phase 6 exit.
