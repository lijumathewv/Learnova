// Unit tests for the Phase 4.2.3 authentication configuration.
//
// `src/common/auth-config.ts` imports no Nest decorators, so Node can load the
// TypeScript source directly (same approach as registration-config.test.mjs).
// Every call passes an explicit environment object: the suite never mutates
// `process.env`.
import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
  DEFAULT_REFRESH_TOKEN_TTL_SECONDS,
  DEFAULT_SESSION_TTL_SECONDS,
  DEVELOPMENT_ALLOWED_ORIGINS,
  MIN_ACCESS_TOKEN_SECRET_LENGTH,
  normalizeOrigin,
  resolveAuthConfig,
  resolveAuthRateLimitConfig,
} from "../src/common/auth-config.ts";

const SECRET = "unit-test-access-token-secret-0123456789";
const OTHER_SECRET = "rotated-access-token-secret-0123456789abc";

function baseEnv(overrides = {}) {
  return {
    NODE_ENV: "test",
    AUTH_ACCESS_TOKEN_SECRET: SECRET,
    ...overrides,
  };
}

test("authentication defaults implement the values approved for this phase", () => {
  const config = resolveAuthConfig(baseEnv());

  assert.equal(DEFAULT_ACCESS_TOKEN_TTL_SECONDS, 15 * 60);
  assert.equal(DEFAULT_REFRESH_TOKEN_TTL_SECONDS, 7 * 24 * 60 * 60);
  assert.equal(DEFAULT_SESSION_TTL_SECONDS, 30 * 24 * 60 * 60);
  assert.equal(config.accessToken.ttlSeconds, 900);
  assert.equal(config.refreshTokenTtlSeconds, 604_800);
  assert.equal(config.sessionTtlSeconds, 2_592_000);
  assert.equal(config.accessToken.issuer, "learnpassport-api");
  assert.equal(config.accessToken.audience, "learnpassport-clients");
  assert.equal(config.refreshReuseGraceSeconds, 10);
  assert.equal(config.activityTouchSeconds, 60);
  assert.equal(config.accessToken.keyRing.activeKeyId, "k1");
  assert.equal(config.accessToken.keyRing.keys.get("k1"), SECRET);
});

test("cookies are host-only, Lax and not Secure outside production", () => {
  const config = resolveAuthConfig(baseEnv());

  assert.equal(config.cookies.secure, false);
  assert.equal(config.cookies.sameSite, "lax");
  assert.equal(config.cookies.domain, null);
  assert.equal(config.cookies.accessTtlSeconds, 900);
  assert.equal(config.cookies.refreshTtlSeconds, 604_800);
  assert.equal(config.cookies.csrfTtlSeconds, 2_592_000);
});

test("a production deployment must be Secure and must list https origins", () => {
  const config = resolveAuthConfig(
    baseEnv({
      NODE_ENV: "production",
      AUTH_ALLOWED_ORIGINS: "https://learnova.com,https://app.learnova.com",
    }),
  );

  assert.equal(config.cookies.secure, true);
  assert.deepEqual(config.allowedOrigins, [
    "https://learnova.com",
    "https://app.learnova.com",
  ]);

  assert.throws(
    () => resolveAuthConfig(baseEnv({ NODE_ENV: "production" })),
    /AUTH_ALLOWED_ORIGINS is required/,
  );

  assert.throws(
    () =>
      resolveAuthConfig(
        baseEnv({ NODE_ENV: "production", AUTH_ALLOWED_ORIGINS: "http://learnova.com" }),
      ),
    /must use https in production/,
  );

  assert.throws(
    () =>
      resolveAuthConfig(
        baseEnv({ NODE_ENV: "production", AUTH_COOKIE_SECURE: "false" }),
      ),
    /AUTH_COOKIE_SECURE=false is not allowed/,
  );
});

test("development defaults allow only the local web and api origins", () => {
  const config = resolveAuthConfig(baseEnv());

  assert.deepEqual([...config.allowedOrigins], [...DEVELOPMENT_ALLOWED_ORIGINS]);
  assert.ok(config.allowedOrigins.includes("http://localhost:3000"));
  assert.ok(config.allowedOrigins.includes("http://localhost:4000"));
  assert.ok(!config.allowedOrigins.includes("https://evil.example"));

  // An explicit list replaces the defaults, and http stays available outside
  // production so `localhost` keeps working.
  const explicit = resolveAuthConfig(
    baseEnv({ AUTH_ALLOWED_ORIGINS: "http://localhost:3001" }),
  );

  assert.deepEqual([...explicit.allowedOrigins], ["http://localhost:3001"]);
});

test("a wildcard or a URL path is never accepted as an origin", () => {
  for (const value of [
    "*",
    "https://learnova.com/*",
    "https://learnova.com/app",
    "not-a-url",
    "ftp://learnova.com",
  ]) {
    assert.throws(
      () => resolveAuthConfig(baseEnv({ AUTH_ALLOWED_ORIGINS: value })),
      /is not an origin/,
      value,
    );
  }

  assert.equal(normalizeOrigin("HTTPS://Learnova.COM:443"), "https://learnova.com");
  assert.equal(normalizeOrigin("http://localhost:3000"), "http://localhost:3000");
  assert.equal(normalizeOrigin("https://user:pass@learnova.com"), null);
});

