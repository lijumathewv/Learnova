# Identity Architecture (Phase 4.2.1)

Status: **schema, contracts and documentation only.** No `/auth` controller is
registered in `apps/api` yet, so nothing described here can create accounts,
issue sessions or deliver email until the follow-up implementation task lands.

Owner: backend. Related documents: `docs/Phase2/ARCHITECTURE.md`,
`docs/Phase2/DATA_MODEL.md`, `docs/Phase2/API_CONTRACTS.md`,
`docs/Phase2/SECURITY_AND_OPERATIONS.md`, `docs/Phase2/PHASE2_DECISIONS.md`.

## 1. Scope

In scope for this task:

- Prisma models, enums and one migration for the identity domain.
- Database-level invariants that Prisma cannot express (CHECK constraints,
  a partial unique index, a trigger).
- Shared TypeScript contracts in `@learnpassport/contracts`: vocabulary, error
  envelope, request parsers, response shapes, safe serializers, route registry.
- Contract tests and database integration tests.
- This document, including the decisions that still need product/legal approval.

Out of scope (deliberately not implemented, not simulated):

- Registration, login, refresh, logout, verification and reset endpoints.
- Cookie/JWT signing keys, access-token TTLs, email delivery, rate limiting.
- Guardian-consent legal text, teacher-verification process and fee, payments,
  refunds, payouts and app-store billing policy.
- Wiring the existing `apps/web` auth forms to an API.

## 2. Data model

```
User 1─1 UserCredential
  │  1─* UserRole ──* (grantedBy) User
  │  1─1 StudentProfile ──* GuardianStudentRelationship ──1 ParentProfile 1─1 User
  │  1─1 TeacherProfile ──* TeacherSubject ──1 Subject
  │                    ──* TeacherClassLevel
  │                    ──* TeacherLanguage
  │  1─* AuthSession ──* SessionRefreshToken (rotation chain via replacedBy)
  │  1─* AuthToken            (EMAIL_VERIFICATION | PASSWORD_RESET)
  │  1─* AuditEvent           (actorUserId, subjectUserId)
StudentProfile 1─* GuardianConsentRecord ──1 GuardianStudentRelationship
```

Prisma definition: `packages/db/prisma/schema.prisma` (identity section starts
at the `Phase 4.2.1 identity domain` comment).
Migration: `packages/db/prisma/migrations/20261026153727_phase4_2_1_identity_architecture`.

### 2.1 Tables

| Table | Purpose | Notable columns |
| --- | --- | --- |
| `User` | Account identity | `email` (as supplied), `normalizedEmail` (unique), `status`, `emailVerifiedAt`, `disabledAt` |
| `UserCredential` | Argon2id hash only | `passwordHash`, `algorithm`, `version`, `passwordChangedAt` |
| `UserRole` | Normalized role grant | `role`, `source`, `grantedByUserId`, `revokedAt` |
| `StudentProfile` | Learner profile | `grade` (1-12), `preferredLanguage` |
| `ParentProfile` | Guardian profile | link anchor only, no contact data |
| `TeacherProfile` | Tutor profile + review state | `verificationStatus`, `approvalStatus`, `approvedByUserId`, timestamps |
| `Subject` | Subject catalogue | `code` (slug), `title`, `active` |
| `TeacherSubject` / `TeacherClassLevel` / `TeacherLanguage` | Normalized teaching scope | unique per teacher |
| `GuardianStudentRelationship` | Guardian link | `status`, `verificationStatus`, `verificationEvidenceRef` |
| `GuardianConsentRecord` | Versioned consent evidence | `purpose`, `policyVersion`, `status`, `evidenceRef` |
| `AuthSession` | Server-side session | `clientType`, `credentialVersion`, `expiresAt`, `revokedReason` |
| `SessionRefreshToken` | Rotating refresh digests | `tokenHash` (SHA-256 hex, unique), `replacedByTokenId` |
| `AuthToken` | Single-use email/reset token digests | `purpose`, `tokenHash`, `consumedAt`, `revokedAt` |
| `AuditEvent` | Security audit trail | `action`, `actorUserId`, `subjectUserId`, `requestId`, `ipHash`, `metadata` |

