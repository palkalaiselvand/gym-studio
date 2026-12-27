# Gym Studio

Gym Studio is a multi-tenant SaaS platform for running gyms and fitness studios. The vendor hosts it once. Each
studio business is a tenant with its own members, staff, locations, branding and data. Row-level security in one
shared PostgreSQL database keeps every studio's data apart from every other studio's.

It is built for studios in India:

- rupee prices with GST;
- Indian date and number formats;
- UPI and cards through each studio's own Razorpay account;
- text messages that follow India's DLT rules.

**New here?** Open the [onboarding guide](docs/onboarding.html) in a browser. It has one track for people who
maintain the platform and one for people who use it.

---

## Contents

- [What it does](#what-it-does)
- [Who uses it](#who-uses-it)
- [Quick start](#quick-start)
- [Repository layout](#repository-layout)
- [Architecture](#architecture)
- [Configuration](#configuration)
- [Testing and CI](#testing-and-ci)
- [Deployment](#deployment)
- [API reference](#api-reference)
- [Security and privacy](#security-and-privacy)
- [Status and what is left](#status-and-what-is-left)
- [Documents](#documents)

---

## What it does

| Area | Features |
| --- | --- |
| **Joining** | Each studio has a public join page. The applicant picks a plan, enters contact details, fills in a health questionnaire (PAR-Q; the answers are not stored), and signs the waiver and contract by typing their name. Under-18s need a guardian's co-signature. Referral codes work at sign-up, and possible duplicate accounts are flagged for staff to review. |
| **Memberships** | Staff activate and renew memberships, paid at the desk or online. Members can pause for 14 to 90 days (at most 90 days a year), upgrade or downgrade from the next term, or cancel at the end of the term. A cancellation records an exit reason and offers a retention deal. Lifecycle changes run automatically every minute. |
| **Payments** | Each studio connects its own Razorpay account. Members pay the first month or a renewal online (UPI, cards, netbanking) and can turn on automatic monthly renewal (UPI AutoPay or card). Admins refund in full or in part. A payment counts only once Razorpay's signed webhook or a verified signature confirms it, never on the browser's word alone. |
| **Access** | The member app shows a rotating, signed, one-use QR pass that staff check at the desk. Apple Wallet and Google Wallet passes are optional. Staff record check-ins. |
| **Classes** | A class schedule with rooms, instructors and substitutes. Members book classes and join waitlists, which move up automatically, and see notices when a class is cancelled. |
| **Recovery and training** | Recovery services (sauna, massage, cold plunge) with bookable slots, personal-training credits and sessions, and a cancellation policy. |
| **Orientation** | Members ask for an orientation at a preferred time, or book one of a trainer's open slots. |
| **Loyalty** | Points for visits and referrals, perks to redeem, coupon checks at the desk, and admin adjustments. |
| **Network** | Members can visit the studio's other locations, and partner studios under agreements both studios accept. A first visit to a partner studio needs that studio's waiver. |
| **Facility** | An equipment register, maintenance tickets, planned maintenance, and cleaning rounds. |
| **Messages** | Email through any SMTP provider, and text messages through any SMS gateway behind a small webhook. They cover invitations, first-month tips, and reminders before a pause or membership ends. Both are off until a provider is set up. |
| **Studio setup** | A first-run checklist; branding (name, colours, logo); plans and prices; the waiver text; team invitations within the plan's seats; locations, with staff optionally limited to some of them; subdomains and the studio's own domains; a full data export. |
| **Platform console** | The vendor's console at `/platform`. Create and onboard studios, and change their plans and limits. Suspend, reactivate, offboard and delete studios. Run sales demos that reset and expire on their own. Manage platform users. Read the audit log of every action, the diagnostics, and each studio's traffic. |

## Who uses it

| Person | Where | What they do |
| --- | --- | --- |
| **Platform admin** (vendor) | `/platform` | Creates studios and sets their plans and limits. Handles suspension and offboarding, manages platform users, and reads the audit log and diagnostics. Never sees member data. |
| **Platform sales** (vendor) | `/platform` | Creates, resets, extends and deletes demo studios for prospects. |
| **Studio admin** | `/t/{slug}` | Runs the studio: setup, plans and prices, payments, team, locations, branding, members, refunds, and the data export. |
| **Staff** | `/t/{slug}` | Front desk and coaching. Enrolls and activates members, checks passes and records check-ins, and handles classes, facility work, orientations and bookings. |
| **Franchise owner** | `/t/{slug}` | Reads members, the schedule and facility status, and logs facility tickets, for every location or only the ones an admin assigns. |
| **Member** | `/t/{slug}` | Joins and pays, books classes and services, shows their pass, pauses or changes their plan, and collects points. |

---

## Quick start

You need Node.js 22 or later, plus Docker for the database (or your own PostgreSQL in `DATABASE_URL`). From the
repository root:

```bash
npm start                    # API (watch mode) + UI (Vite) + a PostgreSQL container, with the dev seed
npm start -- -demo           # the same with the full demo seed
npm start -- -docker         # everything in Docker (http://localhost:8080)
npm start -- -reset          # wipe that profile's data first so it is seeded again
npm start -- -help           # every option
```

On Windows use `.\run -demo`; on macOS, Linux or Git Bash use `./run.sh -demo`. The first run installs the `api/`
and `ui/` dependencies.

| Address | What |
| --- | --- |
| http://localhost:5173/t/studio | The studio app (sign in or join) |
| http://localhost:5173/platform | The vendor's platform console |
| http://localhost:5000/api/health | API health |

| Account | Password | Signs in to |
| --- | --- | --- |
| `admin@studio.test` | `local-admin-password` | The studio app as its admin (or set `ADMIN_EMAIL` / `ADMIN_PASSWORD`) |
| `platform@studio.test` | `local-platform-password` | The platform console (or set `PLATFORM_ADMIN_EMAIL` / `PLATFORM_ADMIN_PASSWORD`) |

These accounts are for local use only. Set your own for any shared environment.

**Seed profiles** live in `database/seeds/`. Choose one with `SEED_PROFILE`; it is loaded into an empty database.

- `dev`: a small, predictable studio with 3 classes and 7 members (`*@dev.test`), one in each membership state.
- `demo`: the full sales-demo studio. This is the default, and the tests use it.
- `templates/`: the starting points for sales demos made in the platform console.

**Running the API and UI by hand:**

1. Copy `api/.env.example` to `api/.env`.
2. Set `DATABASE_URL`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` in it.
3. Run `npm run dev` in `api/` and again in `ui/`, in two terminals.

---

## Repository layout

```
├── api/                    Express 5 + TypeScript API, the worker and the migration step
│   ├── src/
│   │   ├── server.ts       Starts the API and mounts every route
│   │   ├── worker.ts       Runs the scheduled jobs (production)
│   │   ├── migrate.ts      Applies schema migrations (release step)
│   │   ├── config.ts       Reads and checks every setting; refuses to start on a wrong one
│   │   ├── auth.ts         Studio sessions, roles, CSRF, tenant context
│   │   ├── platform-auth.ts  Platform (vendor) sessions
│   │   ├── routes/         One router per area (members, classes, payments, platformTenants, ...)
│   │   ├── application/    Business rules: pricing, lifecycle, loyalty, network, payments, wallet, notifications, ...
│   │   ├── http/           Request schemas (zod), errors, rate limits, cookies
│   │   └── infrastructure/persistence/  Repository adapters: memory (tests) and postgres (migrations, RLS)
│   └── test/               Unit, integration and repository-contract tests (100% coverage required)
├── ui/                     React 19 + TypeScript + Vite single-page app
│   └── src/components/     admin/, member/, platform/ (the console), and shared screens
├── contract/               api-contract.d.ts: the request and response types the API and UI share
├── database/seeds/         dev and demo seed data, demo templates
├── deployment/             Dockerfiles, nginx, reference compose file, Caddy example, PostgreSQL role script
├── scripts/                run.mjs (npm start), stack-checks.mjs (smoke/regression), drills.mjs, ci-summary.mjs
├── docs/                   Architecture, deployment, backups, export format, drills, security review, decisions, onboarding
├── product requirement/    The product requirements (pillars 1 to 8) and the implementation roadmap
├── PROGRESS.md             What was built, when, and what is left
└── CLAUDE.md               Working rules for contributors and AI assistants
```

---

## Architecture

```
 Browser (React SPA)                     Vendor's platform console (/platform)
        │  HTTPS, HttpOnly session cookie + CSRF header
        ▼
 nginx (UI image) ── /api ──► API replicas (Express) ──► PostgreSQL (one database, row-level security)
                                    ▲                          ▲
                     Worker (scheduled jobs, one) ─────────────┘
                     Razorpay webhooks ──► /api/public/t/{slug}/payments/razorpay/webhook
                     SMTP / SMS gateway / Apple and Google Wallet ◄── outgoing only
```

- **Clean layers.** Routes validate input and check roles, and `application/` holds the business rules.
  Repositories are ports with two adapters: in-memory for tests, and PostgreSQL in every running environment. A
  contract test suite runs against both adapters.
- **Tenancy.** Every tenant row carries a `tenant_id`. Each statement runs as the `gym_studio_app` role, which has
  no `BYPASSRLS` and owns nothing, with `app.tenant_id` set for the transaction. A query can therefore only see its
  own studio's rows. Platform statements set no tenant, so they see no tenant rows at all. Composite foreign keys
  stop a record from pointing at another studio's records.
- **Sessions.** Opaque tokens stored only as hashes, HttpOnly SameSite=Strict cookies, a CSRF token on every write,
  scrypt-hashed passwords, and sign-in throttling. Platform sessions use their own cookie and table.
- **Jobs.** Membership lifecycle changes, the demo purge, housekeeping and message delivery run every minute: in the
  worker in production, and inside the API locally.
- **Migrations.** Versioned in `api/src/infrastructure/persistence/postgres/migrations.ts` (26 so far) and applied
  by `migrate.js` as a release step. The API and worker refuse to start on a schema that is behind.

More: [docs/solution-architecture.md](docs/solution-architecture.md).

---

## Configuration

The API, the worker and the migration step all read environment variables, which `api/src/config.ts` checks at
startup. A wrong value stops the process with a list of every problem. `api/.env.example` documents each setting.
The main ones:

| Setting | Needed | What it does |
| --- | --- | --- |
| `DATABASE_URL`, `DATABASE_SCHEMA` | Yes | The PostgreSQL database and schema. |
| `UI_ORIGINS` | Yes in production | The browser origins allowed to call the API. |
| `PLATFORM_ADMIN_EMAIL`, `PLATFORM_ADMIN_PASSWORD` | On first start | Creates the first platform admin. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Local only | The seeded studio's first admin. |
| `RUN_MIGRATIONS`, `RUN_SCHEDULED_JOBS` | Production: `false` on the API | Migrations run as a release step, and the jobs run in the worker. |
| `TRUST_PROXY_HOPS` | Behind proxies | Gives correct visitor addresses for rate limits. |
| `TENANT_RETENTION_DAYS` | No (default 30) | How long an offboarded studio is kept before it can be deleted. |
| `PAYMENT_SECRETS_KEY` | For payments | Encrypts each studio's Razorpay secrets. Empty: online payments off. |
| `EMAIL_TRANSPORT`, `EMAIL_FROM`, `SMTP_URL` | For email | Empty: email off. |
| `SMS_TRANSPORT`, `SMS_WEBHOOK_URL`, `SMS_WEBHOOK_TOKEN` | For text messages | Empty: text messages off. |
| `PLATFORM_DOMAIN`, `CUSTOM_DOMAIN_TARGET` | For subdomains and studio domains | Empty: off. |
| `APPLE_PASS_*`, `APPLE_TEAM_ID`, `APPLE_WWDR_CERTIFICATE` | For Apple Wallet | Set all of them or none. |
| `GOOGLE_WALLET_*` | For Google Wallet | Set all of them or none. |

The full table is in [docs/deployment.md](docs/deployment.md#settings).

---

## Testing and CI

```bash
npm test                     # API and UI tests
npm run test:coverage        # with the 100% coverage gate (both)
cd ui && npm run lint        # oxlint
```

- **API:** about 1,340 tests: unit, integration, repository contract and tenant isolation. Set `TEST_DATABASE_URL`
  to run them against PostgreSQL with row-level security too; without it they use the in-memory adapter. Coverage
  must stay at 100% (c8).
- **UI:** about 470 tests with Vitest and Testing Library. Coverage must stay at 100%.
- **Isolation suite** (`api/test/unit/isolation.test.ts`): lists every route the API mounts, and fails when a new
  route has no entry. Each case runs with row-level security both on and off.
- **CI** (`.github/workflows/`): build and lint first, then unit tests with coverage, then smoke and regression
  checks against the Docker stack (`scripts/stack-checks.mjs`).

---

## Deployment

The reference deployment (`deployment/compose.reference.yaml`) uses only portable images:

| Part | Command | How many |
| --- | --- | --- |
| Migration step | `node dist/migrate.js` | Once per release, first |
| API | `node dist/server.js` | One or more |
| Worker | `node dist/worker.js` | Exactly one |
| UI | nginx (proxies `/api`) | One or more |
| PostgreSQL | 16 or 17, ideally a managed service | One, with backups |

Before going live, read the [deployment guide](docs/deployment.md), [backup and restore](docs/backup-and-restore.md),
the [exit drills](docs/drills.md), the [isolation review](docs/security/tenant-isolation-review.md), and the
[decisions for the owner](docs/decisions-pending.md) (hosting, seats, legal).

---

## API reference

Every response is JSON: `{ "success": true, "data": ... }` or `{ "success": false, "error": "..." }`. Writes need
the `x-csrf-token` header from `GET /api/auth/me`. `{slug}` is the studio's address name.

| Prefix | Who | What |
| --- | --- | --- |
| `GET /api/health` | Anyone | Health and database engine |
| `/api/public/t/{slug}/...` | Anyone | Sign-in, invitation preview and accept, branding, studio details, classes, plans, waiver, enrollment, referral check, Razorpay webhook |
| `/api/public/hosts/...` | Anyone (the proxy) | Which studio a host belongs to; TLS check for on-demand certificates |
| `/api/auth` | Signed in | Current session and sign-out; admins also manage staff accounts and invitations |
| `/api/members` | Staff, admin, a member for their own record | List, read, edit, activate, renew, pause, resume, change plan, cancel, check in, duplicate review, delete |
| `/api/classes`, `/api/schedule` | Members book; staff plan | Bookings, waitlists and cancelled classes; classes, rooms, instructors and substitutes |
| `/api/access` | Member, staff | QR pass; verify it at the desk |
| `/api/wallet` | Member, staff | Apple and Google Wallet passes; withdraw a member's passes |
| `/api/payments` | Member, admin | Razorpay settings, checkout, confirm, autopay, payments list, refunds |
| `/api/offerings` | Member, staff | Recovery services and slots, personal training, cancellation policy |
| `/api/orientations` | Member, staff | Orientation requests and trainer slots |
| `/api/loyalty` | Member, staff | Points, perks, redemptions, coupons, adjustments |
| `/api/network` | Member, staff, admin | Home location, roaming rules, partner agreements, partner waivers, visits |
| `/api/facility` | Staff | Assets, tickets, maintenance schedules, cleaning rounds |
| `/api/studio`, `/api/branding`, `/api/studio/domains` | Admin | Studio details, branding, domains |
| `/api/membership-plans`, `/api/waiver`, `/api/setup` | Admin | Plans and prices, waiver text, first-run checklist |
| `/api/locations`, `/api/plan` | Admin | Locations; the studio's platform plan and usage |
| `/api/notifications` | Admin | Messages sent lately (without their text) |
| `/api/support` | Admin | Diagnostics and the studio's full export |
| `/api/platform/...` | Platform users | `auth`, `tenants`, `demos`, `plans`, `users`, `audit`, `diagnostics` |

The exact request and response types are in [contract/api-contract.d.ts](contract/api-contract.d.ts), and the routes
are in `api/src/routes/`.

---

## Security and privacy

- Row-level security on every tenant table, enforced by the database, with an isolation test for every route.
- The platform never handles card or bank details. Payments go through Razorpay's checkout, and each studio's
  Razorpay secret is encrypted (AES-256-GCM) with a key kept outside the database.
- Health questionnaire answers and dates of birth are not stored, only the clearance flag and the signature
  evidence.
- Wallet pass codes are stored only as hashes, and invitation links are never kept in message logs. Logs mask
  addresses and never hold message text or secrets.
- Platform staff cannot read member data. The one exception is a studio's final export during offboarding, and
  that is audited.
- See [docs/security/tenant-isolation-review.md](docs/security/tenant-isolation-review.md). An independent review is
  still needed before the first paying studio.

---

## Status and what is left

Phases 1 to 6 and the Razorpay part of Phase 7 are built; [PROGRESS.md](PROGRESS.md) has the full history. Before
the first paying studio:

1. Run the exit drills on a deployed environment (#47 to #50).
2. Get an independent tenant-isolation review (#46).
3. Decide on hosting, seats per plan and the legal documents ([decisions](docs/decisions-pending.md)).
4. Set up providers and credentials: SMTP, an SMS gateway with DLT registration, and Apple and Google Wallet.

Not built yet: multi-factor sign-in and password reset by email (#54), GST tax invoices, "Connect with Razorpay"
(OAuth), and the remaining Phase 7 items (#79 to #83, #85).

---

## Documents

| Document | For |
| --- | --- |
| [docs/onboarding.html](docs/onboarding.html) | Everyone: a guided tour for maintainers and users |
| [docs/solution-architecture.md](docs/solution-architecture.md) | Engineers: design, layers, data model, security |
| [docs/deployment.md](docs/deployment.md) | Operators: parts, settings, roles, releases, domains |
| [docs/backup-and-restore.md](docs/backup-and-restore.md) | Operators: backups, restore, RPO and RTO |
| [docs/tenant-export-format.md](docs/tenant-export-format.md) | Operators and studios: what an export holds |
| [docs/drills.md](docs/drills.md) | Operators: the Phase 6 exit drills |
| [docs/security/tenant-isolation-review.md](docs/security/tenant-isolation-review.md) | Reviewers: the isolation review |
| [docs/decisions-pending.md](docs/decisions-pending.md) | The platform owner: open decisions |
| [product requirement/](product%20requirement/README.md) | Product: requirements and roadmap |
| [PROGRESS.md](PROGRESS.md) | Everyone: what was built and what is next |
| [CLAUDE.md](CLAUDE.md) | Contributors: working rules |
