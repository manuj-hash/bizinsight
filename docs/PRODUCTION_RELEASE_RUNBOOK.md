# BizInsight production release runbook

**Status: release candidate only. No production migration or deployment is authorized by this file.**
Use the exact tested commit on `hardening/release-candidate`, not `main`.
Obtain separate owner approval for production migrations, deployment, a branch merge,
or any paid infrastructure. Do not reuse another Supabase project or its data for tests.

## Gates (all required before release)

- Green required CI: Node regression suite, native independent-session PostgreSQL
  concurrency and full migration replay, Chromium browser workflows, syntax checks,
  production npm audit, actual disposable Supabase Auth/REST and module browser tests.
- Resolve all critical/high defects and any skipped required test; archive the CI
  run URL, tested commit and migration checksums.
- Confirm current production schema/migration ledger **read-only** against the
  historical equivalents and review the forward SQL, RLS, grants, storage and Auth
  configuration. Never blindly replay 001–010 or the reconstructed staging baseline.
- Owner approves maintenance window and documented recovery point; verify backups
  by restoring to an isolated target. If a safe recovery target is unavailable,
  postpone the production migration.
- Confirm business accounting limitations: historical costs without evidence,
  unclassified supplier charges, charge-credit variance and unrecorded expenses must
  not be presented as verified accounting profit. Explicit landed cost classification
  allocates attributable invoice charges by net goods value; supplier credits on
  a charged invoice invalidate verified valuation until documented credit-cost
  classification, which separately recognizes the difference between recovered
  capitalized cost and removed inventory value.

## Configuration

Node 22 (same as CI). Build from repository root: `npm ci --prefix backend --omit=dev`.
Start: `npm start --prefix backend`. Keep `front-end/` alongside `backend/`; Express
serves both API and frontend. Use a long-running Node host and HTTPS on the approved
public hostname. The production host is an owner decision, not selected by this runbook.

Set `NODE_ENV=production` (startup validates required values without logging them). Set host-managed secrets/configuration using `backend/.env.example` as a template:

- `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` for the explicitly approved production project.
- `SUPABASE_SECRET_KEY`: server-only; never include in frontend, repository or logs.
- `CUSTOMER_IDENTITY_SECRET`: preserve existing stable value. Changing it may break
  recognition of prior customer fingerprints; do not regenerate on redeployment. The
  production guard requires at least 32 characters; if existing configuration does not
  meet this, resolve with the owner without silently rotating the key.
- `BIZINSIGHT_PUBLIC_URL`: exact HTTPS application origin; configure matching Auth
  redirect allow-list for `/signup.html` and test invitation delivery. The invite
  template uses `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=invite`.
- `BUSINESS_TIME_ZONE=Asia/Kolkata`, host-provided `PORT`; keep `CORS_ORIGINS` empty
  for same-origin hosting (otherwise list only approved HTTPS frontend origins).

Do not expose a database URL, SMTP credential, Auth token or secret in CI artifacts,
chat, frontend code, or deployment logs.

## Backup and recovery preparation (requires authorization)

1. Record production project identity, database version, migration ledger,
   running application commit, host config/secret versions, Auth settings and
   current traffic state. Export current schema and relevant grants/policies.
2. Confirm the plan's backup/restore facilities and recovery limits. Use a
   provider-supported restorable backup or encrypted PostgreSQL exports covering
   all required application schemas and data plus a verified supported recovery
   procedure for Auth users, roles, extensions, migration history and storage
   objects/metadata if used. A public-schema-only dump is not a complete backup.
   Keep credentials out of shell history and logs; restrict and encrypt backups.
3. Restore to a **separate disposable** target; validate row counts, foreign keys,
   product stock vs stock ledger, purchase receipt quantities, order balances,
   customer privacy, Auth user/profile linkage and finance totals. Validate login
   using test accounts only. Record recovery time and recovery-point limitations.
4. Stop/queue production writes before applying approved migrations. Record
   the final consistent backup point and keep writes paused until validation passes.

## Approved rollout sequence

1. Inspect the current ledger again and explicitly list only migration versions
   not yet applied. The historical equivalents of 001–009 must not be reapplied.
   010 must be compared with actual schema; do not assume version-name matching.
   Candidate timestamped migrations include privacy, finance/payment/returns,
   purchasing and supplier lifecycle, cost snapshots, service grants and FIFO lots.
   The pending supplier migration was updated on this branch before production
   application; compare file checksums to the specifically approved versions.
2. After approval, take the verified backup and pause writes. Run only the
   reviewed forward migration list in order using a safe, logged migration runner
   that stops upon the first error. Do not use `db reset`, table drops, or
   isolated-test schema/bootstrap SQL against production.
3. Verify SQL signatures, service-role privileges and client RLS, row/ledger
   counts and balances. FIFO migration initializes existing stock as unknown cost
   without changing quantities or inventing historical values.
4. Deploy the approved exact application commit and matching environment.
   `/api/status` proves process liveness only. Verify real database connectivity,
   approved login, permission boundaries, and read-only module pages. Do not
   create financial or inventory test records in production.
5. Resume writes only after owner acceptance. Monitor errors, unauthorized
   requests, Auth delivery, order/payment/stock atomicity and reconciliation.

## Rollback / incident

- Stop writes and preserve logs and transactions if any critical error,
  unexpected balance/quantity mismatch, migration failure or permission leak.
- Roll back the application to the recorded prior exact commit **only after**
  confirming it remains compatible with the new schema. Do not automatically
  reverse schema or delete data.
- If a migration needs database recovery, use the verified recovery plan in an
  isolated target first. A restore to a pre-migration point can lose newer
  transactions; compare post-backup writes and obtain explicit owner approval
  before replacing any live data or switching traffic.
- Prefer reviewed forward fixes for additive schema changes. Preserve payment,
  credit and void audit history. Never manually edit stock balances or finance
  entries to silence a mismatch.

## Safe repeatable staging

The GitHub Actions release-candidate workflow creates a new local Supabase CLI
stack in a temporary CI directory. It has no production connection or keys and
uses locally generated test Auth accounts, Mailpit invitations and synthetic
transactions. It stops the stack without backup afterward. Production cloud
branching/new cloud staging is not required for this test and must not incur
unapproved costs. The reconstructed initial schema is **isolated staging only**.

Locally run `npm ci --prefix backend`, `npm test --prefix backend`,
`node scripts/check-syntax.js`, and `npm audit --prefix backend --omit=dev`.
Set `BIZINSIGHT_REQUIRE_NATIVE_PG=1` and
`BIZINSIGHT_REQUIRE_BROWSER=1` with the tool paths configured as in CI when
running release tests locally. Missing tools must not be counted as passes.