### 2.2 Storage rules

- Passwords are hashed with Argon2id by the application (library, not custom
  cryptography). Only the encoded hash is stored; `algorithm` is fixed to
  `ARGON2ID`.
- Raw refresh tokens, verification tokens and reset tokens are **never** stored.
  Only their SHA-256 hex digests (`^[0-9a-f]{64}$`) are persisted.
- IP addresses are stored only as 64-hex digests (`AuthSession.ipHash`,
  `AuditEvent.ipHash`), and only when operationally necessary.
- Email is personal data: raw email is stored for delivery, `normalizedEmail`
  is used for lookups and uniqueness. Neither may be logged or returned in
  audit metadata.
- `User.status` describes account lifecycle only. It is **never** evidence of
  teacher verification or guardian authorization.

## 3. Database invariants

Every rule below is enforced by the migration, so it holds even if an
application path forgets a check. Prisma-level unique constraints are listed
too because the application relies on them for idempotency.

| Constraint | Rule | Protects |
| --- | --- | --- |
| `User_email_key`, `User_normalizedEmail_key` | One account per normalized address | Duplicate/alias registration |
| `User_email_trimmed_check`, `User_email_format_check` | Trimmed, single `@`, dotted domain, ≤ 254 chars | Garbage identity data |
| `User_normalized_email_check` | `normalizedEmail = lower(btrim(email))` | Lookup/mismatch drift |
| `User_display_name_check` | 2-100 characters | Empty display names |
| `User_active_requires_verification_check` | `ACTIVE` requires `emailVerifiedAt` | Unverified accounts treated as active |
| `User_disabled_requires_timestamp_check` | `DISABLED` requires `disabledAt` | Inconsistent lifecycle |
| `UserCredential_argon2id_hash_check` | `ARGON2ID` + `$argon2id$` prefix + ≥ 32 chars | Plaintext or foreign hash formats |
| `UserCredential_version_positive_check` | `version >= 1` | Session-invalidation logic |
| `UserRole_userId_role_key` | One row per user+role | Duplicate grants |
| `UserRole_admin_provisioning_check` | `ADMIN` only from `ADMIN_PROVISIONING` with a different granting user | Privilege escalation via registration or self-grant |
| `StudentProfile_grade_range_check` | 1-12 | Out-of-range class |
| `StudentProfile_language_check`, `TeacherLanguage_code_check` | lower-case, 2-32 chars | Free-text language codes |
| `Subject_code_check`, `Subject_title_check` | slug codes, 1-120 char titles | Catalogue drift |
| `TeacherProfile_experience_range_check` | 0-60 years | Impossible claims |
| `TeacherProfile_introduction_length_check` | 20-600 characters | Empty marketing text |
| `TeacherProfile_verified_timestamp_check` | `APPROVED` verification requires `verifiedAt` | Unverifiable verification |
| `TeacherProfile_approval_check` | Approval requires approved verification + `approvedAt` + `approvedByUserId` | Approval implied by payment or status |
| `TeacherProfile_no_self_approval_check` | Approver ≠ applicant | Self-approval |
| `TeacherClassLevel_grade_range_check` | 1-12 | Out-of-range teaching class |
| `GuardianRelationship_active_requires_verified_check` | `ACTIVE` requires `VERIFIED` + `verifiedAt` + no `revokedAt` | Access from an unverified link |
| `GuardianRelationship_verified_timestamp_check` | `VERIFIED` requires `verifiedAt` | Unverifiable verification |
| `GuardianRelationship_revoked_timestamp_check` | `REVOKED` requires `revokedAt` | History gaps |
| `GuardianConsent_status_timestamp_check` | `GRANTED` has no `revokedAt`; `REVOKED` has one | Ambiguous consent state |
| `GuardianConsent_policy_version_check` | Non-blank, ≤ 32 chars | Unversioned consent |
| `GuardianConsentRecord_student_match` (trigger) | Consent student = link student | Consent for a different child |
| `AuthSession_expiry_check` | `expiresAt > createdAt` | Already-expired sessions |
| `AuthSession_revocation_state_check` | `REVOKED` requires timestamp + reason; `ACTIVE`/`EXPIRED` must not have one | Silent revocation |
| `AuthSession_ip_hash_check`, `AuthToken_hash_check`, `SessionRefreshToken_hash_check`, `AuditEvent_ip_hash_check` | 64-hex digests only | Raw tokens/IPs in storage |
| `AuthToken_one_active_per_user_purpose_key` (partial unique) | One unconsumed, unrevoked token per user+purpose | Token fan-out |
| `AuthToken_expiry_check`, `SessionRefreshToken_expiry_check` | Expiry after issue | Dead tokens |
| `AuditEvent_redacted_metadata_check` | Rejects keys `password`, `passwordHash`, `rawPassword`, `newPassword`, `token`, `tokenHash`, `rawToken`, `refreshToken`, `refreshTokenHash`, `sessionSecret`, `secret`, `authorization` | Secrets in audit data |
| `AuditEvent_resource_pair_check` | `resourceType` and `resourceId` set together or not at all | Dangling references |

