# Email verification, password recovery and account activation (Phase 4.2.4)

Status: implemented and verified locally against a disposable PostgreSQL 16
database. Nothing in this phase is deployed, and no email provider has been
selected or authorised.

Related documents:

- `docs/Phase4/IDENTITY_ARCHITECTURE.md` - data model, invariants, decisions.
- `docs/Phase4/AUTH_SESSIONS.md` - sessions, refresh rotation, cookies, CSRF.
- `docs/Phase4/REGISTRATION_API.md` - registration contracts and throttling.
- `TASK_STATUS.md` - `PH4-02-06` records the commands actually run and their
  results.

## 1. Scope

Delivered:

1. `POST /api/v1/auth/verify-email` - consumes a single-use verification token
   and activates a pending account.
2. `POST /api/v1/auth/resend-verification` - enumeration-safe re-issue of a
   verification link.
3. `POST /api/v1/auth/forgot-password` - enumeration-safe reset-link request.
4. `POST /api/v1/auth/reset-password` - rotates the Argon2id credential, revokes
   every session and refresh token, and notifies the owner.
5. A durable email outbox, a provider-neutral transport abstraction, Learnova
   templates (HTML + plain text) and an in-process worker with bounded retries.
6. Rate limits on all four endpoints, audit events, and tests.

Not delivered (deliberately out of scope): wiring the Next.js forms to these
endpoints, any production email provider account, guardian linking, teacher
approval, payments, the Python AI service and Phases 4.2.5/4.2.6.

## 2. Account lifecycle

```
register                verify-email                    login
   |                        |                             |
   v                        v                             v
PENDING_VERIFICATION --(token consumed)--> ACTIVE --(admin)--> SUSPENDED
   |                                                                 |
   |  (never activated by verification)                              v
   +----> SUSPENDED / DISABLED --------------------------------> DISABLED
```

Rules enforced by code and by the database:

| Transition | Who may trigger it | Notes |
| --- | --- | --- |
| (new) -> `PENDING_VERIFICATION` | `POST /auth/register/*` | Role comes from the route, never the body. |
| `PENDING_VERIFICATION` -> `ACTIVE` | `POST /auth/verify-email` | Requires `emailVerifiedAt`; the CHECK `User_active_requires_verification_check` refuses `ACTIVE` without it. |
| `PENDING_VERIFICATION` -> `PENDING_VERIFICATION` | `POST /auth/verify-email` | A suspended or disabled account that verifies its address keeps its status; only `emailVerifiedAt` is written. |
| `ACTIVE` -> `SUSPENDED`/`DISABLED` | administrative only | Not implemented here; verification and reset never do this. |
| password change | `POST /auth/reset-password` | Credential version +1, every session revoked. Account status is untouched. |

Email verification proves control of a mailbox. It is **not** proof of age, of
identity, of guardian consent or of teacher qualification, and nothing in this
phase treats it as such:

- no `GuardianStudentRelationship` or `GuardianConsentRecord` row is created by
  verification (asserted by `apps/api/tests/email-verification.test.mjs`);
- `TeacherProfile.verificationStatus` stays `NOT_SUBMITTED` and
  `approvalStatus` stays `NOT_APPROVED`, so a verified teacher still cannot be
  booked;
- a `SUSPENDED` or `DISABLED` account is never reinstated by clicking a link.

Policy note (nothing invented): `IDENTITY_ARCHITECTURE.md` §7 item 4 already
states that a verified student becomes `ACTIVE`, and that guardian consent is a
separate gate for guardian-only permissions. This phase implements exactly that.
It does not decide whether an Indian minor additionally needs guardian consent
before *first use* - that remains decision 4 in §14 and is enforced where the
dependent permission lives (AI tutoring, booking), not by account status.

## 3. Verification flow

1. **Registration** (`POST /auth/register/*`) writes, in one transaction:
   `User` (`PENDING_VERIFICATION`), `UserCredential`, `UserRole`, the role
   profile, the `REGISTRATION_REQUESTED` audit row, one `AuthToken`
   (`purpose = EMAIL_VERIFICATION`, SHA-256 digest only) and one
   `EmailOutboxMessage` (`PENDING`, carrying the raw token), then completes the
   idempotency record. Nothing is mailed from the request: the response is `201`
   with `verificationEmailSent: false`, because delivery is asynchronous. The
   `EmailOutboxMessage` row is the source of truth for delivery.
