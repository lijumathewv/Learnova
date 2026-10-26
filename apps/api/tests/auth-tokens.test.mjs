// Unit tests for the Phase 4.2.3 token, cookie and CSRF primitives.
//
// These modules are deliberately Nest-free so they can be tested directly:
// `access-token`, `refresh-token`, `cookies` and `csrf` contain the security
// critical encoding, digesting and comparison logic.
import test from "node:test";
import assert from "node:assert/strict";

import {
  ACCESS_TOKEN_TYPE,
  encodeUnsignedTokenForTests,
  signAccessToken,
  verifyAccessToken,
} from "../src/auth/access-token.ts";
import {
  REFRESH_TOKEN_PATTERN,
  createRefreshToken,
  digestRefreshToken,
  isRefreshTokenFormat,
  refreshTokenDigestsMatch,
} from "../src/auth/refresh-token.ts";
import {
  buildAuthClearCookies,
  buildAuthSetCookies,
  hasSessionCookies,
  parseCookieHeader,
  readCookie,
  serializeCookie,
} from "../src/common/cookies.ts";
import {
  createCsrfToken,
  csrfTokensMatch,
  evaluateOrigin,
  isCsrfTokenFormat,
} from "../src/common/csrf.ts";

const SECRET = "unit-test-access-token-secret-0123456789";
const OTHER_SECRET = "unit-test-rotated-secret-0123456789abcdef";
const ISSUER = "learnpassport-api";
const AUDIENCE = "learnpassport-clients";
const NOW = Date.UTC(2026, 9, 26, 12, 0, 0);

function keyRing(activeKeyId = "k1", entries = [["k1", SECRET]]) {
  return { activeKeyId, keys: new Map(entries) };
}

function sign(overrides = {}) {
  return signAccessToken({
    userId: "9f1b6c1e-3d0a-4f4f-8c3f-2a6b7c8d9e0f",
    sessionId: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    issuer: ISSUER,
    audience: AUDIENCE,
    ttlSeconds: 900,
    keyRing: keyRing(),
    now: NOW,
    ...overrides,
  });
}

function verify(token, overrides = {}) {
  return verifyAccessToken(token, {
    issuer: ISSUER,
    audience: AUDIENCE,
    keyRing: keyRing(),
    now: NOW + 60_000,
    ...overrides,
  });
}

test("an access token round-trips and carries only minimal claims", () => {
  const signed = sign();
  const result = verify(signed.token);

  assert.equal(result.ok, true);
  assert.equal(result.claims.typ, ACCESS_TOKEN_TYPE);
  assert.equal(result.claims.iss, ISSUER);
  assert.equal(result.claims.aud, AUDIENCE);
  assert.equal(result.claims.iat, Math.floor(NOW / 1_000));
  assert.equal(result.claims.exp, Math.floor(NOW / 1_000) + 900);
  assert.equal(result.keyId, "k1");

  // Exactly the allowlisted claims: no email, role, name or profile data.
  assert.deepEqual(Object.keys(result.claims).sort(), [
    "aud",
    "exp",
    "iat",
    "iss",
    "jti",
    "sid",
    "sub",
    "typ",
    "v",
  ]);

  const payload = JSON.parse(
    Buffer.from(signed.token.split(".")[1], "base64url").toString("utf8"),
  );

  assert.equal("email" in payload, false);
  assert.equal("roles" in payload, false);
  assert.equal(JSON.stringify(payload).includes("@"), false);
  assert.equal(JSON.stringify(payload).includes("password"), false);
});

test("an expired access token is rejected beyond the bounded clock skew", () => {
  const signed = sign();

  assert.deepEqual(verify(signed.token, { now: NOW + 3_600_000 }), {
    ok: false,
    reason: "EXPIRED",
  });
  // Still valid just before the 15 minute expiry.
  assert.equal(verify(signed.token, { now: NOW + 899_000 }).ok, true);
  // Within the 30s skew the token is tolerated, beyond it is refused.
  assert.equal(verify(signed.token, { now: NOW + 910_000 }).ok, true);
  assert.deepEqual(verify(signed.token, { now: NOW + 940_000 }), {
    ok: false,
    reason: "EXPIRED",
  });
  assert.deepEqual(
    verify(signed.token, { now: NOW + 900_001, clockToleranceSeconds: 0 }),
    { ok: false, reason: "EXPIRED" },
  );
});

