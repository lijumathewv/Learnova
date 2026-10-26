# Phase 4.2.3.1 - Post-merge stabilization

Status: implemented on `main` (no branch, no commit, no push - changes left in the
working tree for review). Companion to `docs/Phase4/AUTH_SESSIONS.md` (Phase
4.2.3 behaviour) and `docs/Phase4/REGISTRATION_API.md` (Phase 4.2.2).

## 1. Why this task exists

A read-only post-merge audit of Phases 4.2.1-4.2.3 confirmed that the feature work
is present in `main`, that 190 tests pass against a real PostgreSQL 16 and Redis 7,
and that no critical or high-severity security defect exists. It also found
governance and CI gaps that let real coverage disappear silently:

| # | Finding | Severity | Effect before this task |
| --- | --- | --- | --- |
| 1 | CI provisions PostgreSQL but not Redis | MEDIUM | the Redis-backed throttle suite skipped itself in CI, so the only test that proves shared counters work never ran |
| 2 | `apps/api` has no `lint` script and CI has no lint step | MEDIUM | `pnpm lint` reported success while linting only `apps/web` |
| 3 | `TASK_STATUS.md` described 4.2.1-4.2.3 as uncommitted | MEDIUM | the status document contradicted the repository |
| 4 | the API had no explicit `.env` step; only Prisma's import-time read touched it | MEDIUM | a fresh clone could not start the API from the documented steps, the incidental read was invisible and would also happen in production |
| 5 | tracked build artifacts (`tmp-build3.log`, `packages/contracts/.test-build/*.js`) | LOW | generated output in version control |
| 6 | auth integration tests left fixture rows | LOW | 1 `User`, 32 `AuditEvent`, 1 `IdempotencyKey` per run |
| 7 | audit IP digest fell back to unkeyed SHA-256 | LOW | brute-forceable over the IPv4 space in production |
| 8 | `X-Powered-By: Express` response header | LOW | stack fingerprinting |

This document records what changed and what deliberately did not.

## 2. Git evidence

Verified with `git log`, `git merge-base --is-ancestor` and `git branch -avv`
(refresh before relying on it):

- Audited `main`: `1376c138da67f1a04bde3aa3ddcc0fbddbd4a310`
  ("Merge branch 'main' of https://github.com/lijumathewv/Learnova"), identical to
  the remote-tracking `main/main`.
- Phase 4.2.1: merge commit `18e6f8c` - "Merge pull request #1 from
  lijumathewv/feat/phase-4-2-1-identity-architecture" (branch commits `523abae`,
  `743db44`). PR #1 is merged.
- Phase 4.2.2: implementation commit `8ecb8ed` ("feat(auth): implement secure
  role-based registration APIs") on `feat/phase-4-2-2-registration-api`. It is an
  ancestor of `main`, but **no `Merge pull request #2` commit exists**: the branch
  was superseded, and its content reached `main` inside PR #3. PR #2 therefore is
  *not* independently merged and must not be reported as such.
- Phase 4.2.3: merge commit `ab1141d` - "Merge pull request #3 from
  lijumathewv/feat/phase-4-2-3-auth-sessions" (branch commit `c5d8e28`, whose
  parent is `8ecb8ed`). PR #3 is merged.
- GitHub PR review state and Actions conclusions remain **NOT VERIFIED REMOTELY**:
  the repository is private, `gh` is not installed here and the anonymous API
  answers 404. Nothing in this task claims a green pipeline.

## 3. Corrections implemented

### 3.1 CI: Redis service, lint gate, mandatory suites

`.github/workflows/ci.yml`:

- added a `redis:7-alpine` service container published on `localhost:6379` with a
  `redis-cli ping` health check (GitHub starts the steps only once every declared
  service is healthy);
- added job-level `AUTH_TEST_REDIS_URL=redis://localhost:6379` and
  `REQUIRE_REDIS_TESTS=1`;
- added a `pnpm lint` step between `pnpm typecheck` and `pnpm test`;
- kept the PostgreSQL 16 service, the `REQUIRE_DATABASE_TESTS=1` job variable,
  `prisma generate`, the `prisma migrate deploy` step against the disposable
  service database, and the final `pnpm build`.

