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

Set `NODE_ENV=production` (startup validates required values without logging them, including publishable versus secret key formats and India business dates). Set host-managed secrets/configuration using `backend/.env.example` as a template:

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

On the approved host, after installing the locked dependencies and injecting the
host-managed environment, run the offline preflight:

```sh
node scripts/check-production-config.js https://APPROVED_PROJECT_REF.supabase.co
```

Use the actual approved project origin, not the placeholder. The preflight
validates the environment and project origin without sending any request or
printing values. It does not authenticate the keys or verify email delivery;
complete those checks through the approved host and Supabase dashboard. A
missing production host/secret configuration is a release gate, not a reason
to copy secrets into CI or regenerate the customer identity key.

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

## Final release validation — 24 December 2026 (IST)

- GitHub Actions run [51405740444](https://github.com/manuj-hash/bizinsight/actions/runs/51405740444)
  for `fc849be0417a3086c6ccb01de4aed77999a67deb` completed successfully:
  52 passed, 0 failed, 0 skipped; zero production dependency vulnerabilities;
  23 isolated migrations; real Auth invitation/activation/login/logout;
  all 15 module pages; actual sales/payment/return/refund forms, employee
  permission grants, departmental messaging, work issues, private complaint
  responses, notifications and publisher responsibility switching. The two tests
  previously skipped on a workstation are mandatory and ran here.
- Read-only cloud metadata: BizInsight's project is healthy (PostgreSQL 17).
  The 14 historical migration versions are still the only recorded migrations.
  The permission-aware product SELECT policy exists; the broad legacy SELECT
  policy does not. Every public application table has RLS and no public
  SECURITY DEFINER function is executable by anon/authenticated. The new payment,
  purchasing, supplier and finance tables do not yet exist in production.
  Thus 001–009 have historical equivalents and 010's intended removal is already
  present. Never blindly replay the historical baseline or mark migration history
  without reviewing the exact applied SQL. The following 12 forward migration
  files are the candidate upgrade, in order (recheck the ledger before approval):
  - `20261223061117_atomic_opening_stock_and_order_idempotency.sql`
  - `20261223064315_customer_privacy_and_archive.sql`
  - `20261223064554_finance_cash_ledger.sql`
  - `20261223064937_restrict_product_cost_access.sql`
  - `20261223065328_order_payment_lifecycle.sql`
  - `20261223065956_supplier_purchasing_receipts.sql`
  - `20261223070452_order_returns_credit_notes.sql`
  - `20261223070940_finance_reconciliation_cost_snapshots.sql`
  - `20261223072000_supplier_payables_returns.sql`
  - `20261223072900_explicit_legacy_service_grants.sql`
  - `20261223073000_inventory_lot_costing.sql`
  - `20261223073100_period_accounting.sql`
- Cloud security advisor: eleven informational alerts for intentionally
  server-only tables with RLS/no client policy; one warning for leaked-password
  protection disabled. The latter is a [Pro-and-above provider feature](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).
  No paid upgrade is authorized; obtain explicit acceptance of the residual
  risk, enforce strong unique employee passwords and verify available Auth
  password, session and rate-limit settings before public launch.
- No deployment target or production host environment was supplied in this
  repository. The checked-in config/guard are testable offline, but actual
  production key validity, stable HMAC identity key, HTTPS origin, Auth redirects,
  email provider and environment settings are unverified. Do not substitute
  staging values or generate a replacement identity secret.

### Isolated logical restore rehearsal

The mandatory native PostgreSQL test reuses the populated `full_staging`
synthetic database. The dedicated socket is created by the test and has no
TCP listening address. It uses `pg_dump --format=custom` and
`pg_restore --clean --if-exists --exit-on-error --single-transaction` into
a distinct, newly created `full_restored` database within this disposable
cluster. The tests compare table contents, constraints, RLS/policies, triggers,
function/table grants, sequence state, Auth-fixture/profile linkage, stock
ledger balances, supplier payable and period report; they attempt restricted
staff operations against the restored database. The temporary archive and
cluster are removed after the test; no production connection string is accepted.
The recovery check is a mandatory native CI subtest, so read the final run result
before relying on it.

Scope: this is an application logical restore rehearsal using cluster roles and
the minimal synthetic Auth fixture, **not** a production backup, full managed
Supabase Auth restoration, cluster-global roles export, Storage object recovery,
or a measured production RPO/RTO. Do not use raw whole-database pg_dump from
hosted Supabase as a substitute for the provider-supported procedure. Follow the
current [Supabase platform recovery guide](https://supabase.com/docs/guides/self-hosting/restore-from-platform)
and [backup guide](https://supabase.com/docs/guides/platform/backups) for roles,
schema, data, Auth secrets, Storage objects, appropriate extension versions
and grants. Store backups encrypted with restricted access. A verified restore
of the actual approved backup to a separate safe recovery target remains a
pre-migration gate; do not use the existing unrelated project as a target.

### Accounting evidence required

| Unverified figure | Required business evidence |
| --- | --- |
| Historical opening stock and historical sale cost | Dated opening quantity/value by SKU, original purchase invoices, goods receipt dates, quantities, unit prices, prior stock movements and any verified lot allocations. A current product cost is not proof of past cost. |
| Historical revenue recognition | Original order/invoice ID, actual completion or delivery date, items, quantities, tax and discount amounts, cancellation and return-credit records. Do not infer completion from order creation. |
| Supplier invoice and landed cost | Supplier invoice number/date, matching purchase and receipt identifiers, net accepted quantities, currency and net unit prices; supplier tax invoice, recoverable versus nonrecoverable tax determination, freight and other purchase charge invoices; authorized allocation/classification documented by evidence reference. |
| Supplier credits and refund reconciliation | Original invoice and receipt, returned quantity/reason, credit note number/date and goods/tax/freight/other breakdown, capitalized-cost recovery classification, actual settlement/refund reference, bank/cash proof. |
| Expenses, other income, taxes and net profit | Complete period-dated operating expense documents (rent, wages, utilities etc.), other income/expense and tax evidence, payables/accruals, opening/closing records and bank/cash statements. Existing postings require a document reference; exact manual cash link is optional and does not represent arbitrary split expense settlement. |
| Cash and accounting agreement | Receipts/vouchers and bank statement transaction references, voids/reversals and outstanding balances, supplier and customer statement reconciliation. Distinguish cash date from financial recognition date. |

The present application preserves unknown history and displays the coverage
limitations rather than manufacturing historic costs or dates. There is no
self-service historical cost backfill or landed-classification correction
workflow; any correction requires a reviewed evidence-based design and audit
history, not editing immutable entries by hand. Recorded profit is not a
certified full set of financial statements or a tax return. Have an authorized
accounting owner review completeness, recognition and tax treatment.
