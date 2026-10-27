# RBAC and resource-level authorization (Phase 4.2.5)

Status: implemented. Scope: the centralized authorization layer in `apps/api`, the
protected profile and audit endpoints, the contract-owned role/permission/route
vocabulary in `@learnpassport/contracts`, and the single additive schema change
(`AuditAction.AUTHORIZATION_DENIED`).

Related documents: [PHASE1_PRD.md](../Phase1/PRD.md),
[PHASE2_ARCHITECTURE.md](../Phase2/ARCHITECTURE.md),
[PHASE2_DECISIONS.md](../Phase2/PHASE2_DECISIONS.md),
[IDENTITY_ARCHITECTURE.md](./IDENTITY_ARCHITECTURE.md),
[AUTH_SESSIONS.md](./AUTH_SESSIONS.md),
[EMAIL_VERIFICATION_PASSWORD_RECOVERY.md](./EMAIL_VERIFICATION_PASSWORD_RECOVERY.md).

## 1. What this slice does and does not do

It answers one question on every protected request: **may this authenticated
account perform this action on this record, right now?** The answer is computed
from PostgreSQL on the request itself - never from a token claim, a client field
or a cached role list.

What it does:

- runs one pipeline for every protected endpoint: live session -> account
  eligibility -> database roles -> permissions -> resource ownership or
  guardianship -> guardian consent;
- exposes four protected surfaces (own student profile, own teacher profile, own
  parent profile and linked students, administrative audit read);
- performs the resource-level check for each of them in an application service,
  so a correct role and permission are still not enough to touch somebody else's
  record;
- records an `AUTHORIZATION_DENIED` audit row for the denial classes that are
  worth a trail, without ever storing the attempted record, path, address or IP;
- keeps the whole vocabulary (roles, permissions, denial reasons, guardian
  actions, consent purposes, protected-route registry) in
  `@learnpassport/contracts`, so the API cannot invent a permission name.

What it does not do:

- **No new authorization tables.** Permissions are derived from the existing
  `UserRole` rows and the contract matrix; guardian access is derived from the
  existing `GuardianStudentRelationship` and `GuardianConsentRecord` rows. A
  permission table would duplicate data the database already owns.
- **No guardian-link workflow.** Nothing in this slice lets a person request,
  verify, approve or revoke a guardian link, and nothing records a new consent.
  Those are separate tasks with their own policy and review requirements; the
  test fixtures write the rows a back-office job would write.
- **No teacher verification or approval workflow.** `PATCH /teachers/me` rejects
  `verificationStatus` and `approvalStatus` outright rather than ignoring them.
  A teacher is not "verified" because they say so, and approval is not
  verification.
- **No learning, booking, AI, earnings or admin user-management resources.** The
  permissions for those exist in the vocabulary but no route enforces them yet,
  because the resource they would gate does not exist.
- **No client work.** No web or mobile screen calls these endpoints in this
  slice.
- **No password, session or consent policy change.** Consent purposes, policy
  versions, age thresholds and retention still need legal sign-off
  ([IDENTITY_ARCHITECTURE.md](./IDENTITY_ARCHITECTURE.md) section 14, item 4).

## 2. Routes

Every entry below is also declared in `AUTHORIZATION_ROUTES`
(`packages/contracts/src/authorization.ts`); the API mounts the same ids through
`@ProtectedRoute(...)`, and a controller that names an id outside the registry
does not compile (`ProtectedRouteId`).

