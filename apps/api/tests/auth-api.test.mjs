// Integration tests for the Phase 4.2.3 authentication endpoints.
//
// The suite boots the real Nest application (`tsx src/main.ts`, the same entry
// point as `pnpm dev`) against a disposable local database and talks to it over
// HTTP, so routing, guards, validation, cookies and CORS are all exercised
// end-to-end. Only the throttle store is swapped for the in-process one, except
// in the suites that deliberately test Redis.
//
// The suite self-skips without TEST_DATABASE_URL and refuses a non-local host.
// Set REQUIRE_DATABASE_TESTS=1 (CI does) to turn that skip into a hard failure.
// Set REQUIRE_REDIS_TESTS=1 (CI does) to turn an unreachable Redis from a skip
// into a failure, so the distributed-throttle tests cannot silently disappear.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import prismaModule from "@prisma/client";
import argon2 from "@node-rs/argon2";
import Redis from "ioredis";

// Imported for the crafted-token cases: the API signs with the same secret and
// key id, so these tests can prove how a forged or expired token is refused.
import { signAccessToken } from "../src/auth/access-token.ts";

const { PrismaClient } = prismaModule;
const { hash: argonHash } = argon2;

const API_DIR = fileURLToPath(new URL("../", import.meta.url));
const TSX_CLI = resolve(API_DIR, "node_modules", "tsx", "dist", "cli.mjs");
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const REDIS_URL = process.env.AUTH_TEST_REDIS_URL ?? "redis://127.0.0.1:6379";
const STARTUP_TIMEOUT_MS = 45_000;
/** CI sets this so an absent Redis fails the job instead of skipping a suite. */
const REQUIRE_REDIS_TESTS = process.env.REQUIRE_REDIS_TESTS === "1";
const REDIS_REQUIRED_MESSAGE =
  `Redis-backed authentication tests are required but ${REDIS_URL} is not reachable. ` +
  "Start Redis (`docker compose up -d redis`) or point AUTH_TEST_REDIS_URL at a " +
  "dedicated instance.";

const EMAIL_DOMAIN = "auth-test.example";
const PASSWORD = "correct-horse-battery-42";
const ACCESS_TOKEN_SECRET = "auth-integration-test-secret-0123456789abcd";
const AUDIT_SECRET = "auth-integration-audit-secret";
/** Production refuses anything shorter than 32 characters. */
const PRODUCTION_AUDIT_SECRET = "auth-integration-audit-secret-for-production";
const ALLOWED_ORIGIN = "http://localhost:3000";
const OTHER_ALLOWED_ORIGIN = "http://127.0.0.1:3000";
const DISALLOWED_ORIGIN = "https://evil.example";

const SESSION_KEYS = [
  "clientType",
  "createdAt",
  "deviceLabel",
  "expiresAt",
  "id",
  "lastActiveAt",
  "revokedAt",
  "status",
  "userAgent",
];
const USER_KEYS = [
  "createdAt",
  "displayName",
  "email",
  "emailVerifiedAt",
  "id",
  "roles",
  "status",
];

function resolveSkipReason(rawUrl) {
  if (!rawUrl) {
    return "TEST_DATABASE_URL is not set";
  }

  let hostname;

  try {
    hostname = new URL(rawUrl).hostname;
  } catch {
    return "TEST_DATABASE_URL is not a valid connection string";
  }

  if (!["localhost", "127.0.0.1", "::1"].includes(hostname)) {
    return "TEST_DATABASE_URL must point at a local database";
  }

  return false;
}

const skipReason = resolveSkipReason(TEST_DATABASE_URL);

if (process.env.REQUIRE_DATABASE_TESTS === "1" && skipReason) {
  throw new Error(
    `Auth API tests are required but cannot run: ${skipReason}. ` +
      "Point TEST_DATABASE_URL at a disposable local or CI database and apply " +
      "migrations with `pnpm --filter @learnpassport/db db:deploy` first.",
  );
}

async function getFreePort() {
  const probe = createServer();

  probe.unref();
  await new Promise((resolveListen, rejectListen) => {
    probe.once("error", rejectListen);
    probe.listen(0, "127.0.0.1", resolveListen);
  });

  const { port } = probe.address();

  await new Promise((resolveClose) => probe.close(resolveClose));

  return port;
}

function apiEnv(port, overrides = {}) {
  const env = {
    ...process.env,
    NODE_ENV: "test",
    API_PORT: String(port),
    DATABASE_URL: TEST_DATABASE_URL,
    REGISTRATION_RATE_LIMIT_STORE: "memory",
    AUTH_ACCESS_TOKEN_SECRET: ACCESS_TOKEN_SECRET,
    AUTH_RATE_LIMIT_STORE: "memory",
    AUDIT_IP_HASH_SECRET: AUDIT_SECRET,
    TRUST_PROXY_HOPS: "0",
    // Pinned so a developer's shell cannot change the posture the assertions
    // describe: an exported `AUTH_ALLOWED_ORIGINS` makes every browser-origin
    // request 403, and `AUTH_COOKIE_SECURE=true` adds a `Secure` attribute that
    // the cookie assertions reject. Explicit overrides still win.
    AUTH_ALLOWED_ORIGINS: `${ALLOWED_ORIGIN},${OTHER_ALLOWED_ORIGIN}`,
    AUTH_COOKIE_SECURE: "false",
    AI_GATEWAY_BASE_URL: "http://127.0.0.1:20129/v1",
    AI_GATEWAY_API_KEY: "unit-test-not-real",
    AI_TUTOR_MODEL: "learnpassport-tutor",
    ...overrides,
  };

  // `API_ENV_FILE` is honoured even under NODE_ENV=test, so a path exported in
  // the shell would reconfigure the app under test. Only an explicit override
  // keeps it.
  if (!("API_ENV_FILE" in overrides)) {
    delete env.API_ENV_FILE;
  }

  // An `undefined` override removes the inherited variable, which is how the
  // start-up failure cases are built.
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    }
  }

  return env;
}

/**
 * Starts the API on a free port and waits for the liveness probe.
 *
 * Output is captured so a start-up crash (bad configuration, unreachable
 * database, missing migration) is reported instead of timing out silently.
 *
 * `requestIdTag` becomes the default `X-Request-Id` prefix for every request the
 * returned clients make. The API honours a well-formed client request id, so an
 * audit row written for an unknown address (which has no account to reference)
 * stays attributable to this run and can be deleted afterwards.
 */
async function startApi(overrides = {}, requestIdTag = "authtest") {
  const port = await getFreePort();
  const child = spawn(process.execPath, [TSX_CLI, "src/main.ts"], {
    cwd: API_DIR,
    env: apiEnv(port, overrides),
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";

  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });

  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let requestCount = 0;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`API exited during start-up (${child.exitCode}):\n${output}`);
    }

    try {
      const response = await fetch(`${baseUrl}/health`);

      if (response.ok) {
        return {
          baseUrl,
          child,
          output: () => output,
          nextRequestId: () => `${requestIdTag}-auto-${(requestCount += 1)}`,
        };
      }
    } catch {
      // Not listening yet.
    }

    await delay(200);
  }

  child.kill();

  throw new Error(`API did not become healthy within ${STARTUP_TIMEOUT_MS}ms:\n${output}`);
}

async function stopApi(server) {
  if (!server || server.child.exitCode !== null) {
    return;
  }

  server.child.kill();
  await Promise.race([once(server.child, "exit"), delay(10_000)]);
}

/**
 * Runs the API until it exits, for the configuration start-up cases.
 *
 * Returns the exit code and the combined output; a healthy process would never
 * exit here, so a timeout is reported as a failure.
 */