2. **Delivery** happens later (§6). The worker cancels a message whose token is
   no longer redeemable instead of mailing a dead link.
3. **`POST /auth/verify-email`**:
   - per-IP then per-token throttle, before any database work;
   - contract validation (`parseVerifyEmailRequest`);
   - `Idempotency-Key` required (the route registry marks this mutation
     `REQUIRED`), so a double-submitted click replays the first response instead
     of failing;
   - one transaction: consume the token (§7.1), read the account, set
     `emailVerifiedAt` and - only from `PENDING_VERIFICATION` - `ACTIVE`, cancel
     any other queued verification mail, write `EMAIL_VERIFIED`, complete the
     idempotency record;
   - respond `200 { accepted: true, message }`. **No cookie, no token, no
     session**: a clicked link can change state but can never sign someone in.
4. **`POST /auth/resend-verification`**:
   - per-IP and per-address-digest throttle;
   - always `202` with `GENERIC_EMAIL_ACCEPTED_MESSAGE`, whatever happened;
   - only a `PENDING_VERIFICATION`, unverified, non-disabled account is queued;
   - queuing revokes the previous `EMAIL_VERIFICATION` token, cancels its
     undelivered message and inserts a new token + message in one transaction
     (`EMAIL_VERIFICATION_RESENT`).

## 4. Password recovery flow

1. **`POST /auth/forgot-password`**:
   - per-IP and per-address-digest throttle;
   - always `202` with the same generic message;
   - an eligible account is one that has a credential and is not `DISABLED`.
     `PENDING_VERIFICATION` and `SUSPENDED` accounts are eligible on purpose: a
     reset never changes account status, so it cannot bypass the verification
     gate or a suspension;
   - queuing revokes the previous `PASSWORD_RESET` token, cancels its message and
     inserts a new token (30 minute default) + message, then writes
     `PASSWORD_RESET_REQUESTED`;
   - **sessions are untouched**: asking for a link never signs anyone out.
2. **`POST /auth/reset-password`**:
   - per-IP and per-token throttle; contract validation reuses the registration
     password policy (12-128 characters), so the two paths cannot drift;
   - `Idempotency-Key` required;
   - the new password is hashed with Argon2id **before** the transaction opens,
     so an invalid token costs the same as a valid one (timing) and no connection
     is held during a deliberately slow hash;
   - one transaction: consume the token, write the new hash, `version + 1`,
     `passwordChangedAt`, revoke every active session and refresh token with
     reason `PASSWORD_CHANGED`, revoke the account's other reset tokens, cancel
     the message that carried this token, queue the `PASSWORD_CHANGED` notice,
     write `PASSWORD_RESET_COMPLETED`, complete the idempotency record;
   - respond `200 { accepted: true, message }`. **No session is created**, and
     account status is unchanged.

Consequences worth stating explicitly:

- every session dies, because the guard compares
  `AuthSession.credentialVersion` with `UserCredential.version` on every request;
- refresh fails afterwards because `SessionRefreshToken.revokedAt` is set in the
  same transaction;
- a replayed or expired token fails with `TOKEN_ALREADY_CONSUMED` /
  `TOKEN_EXPIRED`, and a concurrent second request cannot reuse it (§7.1);
- the notification email says only that the password changed - never the
  password, never a link.

## 5. Email transport abstraction

Three layers, each replaceable on its own:

| Layer | File | Responsibility |
| --- | --- | --- |
| Template | `apps/api/src/email/email-templates.ts` | Pure functions `(displayName, link, ttl) -> { subject, html, text }`. No I/O. |
| Transport | `apps/api/src/email/email-transport.ts` | `EmailTransport` interface + `console` and `http` implementations. |
| Delivery | `apps/api/src/email/email-outbox.service.ts` + `email-outbox.worker.ts` | Persistence, claiming, retries, retention. |

