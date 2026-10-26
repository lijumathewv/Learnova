# Phase 4.2.3 - Secure login, sessions, refresh rotation and logout

Implementation record for `POST /api/v1/auth/login`, `/refresh`, `GET /me`,
`/logout` and `/logout-all`. It documents what the code does today, including the
tradeoffs, so the next phase can build on it without guessing.

Status: implemented and verified locally (Phase 4.2.3). Nothing in this document
is a forward-looking promise; each section maps to code in `apps/api/src/auth`
and `apps/api/src/common`.

Related documents:

- `docs/Phase4/IDENTITY_ARCHITECTURE.md` - data model and database invariants.
- `docs/Phase4/REGISTRATION_API.md` - the Phase 4.2.2 registration slice.
- `TASK_STATUS.md` - verification evidence per task.

## 1. Scope

In scope:

- credential-based sign-in for STUDENT, TEACHER, PARENT and existing ADMIN
  accounts (registration can never grant ADMIN);
- server-side sessions with rotating refresh tokens;
- `HttpOnly` cookie transport for browsers and a body-token transport for native
  clients;
- CSRF and CORS protection for cookie-authenticated requests;
- audit events for sign-in, refresh, reuse detection and sign-out;
- distributed Redis-backed throttling for sign-in and refresh.

Explicitly out of scope (later phases): email verification delivery and token
consumption (4.2.4), password reset, RBAC enforcement per route (4.2.5), session
listing/revocation endpoints (`auth.sessions.*` remain contract-only), guardian
linking, and any web or mobile UI wiring.

## 2. Endpoints

| Route id | Method and path | Access | Transport |
| --- | --- | --- | --- |
| `auth.login` | `POST /api/v1/auth/login` | public | cookies (WEB) or body tokens (MOBILE) |
| `auth.refresh` | `POST /api/v1/auth/refresh` | public | refresh cookie (WEB) or body token (MOBILE) |
| `auth.me` | `GET /api/v1/auth/me` | authenticated | access cookie or `Authorization: Bearer` |
| `auth.logout` | `POST /api/v1/auth/logout` | authenticated | as `/me` |
| `auth.logout-all` | `POST /api/v1/auth/logout-all` | authenticated | as `/me` |

Response bodies are the shared contracts from `packages/contracts`:
`LoginResponse`, `RefreshResponse`, `UserResponse`, `LogoutResponse`. They are
serialized by the existing allowlist serializers, so a password hash, a
credential version, a token digest or an IP digest cannot be returned even if a
query starts selecting them.

Status codes:

| Code | When |
| --- | --- |
| `400 VALIDATION_FAILED` | the body does not satisfy the shared contract, or a WEB refresh carries a body token |
| `401 INVALID_CREDENTIALS` | unknown address or wrong password (identical body, see section 3) |
| `401 SESSION_INVALID` | the session is revoked, expired, deleted, or its credential version no longer matches; also a missing or malformed access token |
| `401 TOKEN_INVALID` / `TOKEN_EXPIRED` / `TOKEN_ALREADY_CONSUMED` | refresh-token states |
| `403 EMAIL_NOT_VERIFIED` / `ACCOUNT_SUSPENDED` / `ACCOUNT_DISABLED` | account state, only after a correct password |
| `403 FORBIDDEN` | Origin allowlist or CSRF double-submit rejection |
| `409 TOKEN_ALREADY_CONSUMED` | replay inside the rotation grace window (benign concurrent retry) |
| `429 RATE_LIMITED` | throttle bucket blocked, with `Retry-After` |
| `503 SERVICE_UNAVAILABLE` | the throttle store could not answer (fail closed) |

## 3. Login flow

1. `parseLoginRequest` validates `email`, `password`, `clientType` (default
   `WEB`) and `rememberMe` (default `false`). A malformed body is a plain
   `400`.
2. Two Redis buckets are consumed before any database work: per client IP and
   per normalized email digest. Either one blocked is `429`; an unreachable
   store is `503`.
3. The account is loaded by `normalizedEmail`. When it does not exist, or has no
   credential row, the service still performs one Argon2id verification against
   a per-process dummy hash (`PasswordService.verifyAgainstDummy`). Without that
   equalization an unknown address would answer measurably faster and become an
   enumeration oracle.