`apps/api/tests/auth-api.test.mjs` now reads `REQUIRE_REDIS_TESTS`:

- with the flag set, an unreachable Redis throws in the suite's `before` hook, so
  the job fails with an explicit "required but not reachable" message;
- without the flag the previous local behaviour (skip with a reason) is preserved;
- the Redis-outage suite is unchanged in intent: it still proves the throttle
  fails closed with `503` + `Retry-After` and creates no session;
- the suite keeps using a unique `AUTH_RATE_LIMIT_PREFIX` and deletes only keys
  under that prefix - `FLUSHDB`/`FLUSHALL` is never called.

### 3.2 Backend lint enforcement

- `apps/api/eslint.config.mjs`: ESLint 9 flat configuration with
  `@typescript-eslint/parser` + `@typescript-eslint/eslint-plugin` (the same major
  versions `apps/web` already installs; no upgrade, no new rule set invented).
  `dist`, `node_modules` and `coverage` are ignored; test `.mjs` files are parsed
  with two basic rules.
- `apps/api/package.json`: added `"lint": "eslint ."` plus the three devDependencies
  (`eslint`, `@typescript-eslint/parser`, `@typescript-eslint/eslint-plugin`).
- The root `pnpm lint` (`pnpm -r --if-present lint`) now covers `apps/api` and
  `apps/web` with no change to the root script.
- `pnpm-lock.yaml` was regenerated by `pnpm install --offline` from the existing
  store; no dependency version changed.
- No rule was disabled to obtain a pass: `@typescript-eslint/recommended` is applied
  as-is, with only the unused-variable pattern relaxed to `^_` for constructor
  injection.

### 3.3 Test fixture cleanup

`apps/api/tests/auth-api.test.mjs` previously deleted audit rows by `requestId`
prefix and users by `${tag}-` email prefix. Only requests that explicitly sent an
`X-Request-Id` were attributable, and the Redis-outage account used `${tag}@...`
(no dash), which is why every run left one `User`, a handful of `AuditEvent` rows
and one `IdempotencyKey` behind.

Now:

- every client sends a well-formed `X-Request-Id` inside the run's tag by default
  (`startApi(overrides, tag)` -> `server.nextRequestId()`), so even an audit row
  written for an unknown address - which has no account to reference - is
  attributable; explicit per-test request ids still win;
- `cleanup(prisma, tag)` resolves the run's accounts by email prefix, deletes their
  audit rows *first* (`AuditEvent.actorUserId`/`subjectUserId` are
  `ON DELETE SET NULL`, so ordering matters), then deletes the users and lets the
  existing cascades remove credentials, roles, profiles, sessions and refresh
  tokens; finally it removes tag-prefixed audit rows without an account and
  tag-prefixed `IdempotencyKey` rows;
- every `after` hook (including the Redis-outage suite) runs `cleanup` and then
  `assertNoResidue`, which fails the suite if any fixture row survived - repeated
  runs are now verified, not assumed;
- filters stay fixture-specific (`tag` is a fresh `randomUUID` prefix per suite, so
  parallel runs cannot collide); nothing truncates or resets the database.

### 3.4 Tracked build artifacts

- `tmp-build3.log` and `packages/contracts/.test-build/*.js` are generated output:
  the log is a captured build log, and `.test-build` is `tsconfig.test.json`'s
  `outDir`, recreated by `pnpm --filter @learnpassport/contracts test`.
- `.gitignore` gained `tmp-build*.log`, `*.log` and a comment on the existing
  `.test-build/` rule.
- Both paths were removed from the index with `git rm --cached` (staged deletions,
  **not committed**); the files remain on disk. No history was rewritten and
  `git clean`/`git reset` were not used.

## 4. Environment configuration