Notes and limits:

- The metadata check inspects top-level JSON keys only. Nested objects must be
  redacted by the application; never place credentials or raw tokens anywhere
  in `metadata`.
- CHECK constraints are not a substitute for authorization. Ownership,
  guardianship and booking participation are resolved per request by the API.

## 4. Vocabulary and permissions

`packages/contracts/src/enums.ts` mirrors the Prisma enums. Clients may use
these values for UI, but the backend never trusts a role, status or permission
value coming from a request.

- Roles: `STUDENT`, `TEACHER`, `PARENT`, `ADMIN`. Public registration may only
  create the first three (`PUBLIC_REGISTRATION_ROLES`); `ADMIN` is provisioned
  by administrative processes.
- Account status: `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DISABLED`.
- Role source: `SELF_REGISTRATION`, `ADMIN_PROVISIONING`.
- Sessions: `WEB` | `MOBILE`, status `ACTIVE` | `EXPIRED` | `REVOKED`, reasons
  `USER_LOGOUT`, `LOGOUT_ALL_DEVICES`, `PASSWORD_CHANGED`, `ADMIN_REVOKED`,
  `TOKEN_REUSE_DETECTED`.
- Auth tokens: purpose `EMAIL_VERIFICATION` | `PASSWORD_RESET`.
- Teacher review: verification `NOT_SUBMITTED` | `PENDING_REVIEW` | `APPROVED`
  | `REJECTED`; approval `NOT_APPROVED` | `PENDING` | `APPROVED` | `REJECTED` |
  `SUSPENDED`.
- Guardian link: status `PENDING` | `ACTIVE` | `REVOKED` | `REJECTED`;
  verification `UNVERIFIED` | `PENDING_REVIEW` | `VERIFIED` | `REJECTED`.
- Consent: purpose `ACCOUNT_CREATION` | `AI_TUTORING` | `TEACHER_BOOKING`,
  status `GRANTED` | `REVOKED` | `EXPIRED`.
- Academic: grades 1-12, subjects from `SUBJECT_CODES`, languages from
  `SUPPORTED_LANGUAGES`.

`ROLE_PERMISSIONS` is a coarse capability matrix answering "may this role
attempt the action at all?". It never replaces resource-level authorization:
each request must still prove ownership, guardianship or participation. Two
properties are intentional:

- Only `ADMIN` holds any `admin:*` capability.
- `PARENT` holds `student:progress:read:linked`, not a blanket
  `student:progress:read`; the "linked" scope is resolved from ACTIVE guardian
  relationships.

`resolvePermissions(roles)` unions and sorts a role set's capabilities and
`isAdministrator(roles)` is provided for guard clauses.
## 5. API contracts

The versioned route registry in `packages/contracts/src/routes.ts` is the single
source of truth for paths, access level and idempotency expectations:

