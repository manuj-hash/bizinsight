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