async function runUntilExit(overrides) {
  const port = await getFreePort();
  const child = spawn(process.execPath, [TSX_CLI, "src/main.ts"], {
    cwd: API_DIR,
    env: apiEnv(port, overrides),
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";

  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });

  const exited = await Promise.race([
    once(child, "exit").then(([code]) => code),
    delay(20_000).then(() => "timeout"),
  ]);

  if (exited === "timeout") {
    child.kill();
  }

  return { code: exited, output };
}


/**
 * Minimal browser-like HTTP client.
 *
 * It keeps a cookie jar, sends `Origin` (as a browser does for unsafe methods)
 * and echoes the CSRF cookie in `x-csrf-token`, so the tests exercise the same
 * path the web application will use. Individual calls can override or omit each
 * of those headers to prove they are required.
 */
function createClient(server, options = {}) {
  const jar = new Map();
  const defaultOrigin = options.origin === undefined ? ALLOWED_ORIGIN : options.origin;

  async function request(method, path, config = {}) {
    const {
      body,
      headers = {},
      origin = defaultOrigin,
      csrf = true,
      sendCookies = true,
      cookieHeader,
    } = config;

    const finalHeaders = { ...headers };

    // Attributable by default: cleanup deletes this run's audit rows (including
    // the ones written for an unknown address) by the request-id tag.
    if (!finalHeaders["x-request-id"] && typeof server.nextRequestId === "function") {
      finalHeaders["x-request-id"] = server.nextRequestId();
    }

    if (body !== undefined) {
      finalHeaders["content-type"] = "application/json";
    }

    if (origin) {
      finalHeaders.origin = origin;
    }

    if (cookieHeader !== undefined) {
      finalHeaders.cookie = cookieHeader;
    } else if (sendCookies && jar.size > 0) {
      finalHeaders.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    }

    if (csrf && sendCookies && jar.has("lp_csrf") && method !== "GET") {
      // An explicit header wins, so a test can send a wrong or missing value.
      finalHeaders["x-csrf-token"] ??= jar.get("lp_csrf");
    }

    const response = await fetch(`${server.baseUrl}/${path}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });

    const setCookies = response.headers.getSetCookie();

    for (const raw of setCookies) {
      const [pair, ...attributes] = raw.split("; ");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      const cleared = attributes.some((attribute) => /^max-age=0$/i.test(attribute));

      if (cleared || value.length === 0) {
        jar.delete(name);
      } else {
        jar.set(name, value);
      }
    }

    const text = await response.text();
    let json = null;

    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    return { status: response.status, headers: response.headers, body: json, text, setCookies };
  }

  return {
    jar,
    cookies: () => Object.fromEntries(jar),
    request,
    get: (path, config) => request("GET", path, config),
    post: (path, body, config) => request("POST", path, { ...config, body }),
    delete: (path, config) => request("DELETE", path, config),
  };
}

async function createAccount(prisma, options) {
  const {
    email,
    role = "STUDENT",
    status = "ACTIVE",
    credentialVersion = 1,
    password = PASSWORD,
  } = options;

  const passwordHash = await argonHash(password, {
    algorithm: argon2.Algorithm.Argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });

  return prisma.user.create({
    data: {
      email,
      normalizedEmail: email.trim().toLowerCase(),
      displayName: "Auth Test Person",
      status,
      emailVerifiedAt:
        status === "ACTIVE" || status === "SUSPENDED" ? new Date() : null,
      disabledAt: status === "DISABLED" ? new Date() : null,
      credential: {
        create: {
          passwordHash,
          version: credentialVersion,
          passwordChangedAt: new Date(),
        },
      },
      roles: { create: { role } },
    },
    select: { id: true, email: true, normalizedEmail: true },
  });
}

/**
 * Removes everything this run created, so repeated runs cannot accumulate rows.
 *
 * Every fixture account carries the run's `tag` in its email, so the accounts are
 * found without a broad scan and deleting them cascades to the credentials,
 * roles, profiles, sessions and refresh tokens they own. Audit rows are removed
 * *before* the users: `AuditEvent.actorUserId`/`subjectUserId` are
 * `ON DELETE SET NULL`, so deleting the account first would leave the audit row
 * behind with a null reference. Rows written for an unknown address or a
 * throttled attempt have no account at all, which is why every request in this
 * file carries a request id inside the tag. Idempotency keys are matched on the
 * tag-prefixed keys the registration test sends.
 */
async function cleanup(prisma, tag) {
  const users = await prisma.user.findMany({
    where: { normalizedEmail: { startsWith: tag } },
    select: { id: true },
  });
  const userIds = users.map((user) => user.id);

  if (userIds.length > 0) {
    await prisma.auditEvent.deleteMany({
      where: {
        OR: [
          { actorUserId: { in: userIds } },
          { subjectUserId: { in: userIds } },
        ],
      },
    });

    // Sessions, refresh tokens, credentials, roles and profiles cascade here.
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }

  await prisma.auditEvent.deleteMany({ where: { requestId: { startsWith: tag } } });
  await prisma.idempotencyKey.deleteMany({ where: { key: { startsWith: tag } } });
}

/**
 * Fails the suite when a fixture row survived, so a regression in `cleanup`
 * shows up as a test failure instead of slow growth of the test database.
 */
async function assertNoResidue(prisma, tag) {
  const [users, auditEvents, idempotencyKeys] = await Promise.all([
    prisma.user.count({ where: { normalizedEmail: { startsWith: tag } } }),
    prisma.auditEvent.count({ where: { requestId: { startsWith: tag } } }),
    prisma.idempotencyKey.count({ where: { key: { startsWith: tag } } }),
  ]);

  assert.deepEqual(
    { users, auditEvents, idempotencyKeys },
    { users: 0, auditEvents: 0, idempotencyKeys: 0 },
    `fixture rows remain for ${tag}`,
  );
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function parseCookieValue(setCookies, name) {
  for (const raw of setCookies) {
    if (raw.startsWith(`${name}=`)) {
      return raw.slice(name.length + 1).split(";")[0];
    }
  }

  return undefined;
}

function hasCookieAttribute(setCookies, name, pattern) {
  const raw = setCookies.find((cookie) => cookie.startsWith(`${name}=`));

  return raw ? pattern.test(raw) : false;
}


describe("authentication endpoints", { skip: skipReason }, () => {
  const tag = `authtest-${randomUUID().slice(0, 8)}`;
  let server;
  let prisma;

  const emailFor = (label) => `${tag}-${label}@${EMAIL_DOMAIN}`;
  const requestIdFor = (label) => `${tag}-req-${label}`;

  // Generous buckets: this suite is about behaviour, not throttling.
  const generousThrottle = {
    AUTH_LOGIN_POINTS: "5000",
    AUTH_LOGIN_IP_POINTS: "5000",
    AUTH_REFRESH_POINTS: "5000",
    AUTH_REFRESH_IP_POINTS: "5000",
  };

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
    await prisma.$connect();
    await cleanup(prisma, tag);
    server = await startApi(generousThrottle, tag);
  });

  after(async () => {
    try {
      if (prisma) {
        await cleanup(prisma, tag);
        await assertNoResidue(prisma, tag);
      }
    } finally {
      await prisma?.$disconnect();
      await stopApi(server);
    }
  });

  it("serves the liveness probe without advertising the server stack", async () => {
    // Health stays unauthenticated and cheap; the response must not leak an
    // `X-Powered-By` banner (disabled in `src/main.ts`).
    const response = await fetch(`${server.baseUrl}/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-powered-by"), null);
    assert.equal(body.status, "ok");
  });

  it("rejects a malformed login body with the shared validation envelope", async () => {
    const client = createClient(server);
    const requestId = requestIdFor("validation");
    const response = await client.post(
      "auth/login",
      { email: "not-an-email", password: "" },
      { headers: { "x-request-id": requestId } },
    );

    assert.equal(response.status, 400);
    assert.equal(response.body.code, "VALIDATION_FAILED");
    assert.equal(response.body.requestId, requestId);
    assert.ok(response.body.details.some((issue) => issue.field === "email"));
    assert.ok(response.body.details.some((issue) => issue.field === "password"));
    // The submitted value is never echoed back.
    assert.equal(response.text.includes("not-an-email"), false);
  });

  it("signs a web client in with HttpOnly cookies and no token in the body", async () => {
    const email = emailFor("web-login");
    const account = await createAccount(prisma, { email, role: "STUDENT" });
    const client = createClient(server);
    const requestId = requestIdFor("web-login");

    const response = await client.post(
      "auth/login",
      { email, password: PASSWORD },
      { headers: { "x-request-id": requestId } },
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.user.id, account.id);
    assert.equal(response.body.user.email, email);
    assert.deepEqual(response.body.user.roles, ["STUDENT"]);
    assert.equal(response.body.session.clientType, "WEB");
    assert.equal(response.body.session.status, "ACTIVE");
    assert.deepEqual(Object.keys(response.body.session).sort(), SESSION_KEYS);
    // Web clients never receive tokens in the body.
    assert.equal("tokens" in response.body, false);
    assert.equal(response.text.includes("passwordHash"), false);
    assert.equal(response.text.includes("argon2"), false);

    // Three cookies, each with the documented attributes.
    assert.equal(response.setCookies.length, 3);

    const accessCookie = response.setCookies.find((cookie) =>
      cookie.startsWith("lp_access="),
    );
    const accessMaxAge = Number(/Max-Age=(\d+)/.exec(accessCookie)?.[1] ?? 0);

    assert.match(accessCookie, /; Path=\/; SameSite=Lax; HttpOnly/);
    // 15 minutes, allowing for the milliseconds spent issuing the response.
    assert.ok(accessMaxAge > 840 && accessMaxAge <= 900, `Max-Age=${accessMaxAge}`);
    assert.equal(
      hasCookieAttribute(
        response.setCookies,
        "lp_refresh",
        // `rememberMe` defaults to false, so the refresh cookie is session-scoped.
        /Path=\/api\/v1\/auth; SameSite=Lax; HttpOnly$/,
      ),
      true,
    );
    assert.equal(
      response.setCookies.some((cookie) => cookie.startsWith("lp_refresh=") && cookie.includes("Max-Age")),
      false,
    );

    // With `rememberMe`, the refresh cookie becomes persistent for its 7 day TTL.
    const remembered = await createClient(server).post("auth/login", {
      email,
      password: PASSWORD,
      rememberMe: true,
    });
    const rememberedRefresh = remembered.setCookies.find((cookie) =>
      cookie.startsWith("lp_refresh="),
    );
    const rememberedMaxAge = Number(
      /Max-Age=(\d+)/.exec(rememberedRefresh)?.[1] ?? 0,
    );

    assert.ok(
      rememberedMaxAge > 604_700 && rememberedMaxAge <= 604_800,
      `Max-Age=${rememberedMaxAge}`,
    );
    assert.equal(
      hasCookieAttribute(response.setCookies, "lp_csrf", /Path=\/; SameSite=Lax/),
      true,
    );
    // The CSRF cookie must be readable by the web client.
    assert.equal(
      response.setCookies
        .find((cookie) => cookie.startsWith("lp_csrf="))
        .includes("HttpOnly"),
      false,
    );
    // No `Secure` (test traffic is http) and no shared `Domain`.
    assert.equal(
      response.setCookies.some((cookie) => cookie.includes("Secure")),
      false,
    );
    assert.equal(
      response.setCookies.some((cookie) => cookie.includes("Domain=")),
      false,
    );

    // The raw refresh token is not stored: only its SHA-256 digest is.
    const rawRefreshToken = parseCookieValue(response.setCookies, "lp_refresh");
    const stored = await prisma.sessionRefreshToken.findUnique({
      where: { tokenHash: sha256Hex(rawRefreshToken) },
    });

    assert.ok(stored, "the refresh digest should be persisted");
    assert.equal(stored.sessionId, response.body.session.id);

    const session = await prisma.authSession.findUnique({
      where: { id: response.body.session.id },
    });

    assert.equal(session.status, "ACTIVE");
    assert.equal(session.credentialVersion, 1);
    assert.match(session.ipHash, /^[0-9a-f]{64}$/);
    assert.equal(session.clientType, "WEB");

    // The access token is a JWT whose payload carries no personal data.
    const accessToken = parseCookieValue(response.setCookies, "lp_access");
    const payload = JSON.parse(
      Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8"),
    );

    assert.equal(payload.sub, account.id);
    assert.equal(payload.sid, response.body.session.id);
    assert.equal(payload.aud, "learnpassport-clients");
    assert.equal(payload.iss, "learnpassport-api");
    assert.equal("email" in payload, false);
    assert.equal("roles" in payload, false);

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId, action: "LOGIN_SUCCEEDED" },
    });

    assert.equal(audit.subjectUserId, account.id);
    assert.equal(audit.actorUserId, account.id);
    assert.equal(audit.metadata.clientType, "WEB");
    assert.match(audit.ipHash, /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(audit.metadata).includes(email), false);
  });

  it("authenticates the cookie session on /me with allowlisted fields only", async () => {
    const email = emailFor("me");
    await createAccount(prisma, { email, role: "PARENT" });

    const client = createClient(server);
    await client.post("auth/login", { email, password: PASSWORD });

    const response = await client.get("auth/me");

    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(response.body.user).sort(), USER_KEYS);
    assert.deepEqual(response.body.user.roles, ["PARENT"]);
    assert.equal(response.body.user.status, "ACTIVE");
    assert.equal("normalizedEmail" in response.body.user, false);
    assert.equal(response.text.includes("passwordHash"), false);
    assert.equal(response.text.includes("ipHash"), false);

    // `/me` is a safe method: no CSRF token is needed.
    const withoutCsrf = await client.get("auth/me", { csrf: false });

    assert.equal(withoutCsrf.status, 200);

    // No session proof at all is a plain 401.
    const anonymous = createClient(server);
    const unauthenticated = await anonymous.get("auth/me");

    assert.equal(unauthenticated.status, 401);
    assert.equal(unauthenticated.body.code, "SESSION_INVALID");
  });

  it("returns a mobile token pair, sets no cookies and authenticates with Bearer", async () => {
    const email = emailFor("mobile-login");
    await createAccount(prisma, { email, role: "TEACHER" });

    const client = createClient(server);
    const response = await client.post(
      "auth/login",
      { email, password: PASSWORD, clientType: "MOBILE" },
      { headers: { "x-device-label": "Pixel 7" } },
    );

    assert.equal(response.status, 200);
    assert.equal(response.setCookies.length, 0);
    assert.deepEqual(Object.keys(response.body.tokens).sort(), [
      "accessToken",
      "accessTokenExpiresAt",
      "refreshToken",
      "refreshTokenExpiresAt",
    ]);
    assert.match(response.body.tokens.refreshToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(response.body.session.clientType, "MOBILE");
    assert.equal(response.body.session.deviceLabel, "Pixel 7");
    assert.deepEqual(Object.keys(client.cookies()), []);

    const me = await fetch(`${server.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${response.body.tokens.accessToken}` },
    });

    assert.equal(me.status, 200);
    assert.deepEqual((await me.json()).user.roles, ["TEACHER"]);

    // A mobile request carries no cookies, so no CSRF token is required for
    // logout either.
    const logout = await fetch(`${server.baseUrl}/auth/logout`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${response.body.tokens.accessToken}`,
        "content-type": "application/json",
      },
      body: "{}",
    });

    assert.equal(logout.status, 200);
    assert.deepEqual(await logout.json(), { revokedSessions: 1 });
  });

  it("answers an unknown address and a wrong password with one identical body", async () => {
    const email = emailFor("wrong-password");
    const account = await createAccount(prisma, { email });

    const client = createClient(server);
    const unknownId = requestIdFor("unknown-account");
    const wrongId = requestIdFor("wrong-password");

    const unknown = await client.post(
      "auth/login",
      { email: emailFor("nobody"), password: PASSWORD },
      { headers: { "x-request-id": unknownId } },
    );
    const wrong = await client.post(
      "auth/login",
      { email, password: "not-the-right-password" },
      { headers: { "x-request-id": wrongId } },
    );

    assert.equal(unknown.status, 401);
    assert.equal(wrong.status, 401);
    assert.equal(unknown.body.code, "INVALID_CREDENTIALS");
    assert.deepEqual(
      {
        code: unknown.body.code,
        message: unknown.body.message,
        details: unknown.body.details,
      },
      {
        code: wrong.body.code,
        message: wrong.body.message,
        details: wrong.body.details,
      },
    );
    // No session or cookie is created by a failed attempt.
    assert.equal(unknown.setCookies.length, 0);
    assert.equal(wrong.setCookies.length, 0);
    assert.equal(await prisma.authSession.count({ where: { userId: account.id } }), 0);

    const unknownAudit = await prisma.auditEvent.findFirst({
      where: { requestId: unknownId, action: "LOGIN_FAILED" },
    });
    const wrongAudit = await prisma.auditEvent.findFirst({
      where: { requestId: wrongId, action: "LOGIN_FAILED" },
    });

    assert.equal(unknownAudit.metadata.reason, "UNKNOWN_ACCOUNT");
    assert.equal(unknownAudit.subjectUserId, null);
    assert.equal(wrongAudit.metadata.reason, "INVALID_PASSWORD");
    assert.equal(wrongAudit.subjectUserId, account.id);
    // The audit trail never records the address that was tried.
    assert.equal(
      JSON.stringify(unknownAudit.metadata).includes(emailFor("nobody")),
      false,
    );
  });

  it("refuses an unverified account instead of activating it silently", async () => {
    const email = emailFor("unverified");
    const account = await createAccount(prisma, {
      email,
      status: "PENDING_VERIFICATION",
    });

    const client = createClient(server);
    const response = await client.post("auth/login", { email, password: PASSWORD });

    assert.equal(response.status, 403);
    assert.equal(response.body.code, "EMAIL_NOT_VERIFIED");
    assert.equal(response.setCookies.length, 0);
    assert.equal(await prisma.authSession.count({ where: { userId: account.id } }), 0);
  });

  it("refuses suspended and disabled accounts after the password check", async () => {
    const suspendedEmail = emailFor("suspended");
    const disabledEmail = emailFor("disabled");

    await createAccount(prisma, { email: suspendedEmail, status: "SUSPENDED" });
    await createAccount(prisma, { email: disabledEmail, status: "DISABLED" });

    const client = createClient(server);
    const suspended = await client.post("auth/login", {
      email: suspendedEmail,
      password: PASSWORD,
    });
    const disabled = await client.post("auth/login", {
      email: disabledEmail,
      password: PASSWORD,
    });

    assert.equal(suspended.status, 403);
    assert.equal(suspended.body.code, "ACCOUNT_SUSPENDED");
    assert.equal(disabled.status, 403);
    assert.equal(disabled.body.code, "ACCOUNT_DISABLED");

    // A wrong password still looks like a credential error, so the account
    // state is not revealed without the password.
    const suspendedWrong = await client.post("auth/login", {
      email: suspendedEmail,
      password: "not-the-right-password",
    });

    assert.equal(suspendedWrong.status, 401);
    assert.equal(suspendedWrong.body.code, "INVALID_CREDENTIALS");
  });

  it("rejects expired, forged and mis-issued access tokens", async () => {
    const email = emailFor("token-checks");
    await createAccount(prisma, { email });

    const client = createClient(server);
    const login = await client.post("auth/login", { email, password: PASSWORD });
    const sessionId = login.body.session.id;
    const userId = login.body.user.id;

    const keyRing = { activeKeyId: "k1", keys: new Map([["k1", ACCESS_TOKEN_SECRET]]) };
    const mint = (overrides = {}) =>
      signAccessToken({
        userId,
        sessionId,
        issuer: "learnpassport-api",
        audience: "learnpassport-clients",
        ttlSeconds: 900,
        keyRing,
        ...overrides,
      }).token;

    const asBearer = (token) =>
      fetch(`${server.baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${token}` },
      });

    // A token minted with the real key is accepted.
    assert.equal((await asBearer(mint())).status, 200);

    const expired = await asBearer(mint({ ttlSeconds: 1, now: Date.now() - 600_000 }));

    assert.equal(expired.status, 401);
    assert.equal((await expired.json()).code, "TOKEN_EXPIRED");

    const forged = await asBearer(
      mint({
        keyRing: {
          activeKeyId: "k1",
          keys: new Map([["k1", "a-different-secret-that-is-long-enough"]]),
        },
      }),
    );

    assert.equal(forged.status, 401);
    assert.equal((await forged.json()).code, "SESSION_INVALID");

    const wrongIssuer = await asBearer(mint({ issuer: "another-api" }));

    assert.equal(wrongIssuer.status, 401);
    assert.equal((await wrongIssuer.json()).code, "SESSION_INVALID");

    const wrongAudience = await asBearer(mint({ audience: "another-client" }));

    assert.equal(wrongAudience.status, 401);
    assert.equal((await wrongAudience.json()).code, "SESSION_INVALID");

    // A token naming a session that does not exist is refused as well.
    const unknownSession = await asBearer(mint({ sessionId: randomUUID() }));

    assert.equal(unknownSession.status, 401);
    assert.equal((await unknownSession.json()).code, "SESSION_INVALID");

    // A malformed Authorization header fails instead of falling back to cookies.
    const brokenHeader = await client.get("auth/me", {
      headers: { authorization: "Basic abc" },
    });

    assert.equal(brokenHeader.status, 401);
  });

  it("rotates the refresh token and issues a new access cookie", async () => {
    const email = emailFor("rotation");
    await createAccount(prisma, { email });

    const client = createClient(server);
    const login = await client.post("auth/login", { email, password: PASSWORD });
    const firstRefresh = parseCookieValue(login.setCookies, "lp_refresh");
    const firstAccess = parseCookieValue(login.setCookies, "lp_access");
    const csrf = client.jar.get("lp_csrf");
    const requestId = requestIdFor("rotation");

    const rotated = await client.post(
      "auth/refresh",
      {},
      { headers: { "x-request-id": requestId } },
    );

    assert.equal(rotated.status, 200);
    assert.equal("tokens" in rotated.body, false);
    assert.equal(rotated.body.session.id, login.body.session.id);
    assert.deepEqual(Object.keys(rotated.body.session).sort(), SESSION_KEYS);

    const secondRefresh = parseCookieValue(rotated.setCookies, "lp_refresh");
    const secondAccess = parseCookieValue(rotated.setCookies, "lp_access");

    assert.notEqual(secondRefresh, firstRefresh);
    assert.notEqual(secondAccess, firstAccess);
    // The CSRF value is stable across rotations so parallel tabs keep working.
    assert.equal(parseCookieValue(rotated.setCookies, "lp_csrf"), csrf);

    const consumed = await prisma.sessionRefreshToken.findUnique({
      where: { tokenHash: sha256Hex(firstRefresh) },
    });
    const successor = await prisma.sessionRefreshToken.findUnique({
      where: { tokenHash: sha256Hex(secondRefresh) },
    });

    assert.ok(consumed.consumedAt);
    assert.equal(consumed.replacedByTokenId, successor.id);
    assert.equal(successor.consumedAt, null);
    assert.equal(successor.sessionId, login.body.session.id);
    // No refresh token may outlive its session (database trigger and app rule).
    assert.ok(
      new Date(successor.expiresAt).getTime() <=
        new Date(login.body.session.expiresAt).getTime(),
    );

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId, action: "SESSION_REFRESHED" },
    });

    assert.equal(audit.subjectUserId, login.body.user.id);
    assert.equal(audit.metadata.clientType, "WEB");
    assert.equal(JSON.stringify(audit.metadata).includes(secondRefresh), false);

    // The rotated access cookie works straight away.
    assert.equal((await client.get("auth/me")).status, 200);
  });

  it("detects refresh-token replay outside the grace window and revokes the chain", async () => {
    const email = emailFor("replay");
    const account = await createAccount(prisma, { email });

    const client = createClient(server);
    const login = await client.post("auth/login", { email, password: PASSWORD });
    const replayedToken = parseCookieValue(login.setCookies, "lp_refresh");
    const csrf = client.jar.get("lp_csrf");
    const requestId = requestIdFor("replay");

    const rotated = await client.post("auth/refresh", {});
    const currentToken = parseCookieValue(rotated.setCookies, "lp_refresh");

    assert.equal(rotated.status, 200);

    // Age the consumption past the grace window: the same token arriving later
    // is indistinguishable from a stolen token being used.
    const consumed = await prisma.sessionRefreshToken.findUnique({
      where: { tokenHash: sha256Hex(replayedToken) },
    });

    // `issuedAt` moves back with the consumption so the CHECK constraint holds.
    await prisma.sessionRefreshToken.update({
      where: { id: consumed.id },
      data: {
        issuedAt: new Date(Date.now() - 7_200_000),
        consumedAt: new Date(Date.now() - 3_600_000),
      },
    });

    const replay = await client.post(
      "auth/refresh",
      {},
      {
        cookieHeader: `lp_refresh=${replayedToken}; lp_csrf=${csrf}`,
        headers: { "x-request-id": requestId },
      },
    );

    assert.equal(replay.status, 401);
    assert.equal(replay.body.code, "TOKEN_ALREADY_CONSUMED");

    const session = await prisma.authSession.findUnique({
      where: { id: login.body.session.id },
    });

    assert.equal(session.status, "REVOKED");
    assert.equal(session.revokedReason, "TOKEN_REUSE_DETECTED");
    assert.ok(session.revokedAt);

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId, action: "REFRESH_TOKEN_REUSE_DETECTED" },
    });

    assert.equal(audit.subjectUserId, account.id);
    assert.equal(audit.metadata.reason, "TOKEN_ALREADY_CONSUMED");

    // The victim's newest token and access cookie are dead too: the whole session
    // is revoked, not just the replayed token.
    const latest = await prisma.sessionRefreshToken.findUnique({
      where: { tokenHash: sha256Hex(currentToken) },
    });

    assert.ok(latest.revokedAt);
    assert.equal((await client.post("auth/refresh", {})).status, 401);
    assert.equal((await client.get("auth/me")).status, 401);
  });

  it("answers concurrent refreshes with exactly one rotation", async () => {
    const email = emailFor("concurrent");
    await createAccount(prisma, { email });

    const client = createClient(server);
    const login = await client.post("auth/login", { email, password: PASSWORD });
    const refreshToken = parseCookieValue(login.setCookies, "lp_refresh");
    const csrf = client.jar.get("lp_csrf");
    const cookieHeader = `lp_refresh=${refreshToken}; lp_csrf=${csrf}`;

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        client.post("auth/refresh", {}, { cookieHeader }),
      ),
    );
    const statuses = responses.map((response) => response.status);

    assert.equal(statuses.filter((status) => status === 200).length, 1, statuses.join(","));
    assert.equal(statuses.filter((status) => status === 409).length, 4, statuses.join(","));

    for (const response of responses.filter((entry) => entry.status === 409)) {
      assert.equal(response.body.code, "TOKEN_ALREADY_CONSUMED");
    }

    // One valid token remains and the session survives: a benign double submit
    // is not treated as theft.
    const valid = await prisma.sessionRefreshToken.count({
      where: {
        sessionId: login.body.session.id,
        consumedAt: null,
        revokedAt: null,
      },
    });
    const session = await prisma.authSession.findUnique({
      where: { id: login.body.session.id },
    });

    assert.equal(valid, 1);
    assert.equal(session.status, "ACTIVE");
  });

  it("refuses an expired refresh token and an expired absolute session", async () => {
    const expiredTokenEmail = emailFor("expired-token");
    await createAccount(prisma, { email: expiredTokenEmail });

    const client = createClient(server);
    const login = await client.post("auth/login", {
      email: expiredTokenEmail,
      password: PASSWORD,
    });
    const refreshToken = parseCookieValue(login.setCookies, "lp_refresh");
    const row = await prisma.sessionRefreshToken.findUnique({
      where: { tokenHash: sha256Hex(refreshToken) },
    });
    const now = Date.now();

    // `issuedAt` moves back with it so the expiry CHECK still holds.
    await prisma.sessionRefreshToken.update({
      where: { id: row.id },
      data: {
        issuedAt: new Date(now - 7_200_000),
        expiresAt: new Date(now - 3_600_000),
      },
    });

    const expired = await client.post("auth/refresh", {});

    assert.equal(expired.status, 401);
    assert.equal(expired.body.code, "TOKEN_EXPIRED");

    const sessionEmail = emailFor("expired-session");
    await createAccount(prisma, { email: sessionEmail });

    const sessionClient = createClient(server);
    const sessionLogin = await sessionClient.post("auth/login", {
      email: sessionEmail,
      password: PASSWORD,
    });

    await prisma.authSession.update({
      where: { id: sessionLogin.body.session.id },
      data: {
        createdAt: new Date(now - 7_200_000),
        expiresAt: new Date(now - 3_600_000),
      },
    });

    const expiredSession = await sessionClient.post("auth/refresh", {});

    assert.equal(expiredSession.status, 401);
    assert.equal(expiredSession.body.code, "SESSION_INVALID");

    const expiredRow = await prisma.authSession.findUnique({
      where: { id: sessionLogin.body.session.id },
    });

    assert.equal(expiredRow.status, "EXPIRED");

    // The access cookie for that session is refused too.
    assert.equal((await sessionClient.get("auth/me")).status, 401);
  });

  it("keeps the transport contract per client type", async () => {
    const email = emailFor("transport");
    await createAccount(prisma, { email });

    const webClient = createClient(server);
    const login = await webClient.post("auth/login", { email, password: PASSWORD });
    const bodyToken = parseCookieValue(login.setCookies, "lp_refresh");

    // A WEB request may not smuggle the token through the body.
    const bodyAttempt = await webClient.post("auth/refresh", {
      clientType: "WEB",
      refreshToken: bodyToken,
    });

    assert.equal(bodyAttempt.status, 400);
    assert.equal(bodyAttempt.body.code, "VALIDATION_FAILED");
    assert.ok(bodyAttempt.body.details.some((issue) => issue.field === "refreshToken"));

    // A MOBILE request must carry its token in the body.
    const mobileClient = createClient(server);
    const missing = await mobileClient.post("auth/refresh", { clientType: "MOBILE" });

    assert.equal(missing.status, 401);
    assert.equal(missing.body.code, "TOKEN_INVALID");

    const mobileLogin = await mobileClient.post("auth/login", {
      email,
      password: PASSWORD,
      clientType: "MOBILE",
    });
    const mobileRefresh = await mobileClient.post("auth/refresh", {
      clientType: "MOBILE",
      refreshToken: mobileLogin.body.tokens.refreshToken,
    });

    assert.equal(mobileRefresh.status, 200);
    assert.equal(mobileRefresh.setCookies.length, 0);
    assert.notEqual(
      mobileRefresh.body.tokens.refreshToken,
      mobileLogin.body.tokens.refreshToken,
    );
    assert.equal(mobileRefresh.body.session.id, mobileLogin.body.session.id);
  });

  it("logs out the current device, clears cookies and revokes the session", async () => {
    const email = emailFor("logout");
    await createAccount(prisma, { email });

    const client = createClient(server);
    const login = await client.post("auth/login", { email, password: PASSWORD });
    const accessToken = parseCookieValue(login.setCookies, "lp_access");
    const refreshToken = parseCookieValue(login.setCookies, "lp_refresh");
    const requestId = requestIdFor("logout");

    const logout = await client.post(
      "auth/logout",
      {},
      { headers: { "x-request-id": requestId } },
    );

    assert.equal(logout.status, 200);
    assert.deepEqual(logout.body, { revokedSessions: 1 });
    // Every auth cookie is expired, on the path it was issued on.
    assert.equal(logout.setCookies.length, 3);
    for (const cookie of logout.setCookies) {
      assert.match(cookie, /Max-Age=0/);
    }
    assert.match(
      logout.setCookies.find((cookie) => cookie.startsWith("lp_refresh=")),
      /Path=\/api\/v1\/auth/,
    );

    const session = await prisma.authSession.findUnique({
      where: { id: login.body.session.id },
    });

    assert.equal(session.status, "REVOKED");
    assert.equal(session.revokedReason, "USER_LOGOUT");

    const token = await prisma.sessionRefreshToken.findUnique({
      where: { tokenHash: sha256Hex(refreshToken) },
    });

    assert.ok(token.revokedAt);

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId, action: "LOGOUT_SUCCEEDED" },
    });

    assert.equal(audit.metadata.revokedSessions, 1);
    assert.equal(audit.metadata.allDevices, false);

    // The revoked session cannot reach a protected endpoint any more.
    const stale = await fetch(`${server.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });

    assert.equal(stale.status, 401);
    assert.equal((await client.get("auth/me")).status, 401);
  });

  it("logs out every device and leaves the other device without access", async () => {
    const email = emailFor("logout-all");
    await createAccount(prisma, { email });

    const webClient = createClient(server);
    const mobileClient = createClient(server);
    const webLogin = await webClient.post("auth/login", { email, password: PASSWORD });
    const mobileLogin = await mobileClient.post("auth/login", {
      email,
      password: PASSWORD,
      clientType: "MOBILE",
    });
    const requestId = requestIdFor("logout-all");

    const logoutAll = await webClient.post(
      "auth/logout-all",
      undefined,
      { headers: { "x-request-id": requestId } },
    );

    assert.equal(logoutAll.status, 200);
    assert.deepEqual(logoutAll.body, { revokedSessions: 2 });

    const sessions = await prisma.authSession.findMany({
      where: {
        id: { in: [webLogin.body.session.id, mobileLogin.body.session.id] },
      },
    });

    assert.equal(sessions.every((session) => session.status === "REVOKED"), true);
    assert.equal(
      sessions.every((session) => session.revokedReason === "LOGOUT_ALL_DEVICES"),
      true,
    );

    // The other device loses both access and refresh.
    const mobileMe = await fetch(`${server.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${mobileLogin.body.tokens.accessToken}` },
    });
    const mobileRefresh = await mobileClient.post("auth/refresh", {
      clientType: "MOBILE",
      refreshToken: mobileLogin.body.tokens.refreshToken,
    });

    assert.equal(mobileMe.status, 401);
    assert.equal(mobileRefresh.status, 401);

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId, action: "LOGOUT_SUCCEEDED" },
    });

    assert.equal(audit.metadata.allDevices, true);
    assert.equal(audit.metadata.revokedSessions, 2);
  });

  it("blocks cookie-authenticated mutations without CSRF or from another origin", async () => {
    const email = emailFor("csrf");
    await createAccount(prisma, { email });

    const client = createClient(server);
    const login = await client.post("auth/login", { email, password: PASSWORD });
    const sessionId = login.body.session.id;

    // 1. Cookie present, CSRF header missing.
    const withoutToken = await client.post("auth/logout", {}, { csrf: false });

    assert.equal(withoutToken.status, 403);
    assert.equal(withoutToken.body.code, "FORBIDDEN");

    // 2. Cookie present, CSRF header wrong.
    const wrongToken = await client.request("POST", "auth/logout", {
      body: {},
      headers: { "x-csrf-token": "A".repeat(43) },
    });

    assert.equal(wrongToken.status, 403);

    // 3. Cookie present, no Origin at all (not a browser flow).
    const withoutOrigin = await client.post("auth/logout", {}, { origin: null });

    assert.equal(withoutOrigin.status, 403);

    // 4. Cookie present but the request comes from a foreign origin.
    const foreignOrigin = await client.post("auth/logout", {}, {
      origin: DISALLOWED_ORIGIN,
    });

    assert.equal(foreignOrigin.status, 403);

    // None of those revoked the session.
    const session = await prisma.authSession.findUnique({ where: { id: sessionId } });

    assert.equal(session.status, "ACTIVE");

    // A second allowlisted origin is accepted.
    const otherAllowed = await client.post("auth/logout", {}, {
      origin: OTHER_ALLOWED_ORIGIN,
    });

    assert.equal(otherAllowed.status, 200);
  });

  it("echoes CORS headers only for allowlisted origins", async () => {
    const allowed = await fetch(`${server.baseUrl}/health`, {
      headers: { origin: ALLOWED_ORIGIN },
    });

    assert.equal(allowed.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");

    const disallowed = await fetch(`${server.baseUrl}/health`, {
      headers: { origin: DISALLOWED_ORIGIN },
    });

    assert.equal(disallowed.headers.get("access-control-allow-origin"), null);

    // Preflight from an allowed origin advertises credentials and the CSRF header.
    const preflight = await fetch(`${server.baseUrl}/auth/logout`, {
      method: "OPTIONS",
      headers: {
        origin: ALLOWED_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,x-csrf-token",
      },
    });

    assert.equal(preflight.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
    assert.match(
      preflight.headers.get("access-control-allow-headers") ?? "",
      /x-csrf-token/i,
    );

    const blockedPreflight = await fetch(`${server.baseUrl}/auth/logout`, {
      method: "OPTIONS",
      headers: {
        origin: DISALLOWED_ORIGIN,
        "access-control-request-method": "POST",
      },
    });

    assert.equal(blockedPreflight.headers.get("access-control-allow-origin"), null);
  });

  it("revokes a session when the credential version changes", async () => {
    const email = emailFor("credential-version");
    const account = await createAccount(prisma, { email });

    const client = createClient(server);
    const login = await client.post("auth/login", { email, password: PASSWORD });

    assert.equal((await client.get("auth/me")).status, 200);

    // A password change bumps the credential version; the snapshot in the
    // session no longer matches.
    await prisma.userCredential.update({
      where: { userId: account.id },
      data: { version: 2, passwordChangedAt: new Date() },
    });

    const afterChange = await client.get("auth/me");

    assert.equal(afterChange.status, 401);
    assert.equal(afterChange.body.code, "SESSION_INVALID");

    const session = await prisma.authSession.findUnique({
      where: { id: login.body.session.id },
    });

    assert.equal(session.status, "REVOKED");
    assert.equal(session.revokedReason, "PASSWORD_CHANGED");
  });

  it("keeps audit metadata free of addresses, tokens and digests", async () => {
    const email = emailFor("audit-privacy");
    await createAccount(prisma, { email });

    const client = createClient(server);
    const requestId = requestIdFor("audit-privacy");
    const login = await client.post(
      "auth/login",
      { email, password: PASSWORD },
      { headers: { "x-request-id": requestId } },
    );
    const refreshToken = parseCookieValue(login.setCookies, "lp_refresh");

    assert.equal(login.status, 200);

    const events = await prisma.auditEvent.findMany({ where: { requestId } });

    assert.equal(events.length, 1);

    const [event] = events;
    const allowedKeys = new Set([
      "reason",
      "clientType",
      "routeId",
      "throttleScope",
      "allDevices",
      "revokedSessions",
      "accountStatus",
      "accessTokenTtlSeconds",
      "sessionTtlSeconds",
      "reuseGraceApplied",
    ]);

    assert.equal(event.action, "LOGIN_SUCCEEDED");
    assert.match(event.ipHash, /^[0-9a-f]{64}$/);
    assert.notEqual(event.ipHash, "127.0.0.1");

    for (const key of Object.keys(event.metadata)) {
      assert.equal(allowedKeys.has(key), true, `unexpected metadata key ${key}`);
    }

    const serialized = JSON.stringify(event.metadata);

    assert.equal(serialized.includes("@"), false);
    assert.equal(serialized.includes(email), false);
    assert.equal(serialized.includes(refreshToken), false);
    assert.equal(serialized.includes("127.0.0.1"), false);
    // No 43-character base64url token and no 64-hex digest in metadata.
    assert.equal(/[A-Za-z0-9_-]{43}/.test(serialized), false);
    assert.equal(/[0-9a-f]{64}/.test(serialized), false);
    assert.equal(/password/i.test(serialized), false);
  });

  it("lets a freshly registered account sign in only after verification", async () => {
    const client = createClient(server);
    const email = emailFor("registered");
    const registration = await client.post(
      "auth/register/student",
      {
        fullName: "Asha Menon",
        email,
        password: "registration-password-42",
        grade: 7,
        language: "english",
        guardianConsent: true,
        acceptedTerms: true,
      },
      { headers: { "idempotency-key": `${tag}-registration-key` } },
    );

    assert.equal(registration.status, 201);

    const early = await client.post("auth/login", {
      email,
      password: "registration-password-42",
    });

    assert.equal(early.status, 403);
    assert.equal(early.body.code, "EMAIL_NOT_VERIFIED");
    assert.equal(early.setCookies.length, 0);

    // Simulating the verification step (Phase 4.2.4 owns the token flow) lets
    // the same credentials open a session.
    await prisma.user.update({
      where: { normalizedEmail: email.toLowerCase() },
      data: { status: "ACTIVE", emailVerifiedAt: new Date() },
    });

    const verified = await client.post("auth/login", {
      email,
      password: "registration-password-42",
    });

    assert.equal(verified.status, 200);
    assert.deepEqual(verified.body.user.roles, ["STUDENT"]);
    assert.equal(verified.body.user.studentProfile.grade, 7);
  });
});