Business logic never talks to a provider. `AccountEmailService`
(`apps/api/src/auth/account-email.service.ts`) decides *who* is mailed and *why*;
the email module decides *how*. The dependency runs one way (auth -> email), so
there is no module cycle.

`EMAIL_TRANSPORT`:

- `console` (default outside production) - the local no-send transport. It writes
  each rendered message to `EMAIL_CONSOLE_OUTBOX_DIR` as a `0600` `.txt` file so a
  developer can open the link, or logs metadata only when that variable is empty.
  It never logs a recipient address, a link or a token.
- `http` - a provider-neutral JSON `POST` with `Authorization: Bearer
  <EMAIL_PROVIDER_API_KEY>` and an `idempotency-key` header carrying the outbox
  message id. This is the integration point for the provider that is eventually
  approved (§13). It runs only in the API process, so a provider credential can
  never reach a Next.js bundle.

Refused at start-up (never silently degraded):

- `EMAIL_TRANSPORT=console` when `NODE_ENV=production`;
- `EMAIL_TRANSPORT=http` without `EMAIL_HTTP_ENDPOINT` or `EMAIL_PROVIDER_API_KEY`;
- an `EMAIL_HTTP_ENDPOINT` that is not `https` in production;
- `LEARNOVA_WEB_URL` that is not absolute, or not `https` in production;
- a missing `EMAIL_FROM_ADDRESS` in production.

Provider credentials belong in the deployment platform's secret store. No vendor
SDK, no credential and no paid plan is committed to this repository.

## 6. Outbox, worker and retries

### 6.1 Schema additions (additive migration `20261027180000_phase4_2_4_email_outbox`)

- enums `EmailMessageKind` (`EMAIL_VERIFICATION`, `PASSWORD_RESET`,
  `PASSWORD_CHANGED`) and `EmailMessageStatus` (`PENDING`, `SENDING`, `SENT`,
  `FAILED`, `CANCELLED`);
- table `EmailOutboxMessage` with `userId` (cascade delete), `recipientEmail`,
  `authTokenId` (`ON DELETE SET NULL`), `tokenSecret`, `status`, `attempts`,
  `maxAttempts`, `nextAttemptAt`, `lastAttemptAt`, lease columns
  (`lockedBy`/`lockedAt`/`lockExpiresAt`), `lastErrorCode`, terminal timestamps
  and `createdAt`/`updatedAt`;
- indexes on `(status, nextAttemptAt)`, `(userId, kind, createdAt)`,
  `createdAt`, `authTokenId`, plus a partial unique index
  `EmailOutboxMessage_one_active_per_token_key` (one live message per token);
- CHECK constraints: recipient format, `attempts <= maxAttempts <= 20`, token
  format/length, allowlisted `lastErrorCode`, terminal timestamps, "a terminal
  status never keeps a token", and "a lease is a pair";
- audit actions `EMAIL_VERIFICATION_RESENT` and `EMAIL_DELIVERY_FAILED`;
- a widening of `IdempotencyKey_scope_check` so the route ids
  `auth.verify-email` and `auth.reset-password` are storable (superset only - no
  row is rewritten).

### 6.2 State machine

```
                 claim (SKIP LOCKED, attempts + 1, lease)
PENDING --------------------------------> SENDING
   ^                                         |
   |   transient failure (backoff)           |  success -> SENT   (token scrubbed)
   +-----------------------------------------+  permanent / budget spent -> FAILED
                                              |  token dead -> CANCELLED
```

- **No send before commit.** Rows are inserted inside the caller's transaction.
- **One owner per message.** `claimNext` is a single statement:
  `WITH claimed AS (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE ... RETURNING`.
  Eligibility uses the database clock, so instances cannot disagree about what is
  due.
- **A dead worker does not block the queue.** The lease expires and the row
  becomes claimable again; `attempts` was already incremented by the claim, so a
  poison message reaches `FAILED` instead of looping.
- **Bounded retries.** `backoffSeconds(attempt) = min(base * 2^(attempt-1), max)`
  - defaults 30s, 60s, ... capped at 3600s, at most 5 attempts.
- **Failure codes only.** `lastErrorCode` is an allowlisted token such as
  `PROVIDER_TIMEOUT` or `PROVIDER_HTTP_503`; provider text (which can echo the
  recipient) is never stored or logged.