| Id | Method and path | Access | Idempotency-Key |
| --- | --- | --- | --- |
| `auth.register.student` | `POST /api/v1/auth/register/student` | public | required |
| `auth.register.teacher` | `POST /api/v1/auth/register/teacher` | public | required |
| `auth.register.parent` | `POST /api/v1/auth/register/parent` | public | required |
| `auth.login` | `POST /api/v1/auth/login` | public | n/a |
| `auth.logout` | `POST /api/v1/auth/logout` | authenticated | n/a |
| `auth.refresh` | `POST /api/v1/auth/refresh` | public (token) | n/a |
| `auth.me` | `GET /api/v1/auth/me` | authenticated | n/a |
| `auth.verify-email` | `POST /api/v1/auth/verify-email` | public (token) | required |
| `auth.resend-verification` | `POST /api/v1/auth/resend-verification` | public | n/a |
| `auth.forgot-password` | `POST /api/v1/auth/forgot-password` | public | n/a |
| `auth.reset-password` | `POST /api/v1/auth/reset-password` | public (token) | required |
| `auth.sessions.list` | `GET /api/v1/auth/sessions` | authenticated | n/a |
| `auth.sessions.revoke` | `DELETE /api/v1/auth/sessions/:id` | authenticated | n/a |

`requestContract` / `responseContract` on each entry point at the types in
`identity.ts` and `validation.ts`. "Required" idempotency means the handler must
reject a mutation without an `Idempotency-Key` header and replay the first
result for a repeated key.

### 5.1 Request validation

Parsers return `ContractResult<T>` (`{ ok: true, value }` or
`{ ok: false, errors: FieldIssue[] }`), so handlers map failures to
`400 VALIDATION_FAILED` without throwing. `FieldIssue.field` uses the control id
from the existing web forms.

| Field | Rule |
| --- | --- |
| `fullName` | 2-100 characters after trimming, required |
| `email` | ≤ 254 characters, single `@`, dotted domain; trimmed and lower-cased into `normalizedEmail` |
| `password` | 8-128 characters (the web layer keeps its strength meter) |
| `subjects` | Values from `SUBJECT_CODES`; teachers need at least one |
| `grade` / `classes` | Integers 1-12 |
| `experienceYears` | Integer 0-60 |
| `introduction` | 20-600 characters |
| `language` | One of `SUPPORTED_LANGUAGES` |
| `guardianConsent`, `acceptedTerms` | Must be literal `true` |
| tokens | 32-512 characters, opaque to the client |
| session id | UUID |

Registration payloads reject privileged fields instead of ignoring them: `id`,
`userId`, `role`, `roles`, `status`, `accountStatus`, `isAdmin`, `permissions`,
`emailVerified`, `emailVerifiedAt`, `disabledAt`, `credential`, `passwordHash`.
An escalation attempt therefore becomes a visible validation failure rather
than a silent no-op.

### 5.2 Error envelope

```
{ "code": "VALIDATION_FAILED", "message": "...", "requestId": "...",
  "details": [{ "field": "email", "message": "..." }] }
```

Codes: `VALIDATION_FAILED`, `INVALID_CREDENTIALS`, `EMAIL_NOT_VERIFIED`,
`ACCOUNT_SUSPENDED`, `ACCOUNT_DISABLED`, `TOKEN_INVALID`, `TOKEN_EXPIRED`,
`TOKEN_ALREADY_CONSUMED`, `SESSION_INVALID`, `FORBIDDEN`, `NOT_FOUND`,
`CONFLICT`, `IDEMPOTENCY_CONFLICT`, `RATE_LIMITED`, `INTERNAL_ERROR`.

`GENERIC_AUTH_ERROR_MESSAGE` and `GENERIC_EMAIL_ACCEPTED_MESSAGE` are the only
allowed bodies for failed sign-in and for verification/reset requests. Login
must not distinguish "no such account" from "wrong password", and resend,
forgot-password and verify must return the same body whether or not the address
exists.

### 5.3 Response allowlist

Serializers copy fields explicitly; unknown source fields are ignored. Never
returned: `passwordHash`, `normalizedEmail`, tokens or token digests, `ipHash`,
audit metadata, verification evidence references, or teacher contact details
(`docs/Phase1/PRD.md` privacy rule).