| Route id | Method and path | Role | Permission | Resource check | Success body |
| --- | --- | --- | --- | --- | --- |
| `students.me.read` | `GET /api/v1/students/me` | `STUDENT` | `profile:self:read` | `OWN_PROFILE` | `{ profile: StudentSelfProfile }` |
| `students.me.update` | `PATCH /api/v1/students/me` | `STUDENT` | `profile:self:update` | `OWN_PROFILE` | `{ profile: StudentSelfProfile }` |
| `teachers.me.read` | `GET /api/v1/teachers/me` | `TEACHER` | `profile:self:read` | `OWN_PROFILE` | `{ profile: TeacherSelfProfile }` |
| `teachers.me.update` | `PATCH /api/v1/teachers/me` | `TEACHER` | `teacher:profile:update` | `OWN_PROFILE` | `{ profile: TeacherSelfProfile }` |
| `parents.me.read` | `GET /api/v1/parents/me` | `PARENT` | `profile:self:read` | `OWN_PROFILE` | `{ profile: ParentSelfProfile }` |
| `parents.me.students.list` | `GET /api/v1/parents/me/students` | `PARENT` | `guardian:student:read:linked` | `GUARDIAN_STUDENT` | `{ students: GuardianLinkSummary[] }` |
| `parents.me.students.read` | `GET /api/v1/parents/me/students/:studentId` | `PARENT` | `guardian:student:read:linked` | `GUARDIAN_STUDENT` | `{ student: GuardianStudentProfile }` |
| `admin.audit-events.list` | `GET /api/v1/admin/audit-events` | `ADMIN` | `admin:audit:read` | `NONE` | `{ events: AdminAuditEvent[] }` |

No route accepts an account id in a body or a query: "me" is resolved from the
session, and the only client-controlled identifier in the whole surface is the
`:studentId` path parameter, which is validated as a UUID before use.

## 3. The request pipeline

Every protected controller declares the same guard chain, in this order:

```text
AccessTokenGuard        is there a live session for this token?
  -> AccountEligibilityGuard   may this account use protected routes at all?
    -> RolesGuard              does the current database role set include the route's role?
      -> PermissionsGuard      does that role set grant the route's permission?
        -> handler -> ResourceAuthorizationService (ownership, guardianship, consent)
```

The order is a security property, not a style choice:

1. **Session first.** A token whose session is revoked, expired, or issued
   against an older password is refused before any role is looked at, so a
   revoked session cannot be used to probe permissions.
2. **Eligibility before roles.** A suspended, disabled or unverified account is
   told its own account state and never learns which role or permission the
   endpoint wanted.
3. **Roles before permissions.** A permission is derived from roles, so checking
   the role first keeps the two failures distinguishable *internally* (for the
   audit trail) while the client sees one body for both.
4. **Resource last.** Role and permission only prove the caller is the right
   *kind* of account. Ownership, guardianship and consent are decided in the
   handler, where the record is known.

The authorization facts are read once per request. `AuthorizationContextService`
loads `User` (status, `emailVerifiedAt`) plus the non-revoked `UserRole` rows in a
single indexed query and memoizes the result on the request
(`authorizationActorPending` -> `authorizationActor`), so the three guards and the
handler share one read and cannot disagree about the same request.

## 4. Roles come from the database, never from the token

Access tokens carry `sub`, `sid` and timing claims only. They deliberately carry
no role, permission, account status or verification flag, and a test asserts that
absence, because a claim is a snapshot and the database is the truth.

Consequences that are enforced and tested:

- revoking a `UserRole` row invalidates the very next request, with no new token
  and no re-login;
- granting a role after sign-in takes effect on the very next request;
- `revokedAt` is filtered **in the query** (`roles: { where: { revokedAt: null } }`),
  not afterwards, so a bug in a mapper cannot resurrect a revoked grant;
- a live session pointing at a deleted account is refused with `SESSION_INVALID`;
- an unknown `User.status` value fails closed as `PENDING_VERIFICATION`, which is
  ineligible, rather than being treated as active.

Multi-role accounts use the union of their current grants: an account holding
`STUDENT` and `PARENT` passes both `students.me.read` and `parents.me.read`, and
each handler still resolves only its own profile row.

`UserRole` rows for `ADMIN` are constrained by the database: the migration
refuses an `ADMIN` row unless `source = 'ADMIN_PROVISIONING'`,
`grantedByUserId` is set and the grantor is a *different* user. Registration can
therefore never mint an administrator, and the test fixtures have to provision
one through that path too.

## 5. Permission matrix

`ROLE_PERMISSIONS` in `packages/contracts/src/enums.ts` is the only copy of the
mapping. The API resolves a request's permissions from it; there is no second
table and no per-route override.

