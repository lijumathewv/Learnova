# Registration API (Phase 4.2.2)

Status: implemented. Scope: the three public self-registration endpoints in
`apps/api`, with DB-backed idempotency, a distributed rate limit, Argon2id
password hashing and an append-only audit trail.

Related documents: [PHASE1_PRD.md](../PHASE1_PRD.md),
[PHASE2_ARCHITECTURE.md](../PHASE2_ARCHITECTURE.md),
[PHASE2_DECISIONS.md](../PHASE2_DECISIONS.md),
[IDENTITY_ARCHITECTURE.md](./IDENTITY_ARCHITECTURE.md).

## 1. What this slice does and does not do

It creates a `PENDING_VERIFICATION` account and its role profile, and nothing
else. In particular a successful call:

- does **not** create a session, set a cookie or return a token
  (`sessionCreated: false`). Sign-in is a later task.
- does **not** send a verification email (`verificationEmailSent: false`). Mail
  delivery and the verification token are a later task; the flag is in the
  response so the client does not build a dead-end screen.
- does **not** record guardian consent as a legal record, link a guardian to a
  student, verify a teacher, approve payout details, or touch payments or
  bookings. `guardianConsent` is stored as an acknowledgement only; the
  guardian-consent policy is undecided (see
  [IDENTITY_ARCHITECTURE.md](./IDENTITY_ARCHITECTURE.md) §14).
- does **not** expose teacher contact details: no DTO in this slice contains
  another person's email address, and the caller's own profile is not echoed
  back beyond the accepted-response envelope.

## 2. Routes

Paths, methods, access level and idempotency expectation are owned by
`AUTH_ROUTES` in `packages/contracts/src/routes.ts`; the API mounts the same
contracts it declares.

| Route id | Method and path | Access | Idempotency | Request contract | Response |
| --- | --- | --- | --- | --- | --- |
| `auth.register.student` | `POST /api/v1/auth/register/student` | PUBLIC | REQUIRED | `StudentRegistrationRequest` | `201` `RegistrationAcceptedResponse` |
| `auth.register.teacher` | `POST /api/v1/auth/register/teacher` | PUBLIC | REQUIRED | `TeacherRegistrationRequest` | `201` `RegistrationAcceptedResponse` |
| `auth.register.parent` | `POST /api/v1/auth/register/parent` | PUBLIC | REQUIRED | `ParentRegistrationRequest` | `201` `RegistrationAcceptedResponse` |

The role comes from the route, never from the body: a `role`, `roles`, `id`,
`userId`, `status` or `emailVerified` field is rejected as a forbidden field,
because accepting one would be a privilege-escalation path.

`GET /api/v1/health` (PUBLIC) reports process liveness and is the only other
route on the HTTP surface of this slice.

### Success response

```json
{
  "accepted": true,
  "nextStep": "VERIFY_EMAIL",
  "accountStatus": "PENDING_VERIFICATION",
  "sessionCreated": false,
  "verificationEmailSent": false
}
```

`201` is returned for a fresh account *and* for an idempotent replay of the same
request, so a client retry cannot distinguish "created" from "already created".
There is no `Location` header: the caller is not authorized to read the resource
yet.

## 3. Required headers

| Header | Required | Rules |
| --- | --- | --- |
| `Idempotency-Key` | yes | 16-128 characters from `A-Za-z0-9._:-`. Opaque client value; never a secret. |
| `X-Request-Id` | no | 8-64 characters from `A-Za-z0-9_.:-`. Reused as the correlation id and echoed back on every response; a malformed value is replaced with a generated id rather than rejected. |
| `Content-Type` | yes | `application/json`. |

A missing or malformed `Idempotency-Key` is `400 VALIDATION_FAILED` with
`details[0].field = "Idempotency-Key"`, and it is audited as
`REGISTRATION_REJECTED` with `reason: "IDEMPOTENCY_KEY_INVALID"`. Rejecting is
deliberate: silently ignoring the header would let the client believe a replay
is protected when it is not.

## 4. Request bodies

Field-level rules are defined once in `packages/contracts/src/validation.ts`
(`parseStudentRegistrationRequest`, `parseTeacherRegistrationRequest`,
`parseParentRegistrationRequest`) and summarized in
[IDENTITY_ARCHITECTURE.md](./IDENTITY_ARCHITECTURE.md) §5.1. The API re-runs the
same parser server-side; the web form is never the authority.

