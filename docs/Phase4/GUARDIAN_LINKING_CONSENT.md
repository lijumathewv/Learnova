# Guardian–student linking, consent capture and relationship lifecycle (Phase 4.2.5.1)

Phase 4.2.5 built the authorization layer that *reads* `GuardianStudentRelationship`
and `GuardianConsentRecord`. It could not produce either row: every guardian read
returned `403` for every parent, because no link and no consent could be created
through the API. This slice adds the missing write side — invitation, redemption,
consent capture, consent withdrawal and revocation — and keeps the same fail-closed
predicate at the end of it.

## 1. What this slice does and does not do

It does:

1. let an **authenticated parent** open a guardian-link invitation that names no
   student, and return its single-use secret exactly once;
2. let the parent read the state of their own invitation and cancel it;
3. let an **authenticated student** redeem that secret against their own account,
   proving control of it, and create a `PENDING` / `PENDING_REVIEW` relationship;
4. let the parent record explicit, purpose-specific consent for a link that is
   already `ACTIVE` and independently verified;
5. let the parent withdraw that consent (append-only evidence, never a deletion);
6. let the parent revoke the link, which ends their access on the next request.

It does not:

- **verify guardianship.** No approved mechanism exists, so no code path sets
  `verificationStatus = VERIFIED` or `status = ACTIVE`. Redemption proves *control of
  a student account*, nothing else. Every relationship this slice creates therefore
  grants nothing: the Phase 4.2.5 predicate still refuses anything short of an
  `ACTIVE`, verified link;
- **decide consent policy.** No purpose→action mapping, age threshold, policy text or
  policy version is invented. Consent capture refuses every request (`503`) until an
  operator supplies `GUARDIAN_CONSENT_POLICY_VERSIONS`;
- touch teacher verification, pricing, refunds, payouts, app-store billing, learning,
  bookings or AI;
- delete anything. Invitations, relationships and consent rows are state machines with
  timestamps.

## 2. Routes

Seven routes, registered in `AUTHORIZATION_ROUTES` (contracts) and asserted by the
registry-coverage test.

| # | Method and path | Role | Permission | Idempotency-Key | Success |
| --- | --- | --- | --- | --- | --- |
| 1 | `POST /api/v1/guardian-links/requests` | `PARENT` | `guardian:link:request` | not used | `201` |
| 2 | `GET /api/v1/guardian-links/requests/:requestId` | `PARENT` | `guardian:link:request` | not used | `200` |
| 3 | `DELETE /api/v1/guardian-links/requests/:requestId` | `PARENT` | `guardian:link:request` | not used | `200` |
| 4 | `POST /api/v1/guardian-links/challenges/consume` | `STUDENT` | `guardian:link:confirm` | **required** | `200` |
| 5 | `DELETE /api/v1/parents/me/students/:studentId` | `PARENT` | `guardian:link:revoke` | not used | `200` |
| 6 | `POST /api/v1/parents/me/students/:studentId/consents` | `PARENT` | `guardian:consent:record` | not used | `200` |
| 7 | `DELETE /api/v1/parents/me/students/:studentId/consents/:purpose` | `PARENT` | `guardian:consent:revoke` | not used | `200` |

Route 4 uses `200` rather than the POST default `201`: nothing is created that the
client can address, and a retried redemption must be indistinguishable from the first
success.

Redemption is the only route with `idempotency: "REQUIRED"`. Invitation creation is
deliberately outside the ledger: its response is the *only* copy of the secret, so
replaying a stored response would either hand out a stale secret or store one.

Neither role is sufficient on its own. Every handler resolves the caller's own
`ParentProfile` or `StudentProfile` from the session; no request body carries a
profile id, a user id or a status.

## 3. The flow end to end