test("a tampered signature, payload or algorithm is rejected", () => {
  const signed = sign();
  const [header, payload, signature] = signed.token.split(".");

  assert.equal(
    verify(`${header}.${payload}.${signature.slice(0, -2)}AA`).reason,
    "BAD_SIGNATURE",
  );

  const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  const tamperedPayload = Buffer.from(
    JSON.stringify({ ...decoded, sub: "attacker" }),
    "utf8",
  ).toString("base64url");

  assert.equal(
    verify(`${header}.${tamperedPayload}.${signature}`).reason,
    "BAD_SIGNATURE",
  );

  assert.equal(
    verify(encodeUnsignedTokenForTests({ sub: "attacker" })).reason,
    "UNSUPPORTED_ALGORITHM",
  );

  // A token signed with a different secret is a signature failure.
  const foreign = sign({ keyRing: keyRing("k1", [["k1", OTHER_SECRET]]) });

  assert.equal(verify(foreign.token).reason, "BAD_SIGNATURE");
});

test("issuer, audience and token type are validated", () => {
  assert.equal(verify(sign({ issuer: "another-api" }).token).reason, "WRONG_ISSUER");
  assert.equal(
    verify(sign({ audience: "another-client" }).token).reason,
    "WRONG_AUDIENCE",
  );
  // Verifying with a different expectation fails too.
  assert.equal(verify(sign().token, { audience: "mobile" }).reason, "WRONG_AUDIENCE");
});

test("key rotation accepts the previous key and refuses an unknown one", () => {
  const oldToken = sign({ keyRing: keyRing("k1", [["k1", SECRET]]) });

  const rotated = keyRing("k2", [
    ["k2", OTHER_SECRET],
    ["k1", SECRET],
  ]);

  assert.equal(verify(oldToken.token, { keyRing: rotated }).ok, true);

  const newToken = sign({ keyRing: rotated });

  assert.equal(newToken.keyId, "k2");
  assert.equal(verify(newToken.token, { keyRing: rotated }).ok, true);

  // Without the new key the token is unusable, not silently accepted.
  assert.equal(verify(newToken.token, { keyRing: keyRing() }).reason, "UNKNOWN_KEY");
});

test("malformed tokens never reach claim validation", () => {
  for (const token of ["", "abc", "a.b.c.d", "a.b", "....", `${"x".repeat(5000)}.y.z`]) {
    const result = verify(token);

    assert.equal(result.ok, false, token.slice(0, 12));
  }
});

test("refresh tokens are 256-bit opaque values and only their digest is derived", () => {
  const first = createRefreshToken();
  const second = createRefreshToken();

  assert.match(first, REFRESH_TOKEN_PATTERN);
  assert.equal(first.length, 43);
  assert.notEqual(first, second);
  assert.equal(isRefreshTokenFormat(first), true);
  assert.equal(isRefreshTokenFormat(`${first}x`), false);
  assert.equal(isRefreshTokenFormat("short"), false);
  assert.equal(isRefreshTokenFormat(undefined), false);
  assert.equal(isRefreshTokenFormat(`${first}!`), false);

  const digest = digestRefreshToken(first);

  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, digestRefreshToken(first));
  assert.notEqual(digest, first);
  assert.equal(digest.includes(first), false);
  assert.equal(refreshTokenDigestsMatch(digest, digestRefreshToken(first)), true);
  assert.equal(refreshTokenDigestsMatch(digest, digestRefreshToken(second)), false);
});


test("browser auth cookies are HttpOnly, path-scoped and Lax", () => {
  const cookies = buildAuthSetCookies(
    {
      accessToken: "access-token-value",
      accessMaxAgeSeconds: 900,
      refreshToken: "refresh-token-value",
      refreshMaxAgeSeconds: 604_800,
      csrfToken: createCsrfToken(),
      csrfMaxAgeSeconds: 2_592_000,
      secure: true,
      sameSite: "lax",
      domain: null,
    },
    true,
  );

  assert.equal(cookies.length, 3);

  const [access, refresh, csrf] = cookies;

  assert.match(access, /^lp_access=access-token-value; Path=\/; SameSite=Lax; HttpOnly; Secure; Max-Age=900$/);
  assert.match(
    refresh,
    /^lp_refresh=refresh-token-value; Path=\/api\/v1\/auth; SameSite=Lax; HttpOnly; Secure; Max-Age=604800$/,
  );
  // The CSRF cookie must be readable by JavaScript, so it is not HttpOnly.
  assert.match(csrf, /^lp_csrf=[A-Za-z0-9_-]{43}; Path=\/; SameSite=Lax; Secure; Max-Age=2592000$/);
  assert.equal(csrf.includes("HttpOnly"), false);
  assert.equal(cookies.some((cookie) => cookie.includes("Domain=")), false);
});