Before this task the API had no explicit environment-file step of its own. It read
`process.env`, and the root `.env` was only picked up as a side effect of importing
Prisma Client (Prisma's runtime loads `.env` when the module is first imported,
walking up from the working directory). That incidental read is undocumented,
unconditional - it also happens in production - and invisible: nothing logs it, a
missing file is not reported, there is no way to point at another file, and a clean
checkout still failed at start-up with "AUTH_ACCESS_TOKEN_SECRET is required"
because the shipped `.env` contains no auth secret.

`apps/api/src/common/env-file.ts` makes the step explicit and ordered; it is called
first thing in `bootstrap()`:

1. **Process environment** - deployment platform, shell, CI, tests. Always wins.
2. **`API_ENV_FILE`** - optional explicit path (absolute, or relative to the working
   directory). If set but missing the process stops, so a typo cannot silently fall
   back to defaults.
3. **`<workspace root>/.env`** - discovered by walking up from the working directory
   to the first directory containing `pnpm-workspace.yaml` (bounded to 5 levels, so
   a checkout nested inside another project cannot pick up an unrelated file).
   Skipped entirely when `NODE_ENV` is `production` or `test`.

Guarantees:

- an existing process variable is snapshotted and restored around
  `process.loadEnvFile`, so "the environment wins" does not depend on Node's own
  precedence behaviour, and the test harness cannot be polluted by a developer's
  `.env`;
- `loadEnvironmentFile` also fills a caller-supplied record (`env`) with the keys
  the file contributed and treats values already in it as pre-configured.
  `process.loadEnvFile` itself only writes to `process.env`, so the snapshot is the
  union of both records and the contributed keys are mirrored back afterwards;
- only the file path and the count of supplied variables are logged - never a value,
  so a database password or a signing secret cannot reach the log. The count can be
  zero: Prisma Client loads `.env` itself when it is imported (before `bootstrap()`
  runs), so the keys are frequently already present and the log then reports "Read
  <path> (every variable it defines was already set)";
- `process.loadEnvFile` needs Node >= 20.12; the repository targets Node 22 (CI) and
  the docs state the requirement. If the runtime is older and a file exists, the
  process stops with an explicit message instead of starting unconfigured;
- nothing is hardcoded, no secret is created or committed, and `.env`/`.env.*` stay
  git-ignored (`.env.example` is the only tracked template).

Remaining split (documented, not hidden): the Prisma CLI reads `packages/db/.env`
because Prisma only looks next to the schema. The root `.env` is canonical for the
API; `DATABASE_URL`/`REDIS_URL` must be kept in sync in `packages/db/.env`, or
exported in the shell. See §9.

Files: `.env.example` (loading rules, secret generation, `API_ENV_FILE`, test
variables, PostgreSQL port corrected to the compose mapping), `docs/Phase3/PHASE3_RUNBOOK.md`
(setup steps), `docs/Phase4/AUTH_SESSIONS.md` §10-§11.


## 5. Test evidence

Verification ran on a dedicated, disposable database
(`learnpassport_stabilization_423`) that was created for this task, migrated with
`pnpm --filter @learnpassport/db db:deploy`, and never pointed at the development
database `learnpassport`. Redis was the local `redis:7-alpine` container on
`127.0.0.1:6379`. The exact commands and their output are recorded in
`TASK_STATUS.md` (PH4-02-05) and in the completion report.

The suite grew by the new `env-file.test.mjs` (8 tests), two audit-configuration
tests in `registration-config.test.mjs`, two production start-up tests and the
health/`X-Powered-By` probe in `auth-api.test.mjs`.

Final full-workspace run (`pnpm test`, exit 0):

| Suite | Tests | Pass | Fail | Skip |
| --- | --- | --- | --- | --- |
| `packages/contracts` | 42 | 42 | 0 | 0 |
| `packages/db` | 35 | 35 | 0 | 0 |
| `apps/web` | 30 | 30 | 0 | 0 |
| `apps/api` | 96 | 96 | 0 | 0 |
| **Total** | **203** | **203** | **0** | **0** |

Immediately afterwards the disposable database was queried directly: `User`,
`AuthSession`, `SessionRefreshToken`, `AuthToken`, `AuditEvent`,
`IdempotencyKey`, `GuardianConsentRecord` and `GuardianStudentRelationship` all
held 0 rows, so repeated runs no longer accumulate fixtures.