```
parent  POST /guardian-links/requests
        -> 201 { linkRequestId, challenge.value (256-bit secret), challenge.expiresAt }
        -> GuardianLinkRequest(status = PENDING, challengeHash = sha256(secret))
        -> any earlier PENDING invitation of this parent becomes CANCELLED in the same tx
        -> if the parent already holds a live invitation underneath the partial unique
           index, the losing request answers 409 CONFLICT

parent  conveys the code out of band (in person, per the response message)

student POST /guardian-links/challenges/consume  { challenge }
        -> requires Idempotency-Key
        -> single conditional UPDATE claims the row (attempts + 1)
        -> relationship created for (invitation's parentProfileId, caller's OWN student
           profile) as PENDING / PENDING_REVIEW - never ACTIVE
        -> invitation becomes CONSUMED and stores relationshipId
        -> 200 { status: CONTROL_CONFIRMED, guardianshipVerified: false, relationship }

staff   (not implemented) would be the only path to ACTIVE / VERIFIED

parent  POST /parents/me/students/:studentId/consents  { granted: true, purpose,
                                                          policyVersion }
        -> only for an ACTIVE, verified link, and only with an approved policy version
        -> append-only GuardianConsentRecord(status = GRANTED)

parent  DELETE /parents/me/students/:studentId/consents/:purpose
        -> row flips to REVOKED with revokedAt; gated reads fail on the next request

parent  DELETE /parents/me/students/:studentId
        -> relationship becomes REVOKED; consent rows are left untouched
```

The parent is the **initiator** and the student is the **redeemer** because the
secret proves control of the student's account, and because the alternative — a
parent naming a student id — would turn the endpoint into an enumeration oracle for
minors' accounts.
## 4. The invitation secret

- **Generation.** `crypto.randomBytes(32)` base64url-encoded → 43 characters, 256
  bits of entropy (`GUARDIAN_LINK_CHALLENGE_BYTES`,
  `GUARDIAN_LINK_CHALLENGE_PATTERN`).
- **Storage.** Only the SHA-256 hex digest is persisted, in
  `GuardianLinkRequest.challengeHash`, with a database `CHECK` that the value is
  `^[0-9a-f]{64}$` and a unique index on it. A database read cannot be replayed as an
  invitation.
- **Why SHA-256 and not a password hash.** The input is 256 uniformly random bits, so
  there is nothing to slow down; the digest must be recomputed on every redemption
  attempt, and a memory-hard hash would only add latency to the student's request.
- **Lifetime.** `GUARDIAN_LINK_TTL_SECONDS` (default 24 h, bounds 5 min … 7 days),
  stored as an absolute `challengeExpiresAt`.
- **One live secret per parent.** A partial unique index
  (`GuardianLinkRequest_one_pending_per_parent_key`, `WHERE status = 'PENDING'`) plus
  a same-transaction cancel of the previous invitation means a parent never holds two
  redeemable codes, and a shared code stops working the moment it is replaced.
- **Appearances.** The raw secret exists in exactly two places: the `201` response to
  the authenticated parent, and the redemption request body. It is never logged, never
  audited, never emailed and never returned again — `GET` on the invitation reports
  state only, and the idempotency ledger stores the *digest* in its request
  fingerprint.

## 5. Redemption mechanics

`GuardianLinkChallengeRepository.claim` is a single conditional statement:

```sql
UPDATE "GuardianLinkRequest"
   SET "attempts" = "attempts" + 1
 WHERE "challengeHash" = $1
   AND "status" = 'PENDING'
   AND "challengeExpiresAt" > now()
   AND "attempts" < "maxAttempts"
RETURNING "id", "parentProfileId"
```

- **Single use.** Exactly one of several concurrent redemptions can match, so the
  winner is decided by the database, not by application code. A loser gets
  `TOKEN_ALREADY_CONSUMED`.
- **Expiry is the database clock**, so two API instances cannot disagree.
- **Attempt budget.** `GUARDIAN_CHALLENGE_MAX_ATTEMPTS` (default 5, bounds 1…100) is
  incremented on every attempt, including a wrong guess, and enforced by the same
  statement plus a `CHECK` (`attempts <= maxAttempts`).
- **Classification without disclosure.** When the `UPDATE` matches nothing, a
  follow-up read classifies *why* so the student gets an accurate message: unknown
  digest, cancelled/superseded, budget exhausted, or expired. `INVALID` and
  `CANCELLED` deliberately share one response — a superseded code and a code that
  never existed must be indistinguishable to a guesser.
- **Atomicity.** Claim, relationship, audit row and idempotency completion run in one
  transaction. A failure anywhere rolls all of it back, so a consumed secret can never
  exist without the relationship it produced. A failed attempt releases its
  idempotency reservation, so the client's next try with the same key is not blocked.