4. A failed password check and an unknown address return the same body:
   `401 INVALID_CREDENTIALS` with the shared `GENERIC_AUTH_ERROR_MESSAGE`. No
   session, token or cookie is created.
5. Only after a correct password are account states distinguished: `DISABLED`
   (`403 ACCOUNT_DISABLED`), `SUSPENDED` (`403 ACCOUNT_SUSPENDED`), anything
   other than `ACTIVE` without `emailVerifiedAt` (`403 EMAIL_NOT_VERIFIED`). This
   is the accepted OWASP tradeoff: a caller who proved possession of the password
   learns why their own account cannot sign in. A wrong password on a suspended
   account still returns `401`.
6. Teacher accounts sign in without an approval check: approval gates booking,
   not authentication (`IDENTITY_ARCHITECTURE.md` section 9). Verification and
   approval state is returned as read-only profile data.
7. One transaction writes `AuthSession`, the first `SessionRefreshToken` (digest
   only) and the `LOGIN_SUCCEEDED` audit row. A failure writes nothing.
8. The access token is signed, then:
   - WEB: three cookies are set (section 7) and the body carries no token;
   - MOBILE: `tokens: MobileTokenPair` is returned and no cookie is set.

## 4. Access-token lifecycle

- Format: compact JWS, `HS256` only, signed with `node:crypto` (HMAC-SHA256).
  No third-party JWT dependency and no hand-rolled construction beyond the
  specification's own encoding.
- Default lifetime: 15 minutes (`AUTH_ACCESS_TOKEN_TTL_SECONDS`, bounds 60-3600).
- Claims, and nothing else: `sub` (user id), `sid` (session id), `jti` (token
  id), `iss`, `aud`, `iat`, `exp`, `typ` (`"access"`) and `v` (layout version).
  No email, role, name or profile field is ever placed in the token.
- Verification order (`apps/api/src/auth/access-token.ts`): split and decode the
  header, refuse any `alg` other than `HS256` (this rejects `none` and
  algorithm-confusion attempts), select the key by `kid`, compare the signature
  with `timingSafeEqual`, and only then check `typ`, `iss`, `aud`, the required
  string claims and `iat`/`exp` (30 s skew tolerance).
- Key rotation: `AUTH_ACCESS_TOKEN_KEY_ID` names the signing key;
  `AUTH_ACCESS_TOKEN_PREVIOUS_KEYS=kid:secret,...` keeps older keys for
  verification only. Rotating therefore needs no database change and does not
  sign anyone out: existing tokens stay valid until they expire.
- A valid signature is not sufficient. `AccessTokenGuard` loads the session row
  named by `sid` and requires `status = ACTIVE`, `expiresAt` in the future, a
  matching `credentialVersion` and an account that is `ACTIVE` with
  `emailVerifiedAt`. Roles for the request come from `UserRole`, never from the
  token, which is what Phase 4.2.5 will build authorization on.
- The guard is reusable: `AccessTokenGuard` is exported from `AuthModule`, and
  `@CurrentAuth()` injects the resolved `AuthenticatedContext`
  (`userId`, `sessionId`, `roles`, `transport`, `accessTokenId`).

## 5. Refresh-token lifecycle

- 32 random bytes from `node:crypto`, base64url encoded (43 characters, 256
  bits). Opaque and meaningless: nothing is derived from the user.
- Storage: only the SHA-256 hex digest in `SessionRefreshToken.tokenHash`
  (database CHECK `^[0-9a-f]{64}$`). A database dump cannot be replayed as a
  session.
- Default lifetime: 7 days (`AUTH_REFRESH_TOKEN_TTL_SECONDS`), and never longer
  than the session: the application truncates it to `AuthSession.expiresAt` and
  the migration adds a trigger that rejects a longer row.
- Absolute session lifetime: 30 days (`AUTH_SESSION_TTL_SECONDS`). A rolling
  refresh never extends `AuthSession.expiresAt`; only a new sign-in creates a new
  session.
