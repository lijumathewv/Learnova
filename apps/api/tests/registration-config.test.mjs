// Unit tests for the environment-backed registration configuration and the
// request-context helpers. Neither module imports Nest, so Node's type stripping
// can load the TypeScript sources directly (same approach as the web tests).
import test from "node:test";
import assert from "node:assert/strict";

import {
  ARGON2_MIN_MEMORY_KIB,
  ARGON2_MIN_TIME_COST,
  resolveAuditConfig,
  resolveIdempotencyConfig,
  resolvePasswordHashConfig,
  resolveRegistrationRateLimitConfig,
  resolveTrustedProxyConfig,
} from "../src/common/app-config.ts";
import {
  createRequestId,
  digestForRateLimitKey,
  hashIpAddress,
  normalizeIpAddress,
  readHeader,
  resolveClientIp,
  resolveRequestContext,
  resolveRequestId,
} from "../src/common/request-context.ts";

test("rate-limit configuration defaults to a shared Redis store", () => {
  const config = resolveRegistrationRateLimitConfig({
    REDIS_URL: "redis://localhost:6379",
  });

  assert.equal(config.store, "redis");
  assert.equal(config.redisUrl, "redis://localhost:6379");
  assert.equal(config.points, 10);
  assert.equal(config.windowSeconds, 900);
  assert.equal(config.blockSeconds, 900);
  assert.equal(config.keyPrefix, "learnpassport:rl");
});

test("a Redis deployment without REDIS_URL fails at start-up", () => {
  assert.throws(
    () => resolveRegistrationRateLimitConfig({}),
    /REDIS_URL is required/,
  );
});

test("the in-memory store is refused in production", () => {
  assert.throws(
    () =>
      resolveRegistrationRateLimitConfig({
        NODE_ENV: "production",
        REGISTRATION_RATE_LIMIT_STORE: "memory",
      }),
    /not allowed when NODE_ENV=production/,
  );

  const config = resolveRegistrationRateLimitConfig({
    NODE_ENV: "test",
    REGISTRATION_RATE_LIMIT_STORE: "memory",
  });

  assert.equal(config.store, "memory");
});

test("rate-limit numbers outside their bounds are rejected, not clamped", () => {
  assert.throws(
    () =>
      resolveRegistrationRateLimitConfig({
        REDIS_URL: "redis://localhost:6379",
        REGISTRATION_RATE_LIMIT_POINTS: "0",
      }),
    /REGISTRATION_RATE_LIMIT_POINTS must be between 1 and 1000/,
  );

  assert.throws(
    () =>
      resolveRegistrationRateLimitConfig({
        REDIS_URL: "redis://localhost:6379",
        REGISTRATION_RATE_LIMIT_WINDOW_SECONDS: "10",
      }),
    /REGISTRATION_RATE_LIMIT_WINDOW_SECONDS must be between 60 and 86400/,
  );

  assert.throws(
    () =>
      resolveRegistrationRateLimitConfig({
        REDIS_URL: "redis://localhost:6379",
        REGISTRATION_RATE_LIMIT_TIMEOUT_MS: "12ms",
      }),
    /must be a whole number/,
  );
});

test("Argon2id parameters cannot be lowered below the OWASP floor", () => {
  assert.throws(
    () => resolvePasswordHashConfig({ ARGON2_MEMORY_KIB: "8192" }),
    /ARGON2_MEMORY_KIB must be between 19456 and 1048576/,
  );

  assert.throws(
    () => resolvePasswordHashConfig({ ARGON2_TIME_COST: "1" }),
    /ARGON2_TIME_COST must be between 2 and 10/,
  );

  const config = resolvePasswordHashConfig({});

  assert.equal(config.memoryCost, ARGON2_MIN_MEMORY_KIB);
  assert.equal(config.timeCost, ARGON2_MIN_TIME_COST);
  assert.equal(config.parallelism, 1);
  assert.equal(config.outputLength, 32);
});


test("X-Forwarded-For is ignored unless trusted proxies are configured", () => {
  const request = {
    headers: { "x-forwarded-for": "203.0.113.7" },
    socket: { remoteAddress: "198.51.100.4" },
  };

  assert.equal(resolveClientIp(request, 0), "198.51.100.4");
  assert.equal(resolveClientIp(request, 1), "203.0.113.7");
});

test("only the configured number of proxy hops is trusted", () => {
  const request = {
    headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.7, 198.51.100.9" },
    socket: { remoteAddress: "10.0.0.2" },
  };

  // A client that prepends entries cannot influence the chosen address.
  assert.equal(resolveClientIp(request, 1), "198.51.100.9");
  assert.equal(resolveClientIp(request, 2), "203.0.113.7");
  // Fewer forwarded entries than trusted hops: the socket address is used.
  assert.equal(resolveClientIp(request, 5), "10.0.0.2");
});