### 6.3 Worker

`EmailOutboxWorker` starts on `onModuleInit` only when
`EMAIL_OUTBOX_WORKER_ENABLED` is true, which defaults to **false** under
`NODE_ENV=test`. Tests call `runOnce()` directly. The loop is serialised
(`running` guard), every tick is wrapped in a catch, and the timer is `unref`ed
so the poller never keeps the process alive. Delivery outcomes:
`sent`, `retried`, `failed`, `cancelled`.

### 6.4 Retention

`tokenSecret` (the only sensitive column) is set to `NULL` the moment a message
reaches a terminal status - enforced by a CHECK as well, so an application bug
cannot leave a live token on a delivered row. Completed rows (recipient address
included) are purged after `EMAIL_OUTBOX_RETENTION_HOURS` (default 72) by the
worker, at most hourly and only when the queue is empty.

## 7. Security controls

### 7.1 Tokens

- 32 random bytes (256 bits) as base64url, from `node:crypto`; no structure and
  nothing derived from the account (`email-token.ts`).
- Only the SHA-256 hex digest is stored (`AuthToken.tokenHash`, CHECK
  `^[0-9a-f]{64}$`). SHA-256 is correct here because the input is uniformly
  random: there is no dictionary to guess and the digest must be cheap.
- Purpose-bound: `EMAIL_VERIFICATION` and `PASSWORD_RESET` are separate enum
  values and the consumption statement matches `purpose` explicitly, so a reset
  link cannot verify an address (asserted by a test).
- Single use, enforced by one conditional statement inside the transaction:

  ```sql
  UPDATE "AuthToken" SET "consumedAt" = now()
  WHERE "tokenHash" = $1 AND "purpose"::text = $2
    AND "consumedAt" IS NULL AND "revokedAt" IS NULL AND "expiresAt" > now()
  RETURNING "id", "userId"
  ```

  Exactly one concurrent request can win; the loser is told `TOKEN_EXPIRED` or
  `TOKEN_ALREADY_CONSUMED`. The comparison uses the database clock, so an
  instance with a skewed clock cannot extend a link.
- One active token per user and purpose (partial unique index), so re-issuing
  revokes the previous link.
- Lifetimes: verification 24h (`EMAIL_VERIFICATION_TTL_SECONDS`), reset 30m
  (`PASSWORD_RESET_TTL_SECONDS`), both configurable within bounds.
- Idempotency, not replay tolerance: a repeated request with the same
  `Idempotency-Key` replays the stored response; a repeated token with a new key
  fails. The token itself is never made reusable.

### 7.2 Rate limits (Redis-backed, fail-closed)

| Bucket | Default | Purpose |
| --- | --- | --- |
| `verify:ip` | 30 / hour | Stops single-origin guessing |
| `verify:token` | 10 / hour | Stops guessing at one token |
| `resend:ip` | 10 / hour | Stops one origin flooding inboxes |
| `resend:account` | 3 / hour | Stops one address being flooded |
| `forgot:ip` | 10 / hour | Same, for reset mail |
| `forgot:account` | 3 / hour | Same, per address |
| `reset:ip` | 20 / hour | Same, for reset consumption |
| `reset:token` | 10 / hour | Stops guessing at one reset token |

All eight share the `AUTH_RATE_LIMIT_*` store (Redis in production;
`AUTH_RATE_LIMIT_STORE=memory` is refused when `NODE_ENV=production`). Keys carry
SHA-256 digests, never addresses or tokens. When the store is unreachable or slow
the request fails with `503 SERVICE_UNAVAILABLE` rather than proceeding - proven
by the `redis unavailable` suite. Throttled recovery attempts deliberately write
no audit row: the audit table must not become a write-amplification target.

### 7.3 Account enumeration

- Unknown, ineligible and successful requests return **the same status and the
  same body** for resend and forgot (`202`, `GENERIC_EMAIL_ACCEPTED_MESSAGE`).
- Queueing failures on those two endpoints are logged for operators but answered
  with the generic acknowledgement, so an error cannot become an oracle.
- Verification and reset failures describe the *link* (`TOKEN_INVALID`,
  `TOKEN_EXPIRED`, `TOKEN_ALREADY_CONSUMED`), never the account.
