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
- DB integration tests require a disposable local database and self-skip otherwise, so CI exercises only the contract tests until a Postgres service is added.
- The audit metadata CHECK covers top-level JSON keys only; nested redaction stays an application responsibility.
- `GuardianConsentRecord` uses `ON DELETE RESTRICT`, so account deletion needs a written retention procedure before launch.
- Contract parsers duplicate a subset of `apps/web/lib/auth/validation.ts`; the web module should delegate to `@learnpassport/contracts` when the forms are wired to the API.
Blocked decisions (need product/legal approval; listed in `docs/Phase4/IDENTITY_ARCHITECTURE.md` section 14): access/refresh token TTLs and absolute session lifetime, cookie names and CSRF mechanism, email provider and copy, guardian-consent legal text plus policy versioning/retention, teacher-verification evidence and reviewer, audit retention, rate-limit thresholds, mobile device binding.
Next task: implement the `/api/v1/auth` controllers on top of these contracts (registration, login, refresh with rotation, logout, verification, reset) with an Argon2id library, web cookie handling, mailer integration, rate limiting and audit writes; then wire the existing `apps/web` auth pages and replace their "Development preview" notices.

## Agent handoff template
Task ID | Branch | Files changed | Commands run/results | Risks | Blocked decisions | Next step