- **Idempotency scope.** `guardian.challenge.consume.<userId>`. The Phase 4.2.2
  ledger keys rows by `(scope, key)` with no actor column, so two different students
  sending the same client-chosen key would otherwise replay each other's response.
  Folding the user id into the scope makes a replay necessarily the caller's own; the
  migration widens the `IdempotencyKey_scope_check` pattern to `^(auth|guardian)\.`
  without relaxing its character set, length bound or uniqueness.

## 6. What redemption proves — and never claims

A redeemed secret proves that whoever supplied it controls that student account. It
does not prove a family relationship, a court order, a guardianship or a residential
arrangement.

So the response says so, literally:

```json
{
  "status": "CONTROL_CONFIRMED",
  "guardianshipVerified": false,
  "relationship": { "relationshipStatus": "PENDING", "verificationStatus": "PENDING_REVIEW" },
  "message": "Invitation accepted. Your parent or guardian link is awaiting verification and grants no access yet."
}
```

`guardianshipVerified` is the literal type `false`, not a boolean that is `false`
today, so a future change cannot silently turn it true. The relationship is created
`PENDING` / `PENDING_REVIEW`, which the existing
`GuardianRelationship_active_requires_verified_check` constraint would reject as
`ACTIVE` anyway.

Three terminal cases are reported to the parent without inventing state:

- the pair had no relationship → created `PENDING` / `PENDING_REVIEW`;
- the pair already had one → it keeps its current state, and the message says the link
  already exists (an `ACTIVE`, verified link therefore stays usable);
- the pair's link was revoked → it stays `REVOKED`, because undoing a revocation needs
  the review process that does not exist yet.

## 7. Consent capture

`POST /parents/me/students/:studentId/consents` with
`{ granted: true, purpose, policyVersion }`.

Preconditions, in order:

1. the caller is an eligible `PARENT` with `guardian:consent:record`;
2. the relationship is the caller's **own**, current, `ACTIVE` and verified
   (`ResourceAuthorizationService.requireOwnGuardianRelationship`). Consent cannot be
   attached to a pending link, so a redeemed invitation alone can never produce a
   consent-gated permission;
3. an approved consent policy exists: `GUARDIAN_CONSENT_POLICY_VERSIONS` is non-empty.
   With the default (empty) allowlist every grant answers **`503`**
   `SERVICE_UNAVAILABLE` and nothing is written. It is not a `403`: the caller did
   nothing wrong, and the body must not imply that a policy exists;
4. `policyVersion` is on that allowlist. The list itself is never echoed back — it is
   operator configuration, not client data;
5. the body says literally `granted: true`. Neither `granted: false` nor a truthy
   substitute is accepted, so a pre-checked control cannot be mistaken for an act of
   consent;
6. `purpose` is one of the three schema values (`ACCOUNT_CREATION`,
   `READ_LINKED_PROFILE`, `READ_LINKED_PROGRESS`); anything else is a `400`.

The handler also refuses server-owned fields (`status`, `recordedAt`, `studentId`,
`relationshipId`, `guardianRelationshipId`, `evidenceRef`, anything unknown) — the
parser rejects the body rather than ignoring the extra key.

Storage is append-only: a first grant inserts one row. Repeating the same grant for a
still-`GRANTED` purpose writes **no** second row and returns the stored one, so a
double-submit cannot inflate the evidence trail.

## 8. Consent withdrawal

`DELETE /parents/me/students/:studentId/consents/:purpose`.

- The row flips to `REVOKED` with `revokedAt` in a single `updateMany` guarded by
  `status = 'GRANTED'`; nothing is deleted, so the evidence trail keeps the history of
  what was granted and when it ended.
- A purpose that was never recorded answers `404` — there is nothing to withdraw, and
  inventing a `REVOKED` row would fabricate consent that never existed.
- Repeating the withdrawal is idempotent: the stored `revokedAt` is returned, no
  second row and no second audit entry are written.
- A concurrent withdrawal is resolved by the database: the loser re-reads the stored
  state instead of claiming a new withdrawal.
- Effect is immediate. `resolveGuardianAccessDecision` requires a usable `GRANTED` row
  for the exact purpose the action needs, so the next gated request answers `403`.