describe("login throttling (in-process store)", { skip: skipReason }, () => {
  const tag = `authtest-thr-${randomUUID().slice(0, 8)}`;
  let server;
  let prisma;

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
    await prisma.$connect();
    await cleanup(prisma, tag);
    server = await startApi(
      {
        AUTH_LOGIN_POINTS: "2",
        AUTH_LOGIN_IP_POINTS: "2",
        AUTH_LOGIN_BLOCK_SECONDS: "60",
      },
      tag,
    );
  });

  after(async () => {
    try {
      if (prisma) {
        await cleanup(prisma, tag);
        await assertNoResidue(prisma, tag);
      }
    } finally {
      await prisma?.$disconnect();
      await stopApi(server);
    }
  });

  it("blocks the third attempt with 429, Retry-After and one throttled audit row", async () => {
    const client = createClient(server);
    const email = `${tag}-throttled@${EMAIL_DOMAIN}`;
    // Every attempt carries a request id inside the tag, because a generated id
    // would not be attributable afterwards.
    const firstId = `${tag}-req-1`;
    const secondId = `${tag}-req-2`;
    const thirdId = `${tag}-req-3`;

    const first = await client.post(
      "auth/login",
      { email, password: PASSWORD },
      { headers: { "x-request-id": firstId } },
    );
    const second = await client.post(
      "auth/login",
      { email, password: PASSWORD },
      { headers: { "x-request-id": secondId } },
    );
    const third = await client.post(
      "auth/login",
      { email, password: PASSWORD },
      { headers: { "x-request-id": thirdId } },
    );

    assert.equal(first.status, 401);
    assert.equal(second.status, 401);
    assert.equal(third.status, 429);
    assert.equal(third.body.code, "RATE_LIMITED");
    assert.ok(Number(third.headers.get("retry-after")) >= 1);

    // The throttle bucket is recorded only in the audit trail.
    const events = await prisma.auditEvent.findMany({
      where: { requestId: { startsWith: tag }, action: "LOGIN_FAILED" },
    });

    assert.ok(events.length >= 1);
    assert.ok(
      events.some((event) => event.metadata.throttleScope === "IP"),
      "expected an IP-scoped throttle audit event",
    );
    assert.equal(JSON.stringify(events.map((event) => event.metadata)).includes(email), false);

    // No account exists and no session was created by any attempt.
    assert.equal(
      await prisma.user.count({ where: { normalizedEmail: email } }),
      0,
    );
  });
});