test("IPv4-mapped IPv6 addresses share one representation", () => {
  assert.equal(normalizeIpAddress("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(normalizeIpAddress("  203.0.113.7 "), "203.0.113.7");
  assert.equal(normalizeIpAddress(""), null);
  assert.equal(normalizeIpAddress(undefined), null);
});

test("a malformed client request id is replaced, a valid one is kept", () => {
  // Too short and containing spaces/punctuation: both rejected.
  assert.notEqual(resolveRequestId({ headers: { "x-request-id": "abc" } }), "abc");
  assert.match(
    resolveRequestId({ headers: { "x-request-id": "abc" } }),
    /^[0-9a-f-]{36}$/,
  );
  assert.match(
    resolveRequestId({ headers: { "x-request-id": "not a valid request id" } }),
    /^[0-9a-f-]{36}$/,
  );
  assert.equal(
    resolveRequestId({ headers: { "x-request-id": "client.request.42" } }),
    "client.request.42",
  );
});

test("request context prefers the values the middleware already resolved", () => {
  const context = resolveRequestContext(
    { requestId: "req-1234567890", clientIp: "203.0.113.7", headers: {} },
    0,
  );

  assert.deepEqual(context, {
    requestId: "req-1234567890",
    clientIp: "203.0.113.7",
  });

  assert.notEqual(createRequestId(), createRequestId());
});

test("readHeader ignores empty values and keeps the first array entry", () => {
  assert.equal(
    readHeader({ headers: { "idempotency-key": "  " } }, "idempotency-key"),
    undefined,
  );
  assert.equal(
    readHeader(
      { headers: { "idempotency-key": ["key-1", "key-2"] } },
      "idempotency-key",
    ),
    "key-1",
  );
  assert.equal(readHeader({}, "idempotency-key"), undefined);
});

test("IP digests are stable, distinct per secret and non-reversible", () => {
  const plain = hashIpAddress("203.0.113.7", null);
  const keyed = hashIpAddress("203.0.113.7", "unit-test-secret-value");

  assert.match(plain, /^[0-9a-f]{64}$/);
  assert.equal(plain, hashIpAddress("203.0.113.7", null));
  assert.notEqual(plain, keyed);

  const rateLimitDigest = digestForRateLimitKey("student@example.com");

  assert.match(rateLimitDigest, /^[0-9a-f]{32}$/);
  assert.doesNotMatch(rateLimitDigest, /student/);
});

test("audit and idempotency configuration bound their values", () => {
  assert.equal(resolveAuditConfig({}).ipHashSecret, null);
  assert.throws(
    () => resolveAuditConfig({ AUDIT_IP_HASH_SECRET: "too-short" }),
    /at least 16 characters/,
  );
  assert.equal(
    resolveAuditConfig({ AUDIT_IP_HASH_SECRET: "0123456789abcdef" }).ipHashSecret,
    "0123456789abcdef",
  );

  assert.deepEqual(resolveIdempotencyConfig({}), {
    ttlHours: 24,
    lockSeconds: 60,
  });
  assert.throws(
    () => resolveIdempotencyConfig({ IDEMPOTENCY_TTL_HOURS: "0" }),
    /IDEMPOTENCY_TTL_HOURS must be between 1 and 168/,
  );

  assert.equal(resolveTrustedProxyConfig({}).hops, 0);
  assert.throws(
    () => resolveTrustedProxyConfig({ TRUST_PROXY_HOPS: "9" }),
    /TRUST_PROXY_HOPS must be between 0 and 5/,
  );
});

test("production requires a keyed, 32-character audit IP digest", () => {
  // An unkeyed digest is reversible over the IPv4 space, so production cannot
  // fall back to one.
  assert.throws(
    () => resolveAuditConfig({ NODE_ENV: "production" }),
    /AUDIT_IP_HASH_SECRET is required when NODE_ENV=production/,
  );

  assert.throws(
    () =>
      resolveAuditConfig({
        NODE_ENV: "production",
        AUDIT_IP_HASH_SECRET: "0123456789abcdef0123456789abcde",
      }),
    /must be at least 32 characters when NODE_ENV=production/,
  );

  const secret = "0123456789abcdef0123456789abcdef";

  assert.equal(
    resolveAuditConfig({ NODE_ENV: "production", AUDIT_IP_HASH_SECRET: secret })
      .ipHashSecret,
    secret,
  );
  // The same value stays acceptable outside production, where a short digest key
  // is allowed for local development.
  assert.equal(
    resolveAuditConfig({ NODE_ENV: "development", AUDIT_IP_HASH_SECRET: "0123456789abcdef" })
      .ipHashSecret,
    "0123456789abcdef",
  );
});

test("a keyed IP digest survives serialization but not a key change", () => {
  const secret = "0123456789abcdef0123456789abcdef";
  const first = hashIpAddress("203.0.113.7", secret);

  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(hashIpAddress("203.0.113.7", secret), first);
  // Rotating the key breaks correlation with earlier rows: this is the documented
  // consequence of rotating AUDIT_IP_HASH_SECRET.
  assert.notEqual(hashIpAddress("203.0.113.7", `${secret}-rotated`), first);
  assert.notEqual(hashIpAddress("203.0.113.8", secret), first);
});