- Rotation, in one transaction:
  1. look the digest up;
  2. `SELECT ... FOR UPDATE` the session row, which serializes concurrent
     rotations of the same session;
  3. re-read the token after the lock;
  4. validate token state, session state, credential version and account state;
  5. consume the token with a conditional update (`consumedAt IS NULL AND
     revokedAt IS NULL`), so exactly one request can win;
  6. insert the successor, link `replacedByTokenId`, touch `lastActivityAt` and
     write `SESSION_REFRESHED`.
  The partial unique index `SessionRefreshToken_one_active_per_session_key`
  (`WHERE consumedAt IS NULL AND revokedAt IS NULL`) is the database-level
  backstop: two simultaneously valid successors cannot exist.
- Reuse detection. A token that is already consumed is a replay:
  - inside `AUTH_REFRESH_REUSE_GRACE_SECONDS` (default 10 s) it is treated as the
    same client double-submitting: `409 TOKEN_ALREADY_CONSUMED`, nothing is
    revoked, and the client retries with the token the winning request received.
    The session row was locked, so this window only covers genuinely concurrent
    requests;
  - outside the window it is treated as theft: the session is revoked with
    `TOKEN_REUSE_DETECTED`, every refresh token of the session is revoked, a
    `REFRESH_TOKEN_REUSE_DETECTED` audit row is committed, and the caller gets
    `401 TOKEN_ALREADY_CONSUMED`. The legitimate client's newest token stops
    working too - that is the point.
- Transport is explicit per client type: `clientType: "WEB"` accepts only the
  `HttpOnly` refresh cookie (a body token is a `400`), `clientType: "MOBILE"`
  requires the body token (a missing one is `401 TOKEN_INVALID`). Tolerating a
  body token on the web transport would let JavaScript bypass the cookie and
  therefore the CSRF double submit.
- Failures never create state: invalid, expired and revoked tokens return
  `401`; the response body carries no session id or digest.

## 6. Session revocation

Revocation is immediate because the guard reads the session row on every
request.

| Trigger | `AuthSession.status` / reason | Audit |
| --- | --- | --- |
| `POST /auth/logout` | `REVOKED` / `USER_LOGOUT` | `LOGOUT_SUCCEEDED` (`allDevices: false`) |
| `POST /auth/logout-all`, or `logout` with `allDevices: true` | every `ACTIVE` session `REVOKED` / `LOGOUT_ALL_DEVICES` | `LOGOUT_SUCCEEDED` (`allDevices: true`, `revokedSessions`) |
| refresh-token replay outside the grace window | `REVOKED` / `TOKEN_REUSE_DETECTED` | `REFRESH_TOKEN_REUSE_DETECTED` |
| credential version mismatch (password change) | `REVOKED` / `PASSWORD_CHANGED` | `SESSION_REVOKED` on the refresh path |
| account no longer `ACTIVE` during a refresh | `REVOKED` / `ADMIN_REVOKED` | `SESSION_REVOKED` |
| absolute lifetime passed | `EXPIRED` | none (routine) |

`revokedSessions` in the response is the number of sessions that were `ACTIVE`
and became `REVOKED` in that call, so a repeat logout does not inflate it. Both
logout handlers expire all three cookies on the paths they were issued on. A
revoked session cannot reach `/me` again: the guard returns `401 SESSION_INVALID`.


## 7. Cookie configuration (web)

Names and paths live in `packages/contracts/src/cookies.ts`, so the API and the
web client cannot drift apart.

| Cookie | `HttpOnly` | Path | Lifetime | Purpose |
| --- | --- | --- | --- | --- |
| `lp_access` | yes | `/` | 15 min `Max-Age` | access token for every API route |
| `lp_refresh` | yes | `/api/v1/auth` | 7 d `Max-Age` when `rememberMe`, otherwise session-scoped | rotating refresh token |
| `lp_csrf` | no (readable by the web app on purpose) | `/` | 30 d `Max-Age` | double-submit value |

Shared attributes:

- `SameSite=Lax` by default (`AUTH_COOKIE_SAMESITE=lax|strict`; `none` is
  refused). `learnova.com` and `api.learnova.com` are the same site, so `Lax`
  still permits the credentialed XHR the web app makes.
- `Secure` whenever `NODE_ENV=production` (`AUTH_COOKIE_SECURE` can only
  strengthen it; `false` in production stops the process).
- No `Domain` attribute by default: the cookies stay host-only on the API host
  and are not shared with unrelated subdomains. `AUTH_COOKIE_DOMAIN` opts into a
  parent domain when a single gateway serves both hosts.