| Contract | Fields |
| --- | --- |
| `AuthenticatedUser` | `id`, `email`, `displayName`, `status`, `roles`, `emailVerifiedAt`, `createdAt`, optional profile summary |
| `SessionSummary` | `id`, `clientType`, `status`, `createdAt`, `lastActiveAt`, `expiresAt`, `revokedAt`, `deviceLabel`, `userAgent` |
| `MobileTokenPair` | `accessToken`, `accessTokenExpiresAt`, `refreshToken`, `refreshTokenExpiresAt` (mobile only) |
| `RegistrationAcceptedResponse` | `accepted: true`, `nextStep: "VERIFY_EMAIL"` |
| `GenericAcceptedResponse` | `accepted: true`, `message` |

`SessionSummary` exposes no digest on purpose: a session list must never become
a credential list.

## 6. Session strategy

Sessions are server-side rows, not self-contained tokens. `AuthSession` records
who is signed in, from which client type, until when, and whether the credential
version still matches. Rotation state lives in `SessionRefreshToken`; nothing
usable leaves the database except to the client that requested it.

- **Web** clients receive the access token and refresh token in `HttpOnly`,
  `Secure`, `SameSite=Lax` cookies (`__Host-` prefix when the domain allows it).
  No token appears in a response body or in JavaScript-readable storage.
- **Mobile** clients receive a `MobileTokenPair` in the response body and are
  expected to keep it in the platform keystore.
- `AuthSession.credentialVersion` snapshots `UserCredential.version`. A password
  change increments the credential version, so older sessions stop validating
  even if their refresh token is still present.
- Refresh rotation: presenting a refresh token marks it `consumedAt`, writes a
  replacement row, and links them through `replacedByTokenId`. Presenting an
  already-consumed token is treated as theft: the whole session is revoked with
  `TOKEN_REUSE_DETECTED` and `TOKEN_ALREADY_CONSUMED` is returned.
- Logout revokes the current session (`USER_LOGOUT`) or every session
  (`LOGOUT_ALL_DEVICES`) and reports `revokedSessions`.
- `auth.sessions.list` returns `SessionSummary` rows only, so a user can review
  devices without any digest being exposed. The serializer renames the stored
  `lastActivityAt` to `lastActiveAt` and formats every timestamp as an ISO
  string.
- `AuthSession.expiresAt` is an absolute expiry; idle timeouts and token TTLs
  are configuration, not schema.

### 6.1 Implemented in Phase 4.2.3

The values below are approved and running; the full behaviour, the exact cookie
attributes and the tradeoffs are in `docs/Phase4/AUTH_SESSIONS.md`.

- Access token: JWT `HS256`, 15 minutes, claims `sub`/`sid`/`jti`/`iss`/`aud`/
  `iat`/`exp`/`typ`/`v` only, signed with `node:crypto` and rotated through
  `AUTH_ACCESS_TOKEN_KEY_ID` + `AUTH_ACCESS_TOKEN_PREVIOUS_KEYS`.
- Refresh token: 32 random bytes, 7 days, SHA-256 digest stored, rotated on every
  use; a replay outside a 10 s concurrent-retry window revokes the session.
- Absolute session lifetime: 30 days, never extended by a rotation.
- Cookie names: `lp_access` (`HttpOnly`, `Path=/`), `lp_refresh` (`HttpOnly`,
  `Path=/api/v1/auth`), `lp_csrf` (readable double-submit value). Host-only by
  default, `Secure` in production, `SameSite=Lax`.
- CSRF: strict `Origin` allowlist plus `x-csrf-token` double submit on every
  cookie-authenticated unsafe request (`CsrfOriginGuard`, global).
- The refresh-token invariants gained two database rules: a partial unique index
  (one valid token per session) and a trigger (a token may not outlive its
  session).

Why server-side sessions: revocation must be immediate for suspension, password
reset and token-reuse handling; the API also owns booking and credit mutations
that require an auditable authentication trail.

## 7. Email verification