test("a missing, short or placeholder signing secret stops start-up", () => {
  assert.throws(
    () => resolveAuthConfig({ NODE_ENV: "test" }),
    /AUTH_ACCESS_TOKEN_SECRET is required/,
  );

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_ACCESS_TOKEN_SECRET: "too-short" })),
    new RegExp(`at least ${MIN_ACCESS_TOKEN_SECRET_LENGTH} characters`),
  );

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_ACCESS_TOKEN_SECRET: "changeme" })),
    /at least|placeholder/,
  );

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_ACCESS_TOKEN_SECRET: "learnpassport-api" })),
    /placeholder value/,
  );
});

test("signing keys can be rotated without a database reset", () => {
  const config = resolveAuthConfig(
    baseEnv({
      AUTH_ACCESS_TOKEN_KEY_ID: "k2",
      AUTH_ACCESS_TOKEN_SECRET: OTHER_SECRET,
      AUTH_ACCESS_TOKEN_PREVIOUS_KEYS: `k1:${SECRET}`,
    }),
  );

  assert.equal(config.accessToken.keyRing.activeKeyId, "k2");
  assert.equal(config.accessToken.keyRing.keys.get("k2"), OTHER_SECRET);
  assert.equal(config.accessToken.keyRing.keys.get("k1"), SECRET);
  assert.equal(config.accessToken.keyRing.keys.size, 2);

  // A stale previous entry cannot override the active key.
  const overridden = resolveAuthConfig(
    baseEnv({ AUTH_ACCESS_TOKEN_PREVIOUS_KEYS: `k1:${OTHER_SECRET}` }),
  );

  assert.equal(overridden.accessToken.keyRing.keys.get("k1"), SECRET);

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_ACCESS_TOKEN_PREVIOUS_KEYS: "k1" })),
    /comma-separated list of `kid:secret` pairs/,
  );
  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_ACCESS_TOKEN_PREVIOUS_KEYS: "k1:short" })),
    /at least 32 characters/,
  );
  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_ACCESS_TOKEN_KEY_ID: "bad kid!" })),
    /AUTH_ACCESS_TOKEN_KEY_ID must be/,
  );
});

test("token lifetimes are bounded and cannot invert the session lifetime", () => {
  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_ACCESS_TOKEN_TTL_SECONDS: "30" })),
    /AUTH_ACCESS_TOKEN_TTL_SECONDS must be between 60 and 3600/,
  );

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_REFRESH_TOKEN_TTL_SECONDS: "60" })),
    /AUTH_REFRESH_TOKEN_TTL_SECONDS must be between 300 and 2592000/,
  );

  assert.throws(
    () =>
      resolveAuthConfig(
        baseEnv({
          AUTH_REFRESH_TOKEN_TTL_SECONDS: "2592000",
          AUTH_SESSION_TTL_SECONDS: "2592000",
        }),
      ),
    /must be shorter than AUTH_SESSION_TTL_SECONDS/,
  );

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_REFRESH_REUSE_GRACE_SECONDS: "301" })),
    /must be between 0 and 300/,
  );

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_SESSION_ACTIVITY_TOUCH_SECONDS: "4000" })),
    /must be between 0 and 3600/,
  );
});

test("cookie attributes are validated instead of silently weakened", () => {
  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_COOKIE_SAMESITE: "none" })),
    /must be 'lax' or 'strict'/,
  );
  assert.equal(
    resolveAuthConfig(baseEnv({ AUTH_COOKIE_SAMESITE: "strict" })).cookies.sameSite,
    "strict",
  );

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_COOKIE_DOMAIN: "localhost" })),
    /AUTH_COOKIE_DOMAIN must be a registrable domain/,
  );
  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_COOKIE_DOMAIN: "https://learnova.com" })),
    /AUTH_COOKIE_DOMAIN must be a registrable domain/,
  );
  assert.equal(
    resolveAuthConfig(baseEnv({ AUTH_COOKIE_DOMAIN: "Learnova.COM" })).cookies.domain,
    "learnova.com",
  );

  assert.throws(
    () => resolveAuthConfig(baseEnv({ AUTH_COOKIE_SECURE: "yes" })),
    /must be 'true' or 'false'/,
  );
});

test("the auth throttle mirrors the registration store rules", () => {
  const config = resolveAuthRateLimitConfig({
    REDIS_URL: "redis://localhost:6379",
  });

  assert.equal(config.store, "redis");
  assert.equal(config.keyPrefix, "learnpassport:auth:rl");
  assert.equal(config.loginIp.points, 20);
  assert.equal(config.loginAccount.points, 10);
  assert.equal(config.refreshIp.points, 60);
  assert.equal(config.refreshToken.points, 30);
  assert.equal(config.loginAccount.windowSeconds, 900);

  assert.throws(() => resolveAuthRateLimitConfig({}), /REDIS_URL is required/);

  assert.throws(
    () =>
      resolveAuthRateLimitConfig({
        NODE_ENV: "production",
        AUTH_RATE_LIMIT_STORE: "memory",
      }),
    /not allowed when NODE_ENV=production/,
  );

  assert.equal(
    resolveAuthRateLimitConfig({
      NODE_ENV: "test",
      AUTH_RATE_LIMIT_STORE: "memory",
    }).store,
    "memory",
  );

  assert.throws(
    () =>
      resolveAuthRateLimitConfig({
        REDIS_URL: "redis://localhost:6379",
        AUTH_LOGIN_POINTS: "0",
      }),
    /AUTH_LOGIN_POINTS must be between 1 and 10000/,
  );
});