Two further defects surfaced during this verification and were fixed in the same
scope:

1. `loadEnvironmentFile` accepted an `env` record and documented that it populates
   it, but `process.loadEnvFile` only writes to `process.env`. A caller-supplied
   record therefore stayed empty and `appliedKeys` was computed against the wrong
   object. The snapshot is now the union of `process.env` and the caller's record,
   and the contributed keys are mirrored back; a dedicated test covers both
   directions.
2. `auth-api.test.mjs` inherited `AUTH_ALLOWED_ORIGINS` and `AUTH_COOKIE_SECURE`
   from the developer's shell. With `AUTH_ALLOWED_ORIGINS=https://app.example` in
   the environment, every browser-origin request answered `403` and 23 tests
   failed without any code change. Both variables are pinned in `apiEnv` now, and
   `API_ENV_FILE` is dropped unless a test sets it; the suite was re-run with the
   hostile value still exported (29/29 pass) to prove the isolation.

## 6. Audit IP pseudonymization

`hashIpAddress` already used HMAC-SHA256 whenever `AUDIT_IP_HASH_SECRET` was set;
the gap was that production could start without it. Now:

- `resolveAuditConfig` throws in production when the secret is missing
  ("AUDIT_IP_HASH_SECRET is required when NODE_ENV=production");
- production requires at least 32 characters (256 bits of key material); outside
  production 16 characters remain acceptable so local runs stay convenient;
- the digest column (`AuditEvent.ipHash`, 64 hex characters) and the audit event
  schema are unchanged, and a raw address is still never stored or logged;
- tests cover the production refusal, the short-secret refusal, the unchanged local
  behaviour, digest stability and the fact that a different key produces a
  different digest.

Rotation implications (the reason the secret is treated like a credential):

- digests are not reversible, so a rotation cannot be back-filled: rows written
  before and after the change will not correlate for the same address;
- record the cut-over timestamp in the incident/change log, because
  "all events from address X" queries are only valid within one key epoch;
- the API reads the value once at start-up, so rotation is a restart-deploy, not a
  hot reload; existing sessions keep working (`AuthSession.ipHash` is stored, not
  recomputed).

## 7. Server identification

`main.ts` disables the Express `X-Powered-By` setting before the first request.
CORS, CSRF, cookies and the error envelope are untouched, and the rejected
preflight status was deliberately left as-is (changing a status code is not a
security fix and would break the existing contract tests). A live assertion in
`auth-api.test.mjs` checks that `/api/v1/health` answers `200` with no
`x-powered-by` header.

## 8. Security review of the untouched controls

Nothing in this task changed the authentication architecture. Re-confirmed by the
tests and by reading the code paths:

- Argon2id hashing and verification with the OWASP floor enforced by configuration
  and by a database CHECK constraint;
- generic `401 INVALID_CREDENTIALS` for unknown address and wrong password, with
  equalized verification work;
- registration and login throttling (per IP and per account) that fails closed with
  `503` when the store is unavailable, and refuses `memory` in production;
- access-token signature, `alg` pinning, `iss`/`aud`/`typ`/`exp` validation and a
  session re-read on every protected request;
- refresh-token rotation with `SELECT ... FOR UPDATE`, digest-only storage, replay
  detection and revocation outside the grace window (unchanged: the 10 s grace
  period is deliberate and stays as-is);
- session revocation on logout and logout-all, with immediate effect;
- cookie attributes (`HttpOnly`, narrow paths, host-only, `Secure` in production,
  `SameSite=Lax`) and the double-submit CSRF token;
- exact-origin CORS allowlist with credentials, no wildcard, no reflection;
- mobile token transport unchanged (`tokens` only for `MOBILE` clients, never for
  `WEB`);
- security audit events with an allowlisted metadata vocabulary, no email, token,
  digest or address;
- guardian-consent and role-based registration restrictions untouched.

Remaining tradeoffs are documented rather than redesigned: the refresh grace window,
the stable CSRF value per cookie, no retention/purge job yet for `AuthSession`/
`SessionRefreshToken`/`IdempotencyKey`, and no device binding for refresh tokens.


