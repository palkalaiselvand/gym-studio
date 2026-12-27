# Phase 6 exit drills (#47–#50)

Four of the roadmap's exit criteria are drills on a deployed environment (roadmap §8). Each has a checklist for the
person who runs it and, where the platform side can be checked by machine, a run of `scripts/drills.mjs` against the
same environment. Record each result in PROGRESS.md: who ran it, where, when, the time taken, and anything that went
wrong.

`scripts/drills.mjs` needs a platform admin account (`PLATFORM_ADMIN_EMAIL`, `PLATFORM_ADMIN_PASSWORD`) and the
environment's address (`--base-url`, the UI's address). The studios it makes are named "Drill …"; offboard them
afterwards.

## Onboarding: a new studio live in 30 minutes or less, by a non-engineer (#47)

Who: someone outside the engineering team (sales, support, or the studio owner), with a stopwatch.

1. In the platform console (`/platform`), create a studio: name, address, plan, main location, and the owner's email.
   Copy the invitation link (or, with email set up, check that it arrived).
2. As the owner, open the link, choose a password, and sign in.
3. Under Branding & localization, set the name, colours and logo. Save.
4. Under the plans, set each plan's monthly price and which are offered. Save.
5. Under the waiver, read the sample text and replace it with the studio's own (the sample needs a lawyer's review).
6. Under Team access, invite one staff member. Check the seat count shows it.
7. Stop the clock. Note anything that needed help or a second try.

Pass: steps 1–6 in 30 minutes or less, with no engineering help.

Machine check: `node scripts/drills.mjs onboarding --base-url https://…` does steps 1–4 and 6 through the API and
prints the time of each step.

## Sales: a demo in two minutes, reset and expired without engineering help (#48)

Who: a sales account in the console.

1. In the console's Demos, create a demo from a template for a named prospect. Stop the clock when its sign-ins show.
2. Sign in to the demo as its admin; change something (a member, a class).
3. Reset the demo; check the change is gone.
4. Extend it, then delete it; check its address no longer opens.

Pass: step 1 in two minutes or less, and steps 2–4 with no engineering help.

Machine check: `node scripts/drills.mjs demo --base-url https://…`.

## Suspension (#49)

Who: a platform admin and a studio's staff, on the deployed environment.

1. Pick a drill studio with an active member and a staff account (or run the machine check, which makes one).
2. Suspend the studio in the console.
3. While suspended: the member opens their pass, staff check it at the desk, and staff record a check-in. Both work.
4. While suspended: the studio admin tries an administrative change (invite staff, edit plans). It is refused.
5. Reactivate the studio. The same change now works.

Pass: 3 works, 4 is refused, 5 works.

Machine check: `node scripts/drills.mjs suspension --base-url https://…` does all five steps with a new drill studio.

## Backup restore, and one studio's export and delete (#50)

Restore (docs/backup-and-restore.md, "Drill"): restore the latest backup into a separate database, start an API on
it, run `node scripts/stack-checks.mjs smoke` against it, and time the whole restore against the RTO (4 hours).

Export and delete:

1. `node scripts/drills.mjs offboarding --tenant SLUG --base-url https://…` offboards a drill studio, checks that its
   pages close, downloads its final export, and checks another studio still works. It prints when the retention
   window (`TENANT_RETENTION_DAYS`, at least one day) ends.
2. After that: `node scripts/drills.mjs delete --tenant SLUG --base-url https://…` deletes the studio's data and
   checks another studio still works.
3. Run the isolation suite (`npm run test:api`) and the smoke checks against the environment.

Pass: the export holds the studio's data, the delete leaves other studios unchanged, and the isolation suite and smoke
checks pass afterwards.

## Results so far

| Drill | Where | When | Result |
| --- | --- | --- | --- |
| Machine checks: onboarding, demo, suspension, offboarding | Local API on PostgreSQL 16 (development machine) | 2026-12-27 06:39 UTC | All steps passed; delete refused until the retention window ends, as designed |
| People drills (#47, #48), deployed suspension (#49), restore (#50) | — | — | Not run yet: they need a deployed environment and the people named above |