- No `__Host-` prefix: it requires `Path=/`, which would widen the refresh
  cookie beyond `/api/v1/auth`. The narrow path plus host-only scope is the
  documented alternative.
- `rememberMe: false` makes the refresh cookie session-scoped: the browser drops
  it when the window closes, while the server-side token keeps its own (shorter)
  expiry. `rememberMe: true` gives it the 7 day `Max-Age`.
- Logout sends `Max-Age=0` and an epoch `Expires` for all three, on the exact
  paths and domain they were issued with.

Local development (`http://localhost:3000` web, `http://localhost:4000` API):
`Secure` is off because the connection is plain HTTP, and `SameSite=Lax` works
because both ports share the `localhost` site. Production uses HTTPS and
`Secure=true` through the same code path; no production setting is relaxed for
development.

## 8. CSRF and CORS

CSRF (`CsrfOriginGuard`, registered once as `APP_GUARD` so a future mutation
route cannot forget it) applies to every unsafe method (`POST`, `PUT`, `PATCH`,
`DELETE`):

1. If an `Origin` header is present it must exactly match `AUTH_ALLOWED_ORIGINS`
   (a `Referer`, reduced to its origin, is only a fallback). Lookalike origins
   such as `http://localhost:3000.evil.example` do not match.
2. If the request carries `lp_access` or `lp_refresh`, it is cookie
   authenticated and must also:
   - send an `Origin` (browsers always do for unsafe methods); a cookie request
     without one is refused rather than assumed safe;
   - echo `lp_csrf` in `x-csrf-token`, compared with `timingSafeEqual`.
3. Any failure is `403 FORBIDDEN` with a generic body; the session is untouched.

Bearer-only requests carry no ambient credential, so they skip the double submit
but still pass the Origin check when an `Origin` header is present. The access
cookie and the `Authorization` header are never mixed: a present but malformed
`Authorization` header fails with `401` instead of falling back to the cookie.

CORS (`main.ts`): explicit origin allowlist, `credentials: true`, exact-origin
echo. An unknown origin receives no `Access-Control-Allow-Origin` header at all -
never `*`, and never a reflection of whatever asked. Allowed request headers
include `x-csrf-token`, `x-request-id`, `idempotency-key`, `authorization` and
`x-device-label`; exposed response headers are `x-request-id` and `retry-after`.


## 9. Mobile token contract

- Login with `{"clientType": "MOBILE"}` returns
  `tokens: { accessToken, accessTokenExpiresAt, refreshToken, refreshTokenExpiresAt }`
  and sets **no** cookies.
- Protected requests send `Authorization: Bearer <accessToken>`.
- Refresh sends `{"clientType": "MOBILE", "refreshToken": "..."}`. The token is
  rotated on every call, exactly like the web cookie.
- Logout sends `POST /auth/logout` with the Bearer token; no cookie is involved
  and no client secret exists anywhere in the flow.
- When the mobile app is implemented, the refresh token must live in
  `expo-secure-store` (Keychain / Keystore). `AsyncStorage` is not acceptable.
  Logout must delete both tokens from secure storage; the server-side session is
  revoked by `POST /auth/logout`.
- The optional `x-device-label` header (`[A-Za-z0-9 .:-]{1,64}`, for example
  `Pixel 7`) is a display hint stored in `AuthSession.deviceLabel` and echoed in
  `SessionSummary`. It is not an identifier and is not used for authorization.
- Full screens are not part of this phase; only the contract is fixed.

## 10. Environment variables

Required in every environment:

| Variable | Notes |
| --- | --- |
| `AUTH_ACCESS_TOKEN_SECRET` | at least 32 characters; placeholder values are refused; the API cannot start without it |

Optional, with their defaults:

