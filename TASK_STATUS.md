# Task Status
## PH3-001: Initial repository scaffold
Status: scaffold generated, NOT dependency-installed or runtime-verified.
Scope: pnpm workspace, Next.js, Expo, NestJS health endpoint, Prisma foundation, Docker Compose, CI, agent instructions.
Verification: static checks only; install/build/device execution still required.
Blockers: Node packages not installed in authoring environment; Docker and pnpm not available in authoring environment.
Next: install dependencies, generate lockfile, verify apps, fix compatibility issues, commit lockfile and run CI.
Superseded: dependencies are installed and workspace typecheck/lint/test/build now pass (see PH4-01-05 evidence below).
## PH4-01-05: Role-aware authentication UI (web)
Status: implemented; validated by typecheck, lint, unit tests, production build and a production HTTP smoke test. No backend identity integration.
Branch: work is in the `main` working tree, uncommitted. Create `feat/phase-4-1-5-auth-ui` and open a single PR for this task before merging.
Scope:
- Reusable form primitives in `@learnpassport/ui-web` (FormField, SelectField, TextareaField, CheckboxField/Group, PasswordInput, PasswordStrengthIndicator, FormError, NoticeBanner, Button `getButtonClassName`) with CSS Modules and design tokens.
- Client-side validation module for login, student/teacher/parent registration, forgot password and reset password, including password confirmation, class/subject selection, experience range, introduction length, terms and guardian acknowledgement.
- `useAuthForm` hook: field values, blur validation, submit validation, focus-first-invalid-field, `idle`/`submitting`/`integration-pending` states, clear-on-edit.
- Route group `apps/web/app/(auth)`: `/login`, `/register`, `/register/student`, `/register/teacher`, `/register/parent`, `/forgot-password`, `/reset-password` (token read from `searchParams`), `/verify-email`, plus `/auth-demo` (returns 404 in production builds).
- Home page create-account / log-in entry points.
- Copy is honest: no screen claims a session, account, email or verification exists. Guardian acknowledgement is explicitly not legal proof; teacher onboarding lists verification, one-time fee and approval as future backend steps.
Out of scope (unchanged by design):
- No auth API calls, cookies, sessions, tokens, email delivery, payments, refunds, payouts, teacher verification or guardian-consent implementation. No pricing or policy copy was invented. No student data or credentials are sent anywhere.
Files added/changed:
- `apps/web/app/(auth)/**` (layout + 9 pages), `apps/web/app/page.tsx`.
- `apps/web/components/auth/**` (AuthLayout, AuthCard, AuthPageHeader, RoleSelectionCard/List, AuthFormNotice, AuthPendingMessage, AuthSuccessMessage, `forms/*` + CSS Modules).
- `apps/web/lib/auth/{validation,useAuthForm,messages,roles,navigation,query,selection}.ts`.
- `apps/web/tests/{auth-validation,auth-config}.test.mjs`, `apps/web/package.json` (`test` script, `@learnpassport/ui-web` dependency).
- `packages/ui-web/src/components/**`, `packages/ui-web/src/tokens.css`, `packages/ui-web/src/index.ts`, `packages/ui-web/{package.json,tsconfig.json}`.
Commands run (repo root, Windows PowerShell, 2026-10-26) and actual results:
- `pnpm.cmd typecheck` -> PASS. `pnpm -r --if-present typecheck`, 9 projects, every project reported `Done` (includes `packages/ui-web` and `apps/web`).
- `pnpm.cmd lint` -> PASS. `apps/web lint: Done` (only project with a lint script); 0 errors, 0 warnings.
- `pnpm.cmd test` -> PASS. `apps/api` 1 test passed; `apps/web` 30 tests passed, 0 failed (Node test runner).
- `pnpm.cmd --filter @learnpassport/web build` -> PASS. Next.js 15.5.28, "Compiled successfully", 15/15 static pages, routes `/login`, `/register`, `/register/student`, `/register/teacher`, `/register/parent`, `/forgot-password`, `/reset-password` (dynamic), `/verify-email`, `/auth-demo` all emitted.
- Production smoke test (`pnpm --filter @learnpassport/web start`, then HTTP GET): `/login`, `/register`, `/register/student`, `/register/teacher`, `/register/parent`, `/forgot-password`, `/reset-password`, `/reset-password?token=abc123`, `/verify-email` returned 200; `/auth-demo` returned 404, confirming the development-only gate.
- Rendered-HTML spot checks: login shows the "Development preview" notice; `/reset-password` without a token shows "This reset link is incomplete"; teacher registration lists verification, the one-time fee and approval as future steps.
Blockers: none for this task.
Risks / follow-ups:
- All validation is client-side only; it is not authorization and must be re-validated by the backend.
- `/auth-demo` relies on `NODE_ENV === "production"`; a dedicated admin-only showcase should replace it once the backend exists.
- `apps/web` tests import `.ts` files directly through Node type stripping and log `MODULE_TYPELESS_PACKAGE_JSON` warnings; harmless, no test failure.
Blocked decisions (need product owner): guardian-consent mechanics, teacher verification process and fee, refunds/payouts, app-store billing.
Next task: define the backend identity contract (registration, login, email verification, single-use reset token) with transactions, idempotency keys and audit trails, then wire these forms to it and replace the preview notices with real states.
## PH4-02-01: Backend identity architecture (schema, contracts, docs)
Status: implemented and verified locally. **No `/auth` endpoint is wired into `apps/api`**, so no account, session, token or email flow can run yet.
Branch: `feat/phase-4-2-1-identity-architecture` (working tree, not committed; commit/PR requires explicit authorization).
Scope:
- Prisma identity domain: `User`, `UserCredential`, `UserRole`, `StudentProfile`, `TeacherProfile` (+`TeacherSubject`/`TeacherClassLevel`/`TeacherLanguage`), `ParentProfile`, `Subject`, `GuardianStudentRelationship`, `GuardianConsentRecord`, `AuthSession`, `SessionRefreshToken`, `AuthToken`, `AuditEvent`, with matching enums and indexes.
- One forward-only migration adding CHECK constraints, the `AuthToken_one_active_per_user_purpose_key` partial unique index and the `GuardianConsentRecord_student_match` trigger.
- Shared contracts in `@learnpassport/contracts`: role/status vocabulary, permission matrix, `{ code, message, requestId, details? }` error envelope, plain-TypeScript request parsers returning `ContractResult<T>`, DTO interfaces, allowlist serializers and the 13-route auth registry.
- Contract tests (no database) and Prisma-backed integration tests (skipped unless `TEST_DATABASE_URL` points at a local database).
- `docs/Phase4/IDENTITY_ARCHITECTURE.md`.
Out of scope (unchanged by design): registration/login/refresh/logout/verify/reset endpoints, cookie or JWT signing, email delivery, rate limiting, guardian-consent legal text, teacher-verification process and fee, pricing, refunds, payouts, app-store billing. No pricing or policy values were invented.
Files added/changed:
- `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/20261026153727_phase4_2_1_identity_architecture/migration.sql`.
- `packages/contracts/src/{enums,errors,validation,identity,routes,index}.ts`, `packages/contracts/{package.json,tsconfig.test.json}`.
- `packages/contracts/tests/{vocabulary,validation,serialization}.test.mjs`.
- `packages/db/package.json`, `packages/db/tests/{helpers,identity-users,identity-sessions,identity-guardian,identity-audit}.test.mjs`.
- `.gitignore` (`.test-build/`), `docs/Phase4/IDENTITY_ARCHITECTURE.md`, `TASK_STATUS.md`.
Key security decisions:
- Passwords: Argon2id only; DB CHECK requires `algorithm = 'ARGON2ID'` and a `$argon2id$` prefix (≥ 32 chars).
- Tokens (verification, reset, refresh) stored only as SHA-256 hex digests; DB CHECK enforces 64 lower-case hex characters. IP addresses stored only as digests.
- `ADMIN` roles only via `ADMIN_PROVISIONING` granted by a different user; registration parsers reject privileged fields (`role`, `roles`, `status`, `passwordHash`, …) instead of ignoring them.
- Account `ACTIVE` requires `emailVerifiedAt`; `DISABLED` requires `disabledAt`; sessions require `expiresAt > createdAt` and a consistent revocation state.
- Guardian link `ACTIVE` requires `VERIFIED` + `verifiedAt` + no `revokedAt`; consent→relationship student match is enforced by a trigger; consent rows use `ON DELETE RESTRICT` (retention is a deliberate decision).
- Teacher approval requires approved verification, `approvedAt`, `approvedByUserId`, and the approver must not be the teacher.
- `AuditEvent.metadata` rejects known secret keys (top-level keys only; the application must still redact nested data).
- DTOs never expose password hashes, `normalizedEmail`, tokens/digests, IP hashes or audit metadata; auth failures use enumeration-safe generic messages.