## 9. Relationship revocation

`DELETE /parents/me/students/:studentId`.

- The transaction changes exactly one row: this parent's relationship with this
  student. Other guardians of the same child keep their own independent links, and the
  student's account is untouched.
- Consent rows are deliberately **not** withdrawn. A revoked relationship is not a
  consent withdrawal, and fabricating one would corrupt the evidence trail.
- Immediately after commit every guardian read for the pair fails with the same
  non-disclosing `403` body it gave before.
- Idempotent: revoking an already revoked link returns its original `revokedAt` and
  writes no second audit row. A concurrent double-revoke is settled by an
  `updateMany` guarded by `status <> 'REVOKED'`.
- A parent may revoke their own `PENDING` link too — a pending link already grants
  nothing, and allowing the revocation lets a parent abandon a mistaken invitation
  without waiting for a review process.
- Answers `404` (not `403`) for a student the caller has no relationship with, with
  the same body as an unknown id, so the route cannot be used to probe which students
  exist.


## 10. Authorization integration

Nothing here bypasses Phase 4.2.5. The new endpoints run the same pipeline as every
other protected route:

`AccessTokenGuard` → `AccountEligibilityGuard` → `RolesGuard` → `PermissionsGuard` →
handler → `ResourceAuthorizationService`

Three permissions were added to the vocabulary (none was redefined):

| Permission | Granted to | Why |
| --- | --- | --- |
| `guardian:link:confirm` | `STUDENT` | redeeming an invitation is the student's own act |
| `guardian:link:revoke` | `PARENT` | a parent must be able to end their own link |
| `guardian:consent:revoke` | `PARENT` | withdrawal is distinct from revocation |

`guardian:link:request` and `guardian:consent:record` already existed as reserved
permissions and are now enforced.

Two additions to `ResourceAuthorizationService`:

- `requireOwnGuardianRelationship({ studentProfileId, requireActive? })` — proves the
  caller owns the `(parentProfileId, studentProfileId)` relationship and returns it in
  whatever state it is. Revocation has to address a link that is not usable, so the
  state decision stays with the caller; consent capture passes `requireActive` and
  gets the full valid-link rule (active, verified, consent-eligible).
- An unknown relationship answers `404` with the same body as an unknown student id,
  and a relationship that exists but is not usable answers the shared `403`
  `AUTHORIZATION_DENIED` body. Neither reveals whether the student exists.

The Phase 4.2.5 read predicate (`resolveGuardianAccessDecision`,
`isActiveGuardianRelationship`) is unchanged: an `ACTIVE`, verified relationship plus
a usable `GRANTED` row for the exact purpose. Because this slice can only produce
`PENDING` / `PENDING_REVIEW`, the read side stays closed until a verification process
exists — which is the intended, fail-closed outcome of this phase.

## 11. Failure semantics

Every failure uses the shared error envelope (`{ error: { code, message, requestId } }`).

| Situation | Status | Code |
| --- | --- | --- |
| Unknown, cancelled or superseded invitation secret | `401` | `TOKEN_INVALID` |
| Expired invitation secret | `401` | `TOKEN_EXPIRED` |
| Already redeemed secret / repeat redemption | `401` | `TOKEN_ALREADY_CONSUMED` |
| Attempt budget exhausted | `401` | `TOKEN_INVALID` |
| Malformed body, param, purpose or `Idempotency-Key` | `400` | `VALIDATION_ERROR` |
| `Idempotency-Key` reused for a different body | `409` | `IDEMPOTENCY_CONFLICT` |
| `Idempotency-Key` still in flight | `409` (with `Retry-After: 1`) | `IDEMPOTENCY_CONFLICT` |
| Invitation already redeemed and asked to be cancelled | `409` | `CONFLICT` |
| Two concurrent invitation creates for one parent | `409` | `CONFLICT` |
| Someone else's invitation, or an unknown id | `404` | `NOT_FOUND` |
| Withdrawal of a purpose that was never recorded | `404` | `NOT_FOUND` |
| No relationship with `:studentId` | `404` | `NOT_FOUND` |
| Own relationship exists but is not usable for consent | `403` | `AUTHORIZATION_DENIED` |
| Wrong role, or permission not held | `403` | `AUTHORIZATION_DENIED` |
| No approved consent policy configured | `503` | `SERVICE_UNAVAILABLE` |
| Throttle store unreachable | `503` (`Retry-After`) | `RATE_LIMITED`/`SERVICE_UNAVAILABLE` |
| Rate limit exceeded | `429` (`Retry-After`) | `RATE_LIMITED` |