| Variable | Default | Meaning |
| --- | --- | --- |
| `AUTH_ACCESS_TOKEN_KEY_ID` | `k1` | `kid` used for new signatures |
| `AUTH_ACCESS_TOKEN_PREVIOUS_KEYS` | empty | `kid:secret,kid:secret` retained for verification during a key rotation |
| `AUTH_ACCESS_TOKEN_ISSUER` | `learnpassport-api` | `iss` claim |
| `AUTH_ACCESS_TOKEN_AUDIENCE` | `learnpassport-clients` | `aud` claim |
| `AUTH_ACCESS_TOKEN_TTL_SECONDS` | `900` | access token lifetime (60-3600) |
| `AUTH_REFRESH_TOKEN_TTL_SECONDS` | `604800` | refresh token lifetime (300-2592000, shorter than the session) |
| `AUTH_SESSION_TTL_SECONDS` | `2592000` | absolute session lifetime |
| `AUTH_REFRESH_REUSE_GRACE_SECONDS` | `10` | benign concurrent-replay window (0-300) |
| `AUTH_SESSION_ACTIVITY_TOUCH_SECONDS` | `60` | minimum gap between `lastActivityAt` writes; `0` disables |
| `AUTH_COOKIE_SECURE` | `true` in production, else `false` | `false` is refused in production |
| `AUTH_COOKIE_SAMESITE` | `lax` | `lax` or `strict` |
| `AUTH_COOKIE_DOMAIN` | unset (host-only) | registrable domain such as `learnova.com` |
| `AUTH_ALLOWED_ORIGINS` | localhost:3000/4000 variants | required and `https`-only in production; wildcards and paths are refused |
| `AUTH_RATE_LIMIT_STORE` | `redis` | `memory` is refused in production |
| `AUTH_RATE_LIMIT_PREFIX` | `learnpassport:auth:rl` | Redis key prefix |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS` | `900` | window for all four buckets |
| `AUTH_RATE_LIMIT_TIMEOUT_MS` | `1500` | store round-trip budget before failing closed |
| `AUTH_LOGIN_POINTS` | `10` | attempts per normalized email |
| `AUTH_LOGIN_IP_POINTS` | `20` | attempts per client IP |
| `AUTH_LOGIN_BLOCK_SECONDS` | `900` | block duration after exhaustion |
| `AUTH_REFRESH_POINTS` | `30` | refreshes per token digest |
| `AUTH_REFRESH_IP_POINTS` | `60` | refreshes per client IP |
| `AUTH_REFRESH_BLOCK_SECONDS` | `300` | block duration after exhaustion |
| `REDIS_URL` | - | required when the store is `redis` |
| `AUDIT_IP_HASH_SECRET` | unset outside production; **required** in production | at least 16 characters locally, at least 32 characters in production; when set, audit IP digests are keyed HMAC-SHA256 values |
| `TRUST_PROXY_HOPS` | `0` | number of trusted proxies in front of the API |

All values are read once at start-up. An invalid, missing or weakening value
fails the process; nothing is clamped silently.

### Where the values come from

Phase 4.2.3.1 added explicit local loading (`apps/api/src/common/env-file.ts`),
documented in `docs/Phase4/POST_MERGE_STABILIZATION.md` §4:

1. Process environment (deployment, shell, CI) — always wins.
2. `API_ENV_FILE` — optional explicit path; must exist.
3. `<workspace root>/.env` — loaded automatically, but only when `NODE_ENV` is
   neither `production` nor `test`.

The startup log records the file path and the number of variables it supplied,
never a value.


## 11. Local testing

```powershell
# A disposable database, never the development one
docker exec learnova-postgres-1 psql -U learnpassport -d postgres -c "CREATE DATABASE learnpassport_auth_tests"
$env:DATABASE_URL = "postgresql://learnpassport:learnpassport_dev@localhost:5436/learnpassport_auth_tests?schema=public"
pnpm.cmd --filter @learnpassport/db db:deploy

$env:TEST_DATABASE_URL = $env:DATABASE_URL
$env:REQUIRE_DATABASE_TESTS = "1"
# Redis is required in CI; locally it turns a silent skip into a failure.
$env:AUTH_TEST_REDIS_URL = "redis://localhost:6379"
$env:REQUIRE_REDIS_TESTS = "1"
pnpm.cmd --filter @learnpassport/api test
```

The suite in `apps/api/tests` boots the real application over HTTP:

| File | Covers |
| --- | --- |
| `auth-config.test.mjs` | secret/TTL/cookie/origin/throttle configuration and every refusal |
| `auth-tokens.test.mjs` | JWT sign/verify, algorithm confusion, key rotation, expiry, refresh-token digests, cookie serialization, CSRF comparison, Origin parsing |
| `env-file.test.mjs` | local `.env` discovery, process-environment precedence, production/test refusal, explicit `API_ENV_FILE` |
| `auth-api.test.mjs` | the endpoints: login (web and mobile), unknown/suspended/disabled/unverified outcomes, `/me` serialization, refresh rotation, replay detection, concurrent refresh, expiry, logout, logout-all, CSRF, CORS, audit privacy, Redis throttling, Redis outage, start-up refusals, the health probe and the absent `X-Powered-By` header |

The tests use the in-process throttle store except in the Redis suite, which
needs a reachable `REDIS_URL` (default `redis://127.0.0.1:6379`, override with
`AUTH_TEST_REDIS_URL`) and cleans only its own key prefix. Without a Redis
connection that test skips and says so — unless `REQUIRE_REDIS_TESTS=1`, which
makes it fail (CI sets this).