test("'remember me' off produces a session-scoped refresh cookie", () => {
  const [, refresh] = buildAuthSetCookies(
    {
      accessToken: "access",
      accessMaxAgeSeconds: 900,
      refreshToken: "refresh",
      refreshMaxAgeSeconds: 604_800,
      csrfToken: createCsrfToken(),
      csrfMaxAgeSeconds: 2_592_000,
      secure: false,
      sameSite: "strict",
      domain: null,
    },
    false,
  );

  assert.equal(refresh.includes("Max-Age"), false);
  assert.match(refresh, /SameSite=Strict/);
  assert.equal(refresh.includes("Secure"), false);
});

test("clearing cookies expires them on the same paths", () => {
  const cleared = buildAuthClearCookies({
    secure: true,
    sameSite: "lax",
    domain: "learnova.com",
  });

  assert.equal(cleared.length, 3);

  for (const cookie of cleared) {
    assert.match(cookie, /Max-Age=0/);
    assert.match(cookie, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
    assert.match(cookie, /Domain=learnova.com/);
  }

  assert.match(cleared[1], /Path=\/api\/v1\/auth/);
});

test("cookie values and paths are validated before serialization", () => {
  assert.throws(
    () =>
      serializeCookie({
        name: "lp_access",
        value: "bad value; Path=/evil",
        path: "/",
        httpOnly: true,
        secure: false,
        sameSite: "lax",
      }),
    /base64url or hex/,
  );

  assert.throws(
    () =>
      serializeCookie({
        name: "lp_access",
        value: "abc",
        path: "/api/v1\r\nSet-Cookie: x=y",
        httpOnly: true,
        secure: false,
        sameSite: "lax",
      }),
    /paths must start with/,
  );
});

test("cookie parsing ignores malformed pairs and detects session cookies", () => {
  const header = "lp_access=first; lp_refresh=second; broken; =empty; lp_access=shadowed";

  const parsed = parseCookieHeader(header);

  assert.equal(parsed.get("lp_access"), "first");
  assert.equal(parsed.get("lp_refresh"), "second");
  assert.equal(parsed.get("broken"), undefined);
  assert.equal(parsed.size, 2);

  assert.equal(readCookie({ headers: { cookie: header } }, "lp_refresh"), "second");
  assert.equal(readCookie({ headers: {} }, "lp_refresh"), undefined);
  assert.equal(hasSessionCookies({ headers: { cookie: header } }), true);
  // The CSRF cookie alone is not a session.
  assert.equal(hasSessionCookies({ headers: { cookie: "lp_csrf=abc" } }), false);
});

test("CSRF double-submit compares the cookie and header in constant time", () => {
  const token = createCsrfToken();

  assert.equal(isCsrfTokenFormat(token), true);
  assert.equal(isCsrfTokenFormat("short"), false);
  assert.equal(isCsrfTokenFormat(undefined), false);
  assert.notEqual(createCsrfToken(), token);

  assert.equal(csrfTokensMatch(token, token), true);
  assert.equal(csrfTokensMatch(token, createCsrfToken()), false);
  assert.equal(csrfTokensMatch(token, undefined), false);
  assert.equal(csrfTokensMatch(undefined, token), false);
});

test("the Origin allowlist is exact and Referer is only a fallback", () => {
  const allowed = ["http://localhost:3000"];

  assert.deepEqual(evaluateOrigin({ headers: { origin: "http://localhost:3000" } }, allowed), {
    present: true,
    origin: "http://localhost:3000",
    allowed: true,
  });

  assert.equal(
    evaluateOrigin({ headers: { origin: "https://evil.example" } }, allowed).allowed,
    false,
  );
  // A lookalike origin must not match.
  assert.equal(
    evaluateOrigin({ headers: { origin: "http://localhost:3000.evil.example" } }, allowed)
      .allowed,
    false,
  );
  assert.deepEqual(evaluateOrigin({ headers: {} }, allowed), {
    present: false,
    origin: null,
    allowed: false,
  });
  assert.equal(
    evaluateOrigin({ headers: { origin: "null" } }, allowed).allowed,
    false,
  );
  assert.equal(
    evaluateOrigin(
      { headers: { referer: "http://localhost:3000/login?next=/app" } },
      allowed,
    ).allowed,
    true,
  );
});