- Reset hashes the password before validating the token, so a bad link is not
  measurably faster than a good one.
- Residual timing from the database write on the "eligible" branch remains; it is
  documented in §13 rather than claimed away.

### 7.4 Privacy in logs, audit and responses

- No raw token is logged, returned or stored outside the outbox row.
- No password, hash or email address appears in audit metadata: the allowlists in
  `AuthAuditService`/`EmailAuditService` and the database CHECK
  `AuditEvent_redacted_metadata_check` both apply.
- `AuditEvent.ipHash` is an HMAC-SHA256 digest (production requires a 32+
  character `AUDIT_IP_HASH_SECRET`).
- Templates contain no tracking pixel, no analytics parameter, no remote asset
  and no address; the link carries only the token.

### 7.5 Audit events

| Action | When |
| --- | --- |
| `REGISTRATION_REQUESTED` | account + token + message committed |
| `EMAIL_VERIFIED` | verification token consumed (`activated`, `accountStatus`, `previousStatus`) |
| `EMAIL_VERIFICATION_RESENT` | a replacement link was queued |
| `PASSWORD_RESET_REQUESTED` | a reset link was queued |
| `PASSWORD_RESET_COMPLETED` | credential rotated, sessions revoked (`credentialVersion`, `revokedSessions`, `notificationQueued`) |
| `EMAIL_DELIVERY_FAILED` | the worker gave up (`kind`, `errorCode`, `attempts`, `maxAttempts`, `transport`) |

A self-service event records the account owner as both subject and actor; a
delivery failure has no actor and uses the message id as its resource.

## 8. Guardian consent and teacher approval stay separate

- Verification never creates a guardian link, a guardian consent record or a
  parent association, and never fabricates approval. `GuardianConsentRecord`
  requires a verified relationship, a policy version and recorded evidence; none
  of that is produced here.
- Verification never approves a teacher. Approval needs
  `verificationStatus = APPROVED`, an approving administrator and `approvedAt`;
  the database checks reject the shortcut and the integration test asserts the
  profile is untouched.
- Recovery responses never carry a minor's personal information: one generic
  sentence, no name, no status, no address echo.

## 9. API summary

| Route | Access | Idempotency | Success | Errors |
| --- | --- | --- | --- | --- |
| `POST /api/v1/auth/verify-email` | public | required | `200 {accepted,message}` | `400`, `401 TOKEN_INVALID/TOKEN_EXPIRED/TOKEN_ALREADY_CONSUMED`, `409 IDEMPOTENCY_CONFLICT`, `429`, `503` |
| `POST /api/v1/auth/resend-verification` | public | none | `202 {accepted,message}` | `400`, `429`, `503` |
| `POST /api/v1/auth/forgot-password` | public | none | `202 {accepted,message}` | `400`, `429`, `503` |
| `POST /api/v1/auth/reset-password` | public | required | `200 {accepted,message}` | `400`, `401`, `409`, `429`, `503` |

Bodies: `{ token }`, `{ email }`, `{ token, password }`. None of the four sets a
cookie or returns a token. CSRF, CORS and request-id behaviour are unchanged from
Phase 4.2.3 (an unknown `Origin` is refused with `403 FORBIDDEN`).

## 10. Environment variables