Every suite deletes the accounts, audit rows and idempotency keys it created and
then asserts that no fixture row is left, so repeated runs do not accumulate data
in the disposable database.

To use the API by hand:

```powershell
# The root .env is loaded automatically; a shell variable still wins.
$env:AUTH_ACCESS_TOKEN_SECRET = "a-local-development-secret-0123456789"
pnpm.cmd dev:api
# then POST /api/v1/auth/login with {"email": "...", "password": "..."}
```

## 12. Security assumptions and limitations

- TLS terminates in front of the API. `Secure` cookies assume HTTPS; running the
  production build over plain HTTP would expose the session even though the
  cookie flag is set.
- Throttling raises the cost of online guessing; it is not a lockout policy. The
  thresholds in section 10 are provisional and were not derived from a product
  decision (section 13).
- The access token is a bearer credential: anyone who obtains it can use it until
  it expires (15 minutes). Revocation is immediate because the guard also checks
  the session row, but a stolen refresh token is only detectable on replay.
- The rotation grace window is a deliberate availability/security tradeoff: it
  prevents a benign double submit from logging the user out, at the cost of
  accepting a replay within 10 seconds of the original consumption. Setting
  `AUTH_REFRESH_REUSE_GRACE_SECONDS=0` removes the window and makes every replay
  a revocation.
- `SessionRefreshToken` and `AuthSession` rows are never deleted; a retention or
  cleanup job is still required (both tables already have the indexes for it).
- The CSRF value is stable for the life of the cookie so two tabs keep working.
  It is regenerated at sign-in and is not tied to the session id.
- Audit IP digests are a keyed HMAC-SHA256 when `AUDIT_IP_HASH_SECRET` is set. The
  address itself is never stored. Production requires the secret (at least 32
  characters) and refuses to start without it; only local development may fall
  back to an unkeyed SHA-256, which is brute-forceable over the IPv4 space.
  Rotating the secret deliberately breaks correlation between rows written
  before and after the rotation, so rotate it during a maintenance window and
  record the cut-over time (see `docs/Phase4/POST_MERGE_STABILIZATION.md` §6).
- No raw password, token or digest is logged. The audit `metadata` allowlist
  (`auth-audit.service.ts`) plus the `AuditEvent_redacted_metadata_check`
  constraint reject the usual secret keys, and the integration suite asserts
  that an auth audit row contains no address, token or digest.
- Rate-limit keys contain SHA-256 digests only, so a Redis dump reveals no
  address and no token.
- `ADMIN` accounts exist only through administrative provisioning; nothing in
  this phase can create or elevate one.

## 13. Decisions still open

These are not decided here and must not be assumed by later code:

1. Final throttle thresholds, and whether a lockout (temporary account disable)
   is wanted in addition to throttling.
2. Whether refresh tokens should be bound to a device identifier.
3. Session and audit retention periods, and whether audit rows are exported to an
   external sink.
4. Whether `rememberMe` should also extend the server-side session lifetime.
5. Email verification delivery (Phase 4.2.4) and the token TTL it will use.
6. Per-route RBAC enforcement (Phase 4.2.5), which will consume
   `AuthenticatedContext.roles`.

## 14. Verification record

See `TASK_STATUS.md` (`PH4-02-04`) for the exact commands and pass/fail counts of
this change set. In summary: `pnpm typecheck`, `pnpm lint`, `pnpm test` (with
`TEST_DATABASE_URL` + `REQUIRE_DATABASE_TESTS=1`) and `pnpm build` all pass, the
new migration applies to a disposable database, and the database suite covers the
new refresh-token invariants.

