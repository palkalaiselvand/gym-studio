# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A phased gym/studio membership management app: an Express + TypeScript REST API (`api/`), a React 19 + Vite SPA (`ui/`), and PostgreSQL (seed data in `database/`). It is built in roadmap phases, and phase ordering matters more than feature richness.

**Direction (decided 2026-12-14):** The app is becoming a **vendor-operated multi-tenant SaaS**.
- Each studio business is a tenant with one or more locations, and every tenant sees only its own data.
- All tenants share one PostgreSQL database, accessed through loosely coupled repository ports.
- Each tenant gets a set number of staff seats.
- Sales can create unlimited, expiring demo tenants.

The earlier self-hosted, licensed model is retired. Today's code is behind repository ports (milestone 6.1) and on PostgreSQL (milestone 6.2). Since milestone 6.3 (done 2026-12-18) the code is multi-tenant: every request acts for its session's tenant or its URL's (`/api/public/t/{slug}`, UI `/t/{slug}`), PostgreSQL row-level security backs the repositories' tenant filters, and the cross-tenant isolation suite covers every route. Milestone 6.4 is in progress: the API has platform accounts, plans, seats, and location management; see `PROGRESS.md` for what is left. The migration is Phase 6 milestones 6.0–6.6.

Before starting new feature work, read these in order:
1. `PROGRESS.md`: current phase status, decisions made, known gaps, and **"Next session: start here"**. Update it at the end of a working session.
2. `product requirement/07_iterative_implementation_roadmap.md`: the authoritative phase sequence (Phase 6 milestone table in §8).
3. The PRD for the active phase. For Phase 6 that is `product requirement/08_saas_platform_multitenancy.md`. Then read `docs/solution-architecture.md` §5.1 (repository ports), §7.4 (tenancy and RLS), §7.5 (collection mapping), and §21 (migration path).