Two rules shape the table:

- **Cross-account parity.** "Another parent's invitation" and "no such invitation"
  produce byte-identical bodies; the same is true for another parent's child and an
  unknown student id. The tests compare `{ code, message }`, not just the status.
- **Fail closed.** An unreachable throttle store refuses the request instead of
  skipping the control. A missing consent policy refuses the consent write instead of
  recording a guess.


## 12. Audit trail and privacy

Every state change writes one row to the existing append-only `AuditEvent` table
inside the same transaction as the change, through `AuthAuditService`
(`recordInTransaction`), so a mutation cannot commit without its evidence.

| Action | Written when | Metadata keys |
| --- | --- | --- |
| `GUARDIAN_LINK_REQUESTED` | invitation created | `requestStatus` |
| `GUARDIAN_LINK_REQUEST_CANCELLED` | invitation cancelled or superseded | `requestStatus` |
| `GUARDIAN_LINK_CHALLENGE_CONSUMED` | secret redeemed | `relationshipStatus`, `verificationStatus`, `guardianshipVerified` |
| `GUARDIAN_LINK_REVOKED` | link revoked | `relationshipStatus` |
| `GUARDIAN_CONSENT_RECORDED` | consent granted | `consentPurpose`, `policyVersion`, `consentStatus` |
| `GUARDIAN_CONSENT_REVOKED` | consent withdrawn | `consentPurpose`, `consentStatus` |
| `AUTHORIZATION_DENIED` | consent-gated refusal, role/permission refusal | the Phase 4.2.5 keys, plus `consentPurpose` |

Never written to an audit row: the raw secret, its digest, the student's id, the
student's email, the parent's email, the client IP (stored only as a keyed digest by
`AuthAuditService`), the profile ids, or any free-text reason. The metadata allowlist
in `auth-audit.service.ts` is the enforcement point — a key that is not on it is
dropped, so adding a field to an audit call cannot leak it.

The audit-hygiene test asserts this per row rather than per test: it walks every
guardian audit row the suite produced, checks the key set, and then checks the values
for secret-shaped strings, digests, email addresses and profile ids. That is also why
the assertions compare metadata *keys* rather than searching serialized JSON for
substrings — a legitimate key such as `accessTokenTtlSeconds` would false-positive a
naive substring search.

## 13. Configuration

`apps/api/src/common/guardian-config.ts`, resolved once at start-up by
`GuardianConfigService`. An invalid value stops the process instead of degrading a
request.

| Variable | Default | Bounds | Purpose |
| --- | --- | --- | --- |
| `GUARDIAN_LINK_TTL_SECONDS` | `86400` | 300 … 604800 | redemption window |
| `GUARDIAN_CHALLENGE_MAX_ATTEMPTS` | `5` | 1 … 100 | guesses per secret |
| `GUARDIAN_CONSENT_POLICY_VERSIONS` | *(empty)* | `^[A-Za-z0-9._-]{1,32}$` per entry | approved consent-text versions |
| `GUARDIAN_RATE_LIMIT_STORE` | `AUTH_RATE_LIMIT_STORE`, else `memory` | `redis` \| `memory` | throttle backend |
| `REDIS_URL` | — | required when store is `redis` | throttle backend address |
| `GUARDIAN_RATE_LIMIT_PREFIX` | `learnpassport:guardian:rl` | — | key namespace |
| `GUARDIAN_RATE_LIMIT_TIMEOUT_MS` | `1500` | 100 … 10000 | store call timeout |
| `GUARDIAN_RATE_LIMIT_WINDOW_SECONDS` | `900` | 60 … 86400 | counting window |
| `GUARDIAN_RATE_LIMIT_BLOCK_SECONDS` | `900` | 1 … 86400 | block duration |
| `GUARDIAN_REQUEST_IP_POINTS` | `10` | 1 … 10000 | invitation creates per IP |
| `GUARDIAN_REQUEST_POINTS` | `5` | 1 … 10000 | invitation creates per account |
| `GUARDIAN_CHALLENGE_IP_POINTS` | `20` | 1 … 10000 | redemptions per IP |
| `GUARDIAN_CHALLENGE_POINTS` | `10` | 1 … 10000 | redemptions per presented digest |