| Variable | Default | Notes |
| --- | --- | --- |
| `EMAIL_TRANSPORT` | `console` | `console` or `http`. `console` is refused in production. |
| `EMAIL_FROM_ADDRESS` | `no-reply@learnova.local` | Required in production; must be a valid address. |
| `EMAIL_FROM_NAME` | `Learnova` | Shown in templates. |
| `EMAIL_HTTP_ENDPOINT` | none | Required for `http`; `https` in production. |
| `EMAIL_PROVIDER_API_KEY` | none | Required for `http`; bearer token for the provider. |
| `EMAIL_CONSOLE_OUTBOX_DIR` | empty | Local only: directory that captures rendered messages (`.mail/` is git-ignored). |
| `LEARNOVA_WEB_URL` | `http://localhost:3000` | Base for links; `https` in production. |
| `EMAIL_VERIFICATION_TTL_SECONDS` | `86400` | 300 - 604800. |
| `PASSWORD_RESET_TTL_SECONDS` | `1800` | 300 - 86400. |
| `EMAIL_OUTBOX_WORKER_ENABLED` | `true` (`false` when `NODE_ENV=test`) | Start the in-process worker. |
| `EMAIL_OUTBOX_POLL_INTERVAL_MS` | `5000` | Delay after a non-empty batch. |
| `EMAIL_OUTBOX_IDLE_POLL_INTERVAL_MS` | `15000` | Delay after an empty batch. |
| `EMAIL_OUTBOX_BATCH_SIZE` | `10` | Messages per tick. |
| `EMAIL_OUTBOX_TIMEOUT_MS` | `10000` | One send attempt. |
| `EMAIL_OUTBOX_MAX_ATTEMPTS` | `5` | 1 - 20; copied onto each message. |
| `EMAIL_OUTBOX_BASE_BACKOFF_SECONDS` | `30` | First retry delay. |
| `EMAIL_OUTBOX_MAX_BACKOFF_SECONDS` | `3600` | Ceiling. |
| `EMAIL_OUTBOX_LOCK_SECONDS` | `60` | Claim lease. |
| `EMAIL_OUTBOX_RETENTION_HOURS` | `72` | Purge window for terminal rows. |
| `AUTH_RECOVERY_WINDOW_SECONDS` | `3600` | Window for the eight recovery buckets. |
| `AUTH_RECOVERY_BLOCK_SECONDS` | `900` | Block once a bucket is exhausted. |
| `AUTH_VERIFY_IP_POINTS` / `AUTH_VERIFY_POINTS` | `30` / `10` | Verification per IP / per token. |
| `AUTH_RESEND_IP_POINTS` / `AUTH_RESEND_POINTS` | `10` / `3` | Resend per IP / per address. |
| `AUTH_FORGOT_IP_POINTS` / `AUTH_FORGOT_POINTS` | `10` / `3` | Forgot per IP / per address. |
| `AUTH_RESET_IP_POINTS` / `AUTH_RESET_POINTS` | `20` / `10` | Reset per IP / per token. |

`.env.example` documents the local values. Every one of these is read once at
start-up and an invalid value stops the process.

## 11. Local development and manual testing

1. `docker compose up -d` (PostgreSQL 16 on 5436, Redis 7 on 6379).
2. `pnpm db:deploy` (or `db:migrate`) to apply the migration.
3. In `.env`: `EMAIL_TRANSPORT=console`, `EMAIL_CONSOLE_OUTBOX_DIR=.mail`,
   `LEARNOVA_WEB_URL=http://localhost:3000`, `AUTH_ACCESS_TOKEN_SECRET=...`.
4. `pnpm dev:api`, then `POST /api/v1/auth/register/student`.
5. Open the newest file in `.mail/`: it contains the rendered subject, text and
   HTML with the real one-time link, so the whole flow can be walked without a
   provider account. The file holds a bearer credential - it is git-ignored and
   must not be shared.
6. Alternatively inspect the queue:

   ```sql
   SELECT "id","kind","status","attempts","nextAttemptAt"
   FROM "EmailOutboxMessage" ORDER BY "createdAt" DESC LIMIT 10;
   ```

   `tokenSecret` holds the raw token until delivery; it is `NULL` once the message
   is `SENT`, `FAILED` or `CANCELLED`.
7. `EMAIL_TRANSPORT=http` can be pointed at a local capture server (for example a
   tiny Express/MailHog-style endpoint) to exercise the real HTTP path.

Tests never start the worker (`NODE_ENV=test` disables it) and never write to
`.mail/`.

## 12. Production setup requirements

1. Apply the migration with `pnpm db:deploy` (additive; no reset, no drop).
2. Provide, from the platform secret store:
   `AUTH_ACCESS_TOKEN_SECRET`, `AUDIT_IP_HASH_SECRET` (32+ characters),
   `REDIS_URL`, `DATABASE_URL`, `EMAIL_PROVIDER_API_KEY`.