1. Registration writes, in one transaction: `User`
   (`status = PENDING_VERIFICATION`), `UserCredential`, the role row with
   `source = SELF_REGISTRATION`, the role profile (`StudentProfile`,
   `TeacherProfile`, `ParentProfile`), and one `AuthToken`
   (`purpose = EMAIL_VERIFICATION`) holding only the SHA-256 digest. The raw
   token is handed to the mailer and never persisted.
2. The partial unique index keeps at most one active token per user and
   purpose, so a resend revokes the previous row before inserting a new one.
3. Verification consumes the token with a conditional update including
   `consumedAt IS NULL AND revokedAt IS NULL AND expiresAt > now() AND
   tokenHash = $1`. Exactly one concurrent request can win; the loser receives
   `TOKEN_ALREADY_CONSUMED` or `TOKEN_EXPIRED`.
4. On success the same transaction sets `User.status = ACTIVE` and
   `User.emailVerifiedAt`. The `ACTIVE` guard requires that timestamp, so a
   half-finished activation cannot exist.
5. `auth.resend-verification` always returns `GENERIC_EMAIL_ACCEPTED_MESSAGE`;
   an unknown or already-verified address is indistinguishable from a
   successful resend. Rate limiting is applied by address and IP at the edge.

Teacher accounts become `ACTIVE` after email verification but remain
`verificationStatus = NOT_SUBMITTED` / `approvalStatus = NOT_APPROVED`; they
cannot be booked until an administrator approves them (section 9).

**Implemented in Phase 4.2.4.** Points 1-5 above are live, with three additions
that this section originally left open: the token + outbox row are written in the
registration transaction (no email can exist for a rolled-back account), a
verification token is also protected by a per-token throttle and by an
`Idempotency-Key` replay, and a successful verification cancels any other queued
verification mail for that account. See
`docs/Phase4/EMAIL_VERIFICATION_PASSWORD_RECOVERY.md` §3.

## 8. Password reset

1. `auth.forgot-password` always answers with the generic accepted message and
   only creates a token when an active account exists.
2. `auth.reset-password` consumes the `PASSWORD_RESET` token with the same
   conditional-update pattern as verification.
3. In one transaction it writes the new Argon2id hash, increments
   `UserCredential.version`, sets `passwordChangedAt`, and revokes every
   `ACTIVE` session with `PASSWORD_CHANGED`.
4. Password reset never changes `User.status`: a suspended account stays
   suspended. Reactivation is an administrative action.
5. The response is the generic accepted body; it never reveals whether the
   account existed.

**Implemented in Phase 4.2.4**, with these clarifications: eligibility is
"has a credential and is not `DISABLED`" (pending and suspended accounts may
reset a password, because a reset changes no account status); the reset also
revokes the account's other reset tokens, cancels the undelivered message that
carried the consumed token and queues a `PASSWORD_CHANGED` security notice that
contains no password and no link. See
`docs/Phase4/EMAIL_VERIFICATION_PASSWORD_RECOVERY.md` §4.

## 9. Guardian consent and linking

Two separate facts are recorded, and neither implies the other:

- `GuardianStudentRelationship` — the link between a parent and a student, its
  verification state and (optionally) an evidence reference.
- `GuardianConsentRecord` — the consent itself: `purpose`, `policyVersion`,
  `status`, `evidenceRef`, `recordedByUserId`.

Flow:

1. A link starts `PENDING` / `UNVERIFIED`. It cannot be `ACTIVE` until it is
   `VERIFIED` with a `verifiedAt` timestamp and has no `revokedAt`.
2. Guardian permissions (`student:progress:read:linked`, booking on behalf of a
   child) require an `ACTIVE` link **and** a `GRANTED` consent record for the
   relevant purpose.
3. Consent is stored per purpose with a policy version, so a policy change
   creates new evidence instead of overwriting history. Revoking sets
   `REVOKED` plus `revokedAt`; the CHECK constraint forbids the ambiguous state
   of a revoked consent without a timestamp.
4. A trigger rejects a consent row whose `studentProfileId` differs from the
   student of its guardian relationship. Consenting for a different child is
   therefore impossible even through a buggy join.