```jsonc
// POST /api/v1/auth/register/student
{
  "fullName": "Ada Lovelace",
  "email": "ada@example.com",
  "password": "correct horse battery",
  "grade": 9,
  "language": "en",
  "guardianConsent": true,
  "acceptedTerms": true
}

// POST /api/v1/auth/register/teacher
{
  "fullName": "Grace Hopper",
  "email": "grace@example.com",
  "password": "correct horse battery",
  "subjects": ["mathematics", "physics"],
  "classes": [9, 10],
  "language": "en",
  "experienceYears": 12,
  "introduction": "I teach mathematics and physics to secondary students.",
  "acceptedTerms": true
}

// POST /api/v1/auth/register/parent
{
  "fullName": "Mary Anning",
  "email": "mary@example.com",
  "password": "correct horse battery",
  "acceptedTerms": true
}
```

Validation failures return `400 VALIDATION_FAILED` with every failing field in
`details`; submitted values are never echoed back. `password` is hashed with
Argon2id *outside* the database transaction - hashing is CPU-bound and must not
hold a transaction open - and never enters a log, an audit row or the
idempotency fingerprint.

## 5. Idempotency

Implementation: `apps/api/src/auth/registration-idempotency.service.ts`, backed
by the `IdempotencyKey` table from migration
`20261026213000_phase4_2_2_registration_api`.

Why a table and not process memory: the unique index `(scope, key)` is the
concurrency control. Exactly one insert wins, so two parallel retries - on two
API instances - cannot both create an account, and a retry still works after a
restart or a deploy.

| Column | Meaning |
| --- | --- |
| `scope` | Route id, e.g. `auth.register.student`. Keys are per route: the same key on another route is unrelated. |
| `key` | The client header value. |
| `requestHash` | SHA-256 of the canonical, secret-free request fingerprint (sorted keys, `password` excluded - a different password with the same identity is still the same attempt). |
| `lockExpiresAt` | A retry may take over an unfinished reservation after this instant. |
| `completedAt`, `responseStatus`, `responseBody` | Set when the first request committed; the stored response is replayed verbatim. |
| `expiresAt` | Retention (`IDEMPOTENCY_TTL_HOURS`). After this instant the row is stale and a new reservation may reuse the key. |

Flow:

1. **Reserve** - insert `(scope, key, requestHash, lockExpiresAt, expiresAt)`.
2. **Replay** - a completed row with the same `requestHash` returns the stored
   status and body unchanged (`201`). Nothing else happens: no second account,
   credential, profile or audit row is written, so the original
   `REGISTRATION_REQUESTED` row stays the single evidence of the account.
3. **Conflict** - a completed row with a *different* `requestHash` means the
   client reused a key for a different payload: `409 IDEMPOTENCY_CONFLICT`. The
   stored response is not revealed.
4. **In flight** - an unfinished, still-locked row returns
   `409 IDEMPOTENCY_CONFLICT` with `Retry-After: 1`. After
   `IDEMPOTENCY_LOCK_SECONDS` a retry takes the reservation over.
5. **Commit** - the account write and the completion of the idempotency row are
   committed in one transaction, so a `201` cannot be stored without the account
   existing, or the reverse.
6. **Release** - a failed attempt deletes its own unfinished reservation, so a
   corrected retry with the same key is allowed.

The stored body is re-validated through `asAcceptedResponse` before replay, so a
corrupted or stale row produces `500 INTERNAL_ERROR` and an error log instead of
a body that no longer matches the contract.

Database-level guards (all `CHECK` constraints in the migration) keep a caller
bug from writing a malformed row: key length and character set, `requestHash` is
64 hex characters, `responseStatus`/`responseBody` are set together and are
`2xx`, and `lockExpiresAt <= expiresAt` with `expiresAt > createdAt`.

## 6. Rate limiting

Implementation: `apps/api/src/auth/registration-rate-limit.service.ts` using
`rate-limiter-flexible` with a Redis store (shared, restart-safe, correct across
instances) or an in-memory store for single-process local work.

Each registration attempt consumes **one point from two buckets per route**:

| Bucket key | Purpose |
| --- | --- |
| `{routeId}:ip:{digest}` | Per source address and route. |
| `{routeId}:email:{digest}` | Per submitted address and route, so one client cannot lock out an unrelated person by hammering that person's address. |

Digests are 32-character SHA-256 prefixes, so a raw IP address or email address
never becomes a Redis key name or shows up in `KEYS`.

Defaults (all configurable, see §10): 10 points per bucket per 900-second window,
and a bucket that runs out stays blocked for 900 seconds. Both buckets share
`REGISTRATION_RATE_LIMIT_POINTS`; the values are provisional pending the decision
in §13.

