# Deployment reference (vendor hosting)

Milestone 6.6 (#42). Gym Studio runs as one hosted service for every studio. This page describes the parts, how a
release goes out, and the rules that keep releases safe. [`deployment/compose.reference.yaml`](../deployment/compose.reference.yaml)
is a runnable reference with Docker Compose; the same images run on any container platform.

## The parts

| Part | Image and command | How many |
| --- | --- | --- |
| API | `gym-studio-api`, `node dist/server.js` (default) | One or more, behind a load balancer |
| Worker | `gym-studio-api`, `node dist/worker.js` | Exactly one |
| Migration step | `gym-studio-api`, `node dist/migrate.js` | Once per release, before the API and worker |
| UI | `gym-studio-ui` (nginx, proxies `/api` to the API) | One or more |
| PostgreSQL | PostgreSQL 16 or 17, ideally a managed service | One, with backups ([backup-and-restore.md](./backup-and-restore.md)) |

Both images are built from `deployment/api.Dockerfile` and `deployment/ui.Dockerfile` (also used by
`compose.local.yaml` and the smoke and regression CI). Nothing depends on a particular cloud provider.

- **The worker** runs the scheduled jobs every minute: membership lifecycle changes, the purge of expired demos, and
  housekeeping (old rate limit counters and metrics). API replicas run with `RUN_SCHEDULED_JOBS=false` so the jobs
  do not run once per replica. Each run is recorded; the platform console's diagnostics
  (`GET /api/platform/diagnostics`) report a job as unhealthy when it has not succeeded for 10 minutes.
- **Local development** (`npm start`, `compose.local.yaml`) runs one API process that migrates at startup and runs
  the jobs itself; both settings default to `true`.

## Settings

The API, worker, and migration step read the same environment variables (`api/.env.example`). Production adds:

| Setting | Value in production | What it does |
| --- | --- | --- |
| `RUN_MIGRATIONS` | `false` | The API and worker check the schema instead of migrating it, and refuse to start if it is behind. |
| `RUN_SCHEDULED_JOBS` | `false` on the API | The worker runs the jobs. |
| `MIGRATION_DATABASE_URL` | the owner role's address | Used by `migrate.js` only; falls back to `DATABASE_URL`. |
| `LOG_LEVEL` | `info` | Pino log level: `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. |
| `TENANT_REQUESTS_PER_MINUTE` | `1200` | Signed-in requests per tenant per minute, across all replicas. |
| `PUBLIC_REQUESTS_PER_MINUTE` | `300` | Public requests per visitor address per minute. |
| `TRUST_PROXY_HOPS` | number of proxies in front of the API | Needed for correct visitor addresses (rate limits, sign-in throttling). |
| `PAYMENT_SECRETS_KEY` | 32 random bytes in base64 (`openssl rand -base64 32`), or empty | Turns on online payments: it encrypts each studio's Razorpay secrets (AES-256-GCM). Store it apart from the database and its backups. Changing it makes every connected studio connect again. Empty: online payments are off. |
| `EMAIL_TRANSPORT` | `smtp`, `log`, or empty | Turns on email to members and staff: invitations, first-month tips, and reminders before a pause or membership ends. `smtp` sends through `SMTP_URL`; `log` writes a line per message (address masked, no text) instead of sending, for trials. Empty: email is off. |
| `EMAIL_FROM` | sender, such as `Lotus Yoga <no-reply@example.com>` | Needed with `smtp` or `log`. Use an address your mail provider lets you send from (SPF and DKIM set up). |
| `SMTP_URL` | `smtps://user:password@smtp.example.com:465` | Needed with `smtp`. Any SMTP provider (Amazon SES, Zoho, SendGrid, Gmail for small studios). |
| `SMS_TRANSPORT` | `webhook`, `log`, or empty | Turns on text messages for members who chose them. `webhook` posts `{"to", "text"}` as JSON to `SMS_WEBHOOK_URL`; `log` only writes a line. Empty: text messages are off. In India, a sender id and every message template must first be registered on DLT with your SMS provider. |
| `SMS_WEBHOOK_URL` | `https://` address of your SMS gateway | Needed with `webhook`. A small adapter in front of the provider (MSG91, Twilio, Gupshup) usually maps `to` and `text` to its own API. |
| `SMS_WEBHOOK_TOKEN` | secret, or empty | Sent as `Authorization: Bearer …` with each text message when set. |
| `PLATFORM_DOMAIN` | `gymstudio.example.com`, or empty | Studios also answer at `{slug}.{PLATFORM_DOMAIN}`. Needs wildcard DNS and certificates; see "Studio subdomains and domains" below. Empty: off. |
| `CUSTOM_DOMAIN_TARGET` | `studios.gymstudio.example.com`, or empty | Lets studio admins add domains of their own (Branding & localization). Each points a CNAME record at this host and proves it with a TXT record. Empty: off. |
| `APPLE_PASS_TYPE_ID`, `APPLE_TEAM_ID` | `pass.com.example.gym`, `ABCDE12345` | Turn on Apple Wallet passes, with the next three. From your Apple Developer account (a Pass Type ID). |
| `APPLE_PASS_CERTIFICATE`, `APPLE_PASS_PRIVATE_KEY`, `APPLE_PASS_KEY_PASSWORD` | PEM text (line breaks may be written as `\n`); the password only if the key has one | The Pass Type ID certificate and its key, which sign every pass. Keep them as secrets. |
| `APPLE_WWDR_CERTIFICATE` | PEM text | Apple's Worldwide Developer Relations intermediate certificate (G4), included in each pass's signature. |
| `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_WALLET_PRIVATE_KEY` | digits, `name@project.iam.gserviceaccount.com`, PEM text | Turn on Google Wallet passes: your Wallet issuer ID and a service account that has access to it in the Google Pay & Wallet Console. |
| `APP_URL` | `https://app.example.com` | The address of the app, used for links in messages (invitations). Default: the first `UI_ORIGINS` entry. |

Each studio's Razorpay dashboard sends webhooks to `https://<API address>/api/public/t/{slug}/payments/razorpay/webhook`
(the admin screen shows the exact address); the API must be reachable from the internet at that address. Select the
events `order.paid`, `payment.captured`, `payment.failed`, every `subscription.*` event, and every `refund.*` event; automatic monthly renewal
needs Razorpay to turn on Subscriptions for the studio's account, and renews a membership only when its webhook arrives.

## Studio subdomains and domains

Every studio is always reachable at `/t/{slug}` on the app's own address. Two more kinds of address are optional (#78):

- **Subdomains:** set `PLATFORM_DOMAIN`, point a wildcard DNS record (`*.gymstudio.example.com`) at the proxy in front
  of the UI, and get a wildcard certificate (DNS challenge) or let the proxy get one per host on demand.
- **A studio's own domain:** set `CUSTOM_DOMAIN_TARGET` to a host whose DNS points at the proxy. The studio's admin adds
  the domain, creates a CNAME record to that host and a TXT record at `_gym-studio.{domain}`, and presses Check. The
  domain answers once the TXT record matches. Certificates come from the proxy's on-demand TLS: before it asks Let's
  Encrypt for a host, it calls `GET /api/public/tls-check?domain={host}`, which answers 200 only for a studio's
  subdomain or a verified domain. `deployment/Caddyfile.example` and `deployment/compose.domains.yaml` set this up with
  Caddy in front of the UI.
- **The UI build** needs `VITE_APP_HOSTS`, the hosts that serve the landing page and the console (for example
  `app.gymstudio.example.com`). At any other host the UI asks `GET /api/public/hosts/{host}` which studio it serves and
  opens it at `/`, `/join` and `/invite/{token}`. Without `VITE_APP_HOSTS` the UI never asks, and only `/t/{slug}` works.
- The UI serves `/api` on the same host, so a studio's domain needs no CORS entry, and sign-in cookies stay on the
  host the member uses. Invitation emails link to the studio's verified domain, else its subdomain, else `APP_URL`.

## Database roles

The decision of 2026-12-18 deferred separate runtime and migration logins to 6.6. They are:

- **Owner** (`gym_owner` in the reference): owns the schema and its tables, and runs the migrations. Only the
  migration step uses it.
- **`gym_studio_app`**: a `NOLOGIN` role without `BYPASSRLS` that owns nothing. The migrations grant it exactly the
  statements each table needs, and row-level security applies to it. The adapter switches to it in every
  transaction (`SET LOCAL ROLE`).
- **Runtime login** (`gym_runtime`): may sign in and become `gym_studio_app`, and nothing else. The API and worker
  connect with it. It cannot create, change, or drop tables.

Create the two logins once (the reference does it in `deployment/postgres-init.sh`):

```sql
CREATE ROLE gym_studio_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE gym_runtime LOGIN PASSWORD '…' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS IN ROLE gym_studio_app;
CREATE SCHEMA gym AUTHORIZATION gym_owner;
GRANT USAGE ON SCHEMA gym TO gym_studio_app;
GRANT gym_studio_app TO gym_owner;
```

`api/test/contract/postgres.test.ts` ("serves through a runtime login that owns nothing") checks this setup.

## A release

1. Build and push both images with the release's version (`APP_VERSION`).
2. Take or confirm a recent backup.
3. Run the migration step: `node dist/migrate.js` with `MIGRATION_DATABASE_URL`. It takes a lock, applies the
   pending migrations in one transaction, prints the schema version, and exits 0. On failure nothing is applied and
   it exits 1: stop the release.
4. Roll out the API replicas and restart the worker. Old and new API replicas run side by side during the rollout.
5. Watch the platform diagnostics (schema version, job health) and the logs.

## Migrations

Migrations are SQL in `api/src/infrastructure/persistence/postgres/migrations.ts`, numbered, applied once, in
order. Because old and new code run against the same schema during a rollout, every migration follows
**expand and contract**:

- **Expand first.** A release may add tables, nullable columns, indexes, and grants. Code that still reads the old
  shape keeps working.
- **Change the code next.** The code writes both shapes, or the new one, and reads either.
- **Contract last, in a later release**, once no running code reads the old shape: drop the column or table.
  Version 15 (the retired license table) is an example: the code stopped reading it a release earlier.
- Never rename in place; add the new name, copy, and drop the old one later.
- A migration that adds a tenant-owned table also enables and forces row-level security with the `tenant_isolation`
  policy, grants it to `gym_studio_app`, and adds the table to the adapter's export and delete lists; the contract
  tests fail otherwise.
- The API accepts a schema newer than its code (expanded ahead of it) and refuses an older one.

## Logs

Every process writes one JSON line per event to standard output (Pino). Lines carry `request_id` (also in the
`X-Request-Id` response header), `tenant_id`, and `route` (as written, such as `/api/members/:id`), or `job` and
`tenant_id` for scheduled work. A line never holds a request body, a password, a token, an email address, member
data, or the database's detail about a record. Collect standard output with the platform's log collector.

## Tenant data

- Export: `GET /api/support/export` (studio admin) and `GET /api/platform/tenants/:id/export` (platform admin,
  while offboarding), in [export format version 2](./tenant-export-format.md).
- Delete: `POST /api/platform/tenants/:id/delete` after the retention window removes every record of the tenant in
  one transaction; its minimal metadata and the platform audit log stay.
- No tenant data is stored in files: logos are in the tenant's settings.
