// Integration tests for the Phase 4.2.4 account-lifecycle endpoints:
// verify-email, resend-verification, forgot-password and reset-password.
//
// The suite boots the real Nest application (`tsx src/main.ts`) against a
// disposable local database and talks to it over HTTP, so routing, guards,
// validation, cookies, CORS, the Redis-backed throttle abstraction and the audit
// trail are exercised end to end.
//
// The outbox worker is deliberately disabled here: these tests assert what was
// *queued* (a PENDING row with a token), and a background sender would race those
// assertions. `tests/email-outbox.test.mjs` covers delivery, retries and
// concurrency directly.
//
// The suite self-skips without TEST_DATABASE_URL and refuses a non-local host.
// Set REQUIRE_DATABASE_TESTS=1 (CI does) to turn that skip into a hard failure.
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

const { PrismaClient } = prismaModule;
const { hash: argonHash, verify: argonVerify } = argon2;

const API_DIR = fileURLToPath(new URL("../", import.meta.url));
const TSX_CLI = resolve(API_DIR, "node_modules", "tsx", "dist", "cli.mjs");
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const STARTUP_TIMEOUT_MS = 45_000;

const TAG = `email-${randomUUID().slice(0, 8)}`;
const EMAIL_DOMAIN = "@email-test.example";
const PASSWORD = "correct-horse-battery-42";
const NEW_PASSWORD = "learnova-new-password-77";
const ACCESS_TOKEN_SECRET = "email-integration-secret-0123456789abcdef";
const AUDIT_SECRET = "email-integration-audit-secret";
const ALLOWED_ORIGIN = "http://localhost:3000";
const DISALLOWED_ORIGIN = "https://evil.example";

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
    `Account lifecycle API tests are required but cannot run: ${skipReason}. ` +
      "Point TEST_DATABASE_URL at a disposable local or CI database and apply " +
      "migrations with `pnpm --filter @learnpassport/db db:deploy` first.",
  );
}

const prisma = skipReason
  ? null
  : new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });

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

/**
 * Environment for one API process.
 *
 * Pinned rather than inherited: a developer's shell must not be able to change
 * the origin allowlist, the cookie posture, the throttle quotas or the email
 * transport used by the assertions below.
 */
function apiEnv(port, overrides = {}) {
  const env = {
    ...process.env,
    NODE_ENV: "test",
    API_PORT: String(port),
    DATABASE_URL: TEST_DATABASE_URL,
    REGISTRATION_RATE_LIMIT_STORE: "memory",
    AUTH_RATE_LIMIT_STORE: "memory",
    AUTH_ACCESS_TOKEN_SECRET: ACCESS_TOKEN_SECRET,
    AUTH_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    AUTH_COOKIE_SECURE: "false",
    AUDIT_IP_HASH_SECRET: AUDIT_SECRET,
    TRUST_PROXY_HOPS: "0",
    AI_GATEWAY_BASE_URL: "http://127.0.0.1:20129/v1",
    AI_GATEWAY_API_KEY: "unit-test-not-real",
    AI_TUTOR_MODEL: "learnpassport-tutor",
    // A no-send transport with no capture directory: nothing is written to disk
    // and no worker runs, so queued rows stay PENDING for the assertions.
    EMAIL_TRANSPORT: "console",
    EMAIL_OUTBOX_WORKER_ENABLED: "false",
    EMAIL_FROM_ADDRESS: "no-reply@learnova.example",
    LEARNOVA_WEB_URL: "http://localhost:3000",
    EMAIL_VERIFICATION_TTL_SECONDS: "86400",
    PASSWORD_RESET_TTL_SECONDS: "1800",
    EMAIL_CONSOLE_OUTBOX_DIR: "",
    ...overrides,
  };

  // Honoured even under NODE_ENV=test: only an explicit override keeps it.
  if (!("API_ENV_FILE" in overrides)) {
    delete env.API_ENV_FILE;
  }

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    }
  }

  return env;
}