- An exceeded bucket returns `429 RATE_LIMITED` with `Retry-After` in seconds.
  The exhausted bucket (IP or email) is recorded in the audit metadata as
  `throttleScope`; the response body only carries the generic
  "too many registration attempts" message, because naming the limit in the body
  tells an attacker which dimension to change.
- The throttle runs **before** validation and before any database work, so a
  flood of malformed requests stays cheap.
- The store fails **closed**: if Redis is unreachable or slower than
  `REGISTRATION_RATE_LIMIT_TIMEOUT_MS`, the request is refused with
  `503 SERVICE_UNAVAILABLE` (`Retry-After: 5`), never allowed through. A security
  control that silently disappears under load is worse than a refusal.
- One `REGISTRATION_RATE_LIMITED` audit row is written when the point that
  exhausts a bucket is consumed, instead of one row per blocked request, so a
  flood does not become a database write flood.
- The in-memory store is refused when `NODE_ENV=production`, and a production
  deployment without `REDIS_URL` fails at start-up rather than silently limiting
  per process.

## 7. Errors

Every error uses the shared envelope from `@learnpassport/contracts`
(`ApiErrorResponse`) with a stable `error.code` from `API_ERROR_CODES`,
`error.message` safe to show a user, `error.requestId` for support, and
`error.details[]` for field-level problems. `apps/api/src/common/api-error.filter.ts`
is the only place a response body is built from an exception, so an unexpected
throw cannot leak a stack trace, a query or a password.

| Status | `error.code` | When | Notable headers |
| --- | --- | --- | --- |
| `400` | `VALIDATION_FAILED` | Body or `Idempotency-Key` fails the contract. | - |
| `404` | `NOT_FOUND` | Unknown path, including an unknown registration role. | - |
| `409` | `CONFLICT` | The email address is already registered. Generic on purpose: the response must not confirm that a given address has an account (enumeration). The rejection is audited as `REGISTRATION_DUPLICATE`. | - |
| `409` | `IDEMPOTENCY_CONFLICT` | Key reused with a different payload, or the original request is still in flight. | `Retry-After: 1` for the in-flight case |
| `429` | `RATE_LIMITED` | A rate-limit bucket is blocked. | `Retry-After` in seconds |
| `503` | `SERVICE_UNAVAILABLE` | Rate-limit store unavailable or too slow; also the subject catalogue drifted from the contract. | `Retry-After: 5` |
| `500` | `INTERNAL_ERROR` | Anything unexpected. The detail stays in the log, keyed by `requestId`. | - |

A duplicate address is a `409` and not a `201`: telling the caller "accepted"
when no account was created would break the client's retry logic and make the
enumeration trade-off invisible.

## 8. Audit trail

Implementation: `apps/api/src/auth/registration-audit.service.ts`, writing to
`AuditEvent` (append-only; rows are never updated or deleted by this slice).

| `action` | Written when | Key metadata |
| --- | --- | --- |
| `REGISTRATION_REQUESTED` | Inside the account transaction, so an account cannot exist without its audit row. | `role`, `accountStatus`, `termsAccepted`, `guardianConsentAcknowledged`, `subjectCount` |
| `REGISTRATION_DUPLICATE` | An address conflict was detected. | `role`, `reason: "DUPLICATE_EMAIL"` |
| `REGISTRATION_REJECTED` | The request was refused before any write: validation, idempotency, catalogue or unexpected failure. | `role`, `reason`, `fields` (names only, max 10) |
| `REGISTRATION_RATE_LIMITED` | A rate-limit bucket was exhausted. | `role`, `reason: "THROTTLE_QUOTA_EXHAUSTED"`, `throttleScope` |

Audit rows carry `requestId`, `routeId`, the pseudonymized `ipHash` and, once the
account exists, `subjectUserId`. They never carry a password, a password hash, a
session token, an email address or a raw IP address.

Metadata passes through `sanitizeAuditMetadata`, which keeps only an allowlist of
keys and bounded scalars (strings matching `^[A-Za-z0-9_.:-]{1,64}$`, booleans,
small numbers, and up to 10 field names). A future caller cannot accidentally
write an email address or a free-form message into the trail.

Best-effort rows (`DUPLICATE`, `REJECTED`, `RATE_LIMITED`) are written after the
response decision. If the audit write fails, the request outcome is unchanged and
the failure is logged: a refusal must not turn into a `500` because the audit
table is unavailable, and it must not turn into a success either. `REQUESTED` is
the exception - it is part of the same transaction as the account, because that
row is the evidence that the account was created.

