# Release candidate checkpoint — 2026-12-23

Base: `fix/permission-boundary-and-integration` at `4accaf928a68a1960b0efecd47f669bb002e3405`.
Local branch: `hardening/release-candidate`. No merge, push, production schema change or deployment.

## Verified locally
- Node 24: npm ci, original contract suite (7 tests), expanded suite (18 tests), backend and frontend syntax checks (including standalone scripts), production dependency audit (0 reported vulnerabilities).
- Actual Express HTTP smoke test: login page and JS served, ten protected route groups reject missing bearer token, public registration is forbidden. No live Supabase calls.
- Controller-level tests with a stubbed DB boundary cover department delegation equality, repeat no-op and invalid permission actions.

## Changes
- Fix the literal backslash-n syntax error in permissions.js and expand CI syntax checker coverage.
- Filter effective assignments by active catalog definition at API and UI catalog boundaries.
- Fix UUID department delegation lookups, avoid repeat grant/revoke side effects, validate boolean and permission action inputs.
- Port compensation input validation/tests from user-management branch without merging its divergent migration.
- Prepare migration 010 to remove residual broad product SELECT policy only after checking the replacement is present; **not applied**.
- Expose the Express app for local HTTP tests; label status as process liveness, not DB health.

## Release blockers and next task
- Verify Supabase project status, migration history, RLS, grants, RPC signatures and actual schema read-only. Migration 001 assumes existing tables and is not a full installation from scratch. The alternative 006 user-management migration conflicts with integration 006; do not run both blindly.
- Reconcile migrations against live ledger, test local/dev PostgreSQL/Supabase with isolated users and data; test roles, inventory/order atomicity and concurrency, customer privacy, invite acceptance and browser workflows.
- Direct Data API column-level visibility (cost and customer PII), permission grant/audit transactional consistency, order idempotency, opening-stock atomicity and payment/finance/supplier workflows remain open.
- Existing source includes reports, staff, customer, communications and analytics modules, but authenticated workflows have not been verified in this pass.
- Deployment requires owner approval, validated environment secrets, database backups and rollback plan. Do not use main baseline for deployment.

## Live reconciliation and transaction pass — 2026-12-23
Read-only verified against project `xyhqqrttbgbwskwdydjw`: 20 public tables (all RLS enabled), 2 private identity tables (RLS disabled but no anon/authenticated table grants), 14 migration ledger entries. The broad legacy product read policy is already absent. Core write RPCs exist with service-role-only execute privileges. Existing counts: 3 Auth users/profiles, 2 products, 1 order and line item, 1 movement, 1 department, 31 permissions. Zero stock-ledger or order-total mismatches; roles: 2 Admin, 1 Staff, no Manager. Supabase advisor warns leaked-password protection disabled; 11 server-only tables intentionally have no RLS policy, with direct client grants revoked.

Candidate migration `20261223061117_atomic_opening_stock_and_order_idempotency.sql`:
- Enable RLS on private identity tables (service-role bypass, existing grants preserved).
- New private order request key registry retains only actor, UUID, HMAC of request, order ID, timestamp. FK preserves request history; no deletes.
- New service-only invoker functions atomically create a product with its opening ledger entry, and serialize same-actor/order-key requests so only one order commits. Conflict with a changed request hash rejected.
- Frontend retains order key + request hash in sessionStorage for retries (not raw contact details). Requires secure context (HTTPS or localhost); closing session loses pending key, so user should check order list before a new submission.
- Backend requires Idempotency-Key UUID for all order creation; older clients must update. New controllers need matching migration before rollout and fail closed if RPC missing. Stable CUSTOMER_IDENTITY_SECRET required.
- PGlite pinned as dev-only dependency: run actual PostgreSQL PL/pgSQL functions and triggers from legacy migrations and new migration against an isolated fixture; tests verify opening ledger, same-key replay, changed-hash conflict, insufficient-stock rollback, simulated opening ledger failure rollback, client execute denial. Not a full Supabase environment, and concurrent multi-connection and real authenticated browser tests remain outstanding.

Do NOT blindly replay numbered migrations or apply candidate to production. Confirm backup/recovery plan and explicit approval. Existing live app remains unchanged. Candidate migration requires prior 001-009 equivalents (confirmed ledger entries, not byte-for-byte migration equivalence). Direct authenticated read permissions still allow broader cost/customer columns than narrow Express projections; a review of the authorized reporting/inventory/customer contract and safe column-level access design remains required before production release.

## Full migration replay and staging gate
- Reconstructed the first five historical schema-only migrations from the migration ledger; removed the production owner backfill and excluded the platform-only RLS-helper revoke. No production rows or identity values are included. `backend/test-support/staging/initial-schema.sql` is for an empty isolated database only, not an upgrade on production.
- The test platform shim provides roles and a minimal auth.users table/uid function, **not** real Supabase Auth. The populated synthetic baseline exercises all numbered and timestamped migrations in order. Fixed legacy migration 001 ordering: normalize user roles before adding the constraint. Production has already applied its historical equivalent; do not replay pre-existing history there.
- `node --test backend/test/staging-migrations.test.js` checks old orders, opening stock ledger, no fabricated historical cost, all application tables RLS, client privilege boundaries, permission grant/disable, and service actor checks.
- Native concurrency suite now also replays the complete schema in a second disposable database. Set `BIZINSIGHT_REQUIRE_NATIVE_PG=1` to fail rather than silently skip. CI installs native tools and runs on the release-candidate branch; neither the test nor workflow connects to any cloud database.
- Hosted staging/real Auth/browser tests still required. Supabase branching is not available on the current Free plan. No production writes or deployment.