3. Set `NODE_ENV=production`, `EMAIL_TRANSPORT=http`,
   `EMAIL_HTTP_ENDPOINT=https://...`, `EMAIL_FROM_ADDRESS`, `LEARNOVA_WEB_URL=https://...`,
   `AUTH_ALLOWED_ORIGINS` (exact frontend origin), `EMAIL_OUTBOX_WORKER_ENABLED=true`.
4. Verify the sending domain with the provider (SPF/DKIM/DMARC). This is provider
   work, not application work, and it is not configured here.
5. Watch `EMAIL_DELIVERY_FAILED` audit events and the `FAILED` rows: a permanent
   rejection means the address or the sender needs attention.
6. The deployment artifact must not contain a `.env` (Prisma Client loads one at
   import time - see `POST_MERGE_STABILIZATION.md` §4).

Running more than one API instance is safe: claims are `SKIP LOCKED` and every
state change is a conditional update. No external queue is required for the
current volume; if a dedicated worker process is preferred later, it can run the
same module with `EMAIL_OUTBOX_WORKER_ENABLED=true` and the HTTP process set to
`false`.

## 13. Known limitations and open decisions

1. **Email provider is not chosen.** Decision 3 in
   `IDENTITY_ARCHITECTURE.md` §14 is still open. The `http` transport is real but
   generic: a deployment must point it at an approved provider (or add a small
   adapter class). No paid service, credential or plan is included.
2. **The worker is in-process.** Fine for one or two instances; a dedicated
   worker deployment is a configuration change away but has not been operated.
3. **Delivery is at-least-once.** A worker that dies after the provider accepted a
   message can send it again on retry. The provider is given an
   `idempotency-key`; exactly-once delivery is not claimed for external email.
4. **Residual timing signal on resend/forgot.** Bodies and status codes are
   identical for every account state, and both endpoints are throttled, but the
   eligible branch writes rows and is slightly slower. Flattening it fully would
   require a background "request received" pipeline; that is not implemented.
5. **Verification/disabled accounts.** `resend-verification` is limited to
   `PENDING_VERIFICATION`; a suspended user must contact support rather than
   self-verify. A product decision could widen this.
6. **Reset does not clear existing cookies.** Sessions are revoked, so the next
   request fails, but the stale `HttpOnly` cookies stay in the browser until it
   drops them or the user signs in again.
7. **No retention job for `AuthToken` or `IdempotencyKey` yet.** The outbox purges
   itself; the other tables still rely on the documented follow-up.
8. **Frontend not wired.** `/verify-email`, `/reset-password`, `/forgot-password`
   pages still show their "not connected" notices; hooking them up is the next UI
   task and was explicitly out of scope.
9. **Guardian-consent policy for minors (decision 4) remains open.** This phase
   follows the already-approved model in which verification activates the account
   and consent gates guardian permissions only.

## 14. Tests

| File | Packages | What it covers |
| --- | --- | --- |
| `packages/db/tests/identity-email-outbox.test.mjs` | db | Outbox CHECK constraints, one live message per token, cascade delete |
| `packages/contracts/tests/email.test.mjs` | contracts | Email link paths match the web routes, link building and refusal cases |
| `apps/api/tests/email-outbox.test.mjs` | api | Queueing, exclusive claim, retries/backoff, budget exhaustion, dead-link cancellation, lease takeover, purge, audit row shape, configuration refusals, templates |
| `apps/api/tests/email-verification.test.mjs` | api | All four endpoints end to end: success, replay, expiry, cross-purpose, concurrency, suspended accounts, guardian/teacher separation, enumeration-safe responses, throttling, Redis outage `503`, CSRF, password policy, session/refresh revocation |

Commands (repo root, PowerShell):

```powershell
pnpm --filter @learnpassport/contracts build
$env:TEST_DATABASE_URL = "postgresql://learnpassport:learnpassport_dev@localhost:5436/<disposable-db>?schema=public"
$env:REQUIRE_DATABASE_TESTS = "1"
$env:AUTH_TEST_REDIS_URL = "redis://127.0.0.1:6379"
$env:REQUIRE_REDIS_TESTS = "1"
pnpm typecheck; pnpm lint; pnpm test; pnpm build
```

The actual counts from the last run are recorded in `TASK_STATUS.md`.