## 9. Remaining risks and technical debt

Non-blocking, listed so they are not forgotten:

1. **Prisma env-file split, and Prisma's own `.env` read.** The Prisma CLI reads
   `packages/db/.env`; the API and the documented setup use the root `.env`. Prisma
   Client also loads `.env` at import time (it walks up from the working directory),
   so a production image that ships a `.env` would still have that file applied even
   though `common/env-file.ts` refuses to read one there. Prisma offers no env-file
   flag, and moving the schema would change Prisma Client generation: the accepted
   mitigation is "no `.env` in a deployment artifact", documented in `.env.example`,
   the runbook and §10. Resolving it properly needs a deliberate decision (for
   example a `prisma.config.ts` migration) rather than a drive-by change.
2. **GitHub PR/Actions metadata unverified.** Merge commits prove the branches
   landed; PR review state and the last workflow conclusion need an authenticated
   `gh` session.
3. **Remote name.** The only remote is named `main`, not `origin`, which makes
   `git push main main` ambiguous to read and blocks the usual `origin/main`
   shorthand. Renaming a remote was explicitly out of scope here.
4. **`pnpm install --no-frozen-lockfile` in CI.** The lockfile is tracked; switch to
   `--frozen-lockfile` once a green run confirms the resolution is stable.
5. **`tsx` loader dependency in the API test script.** CI runs Node 22, which
   supports `--import tsx`, but this is the first suite that depends on it.
6. **No retention job** for `AuthSession`, `SessionRefreshToken`, `AuthToken`,
   `IdempotencyKey` or `AuditEvent`; the indexes exist, the job does not.
7. **Web and mobile are not wired to the API yet** (Phase 4.2.3 boundary): the auth
   pages still show "Development preview" notices. Scheduling that work is part of
   the Phase 4.2.4 hand-off, not of this stabilization.
8. **`migrate dev` drift risk.** The Phase 4.2.3 migration adds a raw-SQL partial
   index and a trigger that Prisma does not model; `prisma migrate dev` on a
   long-lived development database may report drift. Use `db:deploy` +
   `db:status` locally, and treat `migrate dev` as a fresh-database tool.

## 10. Manual deployment considerations

- Provide `AUTH_ACCESS_TOKEN_SECRET` (>= 32 characters) and
  `AUDIT_IP_HASH_SECRET` (>= 32 characters) from the platform's secret store.
  Neither may be committed, logged or echoed by a script; the API refuses to start
  without them in production.
- Provide `REDIS_URL` and keep both throttle stores on `redis`; `memory` is a
  start-up error in production.
- Provide explicit `AUTH_ALLOWED_ORIGINS` with `https` origins only, and
  `AUTH_COOKIE_SECURE=true` (the default in production). TLS must terminate in
  front of the API.
- Set `TRUST_PROXY_HOPS` to the real number of proxies; at `0` the
  `X-Forwarded-For` header is ignored and the socket peer address is used for
  throttling and audit.
- The production process does not read a local `.env` through this loader. Prisma
  Client still loads one at import time (see §4); it never overrides a variable the
  platform already provides, but it can supply keys the platform does not, so a
  deployment artifact must not contain a `.env` file. Configuration belongs in the
  platform (containers, systemd `EnvironmentFile`, Kubernetes secrets).
- Apply the four migrations with `prisma migrate deploy` before switching traffic;
  `prisma migrate status` must report "up to date". Do not run `migrate reset`
  anywhere non-local.
- Health: `GET /api/v1/health` returns `200 {"status":"ok","service":"learnpassport-api"}`
  and no `X-Powered-By` header. Point the platform liveness probe at it.
- Rotating the signing key uses `AUTH_ACCESS_TOKEN_KEY_ID` +
  `AUTH_ACCESS_TOKEN_PREVIOUS_KEYS` (verify-only), so existing access tokens keep
  verifying until they expire. Rotating `AUDIT_IP_HASH_SECRET` is a one-way break in
  digest correlation - see §6.