Pending work is tracked on the GitHub Project [Gym Studio SaaS Roadmap](https://github.com/users/palkalaiselvand/projects/2): one issue per pull request, grouped by milestone (6.3 → 6.4 → 6.5 → 6.6 → Phase 6 exit gate). Take the next issue in milestone order, move it to In Progress, and put `Closes #<issue>` in the pull request.

`.github/copilot-instructions.md` holds the same agent rules in longer form.

## Git workflow (mandatory)

`main` is protected: it only changes through pull requests whose **Build and lint** and **tests / Unit tests** checks pass. Work like this every time:
1. **Start from the latest `main`:** `git switch main && git fetch --prune origin && git pull --ff-only`. Do this before any new work, even if you think `main` is current.
2. **Create a feature branch from it:** `git switch -c <type>/<short-description>`, where `<type>` is `feat`, `fix`, `test`, `ci`, `docs`, or `chore` (for example `feat/tenant-context`). Never commit to `main` directly.
3. **Commit and push the branch:** `git push -u origin <branch>`. Build runs on every push.
4. **Open a pull request into `main` and turn on auto-merge:** `gh pr create --base main --fill` (or with a written title and body), then `gh pr merge --auto --merge`. It merges by itself once both required checks pass; if a check fails, fix it on the same branch and push again.
5. **After it merges,** go back to step 1 before starting the next change.

## Commands

Run these from the repo root. Each package has its own `node_modules`, so run `npm install` in `api/` and `ui/` separately.

| Purpose | Command |
| --- | --- |
| **Run everything locally (UI + API + data)** | `npm start` (dev seed) / `npm start -- -demo` / `npm start -- -docker [-demo]`; add `-reset` to reseed. Also `.\run` / `./run.sh` with the same flags. Runner: `scripts/run.mjs`. Local mode uses `DATABASE_URL`, or starts PostgreSQL in Docker (`gym-studio-postgres`, port 55432) |
| Build API + UI | `npm run build` |
| Build one side | `npm run build:api` / `npm run build:ui` |
| Lint UI (oxlint) | `npm run lint --prefix ui` |
| All tests + 100% coverage gates (what CI runs) | `npm run test:coverage` (reports: `api/coverage/index.html`, `ui/coverage/index.html`) |
| All tests without coverage (faster) | `npm test` (or `npm run test:api` / `npm run test:ui`) |
| One test file / watch mode | `npm test --prefix api -- test/unit/membership.test.ts` (or `--prefix ui -- test/app.test.tsx`) / `npm run test:watch --prefix api` |
| Type-check the tests | `npm run typecheck:test --prefix api` and `npm run typecheck:test --prefix ui` |
| API dev (tsx watch, port 5000) | `npm run dev:api` |
| UI dev (Vite, port 5173) | `npm run dev:ui` |
| Run built API | `npm run start:api` |
| License keygen / sign (retired model; removed in milestone 6.6) | `npm --prefix api run license:keygen` / `npm --prefix api run license:sign` |

**Validation = build + UI lint + both test type-checks + `npm run test:coverage`.** Run them locally before pushing; CI runs them too (Node 24, Ubuntu).

**The API tests need PostgreSQL** (for the PostgreSQL adapter's contract tests). `api/scripts/vitest.mjs` starts a throwaway `postgres:17-alpine` container (data in memory, random local port, label `gym-studio-api-tests`) when `TEST_DATABASE_URL` is unset, and removes it when the run ends; this adds about 10 seconds. Without Docker, set `TEST_DATABASE_URL` to a database where the tests may create and drop schemas. If neither is available, the other tests still run and the PostgreSQL file fails with instructions, so the coverage gate fails too. CI sets `TEST_DATABASE_URL` to a PostgreSQL service container.

### CI pipeline (`.github/workflows/`)

The workflows run in this order:

| Workflow | Runs when | What it does |
| --- | --- | --- |
| **Build** (`build.yml`) | Every push to any branch | Compiles the API, the UI, and both test suites, and lints the UI. Errors and lint findings appear as annotations; the summary shows each step's result. |
| **PR unit tests** (`pr-unit-tests.yml`) | Every pull request into `main`, and each new commit pushed to it | Runs the API and UI suites, each with its 100% coverage gate. Branch protection on `main` requires its check, `tests / Unit tests`, and Build's `Build and lint`, before merging. |
| **Main unit tests** (`main-unit-tests.yml`) | After Build passes for a push to `main` (a merge) | Runs the same suite on that commit. If Build failed, this run fails without testing, so the next stage stays off. |
| **Smoke and regression** (`smoke-regression.yml`) | After Main unit tests passes | Smoke tests, then regression tests. **Both are placeholders until those suites are written**; replace the placeholder steps there. |

`unit-tests.yml` is the shared test job both unit-test workflows call; keep its job name `Unit tests`, because branch protection requires `tests / Unit tests`. Its summary page shows, for the API and then the UI, the totals, known defects, results by file, each failed test with its error, and the coverage table (written by `scripts/ci-summary.mjs`). Failing tests are also annotated, and the results and coverage reports are uploaded as the `api-test-results` and `ui-test-results` artifacts. Every workflow can also be started by hand (`workflow_dispatch`), except the PR one.

### Test coverage rule (mandatory)

**API and UI code must stay at 100% coverage: lines, statements, functions, and branches.** `npm run test:coverage` fails below 100% (thresholds in `api/.c8rc.json` and `ui/vitest.config.ts`), and so does CI. This applies to every change, including bug fixes and refactors.
- **Tests ship in the same change as the code.** New or changed behavior is not done until its tests pass and coverage is still 100%. Run `npm run test:coverage` before calling work done; open `api/coverage/index.html` to find uncovered lines.
- **Never lower a threshold, and never add a file to a coverage `exclude` list.** The only exclusions are type-only files (`api/src/types.ts`, `ui/src/types/index.ts`) and the retired API license code that milestone 6.6 deletes.
- **Ignore comments only for code no test can reach,** such as a defensive guard behind middleware or a disabled button, a local-development default that tests must override, or a transpiler-generated branch. Put a one-line comment right above it saying why it is unreachable. Never use one to skip code that is merely hard to test (inject the failure or create the state instead), and don't "cover" code with events a real browser would block (for example a click on a disabled control). If the code itself is redundant, simplify it instead.
  - API (c8): `/* c8 ignore next */` or `start`/`stop`. 4 sites today (a `start`/`stop` pair is one site): `grep -rn "c8 ignore" api/src`.
  - UI (Vitest v8): `/* v8 ignore next -- @preserve */` before a statement; in JSX, standalone `{/* v8 ignore start -- @preserve */}` … `{/* v8 ignore stop -- @preserve */}` around the element. The `-- @preserve` is required, and comments between JSX attributes or inside an expression are dropped by the build, so they do not work. 9 today: `grep -rn "v8 ignore" ui/src`.
- **Cover every outcome of a route:** success, each validation error, each authorization failure, 404s, and the `catch` path (inject a repository failure, see below).
- **Known bugs:** if a test exposes a bug outside the change's scope, record it as `it.fails('KNOWN DEFECT: …')` and in `PROGRESS.md`, and don't assert the wrong behavior as correct.
- **Cover every outcome of a component:** each render state (loading, empty, error, data), each user action and its failure, each permission variant, and responses that arrive after unmounting.

### How the UI tests work

`ui/test/` holds Vitest tests that run in jsdom and use Testing Library, so they find elements the way a user does: by role, label, and text. `ui/test/setup.ts` cleans up after each test, and tests run in UTC (`TZ` in `ui/vitest.config.ts`) so they behave the same on every machine. A test that is about time zones sets `process.env.TZ` itself.
- Components that call the API: spy on the `apiService` method (`vi.spyOn(apiService, 'getMembers').mockResolvedValue(...)`); use `.mockRejectedValueOnce('boom')` for non-`Error` failures. `ui/test/apiService.test.ts` tests the service itself against a stubbed `fetch` (`mockFetch` in `ui/test/helpers.tsx`).
- `ui/test/helpers.tsx` has data factories (`makeMember`, `makeStudio`, `makeUser`, `daysFromToday`) and `mockFetch`/`ok`/`fail`.
- For races and late responses, return a promise the test resolves later (see the `deferred` helper in the test files) and unmount before resolving.
- Third-party code jsdom cannot run is mocked (for example `qrcode`, which needs a canvas).

### How the API tests work

There are three kinds, all run by the same Vitest command, with their coverage merged by c8:
- **`test/integration/` (black-box):** each file starts the real API as a child process (`node --import tsx src/server.ts`) on a free port against its own throwaway PostgreSQL schema, and talks HTTP only. These tests never import from `src/`. They are the **parity baseline for 6.1–6.3** and must keep passing unchanged while persistence is replaced. Put any behavior reachable over HTTP here.
- **`test/unit/` (in-process):** these import `src/` directly. They hold pure-logic tests (for example `membership.test.ts`) and tests that need internals. `test/helpers/in-process.ts` starts `src/server.ts` inside the worker and exposes the live repositories the routes use (`repos`), the default tenant's context (`ctx`), and `sql(text, params)`, which runs SQL in the server's schema, so a test can:
  - inject a failure by making a repository method fail: `failWhen(repos.members, 'findById', predicate)` or `failNthCall(...)`,
  - insert states no API can create, through `repos` (use `sql` only for a state the ports cannot express, such as setting a class's `spotsLeft`; records are in each table's `data` JSONB column),
  - run the lifecycle timer with `runLifecycleTick()`.

  A worker can import `server.ts` only once, so use one in-process server per file. A unit test that needs persistence without a server creates its own adapter and registers it (see `test/unit/data-setup.test.ts`, which uses the in-memory adapter).
  Failure injection works inside units of work too: the PostgreSQL unit of work passes the same repository objects to its work (the transaction travels in async context), so a spy on `repos` also catches calls made inside a transaction.
- **`test/contract/` (repository contract suite):** `repository-contract.ts` tests every guarantee the ports promise, through the ports only, and each adapter has a small file that runs it (`memory.test.ts`, `postgres.test.ts`) with a factory for an empty store. Every adapter must hold any number of tenants and roll back a failed unit of work. It covers round trips of whole seed records, copies, unique keys, all-or-nothing batches, the concurrency guarantees (class capacity, one booking or waitlist entry per member and class, one cancellation claim, one pass consumption, one access-pass key), unit-of-work ordering and rollback, and tenant isolation. A new repository method needs contract tests here, and an adapter is done only when the suite passes on it. On PostgreSQL every store gets its own schema (dropped after the file); `postgres.test.ts` also tests migrations, schema-name checks, and a lost connection.

Helpers and rules:
- `test/helpers/setup.ts` runs first in every worker: it clears API env vars (including a developer's `DATABASE_URL`), points `DATABASE_URL` at `TEST_DATABASE_URL` with a throwaway `DATABASE_SCHEMA` for the file, and drops that schema afterwards. **Tests must never touch a real database:** never set `DATABASE_URL` in a test to anything but the test database. `test/helpers/database.ts` has the schema helpers.
- `test/helpers/server.ts` strips API env vars, sets `DOTENV_CONFIG_PATH` to a missing file so `api/.env` never leaks in, bootstraps the admin `admin@suite.test`, and stops the API gracefully (needed for coverage).
- `test/helpers/client.ts` keeps the session cookie and sends `X-CSRF-Token` on mutations, like the SPA. Pass `{ csrf: false }` or a string to test CSRF failures.
- `test/helpers/fixtures.ts` builds data through the API: `enrollMember`, `activeMember` (enroll + offline-payment activation), `createStaff`, `setPlan` (a tenant's plan and its own limits: STARTER has 3 seats, one of them the admin's, so raise `maxSeats` in a file that creates more than two staff accounts), `setStarterFeatures`, and `setLicense` (the retired license, for the restricted-admin drill only). `signInPlatform` (`helpers/client.ts`) signs in to the platform console as `PLATFORM_ADMIN`. `tenantRecord` (`helpers/tenants.ts`) builds a tenant to insert through the repositories.
- Tests inside a file run in order and share one server; files run in parallel. Create the data you need rather than relying on seeded members, whose dates go stale. Seeded classes, assets, and tickets are fine to use.
- Always run Vitest through the npm scripts (`api/scripts/vitest.mjs`). On Windows, a bare `npx vitest` started from a lowercase drive letter (`c:\…`, common in VS Code terminals) fails every file with "Vitest failed to find the runner". The launcher also gives each run one temp root, which it deletes after all workers exit.

For a one-off manual smoke test, start the API the same way: set `DATABASE_URL` (a throwaway PostgreSQL, for example a `postgres:17-alpine` container), `DATABASE_SCHEMA=<new name>`, `PORT=5150`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` (12+ chars), then use curl. Authenticated mutations need the session cookie plus the `X-CSRF-Token` header returned by `/api/auth/login` or `/api/auth/me`.

The API reads `api/.env` (see `api/.env.example`). On an empty database, `ADMIN_EMAIL`/`ADMIN_PASSWORD` bootstrap the first admin; while there is no platform account, `PLATFORM_ADMIN_EMAIL`/`PLATFORM_ADMIN_PASSWORD` bootstrap the first platform admin. Other env vars: `DATABASE_URL` (required) and `DATABASE_SCHEMA` (default `public`), `SEED_PROFILE` (`dev` or `demo`, default `demo`: the seed folder), `UI_ORIGINS` (CORS allowlist, credentials enabled), `TRUST_PROXY_HOPS` (reverse proxies in front of the API, default 0), `STUDIO_ID`, `NODE_ENV`, `LICENSE_PUBLIC_KEY`, `APP_VERSION`. `api/src/config.ts` checks them at startup, and the API refuses to start with a message that lists every wrong one; add a new setting there.

## Architecture: current vs. target

- **The runtime database is PostgreSQL** (since milestone 6.2). It stores tenants (`tenants` table, since 6.3 step (a)) and enforces row-level security on every tenant-owned table (since 6.3 step (b)); each tenant has locations (since 6.3 step (c)), and startup creates the default tenant (`studio`), which the unprefixed public routes serve until 6.5. The API needs `DATABASE_URL` (and optionally `DATABASE_SCHEMA`, default `public`) and refuses to start without it; it applies pending migrations on startup. All data access goes through repository ports, and only the PostgreSQL adapter imports the driver (`pg`). `docs/solution-architecture.md` is the **target** design (multi-tenant PostgreSQL behind repository ports) and is the active migration target.
- **Migration rules (Phase 6):**
  - Follow the milestone order: 6.0 tests → 6.1 ports → 6.2 PostgreSQL → 6.3 tenancy → 6.4 platform console and seats → 6.5 demo tenants → 6.6 ops and retirement.
  - Code written from 6.1 onward accesses data **only through repository ports**. No driver or SQL imports outside `infrastructure/persistence/<adapter>/`.
  - Tenant-owned repository methods take a `TenantContext` first.
  - The tenant comes from the server session or the URL slug, never from the request body.
  - Every tenant-scoped endpoint needs a cross-tenant isolation test: `api/test/unit/isolation.test.ts` lists every mounted route in `ROUTES` with how it is covered, and fails when a route is added without an entry. B's users must get 404 (never 403) for A's records, and the cases run with RLS on and with application filtering only.
- **Persistence layout (6.1):**
  - `application/persistence.ts` holds the ports: the record types, one repository interface per collection, the `UnitOfWork`, and the registry (`repositories()`, `unitOfWork()`, `getPersistence()`). Routes, services, and jobs import only this.
  - `application/tenancy.ts` holds `TenantContext`, `TenantStatus`, and the default tenant's id, slug, and name. Routes get the request's context from `tenantContext(req)` (`auth.ts`); jobs use `systemContext(process, tenantId)` and run once per tenant (`repositories().tenants.list()`).
  - `TenantRepository` (`repositories().tenants`) is a **platform repository**: no `TenantContext`, tenant metadata only. So are `plans`, `platformUsers`, `platformSessions`, and `platformAudit` (`PlatformRepositories`; the last three are in `application/platform.ts`). A tenant's records can be written only while the tenant exists (a foreign key on PostgreSQL; the in-memory adapter refuses the write), so tests that use a new tenant insert it first.
  - `infrastructure/persistence/memory/index.ts` is the in-memory adapter (6.2): multi-tenant, with transactions (a failed unit of work is undone through an undo journal). Only tests use it (the contract suite and `data-setup.test.ts`); it proves the ports do not depend on one database.
  - `infrastructure/persistence/postgres/` is the PostgreSQL adapter (6.2, driver `pg`), the runtime store. `index.ts` holds the repositories; `migrations.ts` holds the versioned SQL migrations that `init()` applies (in one transaction, under an advisory lock, recorded in `schema_migrations`). Never edit a merged migration; add the next version. Each record is stored whole as JSONB with key columns generated from it; every tenant-owned table leads with `tenant_id` and unique keys are per tenant. Atomic guarantees are guarded `UPDATE`s; a unit of work is a transaction, serialized per tenant (and schema) by an advisory lock, and the repositories find it through `AsyncLocalStorage`, so calls inside the work join it. A unit of work started inside another is rejected. **Row-level security (6.3 step (b), migration 3):** every tenant-owned table has `ENABLE`/`FORCE ROW LEVEL SECURITY` and a `tenant_isolation` policy on `app.tenant_id`. Every runtime transaction starts with `SET LOCAL ROLE gym_studio_app` (`APP_ROLE`: `NOLOGIN`, owns nothing, no `BYPASSRLS`) and `SET LOCAL app.tenant_id`; a statement outside a unit of work runs in a short transaction of its own, so neither setting lingers on a pooled connection. Platform repositories run without a tenant and see no tenant rows. Migrations run as the connecting user, which must be a superuser, have `CREATEROLE`, or already be granted `gym_studio_app`. `createPostgresPersistence({ connectionString, schema })` takes the schema explicitly (plain lower-case names only).
  - `server.ts` is the composition root: it creates the PostgreSQL adapter from `DATABASE_URL`/`DATABASE_SCHEMA` and registers it with `setPersistence()` before startup.
  - `application/data-setup.ts` runs startup preparation, the admin bootstrap, seeding, and the demo reset, all through the ports.
  - **Locations and the studio record (6.3 step (c)):** `LocationRepository` (`repositories().locations`) holds the tenant's sites; the first (by `createdAt`) is the main location. Classes, rooms, facility assets, and maintenance tickets carry `locationId`, which must name one of their tenant's locations (a composite foreign key on PostgreSQL; the in-memory adapter refuses the write), so tests that insert them through the repositories give them one. **References (#12):** bookings and waitlist entries name an existing member and class (only a *waiting* entry is unique per member and class, so a member can rejoin a waitlist), access passes and orientation requests a member, tickets an asset, classes their instructor, and substitute requests a class and instructors, all of their own tenant. They are checked when the transaction ends (deferred foreign keys on PostgreSQL; the in-memory adapter checks after each call outside a unit of work and at a unit of work's end), so tests create the parents first, and a unit of work may order its steps freely. Enrollments and member accounts keep a deleted member's id on purpose. The studio record (`StudioDetails`) is stored as a profile (`settings.getStudioProfile`) plus the main location's fields (`LOCATION_FIELDS`); read and write it only through `application/studio.ts` (`getStudio`, `saveStudio`, the latter inside a unit of work).
  - **Class schedule (#69, #70, #71):** a class is a weekly recurring template (`days`, `startTime`, `durationMinutes`); there are no dated sessions, and only a substitute request names a date. Staff plan through `/api/schedule` (`routes/schedule.ts`; admin and staff write, franchise owners read); members and visitors read the active classes from `/api/classes` (`application/class-list.ts`). The clash rules are pure functions in `application/schedule.ts`. `time`, `duration`, `trainer`, and `room` on a class are text the server derives from the start time, the roster, and the rooms: never set them alone. A class is cancelled by `cancelledAt` and keeps its bookings and waitlist; `reserveSpot` refuses it. Whatever opens spots calls `fillOpenSpots` (`application/waitlist.ts`) in the same unit of work. No two active classes share a room at overlapping times: an exclusion constraint on PostgreSQL (14 or later, no extension; see migration "rooms"), the same check in the in-memory adapter, and `RoomConflictError` from both. The studio record's `classes` are read from the class list (`getStudioWithClasses`), never from the profile.
- **To add a collection:** add its record type and repository interface to `application/persistence.ts`, implement it in every adapter (in-memory: a table with its unique fields; PostgreSQL: a new migration that also grants the table to `APP_ROLE` and, if it is tenant-owned, enables and forces row-level security with the `tenant_isolation` policy, plus the repository; the adapter tests check every table), add it to `Repositories`, and add its guarantees to the contract suite. Add only methods a caller uses (every adapter method must be covered). If it holds member data, also handle it in the demo reset (`application/data-setup.ts`), member deletion (`routes/members.ts`), and the admin export (`routes/support.ts`). After 6.3, it must also go into tenant export, tenant deletion, and the isolation suite.
- Seed data lives in `database/seeds/<profile>/*.json`: `dev/` (small, one member per lifecycle state) and `demo/` (the full set, used by the tests and when `SEED_PROFILE` is unset). `application/data-setup.ts` reads the folder through `getSeedProfile()`. Tests count the demo seed, so changing `demo/` means updating them. `npm start` keeps each profile in its own PostgreSQL schema (`dev`, `demo`). Leftover `database/data/**/*.db` files are retired NeDB state: never commit them.

### API (`api/src`)
- `server.ts` mounts each router under `/api/<name>`. Route paths are relative to the mount point. On startup it also runs `processMembershipLifecycle()`, then repeats it every 60s, once per tenant, to reconcile scheduled pauses, tier changes, and cancellations (`membership.ts` → `reconcileMemberLifecycle`). A tenant that fails is logged and does not stop the others.
- ESM with `NodeNext` resolution: relative imports **must** use `.js` extensions.
- Response envelope everywhere: `{ success: true, data }` or `{ success: false, error }`.
- **Request input (`http/schemas.ts`, `http/request.ts`):** routes read a body, query, or id only through `readBody(req, schema)`, `readQuery(req, schema)`, and `pathId(req)` (zod schemas; a value that does not fit answers 400 with the schema's message). Unknown fields are dropped, so a new field needs a schema entry before a route can store it; staff edits of a member change only what `memberEditSchema` lists. Express 5 leaves `req.body` undefined when there is no body; `readBody` treats that as `{}`. Branding and the retired license keep their own validators.
- **Errors (`http/errors.ts`):** throw `HttpError(status, message)` for a refusal, also inside a unit of work (it rolls back). Every route's `catch` calls `respondToError(req, res, error, 'Fixed text')`, which answers 500 with that text and logs the details under the request id (`X-Request-Id`); never send `error.message` of an unexpected error. Adapters reject a taken id or unique key with the port's `DuplicateKeyError`; pass `respondToError` a fifth argument to answer it with 409 where a race can cause it. `handleError` is the last middleware, for errors no route handled.
- `auth.ts` is the security core:
  - Login uses scrypt password hashes. Sessions are opaque tokens stored by hash in HttpOnly cookies. The cookie is `<tenant id>.<token>` (since 6.3, #13): `requireAuth` looks the session up in that tenant and sets `req.tenantId`, so `tenantContext(req)` acts for the session's tenant. Sign-in is per tenant: `POST /api/public/t/{slug}/auth/login` (`routes/public.ts` resolves the slug), with `POST /api/auth/login` as the default tenant's alias. The public endpoints (branding, studio, classes, `facility/assets`, enrollment plans, waiver, and `POST enrollments`) are also served under `/api/public/t/{slug}/…` with the same handlers (#14); the unprefixed ones are default-tenant aliases until 6.5. Add a new public endpoint to both, and never mount an authenticated route there.
  - `requireAuth` enforces CSRF on every non-GET request.
  - `requireRoles(...)` checks the four roles: `admin`, `staff`, `franchise-owner`, `member`.
  - `canAccessMember` limits members to their own record.
  - **Staff-only data:** maintenance tickets (and the facility summary, which quotes one) and class waitlist names need a staff role; the public studio record never holds tickets (`application/studio.ts`). A route that can answer a member with a member record must return it through `memberForViewer` (`application/member-view.ts`), which leaves out the admin notes and the duplicate review.
- **License gating is wired into `requireAuth`** (retired model: tenant suspension replaces it, and it is removed in 6.6). Until then: in production, when the license is expired or missing, admin writes are denied. `canRunWithoutActiveLicense` exempts logout, license renewal, access verify, check-in, and `/api/facility/*`. Nothing else reads the license: features and caps come from the plan. It lives in `license.ts`, with Ed25519 offline verification and fail-closed behavior. An unsigned `PUT /api/license` is allowed outside production only.
- **Plans and limits (#22–#24, `application/plans.ts`):** a tenant has a `planCode` and `overrides`; `getEntitlements` combines them. Gate a route on a plan feature with `requirePlanFeature(...)` (`plan-feature.ts`), or `checkPlanFeature` inside a unit of work. Before adding a staff account, location, or member, call `claimSeat`, `claimLocation`, or `claimMember` **in the same unit of work as the write**: units of work run one at a time per tenant, so the limit holds under concurrency. A claim throws `LimitReachedError`, which `respondToError` answers with 403. Lowering a limit never removes what exists. A new way to create or enable staff accounts (such as invitations) must claim a seat. Admins see their usage at `GET /api/plan` and manage sites at `/api/locations` (each has an IANA `timezone`, default `Asia/Kolkata`).
- **Platform console (#18–#22, `/api/platform/*`):** the vendor's accounts, apart from the tenants'. They have their own tables, cookie (`gym_platform_session`, sent to `/api/platform` only), and `requirePlatformAuth` (`platform-auth.ts`); neither kind of session opens the other's routes.
  - Write every platform route except sign-in, sign-out, and `me` with `platformAction({ action, roles, target, failure }, work)` (`platform-action.ts`). It checks the session and role and records refused attempts and failed changes in the audit log; `work` calls `succeeded(repos, …)` inside its unit of work, so a change and its audit event are stored together or not at all. A new action needs an entry in `PlatformAuditAction` (contract) and `AUDIT_ACTIONS` (`http/schemas.ts`).
  - The audit log is insert and list only; the runtime role has no `UPDATE` or `DELETE` on it. Put ids and settings in `details`, never an email, a name, member data, or a secret.
  - Platform routes return tenant metadata and counts only (`routes/platformTenants.ts`). `platform-sales` may read demo tenants and nothing else.
  - Changes to platform records run in `unitOfWork().runPlatform(...)`, one at a time across the platform; changes to one tenant's plan or limits run in that tenant's unit of work.
- **API contract (#67):** `contract/api-contract.d.ts` is the only definition of the types that cross the wire (records, enrollment, session user, roles, branding, license). `api/src/types.ts` and `ui/src/types/index.ts` re-export it; import from those. To change it:
  1. Edit `contract/api-contract.d.ts` and raise its `ApiContractVersion` (MINOR for an addition existing clients can ignore, MAJOR for anything else).
  2. Fix the API and the UI, including the matching `apiService` methods, in the same change; `npm run build` type-checks both sides, and the contract itself (`ui/tsconfig.contract.json`).

  It holds types only (a `.d.ts`): never put a value there, because nothing of it exists at runtime. Types only the API uses belong in the module that owns them, and types only the UI uses (such as `ToastMessage`) in `ui/src/types/index.ts`. Both Dockerfiles copy `contract/` into their build stage.

### UI (`ui/src`)
- `App.tsx` owns global state (session user, members, studio) and orchestration. It routes to `components/admin/AdminDashboard` or `components/member/MemberPortal` based on role.
- **Studio address (6.3, #15):** `services/tenantAddress.ts` takes the studio from `/t/{slug}` (`/` moves to `/t/studio`, `/t/{slug}/join` opens enrollment). `apiService` sends public calls (branding, studio, facility assets, plans, waiver, enrollment, sign-in) to `/public/t/{slug}/…`; authenticated calls go to the unprefixed API and act for the session's studio. UI tests start at `/` (`test/setup.ts` resets the address).
- All network access goes through `services/apiService.ts`. It sends cookies, attaches the CSRF token on mutations, and unwraps the envelope. The base URL is `VITE_API_URL`, else `http://localhost:5000/api` in dev or same-origin `/api` in prod. `services/storageService.ts` is the only place localStorage is touched, and it only deletes what earlier versions cached: never store member data in the browser. Don't put fetch or localStorage calls in components.
- **No offline fallback (#68):** when the API fails, `apiService` throws an error fit to show, and the UI shows that error (or an empty state that says the data is missing), never sample or cached records. `App` replaces the whole view with the error and "Try again"; a panel that loads its own data shows its own error, and must not claim "none" when it could not load. Sample records are in `ui/test/sample-data.ts`, outside the build; `ui/src/data/tiers.ts` holds only how tiers are displayed.
- `branding/BrandingProvider.tsx` applies the admin-configured name, logo, color, theme, font, and currency to the whole UI. Branding comes from public `GET /api/branding` and is stored in `config.db`, which survives demo resets. Changing currency changes formatting only and never converts prices.

### Deployment (`deployment/`)
Single-host Docker Compose reference: an API image plus an nginx UI image that proxies `/api`. The Node scripts are `install.mjs` (first-run), `backup.mjs`, `update.mjs`, and `images.mjs` (signed air-gapped bundles), plus `api/scripts/data-maintenance.mjs`, which did hash-verified NeDB backup and restore (it has nothing to back up since 6.2). The runbook is `docs/phase6-customer-deployment.md`.

All of this belongs to the **retired self-hosted model**. Don't extend it; 6.6 replaces it with vendor hosting (containers plus PostgreSQL) and removes the customer installer, air-gapped bundles, and NeDB scripts. Its customer Compose flows are unverified. The separate local stack `compose.local.yaml` (`npm start -- -docker`) reuses `deployment/api.Dockerfile` and `deployment/ui.Dockerfile`, so 6.6 must keep or move those two files. It runs PostgreSQL as its `db` service.

## Scope rules

- **Payments are deferred to Phase 7**, including billing tenants for plans and seats (manual platform-admin changes until then). Don't add card or bank collection, tokenization, recurring billing, proration, refunds, dunning, or wallet-pass sync. Activation and renewal record a staff confirmation that payment was collected outside the app. Lifecycle features (pause, plan change, cancel, retention) only create records.
- Implement the minimum slice of the active phase only. The active phase is **Phase 6, re-scoped to SaaS multi-tenancy**: one milestone at a time, starting with 6.0. Check `PROGRESS.md`. Don't add Phase 3–5 depth (roadmap §8.1 backlog) until Phase 6 is done, so new features are built tenant-aware.
- A studio can only see its own data. Never add a query, job, export, or endpoint that can return another tenant's records. Platform users (`platform-admin`, `platform-sales`) see tenant metadata only, never member data. Demo reset or seed operations may only ever touch demo tenants.
- Full-stack features change the API and the UI in the same change, with types kept in sync.
- Every change ships with its tests and keeps API and UI coverage at 100% on all four metrics (see "Test coverage rule" above). A change that lowers coverage is not done.
- Every change goes through a feature branch and an auto-merging pull request, starting from the latest `main` (see "Git workflow" above).
- Don't present unverified work as done. `PROGRESS.md` records what was actually verified and what was not.