async function startApi(overrides = {}, requestIdTag = TAG) {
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
 * Minimal browser-like HTTP client: cookie jar, `Origin`, CSRF double submit and
 * an attributable `X-Request-Id` on every request.
 */
function createClient(server, options = {}) {
  const jar = new Map();
  const defaultOrigin = options.origin === undefined ? ALLOWED_ORIGIN : options.origin;

  async function request(method, path, config = {}) {
    const { body, headers = {}, origin = defaultOrigin, csrf = true, sendCookies = true } =
      config;
    const finalHeaders = { ...headers };

    if (!finalHeaders["x-request-id"] && typeof server.nextRequestId === "function") {
      finalHeaders["x-request-id"] = server.nextRequestId();
    }

    if (body !== undefined) {
      finalHeaders["content-type"] = "application/json";
    }

    if (origin) {
      finalHeaders.origin = origin;
    }

    if (sendCookies && jar.size > 0) {
      finalHeaders.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    }

    if (csrf && sendCookies && jar.has("lp_csrf") && method !== "GET") {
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

    return {
      status: response.status,
      headers: response.headers,
      body: json,
      text,
      setCookies,
    };
  }

  return {
    jar,
    cookies: () => Object.fromEntries(jar),
    request,
    get: (path, config) => request("GET", path, config),
    post: (path, body, config) => request("POST", path, { ...config, body }),
  };
}

function uniqueEmail(prefix) {
  return `${TAG}-${prefix}-${randomUUID()}${EMAIL_DOMAIN}`;
}

/**
 * Removes everything this run created.
 *
 * `AuditEvent` references users with `ON DELETE SET NULL`, so audit rows are
 * removed first; otherwise the account deletion would leave orphans behind. Rows
 * for unknown addresses have no account, which is why every request carries an
 * `X-Request-Id` inside the run tag.
 */
async function cleanup() {
  const users = await prisma.user.findMany({
    where: { normalizedEmail: { startsWith: `${TAG}-` } },
    select: { id: true },
  });
  const userIds = users.map((user) => user.id);

  if (userIds.length > 0) {
    await prisma.auditEvent.deleteMany({
      where: { OR: [{ actorUserId: { in: userIds } }, { subjectUserId: { in: userIds } }] },
    });
    // Sessions, refresh tokens, auth tokens, profiles and outbox rows cascade.
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }

  await prisma.auditEvent.deleteMany({ where: { requestId: { startsWith: TAG } } });
  await prisma.idempotencyKey.deleteMany({ where: { key: { startsWith: TAG } } });
}

/** Fails the suite when a fixture row survived, so `cleanup` regressions surface. */
async function assertNoResidue() {
  const [users, auditEvents, idempotencyKeys, outboxMessages] = await Promise.all([
    prisma.user.count({ where: { normalizedEmail: { startsWith: `${TAG}-` } } }),
    prisma.auditEvent.count({ where: { requestId: { startsWith: TAG } } }),
    prisma.idempotencyKey.count({ where: { key: { startsWith: TAG } } }),
    prisma.emailOutboxMessage.count({
      where: { recipientEmail: { startsWith: `${TAG}-` } },
    }),
  ]);

  assert.deepEqual(
    { users, auditEvents, idempotencyKeys, outboxMessages },
    { users: 0, auditEvents: 0, idempotencyKeys: 0, outboxMessages: 0 },
    `fixture rows remain for ${TAG}`,
  );
}

let server;

before(async () => {
  if (skipReason) {
    return;
  }

  server = await startApi();
});

after(async () => {
  if (skipReason) {
    return;
  }

  await stopApi(server);
  await cleanup();
  await assertNoResidue();
});

/** Registers a student through the API and returns the created fixture. */
async function registerStudent(client, prefix) {
  const email = uniqueEmail(prefix);
  const response = await client.post(
    "auth/register/student",
    {
      fullName: "Meera Nair",
      email,
      password: PASSWORD,
      grade: 6,
      language: "english",
      guardianConsent: true,
      acceptedTerms: true,
    },
    { headers: { "idempotency-key": `${TAG}-${prefix}-register` } },
  );

  assert.equal(response.status, 201, response.text);

  const user = await prisma.user.findUnique({
    where: { normalizedEmail: email },
    select: { id: true, email: true, status: true, emailVerifiedAt: true },
  });

  assert.ok(user, "registration must create the account");

  return { email, user, response };
}

/** The newest queued message of a kind, including the raw token it carries. */
function queuedMessage(userId, kind = "EMAIL_VERIFICATION") {
  return prisma.emailOutboxMessage.findFirst({
    where: { userId, kind },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      tokenSecret: true,
      authTokenId: true,
      attempts: true,
      recipientEmail: true,
    },
  });
}

/** An already verified ACTIVE account, for the recovery flows. */
async function createActiveAccount(prefix) {
  const email = uniqueEmail(prefix);
  const passwordHash = await argonHash(PASSWORD, {
    algorithm: argon2.Algorithm.Argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });

  const user = await prisma.user.create({
    data: {
      email,
      normalizedEmail: email,
      displayName: "Recovery Test Person",
      status: "ACTIVE",
      emailVerifiedAt: new Date(),
      credential: {
        create: { passwordHash, version: 1, passwordChangedAt: new Date() },
      },
      roles: { create: { role: "STUDENT" } },
      studentProfile: { create: { grade: 6, preferredLanguage: "english" } },
    },
    select: { id: true, email: true },
  });

  return { ...user, passwordHash };
}

function verificationRequest(client, token, key) {
  return client.post("auth/verify-email", { token }, { headers: { "idempotency-key": key } });
}

function resetRequest(client, token, password, key) {
  return client.post(
    "auth/reset-password",
    { token, password },
    { headers: { "idempotency-key": key } },
  );
}

describe("email verification", { skip: skipReason }, () => {
  it("queues a verification email and keeps the account pending", async () => {
    const client = createClient(server);
    const { user, response } = await registerStudent(client, "pending");

    assert.equal(response.body.verificationEmailSent, false);
    assert.equal(user.status, "PENDING_VERIFICATION");
    assert.equal(user.emailVerifiedAt, null);

    const message = await queuedMessage(user.id);

    assert.ok(message, "registration must queue the verification email");
    assert.equal(message.status, "PENDING");
    assert.equal(message.attempts, 0);
    assert.equal(message.recipientEmail, user.email);
    assert.match(message.tokenSecret ?? "", /^[A-Za-z0-9_-]{43}$/);
    // Not in the response, not as the stored digest.
    assert.doesNotMatch(response.text, new RegExp(message.tokenSecret));

    const token = await prisma.authToken.findUnique({
      where: { id: message.authTokenId },
    });

    assert.equal(token.purpose, "EMAIL_VERIFICATION");
    assert.match(token.tokenHash, /^[0-9a-f]{64}$/);
    assert.notEqual(token.tokenHash, message.tokenSecret);
    assert.ok(token.expiresAt.getTime() > Date.now());

    // The existing gate is preserved: no session before verification.
    const login = await client.post("auth/login", {
      email: user.email,
      password: PASSWORD,
      clientType: "WEB",
    });

    assert.equal(login.status, 403);
    assert.equal(login.body.code, "EMAIL_NOT_VERIFIED");
    assert.equal(await prisma.authSession.count({ where: { userId: user.id } }), 0);
  });

  it("verifies the address, activates the account and opens no session", async () => {
    const client = createClient(server);
    const { user, email } = await registerStudent(client, "verify");
    const message = await queuedMessage(user.id);

    const response = await verificationRequest(client, message.tokenSecret, `${TAG}-verify-ok`);

    assert.equal(response.status, 200, response.text);
    assert.deepEqual(Object.keys(response.body).sort(), ["accepted", "message"]);
    assert.equal(response.body.accepted, true);
    assert.equal(response.setCookies.length, 0, "a clicked link must never sign anyone in");
    assert.doesNotMatch(response.text, new RegExp(message.tokenSecret));

    const updated = await prisma.user.findUnique({
      where: { id: user.id },
      select: { status: true, emailVerifiedAt: true },
    });

    assert.equal(updated.status, "ACTIVE");
    assert.ok(updated.emailVerifiedAt instanceof Date);

    const token = await prisma.authToken.findUnique({ where: { id: message.authTokenId } });

    assert.ok(token.consumedAt instanceof Date);
    assert.equal(token.revokedAt, null);

    const audit = await prisma.auditEvent.findFirst({
      where: { action: "EMAIL_VERIFIED", subjectUserId: user.id },
    });

    assert.ok(audit, "verification must leave an audit trail");
    assert.equal(audit.actorUserId, user.id, "a self-service event names the owner");
    assert.equal(audit.resourceType, "User");
    assert.equal(audit.resourceId, user.id);
    assert.ok(audit.requestId.startsWith(TAG));
    assert.equal(audit.metadata.activated, true);
    assert.equal(audit.metadata.accountStatus, "ACTIVE");
    assert.equal(audit.metadata.previousStatus, "PENDING_VERIFICATION");
    assert.doesNotMatch(JSON.stringify(audit.metadata), new RegExp(message.tokenSecret));
    assert.doesNotMatch(JSON.stringify(audit.metadata), new RegExp(email));
    assert.match(audit.ipHash ?? "", /^[0-9a-f]{64}$/);

    // The queued copy is retired, and sign-in now works.
    const retired = await prisma.emailOutboxMessage.findUnique({ where: { id: message.id } });

    assert.equal(retired.status, "CANCELLED");
    assert.equal(retired.tokenSecret, null);

    // Requirement: a raw token never reaches the application log. The captured
    // stdout/stderr covers registration and verification for this process.
    assert.doesNotMatch(
      server.output(),
      new RegExp(message.tokenSecret),
      "the verification token must never be logged",
    );

    const login = await client.post("auth/login", {
      email,
      password: PASSWORD,
      clientType: "WEB",
    });

    assert.equal(login.status, 200);
    assert.equal(login.body.user.status, "ACTIVE");
  });

  it("replays the same Idempotency-Key instead of consuming the token twice", async () => {
    const client = createClient(server);
    const { user } = await registerStudent(client, "idem");
    const message = await queuedMessage(user.id);
    const key = `${TAG}-idem-verify`;

    const first = await verificationRequest(client, message.tokenSecret, key);
    const consumed = await prisma.authToken.findUnique({
      where: { id: message.authTokenId },
      select: { consumedAt: true },
    });
    const second = await verificationRequest(client, message.tokenSecret, key);

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, first.body);

    const token = await prisma.authToken.findUnique({
      where: { id: message.authTokenId },
      select: { consumedAt: true },
    });

    assert.equal(token.consumedAt.getTime(), consumed.consumedAt.getTime());
    assert.equal(
      await prisma.auditEvent.count({ where: { action: "EMAIL_VERIFIED", subjectUserId: user.id } }),
      1,
    );

    // A different key is a genuine replay of a spent token.
    const third = await verificationRequest(client, message.tokenSecret, `${TAG}-idem-other`);

    assert.equal(third.status, 401);
    assert.equal(third.body.code, "TOKEN_ALREADY_CONSUMED");
  });

  it("rejects an unknown, an expired and a wrong-purpose token", async () => {
    const client = createClient(server);

    const unknown = await verificationRequest(client, "z".repeat(43), `${TAG}-unknown-verify`);

    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.code, "TOKEN_INVALID");

    // Expired: a real registration, then the token is aged past its lifetime.
    const expiredFixture = await registerStudent(client, "expired");
    const expiredMessage = await queuedMessage(expiredFixture.user.id);

    await prisma.authToken.update({
      where: { id: expiredMessage.authTokenId },
      // The table requires expiresAt > createdAt, so both move into the past.
      data: {
        createdAt: new Date(Date.now() - 120_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    const expired = await verificationRequest(
      client,
      expiredMessage.tokenSecret,
      `${TAG}-expired-verify`,
    );

    assert.equal(expired.status, 401);
    assert.equal(expired.body.code, "TOKEN_EXPIRED");

    const untouched = await prisma.user.findUnique({
      where: { id: expiredFixture.user.id },
      select: { status: true, emailVerifiedAt: true },
    });

    assert.equal(untouched.status, "PENDING_VERIFICATION");
    assert.equal(untouched.emailVerifiedAt, null);
    assert.equal(
      (await prisma.authToken.findUnique({ where: { id: expiredMessage.authTokenId } }))
        .consumedAt,
      null,
    );

    // Cross-purpose: a reset token must never verify an address.
    const crossFixture = await registerStudent(client, "cross");
    const forgot = await client.post("auth/forgot-password", { email: crossFixture.email });

    assert.equal(forgot.status, 202);

    const resetMessage = await queuedMessage(crossFixture.user.id, "PASSWORD_RESET");

    assert.ok(resetMessage);

    const crossed = await verificationRequest(
      client,
      resetMessage.tokenSecret,
      `${TAG}-cross-verify`,
    );

    assert.equal(crossed.status, 401);
    assert.equal(crossed.body.code, "TOKEN_INVALID");

    const resetToken = await prisma.authToken.findUnique({
      where: { id: resetMessage.authTokenId },
    });

    assert.equal(resetToken.consumedAt, null, "a wrong-purpose attempt must consume nothing");
    assert.equal(
      (await prisma.user.findUnique({ where: { id: crossFixture.user.id } })).status,
      "PENDING_VERIFICATION",
    );
  });

  it("verifies a suspended account's address without reinstating it", async () => {
    const client = createClient(server);
    const email = uniqueEmail("suspended");
    const user = await prisma.user.create({
      data: {
        email,
        normalizedEmail: email,
        displayName: "Suspended Person",
        status: "SUSPENDED",
      },
      select: { id: true },
    });

    const rawToken = "s".repeat(43);

    await prisma.authToken.create({
      data: {
        userId: user.id,
        purpose: "EMAIL_VERIFICATION",
        tokenHash: createHash("sha256").update(rawToken).digest("hex"),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    const response = await verificationRequest(client, rawToken, `${TAG}-suspended-verify`);

    assert.equal(response.status, 200, response.text);

    const updated = await prisma.user.findUnique({
      where: { id: user.id },
      select: { status: true, emailVerifiedAt: true },
    });

    assert.equal(updated.status, "SUSPENDED", "verification must not reinstate an account");
    assert.ok(updated.emailVerifiedAt instanceof Date);

    const audit = await prisma.auditEvent.findFirst({
      where: { action: "EMAIL_VERIFIED", subjectUserId: user.id },
    });

    assert.equal(audit.metadata.activated, false);
    assert.equal(audit.metadata.accountStatus, "SUSPENDED");
  });

  it("consumes a token exactly once under concurrent attempts", async () => {
    const client = createClient(server);
    const { user } = await registerStudent(client, "concurrent");
    const message = await queuedMessage(user.id);

    const [left, right] = await Promise.all([
      verificationRequest(client, message.tokenSecret, `${TAG}-concurrent-a`),
      verificationRequest(client, message.tokenSecret, `${TAG}-concurrent-b`),
    ]);

    assert.deepEqual([left.status, right.status].sort(), [200, 401]);

    const failed = [left, right].find((response) => response.status === 401);

    assert.equal(failed.body.code, "TOKEN_ALREADY_CONSUMED");
    assert.equal(
      await prisma.auditEvent.count({ where: { action: "EMAIL_VERIFIED", subjectUserId: user.id } }),
      1,
    );
    assert.equal(
      await prisma.authToken.count({
        where: { userId: user.id, purpose: "EMAIL_VERIFICATION", consumedAt: { not: null } },
      }),
      1,
    );
  });

  it("leaves guardian consent and teacher approval untouched", async () => {
    const client = createClient(server);

    const student = await registerStudent(client, "guardian");
    const studentMessage = await queuedMessage(student.user.id);
    const verified = await verificationRequest(
      client,
      studentMessage.tokenSecret,
      `${TAG}-guardian-verify`,
    );

    assert.equal(verified.status, 200);

    // Email verification is not guardian consent and creates no link.
    assert.equal(
      await prisma.guardianConsentRecord.count({
        where: { studentProfile: { userId: student.user.id } },
      }),
      0,
    );
    assert.equal(
      await prisma.guardianStudentRelationship.count({
        where: { studentProfile: { userId: student.user.id } },
      }),
      0,
    );
    assert.equal(
      await prisma.user.count({ where: { id: student.user.id, status: "ACTIVE" } }),
      1,
    );

    // A teacher still needs an administrator: verification approves nothing.
    const teacherEmail = uniqueEmail("teacher");
    const registered = await client.post(
      "auth/register/teacher",
      {
        fullName: "Ravi Kumar",
        email: teacherEmail,
        password: PASSWORD,
        subjects: ["mathematics"],
        classes: [6, 7],
        language: "english",
        experienceYears: 5,
        introduction: "I teach mathematics to middle school students.",
        acceptedTerms: true,
      },
      { headers: { "idempotency-key": `${TAG}-teacher-register` } },
    );

    assert.equal(registered.status, 201, registered.text);

    const teacher = await prisma.user.findUnique({
      where: { normalizedEmail: teacherEmail },
      select: { id: true },
    });
    const teacherMessage = await queuedMessage(teacher.id);
    const teacherVerified = await verificationRequest(
      client,
      teacherMessage.tokenSecret,
      `${TAG}-teacher-verify`,
    );

    assert.equal(teacherVerified.status, 200);

    const profile = await prisma.teacherProfile.findUnique({
      where: { userId: teacher.id },
      select: {
        verificationStatus: true,
        approvalStatus: true,
        approvedAt: true,
        approvedByUserId: true,
        submittedAt: true,
      },
    });

    assert.equal(profile.verificationStatus, "NOT_SUBMITTED");
    assert.equal(profile.approvalStatus, "NOT_APPROVED");
    assert.equal(profile.approvedAt, null);
    assert.equal(profile.approvedByUserId, null);
    assert.equal(profile.submittedAt, null);
  });
});

describe("resend verification", { skip: skipReason }, () => {
  it("answers unknown and known addresses identically and supersedes the old link", async () => {
    const client = createClient(server);
    const { user, email } = await registerStudent(client, "resend");
    const first = await queuedMessage(user.id);
    const firstToken = first.tokenSecret;

    const unknown = await client.post("auth/resend-verification", {
      email: uniqueEmail("ghost"),
    });
    const known = await client.post("auth/resend-verification", { email });

    assert.equal(unknown.status, 202);
    assert.equal(known.status, 202);
    assert.deepEqual(known.body, unknown.body);
    assert.equal(known.body.accepted, true);
    assert.equal(
      await prisma.emailOutboxMessage.count({
        where: { recipientEmail: { startsWith: `${TAG}-ghost` } },
      }),
      0,
      "an unknown address must not be mailed",
    );

    const messages = await prisma.emailOutboxMessage.findMany({
      where: { userId: user.id, kind: "EMAIL_VERIFICATION" },
      select: { id: true, status: true, tokenSecret: true, authTokenId: true },
    });
    const superseded = messages.find((message) => message.id === first.id);
    const replacement = messages.find((message) => message.id !== first.id);

    assert.equal(messages.length, 2);
    assert.equal(superseded.status, "CANCELLED");
    assert.equal(superseded.tokenSecret, null);
    assert.equal(replacement.status, "PENDING");

    const oldToken = await prisma.authToken.findUnique({ where: { id: first.authTokenId } });

    assert.ok(oldToken.revokedAt instanceof Date);
    assert.equal(oldToken.consumedAt, null);

    // The old link is dead, the new one works.
    const stale = await verificationRequest(client, firstToken, `${TAG}-resend-stale`);

    assert.equal(stale.status, 401);
    assert.equal(stale.body.code, "TOKEN_INVALID");

    const fresh = await verificationRequest(
      client,
      replacement.tokenSecret,
      `${TAG}-resend-fresh`,
    );

    assert.equal(fresh.status, 200);
    assert.equal(
      await prisma.auditEvent.count({
        where: { action: "EMAIL_VERIFICATION_RESENT", subjectUserId: user.id },
      }),
      1,
    );

    const active = await prisma.authToken.count({
      where: {
        userId: user.id,
        purpose: "EMAIL_VERIFICATION",
        consumedAt: null,
        revokedAt: null,
      },
    });

    assert.equal(active, 0, "the surviving token was consumed by the verification");
  });

  it("does not mail an already verified account again", async () => {
    const client = createClient(server);
    const { user, email } = await registerStudent(client, "already");
    const message = await queuedMessage(user.id);

    await verificationRequest(client, message.tokenSecret, `${TAG}-already-verify`);

    const response = await client.post("auth/resend-verification", { email });

    assert.equal(response.status, 202);
    assert.equal(response.body.accepted, true);
    assert.equal(
      await prisma.emailOutboxMessage.count({
        where: { userId: user.id, kind: "EMAIL_VERIFICATION" },
      }),
      1,
      "no second verification email for a verified account",
    );
    assert.equal(
      await prisma.authToken.count({ where: { userId: user.id, purpose: "EMAIL_VERIFICATION" } }),
      1,
    );
  });
});

describe("password recovery", { skip: skipReason }, () => {
  const GENERIC_MESSAGE =
    "If an account matches that email address, we have sent the next step.";

  it("acknowledges an unknown address generically and queues nothing", async () => {
    const client = createClient(server);
    const ghost = uniqueEmail("ghost-recovery");

    const response = await client.post("auth/forgot-password", { email: ghost });

    assert.equal(response.status, 202);
    assert.deepEqual(Object.keys(response.body).sort(), ["accepted", "message"]);
    assert.equal(response.body.accepted, true);
    assert.equal(response.body.message, GENERIC_MESSAGE);
    assert.equal(
      await prisma.emailOutboxMessage.count({ where: { recipientEmail: ghost } }),
      0,
    );
    assert.equal(await prisma.authToken.count({ where: { user: { normalizedEmail: ghost } } }), 0);
  });

  it("queues a reset link without touching existing sessions", async () => {
    const client = createClient(server);
    const account = await createActiveAccount("recovery");
    const login = await client.post("auth/login", {
      email: account.email,
      password: PASSWORD,
      clientType: "WEB",
    });

    assert.equal(login.status, 200);

    const sessionId = login.body.session.id;
    const response = await client.post("auth/forgot-password", { email: account.email });

    assert.equal(response.status, 202);
    assert.equal(response.body.message, GENERIC_MESSAGE);

    const message = await queuedMessage(account.id, "PASSWORD_RESET");

    assert.ok(message);
    assert.equal(message.status, "PENDING");
    assert.equal(message.recipientEmail, account.email);
    assert.match(message.tokenSecret ?? "", /^[A-Za-z0-9_-]{43}$/);

    const token = await prisma.authToken.findUnique({ where: { id: message.authTokenId } });

    assert.equal(token.purpose, "PASSWORD_RESET");
    assert.match(token.tokenHash, /^[0-9a-f]{64}$/);
    // The default lifetime is 30 minutes.
    const ttlSeconds = (token.expiresAt.getTime() - Date.now()) / 1_000;

    assert.ok(ttlSeconds > 1_700 && ttlSeconds <= 1_800, `reset ttl was ${ttlSeconds}s`);

    // Requesting a link must never end a session.
    const session = await prisma.authSession.findUnique({ where: { id: sessionId } });

    assert.equal(session.status, "ACTIVE");
    assert.equal(
      await prisma.sessionRefreshToken.count({ where: { sessionId, revokedAt: null } }),
      1,
    );
    assert.equal(
      await prisma.auditEvent.count({
        where: { action: "PASSWORD_RESET_REQUESTED", subjectUserId: account.id },
      }),
      1,
    );
  });

  it("rejects an expired reset token and keeps the credential unchanged", async () => {
    const client = createClient(server);
    const account = await createActiveAccount("expired-reset");

    await client.post("auth/forgot-password", { email: account.email });

    const message = await queuedMessage(account.id, "PASSWORD_RESET");

    await prisma.authToken.update({
      where: { id: message.authTokenId },
      // The table requires expiresAt > createdAt, so both move into the past.
      data: {
        createdAt: new Date(Date.now() - 120_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    const response = await resetRequest(
      client,
      message.tokenSecret,
      NEW_PASSWORD,
      `${TAG}-expired-reset`,
    );

    assert.equal(response.status, 401);
    assert.equal(response.body.code, "TOKEN_EXPIRED");

    const credential = await prisma.userCredential.findUnique({
      where: { userId: account.id },
    });

    assert.equal(credential.version, 1);
    assert.equal(credential.passwordHash, account.passwordHash);
    assert.equal(
      (await prisma.authToken.findUnique({ where: { id: message.authTokenId } })).consumedAt,
      null,
    );
  });

  it("resets the password, revokes sessions and notifies the owner", async () => {
    const client = createClient(server);
    const account = await createActiveAccount("reset");
    const login = await client.post("auth/login", {
      email: account.email,
      password: PASSWORD,
      clientType: "WEB",
    });

    assert.equal(login.status, 200);

    const sessionId = login.body.session.id;

    await client.post("auth/forgot-password", { email: account.email });

    const message = await queuedMessage(account.id, "PASSWORD_RESET");
    const response = await resetRequest(
      client,
      message.tokenSecret,
      NEW_PASSWORD,
      `${TAG}-reset-complete`,
    );

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.accepted, true);
    assert.equal(response.setCookies.length, 0, "a reset must not sign anyone in");
    assert.doesNotMatch(response.text, new RegExp(message.tokenSecret));
    assert.doesNotMatch(response.text, new RegExp(NEW_PASSWORD));
    // A reset token and the new password must never reach the log either.
    assert.doesNotMatch(
      server.output(),
      new RegExp(message.tokenSecret),
      "the reset token must never be logged",
    );
    assert.doesNotMatch(
      server.output(),
      new RegExp(NEW_PASSWORD),
      "the password must never be logged",
    );

    // Argon2id hash of the new password, version bumped from 1 to 2.
    const credential = await prisma.userCredential.findUnique({
      where: { userId: account.id },
    });

    assert.equal(credential.version, 2);
    assert.match(credential.passwordHash, /^\$argon2id\$/);
    assert.equal(await argonVerify(credential.passwordHash, NEW_PASSWORD), true);
    assert.equal(await argonVerify(credential.passwordHash, PASSWORD), false);

    // Every session and refresh token is dead.
    const session = await prisma.authSession.findUnique({ where: { id: sessionId } });

    assert.equal(session.status, "REVOKED");
    assert.equal(session.revokedReason, "PASSWORD_CHANGED");
    assert.equal(
      await prisma.sessionRefreshToken.count({ where: { sessionId, revokedAt: null } }),
      0,
    );
    assert.equal((await client.get("auth/me")).status, 401);
    assert.equal((await client.post("auth/refresh", { clientType: "WEB" })).status, 401);

    // The reset link is spent and its undelivered copy retired.
    const resetToken = await prisma.authToken.findUnique({
      where: { id: message.authTokenId },
    });
    const resetMessage = await prisma.emailOutboxMessage.findUnique({
      where: { id: message.id },
    });

    assert.ok(resetToken.consumedAt instanceof Date);
    assert.equal(resetMessage.status, "CANCELLED");
    assert.equal(resetMessage.tokenSecret, null);

    // The owner is told, without a password and without a link.
    const notice = await queuedMessage(account.id, "PASSWORD_CHANGED");

    assert.ok(notice, "a password change must queue a security notice");
    assert.equal(notice.status, "PENDING");
    assert.equal(notice.tokenSecret, null);
    assert.equal(notice.authTokenId, null);

    const audit = await prisma.auditEvent.findFirst({
      where: { action: "PASSWORD_RESET_COMPLETED", subjectUserId: account.id },
    });

    assert.ok(audit);
    assert.equal(audit.actorUserId, account.id, "a self-service event names the owner");
    assert.equal(audit.metadata.credentialVersion, 2);
    assert.equal(audit.metadata.revokedSessions, 1);
    assert.equal(audit.metadata.notificationQueued, true);

    const serialized = JSON.stringify(audit.metadata);

    assert.doesNotMatch(serialized, new RegExp(NEW_PASSWORD));
    assert.doesNotMatch(serialized, new RegExp(PASSWORD));
    assert.doesNotMatch(serialized, new RegExp(message.tokenSecret));
    assert.doesNotMatch(serialized, new RegExp(account.email));

    // The old password no longer works; the new one does.
    const stale = await createClient(server).post("auth/login", {
      email: account.email,
      password: PASSWORD,
      clientType: "WEB",
    });

    assert.equal(stale.status, 401);
    assert.equal(stale.body.code, "INVALID_CREDENTIALS");

    const fresh = await createClient(server).post("auth/login", {
      email: account.email,
      password: NEW_PASSWORD,
      clientType: "WEB",
    });

    assert.equal(fresh.status, 200);
  });

  it("replays a stored reset response and refuses a spent token with a new key", async () => {
    const client = createClient(server);
    const account = await createActiveAccount("reset-replay");

    await client.post("auth/forgot-password", { email: account.email });

    const message = await queuedMessage(account.id, "PASSWORD_RESET");
    const key = `${TAG}-reset-replay`;

    const first = await resetRequest(client, message.tokenSecret, NEW_PASSWORD, key);
    const stored = await prisma.userCredential.findUnique({ where: { userId: account.id } });
    const second = await resetRequest(client, message.tokenSecret, NEW_PASSWORD, key);

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, first.body);

    const rotated = await prisma.userCredential.findUnique({ where: { userId: account.id } });

    assert.equal(rotated.version, 2, "a replay must not rotate the credential twice");
    assert.equal(rotated.passwordHash, stored.passwordHash);
    assert.equal(
      await prisma.auditEvent.count({
        where: { action: "PASSWORD_RESET_COMPLETED", subjectUserId: account.id },
      }),
      1,
    );

    const third = await resetRequest(
      client,
      message.tokenSecret,
      "third-attempt-password-99",
      `${TAG}-reset-replay-other`,
    );

    assert.equal(third.status, 401);
    assert.equal(third.body.code, "TOKEN_ALREADY_CONSUMED");
  });

  it("consumes a reset token exactly once under concurrent attempts", async () => {
    const client = createClient(server);
    const account = await createActiveAccount("reset-concurrent");

    await client.post("auth/forgot-password", { email: account.email });

    const message = await queuedMessage(account.id, "PASSWORD_RESET");

    const [left, right] = await Promise.all([
      resetRequest(client, message.tokenSecret, NEW_PASSWORD, `${TAG}-reset-concurrent-a`),
      resetRequest(
        client,
        message.tokenSecret,
        "concurrent-second-password-55",
        `${TAG}-reset-concurrent-b`,
      ),
    ]);

    assert.deepEqual([left.status, right.status].sort(), [200, 401]);

    const credential = await prisma.userCredential.findUnique({
      where: { userId: account.id },
    });

    assert.equal(credential.version, 2, "one reset, one version bump");
    assert.equal(
      await prisma.auditEvent.count({
        where: { action: "PASSWORD_RESET_COMPLETED", subjectUserId: account.id },
      }),
      1,
    );
  });

  it("enforces the shared password policy on reset", async () => {
    const client = createClient(server);
    const account = await createActiveAccount("reset-policy");

    await client.post("auth/forgot-password", { email: account.email });

    const message = await queuedMessage(account.id, "PASSWORD_RESET");
    const response = await resetRequest(
      client,
      message.tokenSecret,
      "short11char",
      `${TAG}-reset-policy`,
    );

    assert.equal(response.status, 400);
    assert.equal(response.body.code, "VALIDATION_FAILED");
    assert.deepEqual(
      response.body.details.map((detail) => detail.field),
      ["password"],
    );

    // The token was not consumed by a validation failure.
    const token = await prisma.authToken.findUnique({ where: { id: message.authTokenId } });

    assert.equal(token.consumedAt, null);

    const credential = await prisma.userCredential.findUnique({
      where: { userId: account.id },
    });

    assert.equal(credential.version, 1);
  });
});

// ---------------------------------------------------------------------------
// Throttling: a dedicated process with small quotas, so a legitimate request
// sequence reaches the limit quickly.
// ---------------------------------------------------------------------------

const THROTTLE_OVERRIDES = {
  AUTH_RESEND_POINTS: "2",
  AUTH_RESEND_IP_POINTS: "1000",
  AUTH_FORGOT_POINTS: "2",
  AUTH_FORGOT_IP_POINTS: "1000",
  AUTH_VERIFY_POINTS: "1000",
  AUTH_VERIFY_IP_POINTS: "1000",
  AUTH_RESET_POINTS: "1000",
  AUTH_RESET_IP_POINTS: "1000",
};

describe("recovery throttling", { skip: skipReason }, () => {
  let throttleServer;

  before(async () => {
    throttleServer = await startApi(THROTTLE_OVERRIDES, `${TAG}-thr`);
  });

  after(async () => {
    await stopApi(throttleServer);
  });

  it("blocks repeated resend requests for one address", async () => {
    const client = createClient(throttleServer);
    const email = uniqueEmail("throttle-resend");

    const first = await client.post("auth/resend-verification", { email });
    const second = await client.post("auth/resend-verification", { email });
    const third = await client.post("auth/resend-verification", { email });

    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    assert.equal(third.status, 429);
    assert.equal(third.body.code, "RATE_LIMITED");
    assert.ok(third.headers.get("retry-after"), "a 429 must tell the client when to retry");
  });

  it("blocks repeated forgot-password requests for one address", async () => {
    const client = createClient(throttleServer);
    const account = await createActiveAccount("throttle-forgot");

    const first = await client.post("auth/forgot-password", { email: account.email });
    const second = await client.post("auth/forgot-password", { email: account.email });
    const third = await client.post("auth/forgot-password", { email: account.email });

    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    assert.equal(third.status, 429);
    assert.equal(third.body.code, "RATE_LIMITED");
    assert.ok(third.headers.get("retry-after"));

    // Two links were queued before the block; the third request queued nothing.
    assert.equal(
      await prisma.emailOutboxMessage.count({
        where: { userId: account.id, kind: "PASSWORD_RESET" },
      }),
      2,
    );
  });
});

// ---------------------------------------------------------------------------
// Fail-closed behaviour when the shared throttle store is unreachable.
// ---------------------------------------------------------------------------

describe("redis unavailable", { skip: skipReason }, () => {
  let outageServer;

  before(async () => {
    outageServer = await startApi(
      {
        AUTH_RATE_LIMIT_STORE: "redis",
        // Nothing listens here: the store must fail closed, never "allow all".
        REDIS_URL: "redis://127.0.0.1:6399",
      },
      `${TAG}-out`,
    );
  });

  after(async () => {
    await stopApi(outageServer);
  });

  it("answers 503 for verification instead of disabling the limit", async () => {
    const client = createClient(outageServer);
    const { user } = await registerStudent(client, "outage");
    const message = await queuedMessage(user.id);

    const response = await verificationRequest(
      client,
      message.tokenSecret,
      `${TAG}-outage-verify`,
    );

    assert.equal(response.status, 503);
    assert.equal(response.body.code, "SERVICE_UNAVAILABLE");

    const token = await prisma.authToken.findUnique({ where: { id: message.authTokenId } });

    assert.equal(token.consumedAt, null, "nothing may be consumed when the limit cannot run");
    assert.equal(
      (await prisma.user.findUnique({ where: { id: user.id } })).status,
      "PENDING_VERIFICATION",
    );
  });
});

// ---------------------------------------------------------------------------
// CSRF, validation and the idempotency requirement (regression of 4.2.3 rules).
// ---------------------------------------------------------------------------

describe("account lifecycle request rules", { skip: skipReason }, () => {
  it("rejects a cross-origin state-changing request", async () => {
    const client = createClient(server, { origin: DISALLOWED_ORIGIN });
    const response = await client.post("auth/forgot-password", {
      email: uniqueEmail("cross-origin"),
    });

    assert.equal(response.status, 403);
    assert.equal(response.body.code, "FORBIDDEN");
  });

  it("requires an Idempotency-Key before a token can be consumed", async () => {
    const client = createClient(server);
    const { user } = await registerStudent(client, "no-key");
    const message = await queuedMessage(user.id);

    const response = await client.post("auth/verify-email", { token: message.tokenSecret });

    assert.equal(response.status, 400);
    assert.equal(response.body.code, "VALIDATION_FAILED");
    assert.equal(
      (await prisma.authToken.findUnique({ where: { id: message.authTokenId } })).consumedAt,
      null,
    );
  });

  it("rejects a malformed token or body with the shared validation envelope", async () => {
    const client = createClient(server);

    const malformed = await verificationRequest(client, "too-short", `${TAG}-malformed-verify`);

    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.code, "VALIDATION_FAILED");
    assert.deepEqual(
      malformed.body.details.map((detail) => detail.field),
      ["token"],
    );

    const forgot = await client.post("auth/forgot-password", { email: "not-an-email" });

    assert.equal(forgot.status, 400);
    assert.equal(forgot.body.code, "VALIDATION_FAILED");
  });
});