Commands run (repo root, Windows PowerShell, 2026-10-26) and actual results:
- `prisma migrate dev --name phase4_2_1_identity_architecture` -> PASS. Migration `20261026153727_phase4_2_1_identity_architecture` created and applied to local `learnpassport`, also applied to local `learnpassport_test`; `prisma generate` run afterwards.
- `pnpm.cmd --filter @learnpassport/db exec prisma validate` -> PASS ("The schema at prisma\schema.prisma is valid").
- `prisma migrate status` against `learnpassport` -> PASS ("2 migrations found", "Database schema is up to date!"). Same result against `learnpassport_test`.
- `pnpm.cmd --filter @learnpassport/contracts test` -> PASS. 41 tests, 41 pass, 0 fail (294 ms).
- `$env:TEST_DATABASE_URL=<local test db>; pnpm.cmd --filter @learnpassport/db test` -> PASS. 30 tests, 30 pass, 0 fail, 3.97 s. Covers normalized-email uniqueness, ACTIVE/verification rule, Argon2id CHECK, admin provisioning and self-provisioning block, profile ranges, token single-active index, session expiry/revocation state, refresh rotation, IP digests, guardian ACTIVE rule, consent student-match trigger, consent revocation, teacher approval plus self-approval block, and audit metadata/resource checks.
- `pnpm.cmd --filter @learnpassport/db test` without `TEST_DATABASE_URL` -> PASS (safe skip). 30 tests, 0 pass, 0 fail, 30 skipped ("# TEST_DATABASE_URL is not set").
- `pnpm.cmd typecheck` -> PASS, 9 projects reported `Done` (includes `packages/contracts`, `apps/api`, `apps/web`).
- `pnpm.cmd lint` -> PASS, `apps/web lint: Done` (only project with a lint script), 0 errors, 0 warnings.
- `pnpm.cmd test` -> PASS. `apps/api` 1 pass; `packages/contracts` 41 pass; `packages/db` 30 skipped (no `TEST_DATABASE_URL` in that shell); `apps/web` 30 pass; 0 failures overall.
- `pnpm.cmd build` -> PASS, `apps/web` production build emitted all 12 app routes plus `_not-found`.
Blockers: none for this task. Hard blockers remain for the *next* task: no mail provider, no token TTL values and no cookie/CSRF decision have been approved.
Risks / follow-ups:
- DB integration tests require a disposable local database and self-skip otherwise; resolved by `PH4-02-02` below, which adds a PostgreSQL 16 CI service and a fail-fast require mode.
- The audit metadata CHECK covers top-level JSON keys only; nested redaction stays an application responsibility.
- `GuardianConsentRecord` uses `ON DELETE RESTRICT`, so account deletion needs a written retention procedure before launch.
- Contract parsers duplicate a subset of `apps/web/lib/auth/validation.ts`; the web module should delegate to `@learnpassport/contracts` when the forms are wired to the API.
Blocked decisions (need product/legal approval; listed in `docs/Phase4/IDENTITY_ARCHITECTURE.md` section 14): access/refresh token TTLs and absolute session lifetime, cookie names and CSRF mechanism, email provider and copy, guardian-consent legal text plus policy versioning/retention, teacher-verification evidence and reviewer, audit retention, rate-limit thresholds, mobile device binding.
Next task: implement the `/api/v1/auth` controllers on top of these contracts (registration, login, refresh with rotation, logout, verification, reset) with an Argon2id library, web cookie handling, mailer integration, rate limiting and audit writes; then wire the existing `apps/web` auth pages and replace their "Development preview" notices.