describe("redis unavailable", { skip: skipReason }, () => {
  const tag = `authtest-down-${randomUUID().slice(0, 8)}`;
  let server;
  let prisma;

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
    await prisma.$connect();
    await cleanup(prisma, tag);
    // Nothing listens on this port: the throttle must fail closed.
    server = await startApi(
      {
        AUTH_RATE_LIMIT_STORE: "redis",
        REDIS_URL: "redis://127.0.0.1:6399",
        AUTH_RATE_LIMIT_TIMEOUT_MS: "300",
      },
      tag,
    );
  });

  after(async () => {
    try {
      if (prisma) {
        // This suite creates an account too, so it cleans up like the others
        // instead of leaving a user behind when it runs last.
        await cleanup(prisma, tag);
        await assertNoResidue(prisma, tag);
      }
    } finally {
      await prisma?.$disconnect();
      await stopApi(server);
    }
  });

  it("answers 503 instead of disabling protection, and creates no session", async () => {
    const email = `${tag}@${EMAIL_DOMAIN}`;
    const account = await createAccount(prisma, { email });

    try {
      const client = createClient(server);
      const response = await client.post("auth/login", { email, password: PASSWORD });

      assert.equal(response.status, 503);
      assert.equal(response.body.code, "SERVICE_UNAVAILABLE");
      assert.equal(response.headers.get("retry-after"), "5");
      assert.equal(response.setCookies.length, 0);
      assert.equal(
        await prisma.authSession.count({ where: { userId: account.id } }),
        0,
      );
      // The credential was never even checked, so no failure is recorded as a
      // credential error.
      assert.equal(
        await prisma.auditEvent.count({
          where: { requestId: { startsWith: tag }, action: "LOGIN_SUCCEEDED" },
        }),
        0,
      );
    } finally {
      await cleanup(prisma, tag);
    }
  });
});