| Permission | `STUDENT` | `TEACHER` | `PARENT` | `ADMIN` |
| --- | --- | --- | --- | --- |
| `profile:self:read` | yes | yes | yes | yes |
| `profile:self:update` | yes | yes | yes | yes |
| `teacher:profile:update` | - | yes | - | - |
| `guardian:student:read:linked` | - | - | yes | - |
| `admin:audit:read` | - | - | - | yes |

Permissions that exist in the vocabulary but are **reserved** (declared so the
names stay stable, enforced by no route yet, because the resource does not
exist): `student:learning:read:self`, `student:learning:manage:self`,
`student:ai:use`, `teacher:booking:create`, `teacher:availability:manage`,
`teacher:earnings:read`, `teacher:resources:read:own`,
`teacher:resources:manage:own`, `guardian:link:request`,
`guardian:consent:record`, `student:progress:read:linked`,
`guardian:student:manage:linked`, `admin:users:read`, `admin:users:manage`,
`admin:users:disable`, `admin:roles:grant`, `admin:teacher:review`.

`RequirePermissions(...)` is a conjunction: naming two permissions requires both,
so widening a role later cannot silently weaken a route.

## 6. Resource-level authorization

`ResourceAuthorizationService` is the only place that decides whether *this*
record is reachable. Three shapes exist.

**Own profile (`OWN_PROFILE`).** `requireStudentProfile`, `requireTeacherProfile`
and `requireParentProfile` look the row up by `userId` taken from the session. No
request field takes part in the lookup, so there is no id to tamper with: a caller
cannot address another person's profile because the endpoint has no parameter for
one. A caller holding the role but no row of that kind gets `PROFILE_NOT_FOUND`
(403), not an empty profile.

**Guardian access (`GUARDIAN_STUDENT`).** `requireGuardianStudentAccess` resolves
the caller's own `ParentProfile`, then the unique
`(parentProfileId, studentProfileId)` relationship, then evaluates the
relationship and consent rows with the contract rules. `listGuardianLinks` uses the
same parent resolution and returns **only** links that are `ACTIVE`, independently
`VERIFIED`, carry `verifiedAt` and are not revoked: a pending request is not
permission to know that a student exists, so it is absent from the list rather
than listed with a status.

**Administrative read (`NONE`).** `GET /admin/audit-events` needs no resource
check, because the caller controls one thing only: a bounded `?limit=`. The
projection and the ordering are fixed server-side (`createdAt desc`,
`ADMIN_AUDIT_MAX_LIMIT = 100`).

Self-service updates are allowlisted twice: the contract parser rejects any field
outside `STUDENT_PROFILE_UPDATABLE_FIELDS` (`preferredLanguage`) and
`TEACHER_PROFILE_UPDATABLE_FIELDS` (`introduction`, `yearsOfExperience`), and the
service writes only `parsed.value`. An unknown field is a `400` with that field
named, never a silent ignore, so a client that thinks it changed the grade learns
that it did not.

## 7. Guardian relationship and consent rules

A parent may see a linked student only when **all** of the following hold:

1. the caller has a `ParentProfile`;
2. a `GuardianStudentRelationship` exists for `(parent, student)`;
3. its `status` is `ACTIVE`, its `verificationStatus` is `VERIFIED`, `verifiedAt`
   is set and `revokedAt` is null;
4. a `GuardianConsentRecord` for the purpose the action requires is `GRANTED`
   and not revoked (and not expired, when an expiry is present).

The purpose is not chosen by the handler: `GUARDIAN_ACTION_CONSENT` in the
contract maps the action to its purpose, so
`READ_LINKED_PROFILE`/`READ_LINKED_PROGRESS` currently require
`ACCOUNT_CREATION`, while `BOOK_TEACHER` and `USE_AI_TUTOR` map to
`TEACHER_BOOKING` and `AI_TUTORING` for the phases that will own them.

Two rules keep the layers independent:

- **Email verification is not guardian consent.** An account whose address is not
  verified is refused with `EMAIL_NOT_VERIFIED` even when an active link and a
  valid grant exist, and a valid grant never substitutes for account verification.