## PH4-02-02: Repair CI for `@learnpassport/db` Prisma integration tests
Status: implemented and verified locally against a throwaway PostgreSQL 16 database. **Not yet verified on GitHub Actions** (workflow change is uncommitted).
Branch: `feat/phase-4-2-1-identity-architecture` (working tree, not committed; commit/push requires explicit authorization).
Scope:
- Diagnose and fix the CI failure that reported 4 failing test files in `packages/db/tests` with exit code 1.
- Provision a disposable PostgreSQL 16 database for CI, generate Prisma Client, apply migrations before tests, and stop CI from silently skipping the database suite.
Out of scope (unchanged): schema, migrations, security constraints, test assertions, application code, `apps/api`, `apps/web`, lockfile.
Root cause (reproduced locally):
1. `.github/workflows/ci.yml` never ran `prisma generate`. Generated client artifacts live only under `node_modules`, and all four `packages/db/tests/*.test.mjs` files import `@prisma/client` through `tests/helpers.mjs` at module load. Without generation, Node prints `Error: Cannot find module '.prisma/client/default'`, `node --test` marks each of the 4 files as failed and exits 1 — the exact reported signature. Reproduced by renaming the generated `.prisma` directory and re-running one test file.
2. CI had no PostgreSQL service and no `TEST_DATABASE_URL`, so after fixing (1) the suite would have self-skipped: a false green where the integration tests never ran.
3. Nothing ran `prisma migrate deploy`, so a fresh CI database would have had no tables and every assertion would fail with `relation does not exist`.
Safety-check review: `tests/helpers.mjs` only accepts `localhost`/`127.0.0.1`/`::1`. A GitHub Actions service container published on the runner is reachable at `localhost`, so the CI URL passes the guard unchanged; the guard was not weakened.
Files changed:
- `.github/workflows/ci.yml` — `postgres:16-alpine` service with `pg_isready` health check, isolated `learnpassport_test` database, job-level `TEST_DATABASE_URL` plus `REQUIRE_DATABASE_TESTS=1`, an explicit `db:generate` step, and a `db:deploy` step whose `DATABASE_URL` is scoped to that disposable database only.
- `packages/db/package.json` — added `db:deploy` (`prisma migrate deploy`) and `db:status`; `test` now runs `prisma generate` first so a fresh clone or CI runner is self-sufficient.
- `packages/db/tests/helpers.mjs` — `REQUIRE_DATABASE_TESTS=1` turns the skip into a module-load error with an actionable message; default local behaviour still skips.
- `TASK_STATUS.md`.
Verification (local, Windows PowerShell; GitHub Actions run still outstanding):
- Reproduced the CI failure: with the generated client removed, `node --test tests/identity-users.test.mjs` exited non-zero with `Cannot find module '.prisma/client/default'`.
- Created throwaway database `learnpassport_ci_verify` on the local PostgreSQL 16 container and ran the workflow's migrate step: `$env:DATABASE_URL=<verify db>; pnpm.cmd --filter @learnpassport/db db:deploy` -> PASS, "2 migrations found", both migrations applied.
- CI-equivalent test run on that migrated database: `$env:TEST_DATABASE_URL=<verify db>; $env:REQUIRE_DATABASE_TESTS=1; pnpm.cmd --filter @learnpassport/db test` -> PASS. 30 tests, 30 pass, 0 fail, 0 skipped.
- Same command with the generated client deleted -> PASS. 30 tests, 30 pass, 0 fail, 0 skipped, and `.prisma/client` was recreated, confirming the fix for the reported failure.
- Same command with `packages/db/.env` temporarily removed and no `DATABASE_URL` (exactly the CI environment) -> PASS. 30 tests, 30 pass, 0 fail, 0 skipped.
- Negative check: `REQUIRE_DATABASE_TESTS=1` without `TEST_DATABASE_URL` -> exit non-zero, 4 failing files, message "Database integration tests are required but cannot run: TEST_DATABASE_URL is not set…".
- Negative check: `REQUIRE_DATABASE_TESTS=1` with `postgresql://…@db.example.com/learnpassport_test` -> exit non-zero, message "TEST_DATABASE_URL must point at a local database" (guard intact).
- Local ergonomics check: `pnpm.cmd --filter @learnpassport/db test` with no variables -> exit 0, 30 skipped (unchanged).
- Workflow YAML parsed with Python/PyYAML: 1 job, service `postgres` (`postgres:16-alpine`), job env keys `TEST_DATABASE_URL`, `REQUIRE_DATABASE_TESTS`, 9 steps in the expected order.
- `$env:TEST_DATABASE_URL=<verify db>; $env:REQUIRE_DATABASE_TESTS=1; pnpm.cmd test` -> PASS. `apps/api` 1 pass; `packages/contracts` 41 pass; `packages/db` 30 pass (0 skipped); `apps/web` 30 pass; 0 failures.
- `pnpm.cmd typecheck` -> PASS, 8 projects reported `Done` (`packages/db` has no typecheck script).
- `pnpm.cmd lint` -> PASS, `apps/web lint: Done`, 0 errors.
- Throwaway database `learnpassport_ci_verify` dropped afterwards; local `learnpassport` and `learnpassport_test` untouched.
Not verified locally (requires a GitHub Actions run): the service container health check, `localhost:5432` connectivity from the runner, `prisma migrate deploy` against a container-created database, and the final job status.
Blockers: none. Commit/push and the CI run require explicit authorization.
Risks / follow-ups:
- The workflow keeps `pnpm install --no-frozen-lockfile`; switch to `--frozen-lockfile` once the lockfile is committed and CI is green.
- If the job is ever moved into a container (`container:` key), `localhost` no longer reaches the service and both the URL and the helper guard would need revisiting.
- CI applies migrations with `prisma migrate deploy` only; drift detection stays local (`pnpm --filter @learnpassport/db db:status`).
Next task: unchanged from `PH4-02-01` — implement the `/api/v1/auth` controllers once token TTLs, cookie/CSRF strategy and the mail provider are approved.

