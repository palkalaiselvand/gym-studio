# Decisions for the platform owner (#51, #52, #53, #55)

Each decision has a recommendation. The software already runs on the recommended defaults, so a "yes" only needs
recording in PROGRESS.md; a different answer may need a change, noted against each. Written 2026-12-27.

## #51 Seats and limits per plan

| Plan | Locations | Included staff seats | Active members | Features |
| --- | --- | --- | --- | --- |
| STARTER | 1 | 3 | 500 | Member directory, class booking, branding |
| GROWTH | 3 | 10 | 5,000 | Adds facility work and roaming between locations and partner studios |
| ENTERPRISE | 25 | 50 | 25,000 | Adds advanced admin and the support portal |

**Recommendation:** keep these for the first studios, and decide the prices and any per-seat add-on with the first
two or three paying studios. A platform admin can already raise one studio's seats, locations or members without a
release (limits on the studio's page in the console). **If you choose other numbers:** they are edited in the console's
Plans page; the starting values in `api/src/application/plans.ts` only matter for new installations.

## #52 Hosting

**Recommendation:** one region in India: AWS Mumbai (ap-south-1), with managed PostgreSQL (Amazon RDS, Multi-AZ, daily
snapshots and point-in-time recovery), the API, worker and UI as containers (for example ECS on Fargate) behind a
load balancer, and Caddy or the load balancer for certificates. Google Cloud (Mumbai or Delhi) or Azure (Central
India) work the same way; the images depend on no provider's services. Keeping the data in India avoids questions
about transfers abroad under India's data protection law. No object store is needed yet: logos are stored in the
database.

**Needed from you:** the provider, and who holds the account. The backup and deployment documents then get the
provider's specifics.

## #53 Legal, before the first paying studio stores real member data

Gym Studio is the studios' processor: each studio decides what it collects about its members, and Gym Studio stores
and processes it for them. India's Digital Personal Data Protection Act, 2023 applies, with its Rules notified in
November 2025 and most duties starting 18 months later
([PIB notification](https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf)).

**Needed before go-live, drafted by a lawyer:**

1. **Terms of service** between Gym Studio and each studio.
2. **A data processing agreement** (studio as data fiduciary, Gym Studio as processor): what is processed, security,
   breach notice to the studio, subprocessors, deletion at the end.
3. **A privacy policy** for gym-studio's own website and accounts, and a short notice studios can show members.
4. **A subprocessor list:** the hosting provider, and, when turned on, the email and SMS providers, Razorpay (each
   studio's own account), Apple and Google for wallet passes.
5. **Retention and deletion:** today a studio that leaves is kept 30 days (`TENANT_RETENTION_DAYS`), then deleted;
   backups age out after their own window (docs/backup-and-restore.md).

**Points a lawyer should look at in the product:** health answers at enrollment (the PAR-Q), minors joining with a
guardian's signature, the waiver's sample text (marked for legal review in the app), the name a member signs with on
a partner studio's waiver, and marketing consent for first-month tips (off unless the member ticks it).

## #55 The other defaults (Pillar 8 §9)

| # | Decision | Default the software uses | Recommendation |
| --- | --- | --- | --- |
| 1 | Addressing | `/t/{slug}`, plus subdomains and studios' own domains when set up (2026-12-27) | Confirm |
| 2 | Where demos live | Same platform and database, marked as demos | Confirm |
| 3 | Demo windows | 14 days to expiry (extendable), deleted 7 days later | Confirm |
| 5 | Platform staff access to studio data | None, apart from the audited final export of a studio that is leaving | Confirm; add studio-granted support access later |
| 6 | Identity | One account per studio (the same email may be in several studios), separate platform accounts, passwords and secure sessions; no single sign-on yet | Confirm |
| 9 | Suspension | Members keep access while a studio is suspended; access ends at offboarding | Confirm |
| 10 | Staff and locations | An admin can limit a staff account to some locations; without that it sees all | Confirm |
