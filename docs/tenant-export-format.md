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
  "excluded": ["password hashes", "the access-pass signing key", "the payment account keys", "sessions", "open invitations and their links", "access-pass tokens", "wallet pass codes"]
}
```

## `data`

Each list holds the records as the API returns them elsewhere (`contract/api-contract.d.ts`).

| Key | Holds |
| --- | --- |
| `members` | Members, with their membership, lifecycle history, membership activity, and staff notes |
| `locations` | The studio's locations |
| `studioProfile` | The studio's description, amenities, trainers, and the like, or `null` |
| `branding` | Name, colors, logo, theme, country, or `null` |
| `setupProgress` | The first-run checklist, or `null` |
| `classes`, `rooms`, `instructors`, `classSubstitutions` | The class schedule |
| `classBookings`, `classWaitlist` | Reservations and waiting lists |
| `enrollments` | Signed enrollments, with their contract snapshots |
| `facilityAssets`, `maintenanceTickets` | Equipment and its maintenance history |
| `maintenanceSchedules`, `hygieneAreas`, `hygieneLogs` | Preventive maintenance and cleaning rounds (#73) |
| `perks`, `loyaltyEntries`, `perkCoupons`, `referralCodes`, `referrals` | The perk catalog, points, coupons, and referrals (#74) |
| `recoveryServices`, `recoveryBookings`, `ptCreditEntries`, `ptSessions` | Recovery slots and personal training (#72) |
| `offeringPolicy` | The no-show and late-cancellation policy, when the studio set one |
| `membershipPricing` | The studio's membership tiers (name, monthly price in rupees with GST included, description, perks, whether offered) and its GSTIN, when the studio set them |
| `waiver` | The studio's own waiver text and version, when the studio set one |
| `roamingRules`, `networkVisits`, `networkAgreements` | Roaming rules, the usage ledger, and the studio's copies of its agreements with other studios (#75). A partner's member appears only by reference. |
| `memberPayments` | Online payments through the studio's Razorpay account (Phase 7): member, purpose, months, amount in rupees, status, and Razorpay's order and payment ids, with each refund (amount, state, reason, and the months it took back). Kept after a member is deleted. |
| `orientationSlots` | Orientation times trainers offered: day, time, length, trainer, location, and note. A time is booked by the orientation request that names it (`slotId`). |
| `partnerWaivers` | Partner studios' members who accepted this studio's waiver before a first visit: the agreement, the member's network reference, the name they signed with, the waiver version, and when. |
| `notifications` | Messages to members and staff (#77): channel, address, template, subject, state, attempts, and when it went. The text is kept for sending and exported; an invitation's text never holds its link. |
| `orientationRequests` | Orientation requests |
| `userAccounts` | Staff and member sign-ins: id, email, role, member, studio, assigned locations (#76), active, created. Never a password hash. |

## Left out

Listed in `excluded`: password hashes, sessions, open invitations and their links, access-pass tokens, wallet pass codes (`walletPasses`), the
access-pass signing key, and the payment account keys (the studio's Razorpay key id and its sealed secrets). They let
someone in, and are worth nothing outside this deployment; the studio has its Razorpay keys in its own dashboard.

## How it stays complete

The export is built from every collection the tenant owns (`TENANT_COLLECTIONS` in
`api/src/application/persistence.ts`). `api/src/application/export.ts` must say for each collection where it goes
or why it stays out, or the build fails. The contract suite fills every collection and checks that the export
holds each one and nothing of another tenant, and on PostgreSQL that every table with a `tenant_id` column is
exported.

## Versions

| Version | Change |
| --- | --- |
| 2 (orientation times, partner waivers) | Same version, more keys: `orientationSlots`, `partnerWaivers`; orientation requests may carry `slotId` and `trainerName`. |
| 2 (messages) | Same version, more keys: `notifications`; members may carry `contactPreferences`. |
| 2 (online payments) | Same version, more keys: `memberPayments`; members may carry `membership.lastOnlinePayment`; `excluded` names the payment account keys. |
| 2 (feature depth) | Same version, more keys: the collections of #72–#76 above; members may carry `homeLocationId`, and accounts `locationIds`. |
| 2 (6.6) | Adds `format` and `tenant`; `studios` (the profile merged with the main location and classes) is replaced by `studioProfile`, `locations`, and `classes`; adds `setupProgress`. |
| 1 (6.1) | First version. |