`GUARDIAN_RATE_LIMIT_STORE=memory` is refused when `NODE_ENV=production`: a
process-local counter is not shared between instances and therefore is not the
production implementation.

The throttle buckets:

- invitation create — per client IP and per authenticated parent account;
- redemption — per client IP and per presented digest. The digest bucket is what
  bounds guessing: the attempt budget per row stops a single secret from being
  hammered, the digest bucket stops many secrets from being hammered quickly.

A malformed entry in the policy-version allowlist is a start-up error, not a warning:
silently dropping it would leave an operator believing a version is approved.

## 14. Persistence

One migration, `20261029090000_phase4_2_5_1_guardian_linking`, additive only. No
existing table or enum value was rewritten beyond widening one `CHECK`.

`GuardianLinkRequest` (new table):

- `challengeHash` — unique, `CHECK (challengeHash ~ '^[0-9a-f]{64}$')`;
- `relationshipId` — **indexed, not unique**, `ON DELETE SET NULL`. A parent may
  invite the same child again after an earlier invitation lapsed, so several
  invitations may point at one relationship; single use is enforced by
  `challengeHash`, not by this reference. (Making it unique was the bug fixed during
  this task: a second legitimate invitation for the same pair hit the index and the
  redemption endpoint answered `500`.)
- `status` / `attempts` — `CHECK` constraints that encode the state machine:
  a terminal status requires its timestamp, only `CONSUMED` may hold a relationship
  and a `consumedByUserId`, and `attempts <= maxAttempts`;
- a partial unique index `WHERE status = 'PENDING' ON (parentProfileId)` — one live
  invitation per parent, decided by the database, not by application code;
- indexes for the parent's own listing `(parentProfileId, status, createdAt)` and for
  the lazy expiry sweep `(status, challengeExpiresAt)`.

`AuditAction` gains four values (`GUARDIAN_LINK_REQUESTED`,
`GUARDIAN_LINK_REQUEST_CANCELLED`, `GUARDIAN_LINK_CHALLENGE_CONSUMED`,
`GUARDIAN_LINK_REVOKED`). `GUARDIAN_CONSENT_RECORDED` and `GUARDIAN_CONSENT_REVOKED`
already existed from Phase 4.2.1 and are reused unchanged.

`IdempotencyKey_scope_check` is widened from `^auth\.` to `^(auth|guardian)\.`; the
character set, the 100-character bound and the `(scope, key)` uniqueness are
unchanged.

Untouched: `GuardianStudentRelationship`, `GuardianConsentRecord`, their enums,
triggers and constraints (including
`GuardianRelationship_active_requires_verified_check`), and every Phase 4.2.1–4.2.5
object.

Verified with `prisma migrate diff --from-url <db built by migrations>
--to-schema-datamodel schema.prisma --exit-code` → *No difference detected*.


## 15. Local development and tests

Requirements: PostgreSQL reachable through `TEST_DATABASE_URL` on a **local** host,
and Redis on `AUTH_TEST_REDIS_URL` for the throttle suites.

```powershell
# 1. Bring a disposable database up to date.
$env:DATABASE_URL = "postgresql://learnpassport:learnpassport_dev@localhost:5436/<disposable-db>?schema=public"
pnpm --filter @learnpassport/db db:generate
pnpm --filter @learnpassport/db db:deploy

# 2. Run only the guardian-linking suite.
$env:TEST_DATABASE_URL = $env:DATABASE_URL
$env:REQUIRE_DATABASE_TESTS = "1"
$env:REQUIRE_REDIS_TESTS = "1"
$env:AUTH_TEST_REDIS_URL = "redis://127.0.0.1:6379"
cd apps/api
node --import tsx --test tests/guardian-linking-api.test.mjs

# 3. Run everything the API owns, including the earlier suites.
cd ../..
pnpm --filter @learnpassport/api test

# 4. Static checks.
pnpm typecheck
pnpm lint
pnpm build

# 5. Prove the migrations and the datamodel agree.
cd packages/db
pnpm exec prisma migrate diff --from-url $env:DATABASE_URL `
  --to-schema-datamodel prisma/schema.prisma --exit-code