describe("redis-backed login throttling", { skip: skipReason }, () => {
  const tag = `authtest-red-${randomUUID().slice(0, 8)}`;
  const prefix = `learnpassport:authtest:${randomUUID()}`;
  let server;
  let prisma;
  let redis;

  async function connectRedis() {
    const client = new Redis(REDIS_URL, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 1_000,
      lazyConnect: false,
    });

    client.on("error", () => undefined);

    try {
      // `ping` before the socket is ready would fail, so wait for `ready` first.
      await Promise.race([
        once(client, "ready"),
        delay(2_000).then(() => {
          throw new Error("Redis did not become ready.");
        }),
      ]);
      await client.ping();

      return client;
    } catch {
      client.disconnect();

      return null;
    }
  }

  async function deleteKeys() {
    if (!redis) {
      return;
    }

    const keys = await redis.keys(`${prefix}*`);

    if (keys.length > 0) {
      await redis.del(keys);
    }
  }

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
    await prisma.$connect();
    await cleanup(prisma, tag);
    redis = await connectRedis();

    if (!redis) {
      // Without the store the API can only answer 503, which the previous suite
      // already covers. CI requires Redis (`REQUIRE_REDIS_TESTS=1`), so this is
      // a hard failure there instead of a silently skipped security test.
      if (REQUIRE_REDIS_TESTS) {
        throw new Error(REDIS_REQUIRED_MESSAGE);
      }

      return;
    }

    server = await startApi(
      {
        AUTH_RATE_LIMIT_STORE: "redis",
        REDIS_URL,
        AUTH_RATE_LIMIT_PREFIX: prefix,
        AUTH_LOGIN_IP_POINTS: "2",
        AUTH_LOGIN_POINTS: "100",
        AUTH_LOGIN_BLOCK_SECONDS: "60",
        // The fail-closed budget is production behaviour (`AUTH_RATE_LIMIT_TIMEOUT_MS`,
        // default 1500 ms). It stays at its default in every other suite; here it is
        // raised so the first request of a cold process cannot race the Redis
        // handshake on a loaded machine and turn a correct 401 into a 503. The
        // Redis-outage suite owns the fail-closed assertion.
        AUTH_RATE_LIMIT_TIMEOUT_MS: "10000",
      },
      tag,
    );
  });

  after(async () => {
    try {
      await deleteKeys();
      if (prisma) {
        await cleanup(prisma, tag);
        await assertNoResidue(prisma, tag);
      }
    } finally {
      await prisma?.$disconnect();
      await server?.child.kill();
      await stopApi(server);
      redis?.disconnect();
    }
  });

  it("counts attempts in Redis under digest keys with no personal data", async (t) => {
    if (!redis || !server) {
      if (REQUIRE_REDIS_TESTS) {
        // Reached only if `before` did not run (skipped database suite).
        assert.fail(REDIS_REQUIRED_MESSAGE);
      }

      t.skip("Redis is not reachable; set AUTH_TEST_REDIS_URL to run this suite");
      return;
    }

    const client = createClient(server);
    const email = `${tag}-redis@${EMAIL_DOMAIN}`;

    const first = await client.post("auth/login", { email, password: PASSWORD });
    const second = await client.post("auth/login", { email, password: PASSWORD });
    const third = await client.post("auth/login", { email, password: PASSWORD });

    assert.equal(first.status, 401);
    assert.equal(second.status, 401);
    assert.equal(third.status, 429);
    assert.equal(third.body.code, "RATE_LIMITED");

    // The counters live in Redis, which is what makes them shared across API
    // instances. Only digests are stored, never the address.
    const keys = await redis.keys(`${prefix}*`);

    assert.ok(keys.length > 0, "expected throttle keys in Redis");
    assert.ok(keys.some((key) => key.includes("login-ip")));

    for (const key of keys) {
      assert.equal(key.includes("@"), false, key);
      assert.equal(key.toLowerCase().includes(email.toLowerCase().split("@")[0]), false, key);
    }
  });
});