- **A link is not a grant.** A pending or revoked link is refused with
  `RELATIONSHIP_NOT_ACTIVE` even when a `GRANTED` consent row is still on file,
  and an active link without usable consent is refused with `CONSENT_REQUIRED`.

The purpose mapping and the `policyVersion` values are **provisional** pending
legal sign-off. Until they are agreed, the mapping fails closed: a parent without
a recorded consent sees nothing, which is the safe direction to be wrong in.

## 8. Failure semantics

| Condition | Status | `code` | Message |
| --- | --- | --- | --- |
| No usable session proof | `401` | `SESSION_INVALID` | `Authentication is required.` |
| Session revoked, expired, deleted, or credential version moved | `401` | `SESSION_INVALID` | `Your session has ended. Sign in again.` |
| Token signature/issuer/audience rejected | `401` | `SESSION_INVALID` | `This session is not valid any more. Sign in again.` |
| Token past its own expiry | `401` | `TOKEN_EXPIRED` | `This session has expired. Sign in again.` |
| Account suspended | `403` | `ACCOUNT_SUSPENDED` | account-state message |
| Account disabled | `403` | `ACCOUNT_DISABLED` | account-state message |
| Address not verified / not active | `403` | `EMAIL_NOT_VERIFIED` | verification message |
| Role, permission, profile, link or consent refused | `403` | `FORBIDDEN` | `You do not have permission to perform this action.` |
| No relationship or no such record | `404` | `NOT_FOUND` | `The requested resource was not found.` |
| Invalid body, query or path parameter | `400` | `VALIDATION_FAILED` | validation envelope with `details[]` |

Three properties are deliberate:

- **One body for every authorization refusal.** A missing role, a missing
  permission, no profile row, an unverified link, a revoked link and missing
  consent all answer the same `403` with the same message. The client learns that
  it may not do this; it does not learn which condition failed, whether it holds a
  different role, or whether the record exists.
- **`404` for records the caller may not address.** An unlinked student and a
  non-existent student id return byte-identical bodies (only `requestId`
  differs), so `GET /parents/me/students/:studentId` cannot be used to enumerate
  student ids. A caller who *does* have a relationship that is unusable gets
  `403` instead, because there the existence of the link is already known to them.
- **Account state keeps its own codes.** Suspension, disabling and missing
  verification are only reachable after a correct credential and a live session,
  so naming them is the accepted OWASP trade-off: it tells the account holder what
  to do next without helping an unauthenticated attacker.

Because `AccountEligibilityGuard` runs before the role and permission guards, an
ineligible account is never told which role or permission the endpoint required.

## 9. Audit trail

Sensitive denials append one row to the existing `AuditEvent` table:

| Column | Value |
| --- | --- |
| `action` | `AUTHORIZATION_DENIED` |
| `resourceType` | `User` |
| `resourceId` | the caller's user id |
| `actorUserId`, `subjectUserId` | the caller's user id |
| `requestId` | the request id the client sent (or the middleware generated) |
| `ipHash` | a keyed digest of the address; stored, never exposed by the API |
| `metadata` | `denialReason`, `reason` (the same code), `routeId`, `clientType`, plus `requiredRole`, `requiredPermission` or `consentPurpose` when known |

What is recorded is chosen so an incident review can answer "who tried what kind
of action, on which route, and why was it refused" **without** the row becoming a
copy of the request:

- no target id (the attempted `studentId` is never stored),
- no request path or URL,
- no email address, name or free-form text,
- no token, session id or password material,
- no IP address, only its keyed digest.

Which denials are audited:

| Denial class | Audited | Why |
| --- | --- | --- |
| Attempt on an administrator-only route (`ROLE_REQUIRED`) | yes | Someone reached for an administrative surface; worth a trail |
| Attempt on an administrator-only route (`PERMISSION_REQUIRED`) | yes (path exists) | Same class; unreachable today because permissions are derived from roles and `ADMIN` holds `admin:audit:read` |
| Cross-account resource attempt (`NOT_LINKED`, `RESOURCE_NOT_FOUND`) | yes | Possible IDOR probing |
| Unusable relationship or consent (`RELATIONSHIP_NOT_ACTIVE`, `CONSENT_REQUIRED`, `PROFILE_NOT_FOUND`) | yes | Consent-gated guardian access is a policy event |
| Unauthenticated request | no | Answered by `AccessTokenGuard`; session events have their own trail |
| Account state refusal (suspended/disabled/unverified) | no | Account lifecycle owns that trail |
| Self-service role mismatch | no | A user calling the wrong endpoint repeatedly must not be able to amplify writes into an append-only table |
| Malformed body/query/path | no | A validation failure is not a resource attempt |

The write is best-effort (`recordBestEffort`): if the audit insert fails, the
request is still refused. That ordering is deliberate - an outage must not turn a
denial into an allow - but it means a denial and its row can drift apart during a
database incident, which the operations runbook should treat as a gap to
investigate rather than a silent impossibility.

The read side is `GET /api/v1/admin/audit-events`: newest first, `limit` 25 by
default and 100 at most, with a serialized projection that drops `ipHash` and
redacts metadata to identifier-shaped keys and short scalar values (at most 12
entries, 64 characters each). An administrator can read the trail; nothing in this
slice lets an administrator rewrite, delete or filter it by record.

## 10. Response allowlists

Each response is produced by a serializer in `packages/contracts/src/profiles.ts`
or `admin.ts` that copies an explicit key set. The handler never returns a
database row, so a new column cannot leak by accident.

| Response | Keys (exactly) |
| --- | --- |
| `StudentSelfProfile` | `studentProfileId`, `grade`, `preferredLanguage`, `updatedAt` |
| `TeacherSelfProfile` | `teacherProfileId`, `introduction`, `yearsOfExperience`, `subjects`, `classes`, `languages`, `verificationStatus`, `approvalStatus` |
| `ParentSelfProfile` | `parentProfileId`, `verifiedGuardianLinks` |
| `GuardianLinkSummary` | `studentProfileId`, `relationshipStatus`, `verificationStatus`, `grantedConsentPurposes` |
| `GuardianStudentProfile` | `studentProfileId`, `displayName`, `grade`, `preferredLanguage` |
| `AdminAuditEvent` | `id`, `action`, `createdAt`, `actorUserId`, `subjectUserId`, `resourceType`, `resourceId`, `requestId`, `metadata` |

Never present in any of them: email address, normalized email, password hash,
credential version, session id, access or refresh token, IP address or its digest,
another person's account id, consent evidence references, audit-internal storage
identifiers. The guardian view of a student is deliberately smaller than the
student's view of themself: a parent gets a display name, a grade and a language,
not the account.

`verifiedGuardianLinks` is a count, not a list: a parent learns how many links are
usable before opening any of them, and the list endpoint stays the one place that
reports relationship state.

## 11. Persistence

The only schema change is one additive audit action:

```text
packages/db/prisma/migrations/20261028090000_phase4_2_5_authorization_audit/migration.sql
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'AUTHORIZATION_DENIED';
```

No table, column, index or constraint from Phases 4.2.1-4.2.4 is rewritten, so
existing accounts, sessions, links, consents and audit rows keep working
unchanged, and `prisma migrate deploy` is safe to run forward on a live database.
PostgreSQL cannot remove an enum value, so a rollback leaves the value behind
harmlessly; older code never references it.

Everything else the layer needs already existed:

| Need | Existing source of truth |
| --- | --- |
| Who the caller is | `User` + `AuthSession` (Phase 4.2.3) |
| What the caller may attempt | `UserRole` (`revokedAt IS NULL`) + `ROLE_PERMISSIONS` |
| Ownership | `StudentProfile.userId`, `TeacherProfile.userId`, `ParentProfile.userId` (unique) |
| Guardianship | `GuardianStudentRelationship` (`ACTIVE`, `VERIFIED`, `verifiedAt`, `revokedAt`) |
| Consent | `GuardianConsentRecord` (`purpose`, `status`, `revokedAt`) |
| Trail | `AuditEvent` (append-only) |