5. `GuardianConsentRecord` uses `ON DELETE RESTRICT` on both the relationship
   and the student profile. Deleting an account with consent history requires
   an explicit data-retention procedure, not a cascade.

> **Legal review required.** The consent purposes, the policy versioning
> scheme, the age thresholds that trigger guardian consent, the evidence that
> may be kept (`evidenceRef`), and the retention period after revocation are
> placeholders for legal and product sign-off. This task does not invent
> consent text, jurisdiction rules, refund or data-retention policy. Until
> approval, no endpoint may rely on guardian consent for a real user.

## 10. Teacher verification and approval

Verification (are the credentials real?) and approval (may we list and book
this teacher?) are separate columns with separate guards:

1. A teacher registers → `verificationStatus = NOT_SUBMITTED`,
   `approvalStatus = NOT_APPROVED`.
2. Submitting evidence sets `PENDING_REVIEW`. What evidence is acceptable and
   how it is checked is an operations decision, tracked as pending approval
   below; the schema only stores the review state and timestamps.
3. Approval requires an administrator to set `verificationStatus = APPROVED`
   with `verifiedAt`, then `approvalStatus = APPROVED` with `approvedAt` and
   `approvedByUserId`. The CHECK constraint rejects approval without those
   fields, so a status flip cannot be mistaken for a completed review.
4. `approvedByUserId` must differ from the teacher's own user id (no
   self-approval), and the column is `ON DELETE RESTRICT` so audit history does
   not lose its approver silently.
5. Suspension (`approvalStatus = SUSPENDED`) stops new bookings without
   deleting the profile or the historical reviews.
6. Only approved teachers appear in public listings. Contact details remain
   private until a booking is confirmed through the booking flow, which is out
   of scope here.

## 11. Transactions, idempotency and audit

Multi-table identity mutations are single transactions. Each of the following
is one unit of work; partial completion is treated as a bug:

- Registration (user + credential + role + profile + token).
- Email verification (token consumption + status/verification timestamp).
- Password reset (token consumption + hash + credential version + session
  revocation).
- Refresh rotation (consume + insert replacement + link).
- Guardian link verification and consent recording.
- Teacher approval.

Idempotency:

- Registration, verification and reset require `Idempotency-Key`. The key is
  stored with its request fingerprint and first response, so a retried request
  replays the original result instead of creating a second account. A key
  reused with a different payload returns `IDEMPOTENCY_CONFLICT`.
- Token consumption is naturally idempotent through the conditional update: a
  second attempt fails loudly with `TOKEN_ALREADY_CONSUMED` rather than
  succeeding twice.
- Registration also relies on `User_normalizedEmail_key`, so a race between two
  workers surfaces as `CONFLICT` rather than a duplicate account.

Audit trail (`AuditEvent`): sign-up, verification, sign-in success/failure,
refresh reuse, logout, password reset, role grant/revoke, guardian link state
changes, consent grant/revoke, teacher review decisions and administrative
disable actions. Each row carries `requestId`, optional `actorUserId` /
`subjectUserId`, optional resource pair and an IP digest. `metadata` must be
redacted: the CHECK constraint rejects known secret keys, and the application
must never put credentials, raw tokens or unmasked personal data in it.

Audit rows are append-only from the application's perspective; corrections are
new events, not updates.


## 12. Security assumptions and threat notes

- TLS terminates in front of the API; cookies are `Secure` and `HttpOnly`, and
  CSRF protection is required for cookie-authenticated mutations (double-submit
  token or same-site enforcement plus origin checks).
- Tokens are opaque random values with ≥ 128 bits of entropy, delivered once.
  Only digests are stored, so a database read cannot be replayed as a login.
- Hashing: Argon2id for passwords (parameters owned by application config),
  SHA-256 for high-entropy tokens and IP digests. SHA-256 is acceptable for
  tokens because they are random, not guessable secrets, and the database only
  ever holds the digest.
- Rate limiting is required on login, resend, forgot-password, verify and
  reset, keyed by normalized email plus IP, before any token work happens.