## PH4-02-03: Production registration API (Phase 4.2.2)
Status: implemented and verified locally (typecheck, static/unit tests, database-backed integration tests over real HTTP, production build). **Uncommitted**: the whole slice is in the `main` working tree; create `feat/phase-4-2-2-registration-api` and open one PR for it before merging.
Scope:
- `POST /api/v1/auth/register/{student,teacher,parent}` in `apps/api`, mounted from the existing `AUTH_ROUTES` contract, returning `201 RegistrationAcceptedResponse` and creating a `PENDING_VERIFICATION` account plus role profile.
- Argon2id password hashing (`@node-rs/argon2`, OWASP floor enforced by configuration).
- Database-backed idempotency with a request fingerprint, replay of the stored response and conflict detection, committed in the same transaction as the account write.
- Distributed rate limiting (`rate-limiter-flexible` on Redis, per-IP *and* per-email bucket per route) that fails closed when the store is unavailable.
- Append-only audit trail for accepted, duplicate, rejected and rate-limited attempts, with allowlisted metadata and pseudonymized IPs.
- Shared error envelope (`ApiErrorResponse`) rendered in exactly one place, including `429`/`503`/`409 IDEMPOTENCY_CONFLICT`.
Out of scope (unchanged by design): sessions, cookies, tokens, email delivery, verification, login/refresh/logout/reset, guardian links and consent records, teacher verification and approval, payments, refunds, payouts, pricing, and any web/mobile form wiring. No policy was invented; the open decisions are carried in `docs/Phase4/REGISTRATION_API.md` §13.
Files added/changed:
- `apps/api/src/auth/**` — `registration.controller.ts`, `registration.service.ts`, `registration-audit.service.ts`, `registration-idempotency.service.ts`, `registration-rate-limit.service.ts`, `password-hasher.service.ts`, `registration.module.ts`.
- `apps/api/src/common/**` — `app-config.ts`, `api-errors.ts`, `api-error.filter.ts`, `request-context.ts`, `request-context.middleware.ts`.
- `apps/api/src/prisma/**`, `apps/api/src/health/health.controller.ts`, `apps/api/src/module.ts`, `apps/api/src/main.ts`.
- `apps/api/tests/foundation.test.mjs` (rewritten), `apps/api/tests/registration-config.test.mjs`, `apps/api/tests/registration-api.test.mjs`, `apps/api/package.json`.
- `packages/contracts/src/{errors,identity,validation}.ts` (`SERVICE_UNAVAILABLE`, registration request/response contracts, idempotency-key parser), `packages/contracts/package.json`, `packages/contracts/tsconfig.build.json`.
- `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/20261026213000_phase4_2_2_registration_api/**`.
- `docs/Phase4/REGISTRATION_API.md`, `.env.example`, `TASK_STATUS.md`, root `package.json`.
Root cause found and fixed during verification: the first end-to-end run returned empty output and failed requests. `tsx` transpiles with esbuild, which does **not** emit `design:paramtypes`, so Nest resolved every implicitly typed constructor parameter as `undefined`; the same code compiles cleanly under `tsc`. Every constructor in the registration stack now uses an explicit `@Inject(Token)`, and `tests/foundation.test.mjs` fails if a provider or controller parameter omits one.
Key decisions:
- Idempotency is a table (`IdempotencyKey`, unique `(scope, key)`, CHECK constraints on key shape, digest shape, response pairing and lock/expiry ordering), not process memory, so a retry survives a restart and is safe across instances.
- The fingerprint excludes `password` (hashing happens outside the transaction) and covers everything else canonically; a reused key with a different payload is `409 IDEMPOTENCY_CONFLICT`.
- Duplicate email returns a generic `409 CONFLICT` (no enumeration) and is audited as `REGISTRATION_DUPLICATE`.
- Rate limiting runs before validation and before any database work; the store failing or timing out yields `503 SERVICE_UNAVAILABLE` with `Retry-After`, never an unbounded pass-through. `REGISTRATION_RATE_LIMIT_STORE=memory` is refused in production and `redis` without `REDIS_URL` stops start-up.
- `REGISTRATION_REQUESTED` is written inside the account transaction; duplicate/rejected/rate-limited rows are best effort, so an audit outage cannot turn a refusal into a success or a `500`.
- Teacher subjects link to the seeded `Subject` catalogue by code; registration never creates a subject from user input.
Commands run (repo root, Windows PowerShell, 2026-10-26) and actual results:
- `pnpm --filter @learnpassport/contracts build` -> PASS (exit 0).
- `pnpm --filter @learnpassport/api typecheck` -> PASS (exit 0, no diagnostics).
- `pnpm typecheck` -> PASS (exit 0); 8 projects reported `Done` (`packages/config`, `packages/contracts`, `packages/domain`, `packages/ui-web`, `apps/api`, `apps/web`, `apps/mobile`, `apps/worker`; `packages/db` has no typecheck script).
- Disposable database `learnpassport_42_tests` created on the local PostgreSQL 16 container (windows port 5436) and migrated with `pnpm --filter @learnpassport/db db:deploy`; `_prisma_migrations` lists all three migrations (`initial`, `phase4_2_1_identity_architecture`, `phase4_2_2_registration_api`).
- `$env:TEST_DATABASE_URL=<learnpassport_42_tests>; $env:REQUIRE_DATABASE_TESTS=1; pnpm --filter @learnpassport/api test` -> PASS (exit 0). 30 tests, 30 pass, 0 fail, 0 skipped, ~20 s. Covers the liveness probe; a `201` plus the persisted rows for each of the three roles; duplicate address; idempotent replay (one account, identical body); key reuse with a different payload; missing and malformed `Idempotency-Key`; invalid payload; `role` in the body; unknown subject; unknown registration role; the absence of secrets in audit, idempotency and error payloads; and a rate-limit block that returns `429` with `Retry-After` and survives a fresh key and a fresh address.
- `$env:TEST_DATABASE_URL=<learnpassport_42_tests>; $env:REQUIRE_DATABASE_TESTS=1; pnpm test` -> PASS (exit 0). `apps/api` 30 pass; `packages/contracts` 41 pass; `packages/db` 30 pass; `apps/web` 30 pass; 0 failures, 0 skipped.
- `pnpm --filter @learnpassport/api build` -> PASS (exit 0, `tsc -p tsconfig.build.json`; `apps/api/dist/main.js` emitted).
- Negative/regression notes: the run that produced no output earlier was the DI/token problem above, not a test-harness problem; after the fix both the direct `node --test` invocation and the `pnpm` script report the same 30 passing tests.
- Throwaway databases `learnpassport_42_tests`, `learnpassport_42_verify` and `learnpassport_shadow_diff` were dropped afterwards; the local `learnpassport` and `learnpassport_test` databases were not touched. Temporary debug harness and log files were deleted.
Not verified: no deployment, no live Redis-backed throttling run (the suite uses the in-memory store, which the configuration permits outside production), and no GitHub Actions run of the new suite (the workflow is unchanged and does not yet set the API test database).
Blockers: none functional. Decisions still blocked upstream: rate-limit thresholds (provisional defaults), guardian-consent policy, teacher verification/approval workflow, verification-email provider and token TTLs, cookie/CSRF strategy for sign-in. All are listed in `docs/Phase4/REGISTRATION_API.md` §13.
Risks / follow-ups:
- `IdempotencyKey` rows are never deleted; a periodic cleanup job using the existing `expiresAt` index is required before retention becomes a storage cost.
- CI does not run `apps/api/tests/registration-api.test.mjs` against a database yet (no service/env for it); adding it needs the same `db:deploy` step the `packages/db` job already has.
- Threshold values are placeholders; they are configuration so the decision can move them without code changes.
- The audit IP digest is only a keyed HMAC when `AUDIT_IP_HASH_SECRET` is set; without it IPv4 addresses are brute-forceable from the digest.
Next task: implement sign-in/session (`POST /api/v1/auth/login`, refresh rotation, logout) once the token TTL, cookie and CSRF decisions are approved, then wire the existing `apps/web` auth pages to these endpoints and replace their "Development preview" notices.