Two schema facts the authorization layer must respect and cannot work around:

- `User_active_requires_verification_check` forbids `ACTIVE` with a null
  `emailVerifiedAt`, so "unverified but otherwise active" is not a representable
  state; an unverified account is `PENDING_VERIFICATION` and is refused with
  `EMAIL_NOT_VERIFIED`.
- `UserRole_admin_provisioning_check` forbids a self-granted `ADMIN` row, so an
  administrator can only exist through provisioning by a different administrator.

There is **no consent expiry column**: `GuardianConsentRecord` records
`recordedAt` and `revokedAt` only. The contract therefore treats a missing or
future `expiresAt` as open-ended and a past one as not granted, but this phase
does not invent a retention field - that is a policy decision, not an
implementation detail to guess at.

## 12. Local development and tests

Requirements: PostgreSQL reachable through `TEST_DATABASE_URL` on a **local**
host. Redis is not needed by this suite (`AUTH_RATE_LIMIT_STORE=memory` is pinned
by the test harness).

```powershell
# 1. Bring a disposable database up to date.
$env:DATABASE_URL = "postgresql://learnpassport:learnpassport_dev@localhost:5436/<disposable-db>?schema=public"
pnpm --filter @learnpassport/db db:deploy

# 2. Run only the authorization suite.
$env:TEST_DATABASE_URL = $env:DATABASE_URL
$env:REQUIRE_DATABASE_TESTS = "1"
cd apps/api
node --import tsx --test tests/authorization-api.test.mjs

# 3. Run everything the API owns, including the earlier suites.
cd ../..
$env:REQUIRE_REDIS_TESTS = "1"
pnpm --filter @learnpassport/api test

# 4. Static checks.
pnpm --filter @learnpassport/api typecheck
pnpm --filter @learnpassport/api lint
```

Without `TEST_DATABASE_URL` the suite self-skips; with `REQUIRE_DATABASE_TESTS=1`
a missing or non-local `TEST_DATABASE_URL` fails the run instead. That is the same
contract as the registration, authentication and email suites, so CI cannot show a
green job in which these tests silently did not run.

`tests/authorization-api.test.mjs` boots the real Nest application
(`tsx src/main.ts`) on a free port and drives it over HTTP with real mobile
bearer sessions, so routing, guards, validation, serializers and the audit write
are all exercised end to end. Fixtures are created with Prisma directly, because
no workflow in this phase can create a verified guardian link or a consent row;
every fixture account carries the run's tag, so cleanup removes exactly what the
run created and a final assertion fails the suite if any row survived.

Coverage in that file (38 tests across 8 suites):

- session and account eligibility: no session, unparsable header, claim-free
  tokens, suspended, disabled, unverified-with-valid-consent, revoked session,
  password-reset invalidation, role revoked after sign-in, role granted after
  sign-in;
- student and teacher self-service: exact response keys, allowed updates, refused
  fields (grade, language, verification, approval), stored-row verification;
- role isolation: a parent on a student route, a multi-role account on both
  routes, a role holder without the matching profile row;
- guardian access: parent self profile, link listing filtered to usable links,
  linked student read, no consent, revoked consent, pending link, revoked link,
  unlinked student vs unknown id (IDOR), malformed id, another parent's child;
- administrative audit: redacted newest-first page, bounded `limit`, refusal
  outside the bounds, a non-administrator denial with a content-free audit row;
- registry coverage: every `AUTHORIZATION_ROUTES` entry is mounted behind the
  guards, requires a session, and unknown paths still answer 404.

## 13. Known gaps and open decisions

1. **Consent purpose mapping is provisional.** `READ_LINKED_PROFILE` and
   `READ_LINKED_PROGRESS` require `ACCOUNT_CREATION` because that is the only
   purpose the product has agreed so far. Consent purposes, policy versions and
   age thresholds need legal sign-off before they are treated as final
   ([IDENTITY_ARCHITECTURE.md](./IDENTITY_ARCHITECTURE.md) section 14, item 4).