```

`tests/guardian-linking-api.test.mjs` boots the real Nest application
(`tsx src/main.ts`) over HTTP and uses real sessions, so routing, guards, validation,
serializers, the transaction and the audit write are all exercised end to end. It
boots **two** API instances — one without a consent policy (asserts the `503` path)
and one with `GUARDIAN_CONSENT_POLICY_VERSIONS=2026-01` — plus a third, tightly
limited instance for the `429` path. Fixtures that no workflow can create yet (an
`ACTIVE`, verified relationship) are written with Prisma directly, tagged with the
run id, and deleted in `after`; the suite re-counts what it deleted and fails if
anything survived.

Coverage (41 tests across 12 suites):

- **invitation creation** — unauthenticated, wrong role, the exact response keys,
  only a digest stored, superseding the previous secret;
- **invitation ownership and enumeration** — another parent's invitation and an
  unknown id are byte-identical, no student identifier accepted or echoed, cancel is
  idempotent and invalidates the secret, malformed id and malformed secret;
- **challenge redemption** — wrong role, missing `Idempotency-Key`, expired secret
  with its own error, `CONTROL_CONFIRMED` with a pending relationship and no access,
  replayed secret;
- **redemption idempotency and concurrency** — stored response replayed, exactly one
  of several concurrent redemptions wins, a revoked link is not reactivated;
- **consent capture** — `503` without an approved policy, explicit `granted: true`
  only, server-owned fields refused, unknown purpose and version refused;
- **consent records and withdrawal** — one row per grant, no second row on repeat, no
  consent on a pending link or another parent's link;
- **consent withdrawal** — gated access denied immediately, evidence row kept,
  never-recorded purpose `404`, another parent's link and unknown purpose refused;
- **relationship revocation** — access ends immediately, the child's account
  survives, no fabricated consent withdrawal, unrelated links untouched, idempotent,
  a pending link is revocable, unknown student `404`, wrong role refused;
- **account eligibility** — suspended/disabled parent, a role revoked after sign-in,
  a suspended student redeeming;
- **rate limiting** — `429` with `Retry-After`;
- **registry coverage and audit hygiene** — every new route is in
  `AUTHORIZATION_ROUTES`, mounted behind the guards, requires a session, has the
  declared idempotency expectation, and leaves no secret, digest, student identifier,
  email or profile id in the audit table.

### Evidence (this run)

| Check | Result |
| --- | --- |
| `tests/guardian-linking-api.test.mjs` | **41 tests, 41 pass, 0 fail, 0 skipped** (≈64 s) |
| `pnpm --filter @learnpassport/api test` (all suites) | **214 tests, 214 pass, 0 fail, 0 skipped** |
| `pnpm typecheck` (all workspace projects) | exit 0 |
| `pnpm lint` (api + web) | exit 0 |
| `pnpm build` (contracts, db, api, web, worker, mobile) | exit 0 |
| `prisma migrate diff` (db vs datamodel) | *No difference detected* |
| Index inspection on `GuardianLinkRequest` | `challengeHash` unique; `relationshipId` plain index; partial unique `one_pending_per_parent_key` |
| Post-run residue query | `users 0, relationships 0, link requests 0, consents 0, audit rows 0, idempotency rows 0` |

The full suite produced one flake during this task: `auth-api.test.mjs` "counts
attempts in Redis under digest keys with no personal data" answered `503` instead of
`401` on its first login while the machine was heavily loaded (that run took 206 s
against 54 s normally, and the guardian suite 124 s against 44 s). The suite alone
re-ran green (29/29) and the full run afterwards was green (214/214). The `503` is the
fail-closed store response, i.e. a throttle store that could not be reached from that
freshly spawned API process — not a behavioural change in this task. It is recorded
here rather than hidden, and it is worth a follow-up: the suite already raises
`AUTH_RATE_LIMIT_TIMEOUT_MS` to 10 s for exactly this reason, so the retry window may
need to grow or the suite may need to wait for the store before the first request.