## 9. Persistence

One transaction (`prisma.$transaction`, 15 s timeout / 5 s max wait) writes:

| Table | Rows |
| --- | --- |
| `User` | One row: `PENDING_VERIFICATION`, display name, `email` and `normalizedEmail` (the unique key used for duplicate detection). |
| `UserCredential` | One row: `ARGON2ID` hash plus parameters, no plaintext. |
| `UserRole` | One row for the route's role, source `SELF_REGISTRATION`. |
| `StudentProfile` | Grade and preferred language. The guardian-consent acknowledgement is recorded in the audit metadata only; no consent record is created (see §13). |
| `TeacherProfile` + `TeacherSubject` + `TeacherClassLevel` + `TeacherProfileLanguage` | Introduction, experience, verification/approval defaults, links to the canonical `Subject` catalogue rows, de-duplicated class levels and languages. |
| `ParentProfile` | The parent's own profile. No guardian-student link is created. |
| `AuditEvent` | `REGISTRATION_REQUESTED`. |
| `IdempotencyKey` | Completion (`completedAt`, `responseStatus`, `responseBody`). |

`TeacherSubject` links to the `Subject` catalogue by code; the migration seeds the
eight `SUBJECT_CODES` rows and registration never creates a subject from user
input. An unknown code is a validation failure, and a catalogue row missing at
write time is a `503`, not a silent partial profile.

No `AuthSession`, token, cookie, guardian-consent record, verification record,
payout record or payment row is written by this slice.

## 10. Configuration

Read once at start-up by `apps/api/src/common/app-config.ts`. An out-of-range or
weakening value **fails the process** instead of being clamped at request time.

| Variable | Default | Allowed | Effect |
| --- | --- | --- | --- |
| `REGISTRATION_RATE_LIMIT_STORE` | `redis` | `redis` \| `memory` | Store backend. `memory` is refused when `NODE_ENV=production`. |
| `REDIS_URL` | none | URL | Required for the `redis` store; a missing value stops start-up. |
| `REGISTRATION_RATE_LIMIT_PREFIX` | `learnpassport:rl` | any | Key prefix, one per environment. |
| `REGISTRATION_RATE_LIMIT_POINTS` | `10` | 1-1000 | Attempts per window, per IP and per email, per route. |
| `REGISTRATION_RATE_LIMIT_WINDOW_SECONDS` | `900` | 60-86400 | Window length. |
| `REGISTRATION_RATE_LIMIT_BLOCK_SECONDS` | `900` | 1-86400 | How long a blocked bucket stays blocked. |
| `REGISTRATION_RATE_LIMIT_TIMEOUT_MS` | `1500` | 100-10000 | Store round-trip budget before failing closed with `503`. |
| `ARGON2_MEMORY_KIB` | `19456` | 19456-1048576 | Argon2id memory cost. The floor is OWASP's minimum and cannot be lowered. |
| `ARGON2_TIME_COST` | `2` | 2-10 | Argon2id iterations; floor 2. |
| `ARGON2_PARALLELISM` | `1` | 1-8 | Argon2id lanes. |
| `ARGON2_OUTPUT_LENGTH` | `32` | 32-64 | Derived key length in bytes. |
| `TRUST_PROXY_HOPS` | `0` | 0-5 | Number of reverse proxies whose `X-Forwarded-For` entry is trusted. `0` means the header is ignored and the socket peer address is used. |
| `IDEMPOTENCY_TTL_HOURS` | `24` | 1-168 | Retention of a completed idempotency row. |
| `IDEMPOTENCY_LOCK_SECONDS` | `60` | 5-600 | Takeover delay for an in-flight reservation. |
| `AUDIT_IP_HASH_SECRET` | none | >= 16 characters | Secret for the HMAC IP digest in the audit trail. |
| `API_PORT` | `4000` | 1-65535 | HTTP port. |
| `DATABASE_URL` | none | PostgreSQL URL | Prisma connection. |

The rate-limit numbers are **provisional**: they are placeholders until the
rate-limit and lockout decision in
[IDENTITY_ARCHITECTURE.md](./IDENTITY_ARCHITECTURE.md) §14 is approved. They are
configuration rather than code so the decision can change them without touching
the implementation.

Set `TRUST_PROXY_HOPS` to the real number of proxies in front of the API. Too low
and every request shares the proxy's address (one bucket for everyone); too high
and a client can forge its own address through `X-Forwarded-For` and dodge the
limit.

## 11. Local development and tests