2. **No consent or link workflow.** Nothing records a new consent, requests a
   link, verifies it or revokes it through the API. This layer reads those rows; it
   does not produce them.
3. **No consent expiry or retention field.** See section 11.
4. **No teacher verification or approval workflow.** `verificationStatus` and
   `approvalStatus` are read-only through `PATCH /teachers/me`, and a teacher can
   use the self-service routes while still `NOT_SUBMITTED`/`NOT_APPROVED`. Whether
   that is the desired product behaviour is a decision for the review phase.
5. **Reserved permissions are unenforced** because their resources do not exist
   yet (learning, booking, AI, earnings, user management).
6. **`PERMISSION_REQUIRED` audit rows are unreachable today.** Permissions are
   derived from roles and the only administrative route grants its permission to
   `ADMIN`, so a role-less caller is refused by `RolesGuard` first. The branch
   exists for future administrator routes with narrower grants.
7. **The audit write is best-effort.** A denial during a database incident may not
   be recorded. The decision is deliberate (never turn a denial into an allow) but
   it means the trail is not guaranteed to be complete.
8. **No per-route rate limit** on the four protected surfaces. The global session
   and CSRF guards still apply; a volume limit belongs with the general API
   hardening task.
9. **The audit read has no cursor pagination and no filters.** Only `?limit=` is
   accepted, so an incident review under heavy volume needs a database query rather
   than the API.
10. **No client integration.** The web and mobile apps do not call these endpoints
    in this slice.
11. **CI was not observed remotely.** The workflow runs `pnpm test` with
    `TEST_DATABASE_URL`, `REQUIRE_DATABASE_TESTS=1` and `REQUIRE_REDIS_TESTS=1`, so
    this suite executes there, but the conclusion of the workflow was not read from
    GitHub in this environment.

## 14. Keeping this document true

- **Adding a protected route:** add the entry to `AUTHORIZATION_ROUTES`, annotate
  the handler with `@RequireRoles`, `@RequirePermissions` and `@ProtectedRoute`,
  and perform the resource check in an application service. The registry test in
  `tests/authorization-api.test.mjs` fails if an entry is unmounted or unguarded.
- **Changing a role's capabilities:** edit `ROLE_PERMISSIONS` only, then update the
  matrix in section 5. The API holds no second copy.
- **Changing a denial:** change it in `packages/contracts/src/errors.ts` and
  `common/api-errors.ts` together, then update section 8. The tests assert the
  message text on purpose, so a change cannot pass unnoticed.
- **Adding an audit action:** extend the `AuditAction` enum, the allowlisted
  metadata keys in `auth/auth-audit.service.ts`, and the table in section 9.
- **Changing a consent purpose or guardian action mapping:** update
  `GUARDIAN_ACTION_CONSENT`, and say so in section 7 with the policy reference that
  authorized it.

## 15. Evidence (this run)

Commands were run on Windows/PowerShell against the disposable local database
`learnpassport_email_424`, which had migrations 4.2.1 through 4.2.5 applied:

| Check | Result |
| --- | --- |
| `pnpm --filter @learnpassport/db db:deploy` (against the test database) | `No pending migrations to apply.` - 6 migrations present, newest `20261028090000_phase4_2_5_authorization_audit` |
| `node --import tsx --test tests/authorization-api.test.mjs` (`TEST_DATABASE_URL` + `REQUIRE_DATABASE_TESTS=1`) | 38 tests, 38 pass, 0 fail, 0 skipped, ~17 s, exit 0 |
| `pnpm --filter @learnpassport/api test` (database + Redis suites) | 173 tests, 173 pass, 0 fail, 0 skipped, ~54 s, exit 0 |
| `pnpm --filter @learnpassport/api typecheck` | exit 0 |
| `pnpm --filter @learnpassport/api lint` | exit 0 |
| Post-run residue query for the run tag | `users 0, audit 0, relationships 0, consents 0` |

The suite also asserts its own cleanliness: `after` re-counts the fixture ids it
deleted and fails if anything survived, so a cleanup regression surfaces as a red
test rather than as slow growth of the test database.