- Account enumeration is prevented by generic messages and identical response
  bodies; timing differences must be flattened by performing the same lookup
  work whether or not the account exists.
- Roles are read from `UserRole`, never from the request. `ADMIN` cannot be
  self-granted at the database level, which also blocks registration-time
  escalation attempts even if a controller forgets to filter the field.
- Teacher contact details and student progress are not part of any public DTO;
  they are released only through the authorised flows described in
  `docs/Phase2/API_CONTRACTS.md`.

## 13. Tests and how to run them

Contract tests live in `packages/contracts/tests` and compile the sources with
`tsconfig.test.json` before running `node --test`:

```
pnpm --filter @learnpassport/contracts test
```

| File | Covers |
| --- | --- |
| `vocabulary.test.mjs` | Role list, public registration roles, permission matrix, all 13 auth routes and their idempotency/access metadata |
| `validation.test.mjs` | Registration payloads, privileged-field rejection, grade 1-12, experience 0-60, token format, login/refresh/logout parsing |
| `serialization.test.mjs` | Allowlist serializers omit hashes/digests, error envelope shape |

Database integration tests live in `packages/db/tests` and are skipped unless a
local test database is provided:

```
$env:TEST_DATABASE_URL = "postgresql://learnpassport:...@localhost:5436/learnpassport_test?schema=public"
pnpm --filter @learnpassport/db test
```

| File | Covers |
| --- | --- |
| `identity-users.test.mjs` | Normalized email uniqueness, ACTIVE/verification rule, Argon2id CHECK, admin provisioning, profile ranges |
| `identity-sessions.test.mjs` | Token digests, single active token, expiry, revocation state, refresh rotation, IP digests |
| `identity-guardian.test.mjs` | ACTIVE requires VERIFIED, consent student-match trigger, consent revocation, pending links, teacher approval, self-approval block, class range |
| `identity-audit.test.mjs` | Metadata secret rejection, resource pair, IP digest |

The helper refuses any `TEST_DATABASE_URL` that is not a localhost/127.0.0.1
database, so the suite cannot be pointed at a shared or production instance.
Files run with `--test-concurrency=1` because each test cleans up the identity
rows it created. Run the full gate with:

```
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm --filter @learnpassport/db db:validate
```

## 14. Decisions pending approval

These are **not** decided here and must not be assumed by implementation:

1. ~~Access-token TTL, refresh-token TTL and absolute session lifetime values.~~
   **Decided in Phase 4.2.3**: 15 minutes / 7 days / 30 days, see
   `docs/Phase4/AUTH_SESSIONS.md` section 10.
2. ~~Cookie names/domain strategy and CSRF mechanism for web clients.~~
   **Decided in Phase 4.2.3**: `lp_access`/`lp_refresh`/`lp_csrf`, host-only
   cookies, strict `Origin` allowlist plus `x-csrf-token` double submit.
3. Email provider, template copy and sending identity. **Partially decided in
   Phase 4.2.4**: the template copy and the transport abstraction exist
   (`EMAIL_TRANSPORT=console|http`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`), and
   no provider, credential or paid plan has been chosen or committed. Selecting
   and authorising a production provider is still open.
4. Guardian-consent legal text, policy versioning owner, age thresholds and
   data-retention period after revocation.
5. Evidence required for teacher verification, review SLA and who may approve.
6. `AuditEvent` and `metadata` retention period, and whether audit rows are
   exported to an external sink.
7. ~~Rate-limit thresholds and lockout policy.~~ **Partially decided**: the
   login/refresh buckets and their provisional defaults are implemented
   (`AUTH_*` variables); whether a lockout is added is still open.
8. Whether mobile refresh tokens are additionally bound to a device identifier.

## 15. Keeping this document true

When identity behaviour changes, update in the same change set:

1. `packages/db/prisma/schema.prisma` plus a forward-only migration.
2. `packages/contracts/src/{enums,errors,validation,identity,routes}.ts`.
3. The contract and database tests listed above.
4. This document and `TASK_STATUS.md`.