## PH4-02-04: Secure login, sessions, refresh rotation and logout (Phase 4.2.3)

Status: implemented and verified locally (typecheck, lint, unit + database-backed integration tests over real HTTP, production build, migration deploy). **Uncommitted**: the slice is in the `feat/phase-4-2-3-auth-sessions` working tree, branched from the Phase 4.2.2 head (`8ecb8ed`). Nothing was committed, pushed or merged; both PRs still need authorisation.

Scope:
- `POST /api/v1/auth/login` with Argon2id verification, generic credential errors, a dummy-verification path for unknown addresses, and account-state gates (`EMAIL_NOT_VERIFIED`, `ACCOUNT_SUSPENDED`, `ACCOUNT_DISABLED`) that are only reachable after a correct password.
- `POST /api/v1/auth/refresh` with atomic rotation: session row locked with `SELECT ... FOR UPDATE`, conditional token consumption, successor insertion + `replacedByTokenId` link, `lastActivityAt` touch and `SESSION_REFRESHED` audit in one transaction.
- `GET /api/v1/auth/me`, `POST /api/v1/auth/logout` (current device, or every device via the contract's `allDevices`) and `POST /api/v1/auth/logout-all`.
- Access tokens: JWT `HS256` signed with `node:crypto`, 15 min TTL, minimal claims (`sub`/`sid`/`jti`/`iss`/`aud`/`iat`/`exp`/`typ`/`v`), key rotation through `AUTH_ACCESS_TOKEN_KEY_ID` + `AUTH_ACCESS_TOKEN_PREVIOUS_KEYS`, and a reusable `AccessTokenGuard` that validates the backing session row on every request.
- Refresh tokens: 32 random bytes, SHA-256 digest only, 7 day TTL never exceeding the 30 day absolute session, replay detection that revokes the session chain outside a configurable concurrent-retry grace window.
- Browser transport: `HttpOnly` `lp_access`/`lp_refresh` cookies (narrow paths, host-only, `Secure` in production, `SameSite=Lax`), a readable `lp_csrf` double-submit cookie, and an explicit origin allowlist for CORS with credentials.
- Mobile transport: `clientType: "MOBILE"` returns `MobileTokenPair` in the body and sets no cookie; `Authorization: Bearer` for protected routes; no client secret.
- Redis-backed login/refresh throttling (IP, account, token-digest buckets) that fails closed with `503` + `Retry-After`; global `CsrfOriginGuard`; audit events for login success/failure, refresh, reuse detection, session revocation and logout.
- Additive migration: two `AuditAction` values (`SESSION_REFRESHED`, `REFRESH_TOKEN_REUSE_DETECTED`), a partial unique index (at most one valid refresh token per session) and a trigger (a refresh token may not outlive its session).

Out of scope (unchanged by design): email-verification delivery and token consumption (4.2.4), password reset, session listing/revocation handlers (`auth.sessions.*` remain contract-only), per-route RBAC (4.2.5), guardian links/consent, payments, refunds, pricing, and any web/mobile UI wiring. No policy was invented: throttle thresholds are provisional configuration and the open items are listed in `docs/Phase4/AUTH_SESSIONS.md` §13.

Files added/changed:
- `packages/contracts/src/cookies.ts` (new: cookie names, paths, CSRF header, safe-method helpers), `packages/contracts/src/routes.ts` (`auth.logout-all` entry, 14 routes), `packages/contracts/src/index.ts`, `packages/contracts/tests/vocabulary.test.mjs`.
- `packages/db/prisma/schema.prisma` (two `AuditAction` values, refresh-token invariant notes), `packages/db/prisma/migrations/20261027120000_phase4_2_3_auth_sessions/migration.sql` (new), `packages/db/tests/identity-refresh-lifecycle.test.mjs` (new), `packages/db/tests/identity-sessions.test.mjs` (rotation order, session lifetime).
- `apps/api/src/common/` — `auth-config.ts` (new), `audit-metadata.ts` (new), `cookies.ts` (new), `csrf.ts` (new), `throttle.ts` (new), `api-errors.ts`, `app-config.ts`, `app-config` exports for the shared integer reader.
- `apps/api/src/auth/` — `access-token.ts`, `refresh-token.ts`, `session-lifetime.ts`, `authenticated-request.ts`, `current-auth.decorator.ts`, `auth-config.service.ts`, `auth-audit.service.ts`, `auth-rate-limit.service.ts`, `auth-cookie.service.ts`, `auth-user.service.ts`, `session-repository.service.ts`, `login.service.ts`, `refresh.service.ts`, `logout.service.ts`, `access-token.guard.ts`, `csrf-origin.guard.ts`, `auth.controller.ts` (all new); `auth.module.ts`, `password.service.ts` (dummy verification), `registration-audit.service.ts` (shared sanitizer, unused `idempotencyReplay` key removed), `registration-rate-limit.service.ts` (shared throttle helpers).
- `apps/api/src/main.ts` (CORS allowlist + credentials), `apps/api/src/module.ts` (global `APP_GUARD`), `apps/api/package.json` (`test` runs with `--import tsx` so tests can import multi-module TypeScript).
- `apps/api/tests/auth-config.test.mjs`, `apps/api/tests/auth-tokens.test.mjs`, `apps/api/tests/auth-api.test.mjs` (new), `apps/api/tests/foundation.test.mjs` (auth wiring assertions), `apps/api/tests/registration-api.test.mjs` (supplies the now-required auth configuration).
- `docs/Phase4/AUTH_SESSIONS.md` (new), `docs/Phase4/IDENTITY_ARCHITECTURE.md` (§6.1 implemented values, §14 items 1/2/7 marked decided), `.env.example` (auth section), `TASK_STATUS.md`.

Database migration:
- `20261027120000_phase4_2_3_auth_sessions` (additive only): `ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS` for `SESSION_REFRESHED` and `REFRESH_TOKEN_REUSE_DETECTED`; `CREATE UNIQUE INDEX "SessionRefreshToken_one_active_per_session_key" ... WHERE "consumedAt" IS NULL AND "revokedAt" IS NULL`; `enforce_refresh_token_within_session()` trigger on insert/update of `expiresAt`/`sessionId`. No table is rewritten, no row is updated and no existing record is dropped. Applying it to the local development copy of the migration chain required no reset.

New API endpoints (all mounted under the existing `/api/v1` prefix, paths identical to `AUTH_ROUTES`):
- `POST /api/v1/auth/login` → `200 LoginResponse`
- `POST /api/v1/auth/refresh` → `200 RefreshResponse`
- `GET /api/v1/auth/me` → `200 UserResponse`
- `POST /api/v1/auth/logout` → `200 LogoutResponse`
- `POST /api/v1/auth/logout-all` → `200 LogoutResponse`

Environment variables added (documented in `docs/Phase4/AUTH_SESSIONS.md` §10 and `.env.example`): `AUTH_ACCESS_TOKEN_SECRET` (**required**), `AUTH_ACCESS_TOKEN_KEY_ID`, `AUTH_ACCESS_TOKEN_PREVIOUS_KEYS`, `AUTH_ACCESS_TOKEN_ISSUER`, `AUTH_ACCESS_TOKEN_AUDIENCE`, `AUTH_ACCESS_TOKEN_TTL_SECONDS`, `AUTH_REFRESH_TOKEN_TTL_SECONDS`, `AUTH_SESSION_TTL_SECONDS`, `AUTH_REFRESH_REUSE_GRACE_SECONDS`, `AUTH_SESSION_ACTIVITY_TOUCH_SECONDS`, `AUTH_COOKIE_SECURE`, `AUTH_COOKIE_SAMESITE`, `AUTH_COOKIE_DOMAIN`, `AUTH_ALLOWED_ORIGINS`, `AUTH_RATE_LIMIT_STORE`, `AUTH_RATE_LIMIT_PREFIX`, `AUTH_RATE_LIMIT_WINDOW_SECONDS`, `AUTH_RATE_LIMIT_TIMEOUT_MS`, `AUTH_LOGIN_POINTS`, `AUTH_LOGIN_IP_POINTS`, `AUTH_LOGIN_BLOCK_SECONDS`, `AUTH_REFRESH_POINTS`, `AUTH_REFRESH_IP_POINTS`, `AUTH_REFRESH_BLOCK_SECONDS`.

Security controls implemented:
- Generic `401 INVALID_CREDENTIALS` for unknown address and wrong password, with equalized Argon2id work; no session, token or cookie on any failure.
- Account-state checks only after password verification; suspended/disabled/unverified accounts never receive a session.
- Access tokens carry no personal data; `alg` is pinned to `HS256`; signature compared with `timingSafeEqual`; `iss`/`aud`/`typ`/`exp`/`iat` all validated; keys rotate without a database reset.
- Every protected request re-reads the session row (status, expiry, credential version, account state) and loads roles from the database, not from the token.
- Refresh tokens are opaque 256-bit values stored only as SHA-256 digests, rotated on every use, single-successor per session (application conditional update + partial unique index), never outliving the session (application `min()` + database trigger).
- Replay outside the grace window revokes the session with `TOKEN_REUSE_DETECTED` and records `REFRESH_TOKEN_REUSE_DETECTED`; concurrent rotation answers `409` exactly once without logging the user out.
- Cookies: `HttpOnly`, narrow paths, host-only by default, `Secure` in production, `SameSite=Lax`, explicit clearing on logout; refresh token never readable by JavaScript and never in a response body for `WEB`.
- CSRF: global guard, exact `Origin` allowlist plus `x-csrf-token` double submit for cookie-authenticated unsafe requests; a body refresh token on the `WEB` transport is rejected so JavaScript cannot bypass it.
- CORS: explicit allowlist, `credentials: true`, exact-origin echo, no wildcard, no reflection of unknown origins.
- Throttling: four Redis buckets with digest-only keys; store outage fails closed with `503` + `Retry-After`; `memory` refused in production.
- Audit: allowlisted metadata, pseudonymized IP, no passwords/tokens/digests/addresses; tests assert the absence.
- Configuration: every auth setting validated at start-up; a missing/weak secret, a wildcard origin or a non-HTTPS production origin stops the process.

Commands run (repo root, Windows PowerShell, 2026-10-26) and actual results:
- `pnpm --filter @learnpassport/db db:generate` -> PASS (Prisma Client 6.19.3 regenerated after the schema change; run once, serially, no concurrent generation).
- Disposable database `learnpassport_auth_tests` created on the local PostgreSQL 16 container (host port 5436); `DATABASE_URL=<that db> pnpm --filter @learnpassport/db db:deploy` -> PASS, 4 migrations applied including `20261027120000_phase4_2_3_auth_sessions`.
- `DATABASE_URL=<that db> pnpm --filter @learnpassport/db db:status` -> PASS, "Database schema is up to date!".
- `psql` checks on the same database: `_prisma_migrations` lists all four migrations; `pg_indexes` contains `SessionRefreshToken_one_active_per_session_key`; `pg_trigger` contains `SessionRefreshToken_within_session_check`.
- `pnpm --filter @learnpassport/contracts build` -> PASS (exit 0).
- `pnpm --filter @learnpassport/api typecheck` -> PASS (exit 0, no diagnostics).
- `node --import tsx --test tests/auth-config.test.mjs tests/auth-tokens.test.mjs` -> PASS, 24 tests, 24 pass, 0 fail.
- `$env:TEST_DATABASE_URL=<learnpassport_auth_tests>; $env:REQUIRE_DATABASE_TESTS=1; pnpm --filter @learnpassport/api test` -> PASS (exit 0). 83 tests, 83 pass, 0 fail, 0 skipped (~46 s). Includes the 26-case HTTP suite and the Redis-backed throttle suite (Redis reachable on 127.0.0.1:6379), plus the existing registration suite unchanged.
- `pnpm --filter @learnpassport/api test` with no `TEST_DATABASE_URL` -> PASS (exit 0). 44 tests, 44 pass, 0 fail: the database suites self-skip instead of failing.
- `$env:TEST_DATABASE_URL=<learnpassport_auth_tests>; $env:REQUIRE_DATABASE_TESTS=1; pnpm test` -> PASS (exit 0). `packages/contracts` 42 pass; `packages/db` 35 pass (0 skipped); `apps/web` 30 pass; `apps/api` 83 pass; 0 failures.
- `pnpm typecheck` -> PASS (exit 0); 8 projects reported `Done` (`packages/db` has no typecheck script).
- `pnpm lint` -> PASS (exit 0); `apps/web lint: Done`, 0 errors, 0 warnings (only project with a lint script).
- `pnpm build` -> PASS (exit 0); `packages/contracts`, `apps/api` and `apps/web` (`Compiled successfully`) built; `apps/api/dist/main.js` emitted.
- Manual smoke run of `tsx src/main.ts` on a spare port: `/api/v1/health` returns `{"status":"ok"}`, and the startup log confirms the five auth routes, the access/refresh cookie names and the 900 s / 2592000 s TTLs.

Not verified / not run:
- No production deployment, no HTTPS run (so `Secure` cookies were asserted through configuration and unit tests rather than over a real TLS connection).
- No GitHub Actions run. Note the CI job sets `TEST_DATABASE_URL` + `REQUIRE_DATABASE_TESTS=1` for the whole job and applies migrations first, so `apps/api/tests/auth-api.test.mjs` will now execute there as well; the Redis suite skips when Redis is absent, and CI does not provide it.
- `auth.sessions.list` / `auth.sessions.revoke` remain contract-only (not part of this phase).
- Timings of unknown-address vs wrong-password responses were equalized by construction (dummy Argon2id verification) and asserted by behaviour, not measured statistically.

Blockers: none functional. Commit, push and the PRs require explicit authorisation. The upstream decisions in `docs/Phase4/AUTH_SESSIONS.md` §13 (final throttle thresholds/lockout, device-bound refresh tokens, retention, `rememberMe` server-side effect, email provider, RBAC) are still open and are not depended on by this implementation.

Risks / follow-ups:
- The refresh-reuse grace window (10 s default) is a deliberate availability tradeoff; set `AUTH_REFRESH_REUSE_GRACE_SECONDS=0` to treat every replay as theft.
- `AuthSession` and `SessionRefreshToken` rows are never purged; a retention job is required before this becomes a storage or privacy cost.
- The CSRF token is stable for the cookie lifetime (regenerated at sign-in) so two tabs keep working; revisit if per-request rotation is required.
- Without `AUDIT_IP_HASH_SECRET` the audit IP digest is an unkeyed SHA-256 and therefore brute-forceable over the IPv4 space.
- Throttle thresholds are placeholders pending the product decision; they are configuration, so no code change is needed to move them.
- The API test script now uses `--import tsx`; CI runs Node 22, which supports it, but this is the first time the suite depends on the loader.

Next task: Phase 4.2.4 - email verification delivery and consumption (`auth.verify-email`, `auth.resend-verification`) using the existing `AuthToken` flow, then wiring `apps/web` auth pages to `login`/`refresh`/`me`/`logout`. Do not start 4.2.5 (RBAC) or 4.2.6 automatically.

## Agent handoff template

Task ID | Branch | Files changed | Commands run/results | Risks | Blocked decisions | Next step