describe("authentication configuration at start-up", { skip: skipReason }, () => {
  /**
   * A configuration that is valid in production, so each case below fails for
   * exactly the one reason it is testing.
   */
  const validProduction = {
    NODE_ENV: "production",
    AUTH_ALLOWED_ORIGINS: "https://learnova.com",
    AUTH_COOKIE_SECURE: "true",
    AUTH_RATE_LIMIT_STORE: "redis",
    REGISTRATION_RATE_LIMIT_STORE: "redis",
    REDIS_URL: "redis://127.0.0.1:6379",
    AUDIT_IP_HASH_SECRET: PRODUCTION_AUDIT_SECRET,
    // Phase 4.2.4: a production deployment must also configure real email
    // delivery. Without these the process refuses to start for an email reason,
    // which would mask the audit-secret refusals asserted below.
    EMAIL_TRANSPORT: "http",
    EMAIL_HTTP_ENDPOINT: "https://mail.learnova.example/send",
    EMAIL_PROVIDER_API_KEY: "test-provider-key",
    EMAIL_FROM_ADDRESS: "no-reply@learnova.example",
    LEARNOVA_WEB_URL: "https://learnova.com",
    AI_GATEWAY_BASE_URL: "https://gateway.learnova.example/v1",
    AI_GATEWAY_API_KEY: "unit-test-not-real",
    AI_TUTOR_MODEL: "learnpassport-tutor",
  };

  it("refuses to start without a signing secret", async () => {
    const result = await runUntilExit({ AUTH_ACCESS_TOKEN_SECRET: undefined });

    assert.notEqual(result.code, 0);
    assert.match(result.output, /AUTH_ACCESS_TOKEN_SECRET is required/);
  });

  it("refuses a wildcard origin instead of allowing every site", async () => {
    const result = await runUntilExit({ AUTH_ALLOWED_ORIGINS: "*" });

    assert.notEqual(result.code, 0);
    assert.match(result.output, /is not an origin/);
  });

  it("refuses the in-process throttle store in production", async () => {
    const result = await runUntilExit({
      ...validProduction,
      AUTH_RATE_LIMIT_STORE: "memory",
    });

    assert.notEqual(result.code, 0);
    assert.match(result.output, /not allowed when NODE_ENV=production/);
  });

  it("refuses production without a keyed audit IP digest", async () => {
    // Without a key the digest is an unkeyed SHA-256 of a low-entropy address,
    // which is brute-forceable over the IPv4 space.
    const result = await runUntilExit({
      ...validProduction,
      AUDIT_IP_HASH_SECRET: undefined,
    });

    assert.notEqual(result.code, 0);
    assert.match(
      result.output,
      /AUDIT_IP_HASH_SECRET is required when NODE_ENV=production/,
    );
  });

  it("refuses a production audit secret shorter than 32 characters", async () => {
    const result = await runUntilExit({
      ...validProduction,
      // Accepted outside production, refused inside it.
      AUDIT_IP_HASH_SECRET: AUDIT_SECRET,
    });

    assert.notEqual(result.code, 0);
    assert.match(
      result.output,
      /AUDIT_IP_HASH_SECRET must be at least 32 characters when NODE_ENV=production/,
    );
  });
});