```bash
docker compose up -d                 # postgres on :5436, redis on :6379
pnpm install
pnpm db:generate
pnpm db:deploy                       # apply migrations, including 4.2.2
pnpm dev:api                         # http://localhost:4000/api/v1
```

`pnpm dev:api` runs `tsx watch`, which transpiles with esbuild. esbuild does not
emit `design:paramtypes`, so **every injected constructor parameter needs an
explicit `@Inject(Token)`**; with implicit type-based injection Nest resolves
`undefined` and the route fails at request time while `pnpm build` stays green.
`tests/foundation.test.mjs` enforces this as a static check.

Tests use the Node test runner (`apps/api/package.json` -> `node --test
tests/*.test.mjs`), so no extra test framework is installed.

```bash
# static and unit tests (no database needed)
pnpm --filter @learnpassport/api test

# with the database-backed suites: create the disposable database once
docker exec <postgres-container> psql -U learnpassport -d postgres \
  -c "CREATE DATABASE learnpassport_42_tests;"
$env:DATABASE_URL = "postgresql://learnpassport:learnpassport_dev@localhost:5436/learnpassport_42_tests?schema=public"
pnpm --filter @learnpassport/db db:deploy

$env:TEST_DATABASE_URL = "postgresql://learnpassport:learnpassport_dev@localhost:5436/learnpassport_42_tests?schema=public"
$env:REQUIRE_DATABASE_TESTS = "1"
pnpm --filter @learnpassport/api test
```

Drop the disposable database when finished (`DROP DATABASE learnpassport_42_tests;`).

`REQUIRE_DATABASE_TESTS=1` turns "no `TEST_DATABASE_URL`" into a failure instead
of a skip, so CI cannot silently lose the integration coverage. The database
suites truncate the tables they use; never point them at a database whose data
you care about.

| File | Needs a database | Covers |
| --- | --- | --- |
| `tests/foundation.test.mjs` | no | The health route exists, the root module wires Prisma, health, registration and the error filter, the controller exposes exactly the three role-scoped paths and never reads `role` from the body, and every injected parameter has an explicit token. |
| `tests/registration-config.test.mjs` | no | Config defaults, bounds and refusals (memory store in production, missing `REDIS_URL`, the Argon2id floor, out-of-range numbers) plus trusted-proxy parsing, IP normalization, request-id resolution and IP/rate-limit digests. |
| `tests/registration-api.test.mjs` | yes | Health; a `201` and the persisted rows for each role; duplicate email; idempotent replay (one account, identical body); key reuse with a different payload; missing and malformed `Idempotency-Key`; invalid payload; `role` in the body; unknown subject and unknown route; no secret in any audit, idempotency or error payload; and a throttle block that returns `429` with `Retry-After` and survives a fresh key and a fresh address. |

## 12. Operational notes

- **Reverse proxy.** See `TRUST_PROXY_HOPS` above. The resolved address feeds both
  the rate limit and the audit digest, so a wrong setting weakens both.
- **Redis outage.** Registration returns `503 SERVICE_UNAVAILABLE` until the store
  recovers. This is fail-closed by design; the health endpoint keeps returning
  `200` because the process itself is alive.
- **Expired idempotency rows.** A row past `expiresAt` is reusable; nothing deletes
  it. A periodic cleanup (`DELETE FROM "IdempotencyKey" WHERE "expiresAt" <
  now()`) is a follow-up task that the table needs before retention becomes a
  storage concern; the `expiresAt` index exists for exactly that job.
- **Logs.** A `500` logs the internal detail under `requestId`, while the client
  receives only the generic message. A `429` logs one line per refused request.
- **No PII in logs.** Email addresses and IP addresses appear only as digests;
  passwords never appear.

## 13. Open decisions

Carried from [IDENTITY_ARCHITECTURE.md](./IDENTITY_ARCHITECTURE.md) §14 and not
decided by this slice:

1. Rate-limit and lockout thresholds (the values above are provisional).
2. Guardian-consent policy: whether a student account needs a guardian link or a
   legal record before activation. Today only an acknowledgement is stored.
3. The teacher verification and approval workflow; registration only sets
   `NOT_SUBMITTED` defaults.
4. Verification email delivery, token lifetime and reuse rules.
5. The session, cookie and CSRF strategy for the sign-in that follows
   registration.

## 14. Keeping this document true

Update it in the same pull request as the code when any of these change: a route,
a request field, an error code or status, a rate-limit or hashing parameter, the
idempotency flow, the audit actions or the persisted tables.
