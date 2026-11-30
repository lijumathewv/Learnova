// Integration tests for the Phase 4.2.2 registration endpoints.
//
// The suite boots the real Nest application (`tsx src/main.ts`, the same entry
// point as `pnpm dev`) against a disposable local database and talks to it over
// HTTP. Only the rate-limit store is swapped for the in-process one, which the
// configuration allows outside production.
//
// The suite self-skips without TEST_DATABASE_URL and refuses a non-local host.
// Set REQUIRE_DATABASE_TESTS=1 (CI does) to turn that skip into a hard failure.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import prismaModule from "@prisma/client";

const { PrismaClient } = prismaModule;

const API_DIR = fileURLToPath(new URL("../", import.meta.url));
const TSX_CLI = resolve(API_DIR, "node_modules", "tsx", "dist", "cli.mjs");
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const STARTUP_TIMEOUT_MS = 45_000;

const EMAIL_DOMAIN = "registration-test.example";
const PASSWORD = "correct-horse-battery";
const ACCEPTED_BODY = {
  accepted: true,
  nextStep: "VERIFY_EMAIL",
  accountStatus: "PENDING_VERIFICATION",
  sessionCreated: false,
  verificationEmailSent: false,
};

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
    `Registration API tests are required but cannot run: ${skipReason}. ` +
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

/**
 * Starts the API on a free port and waits for the liveness probe.
 *
 * Output is captured so a start-up crash (bad configuration, unreachable
 * database, missing migration) is reported instead of timing out silently.
 */
async function startApi({ points }) {
  const port = await getFreePort();
  const child = spawn(process.execPath, [TSX_CLI, "src/main.ts"], {
    cwd: API_DIR,
    env: {
      ...process.env,
      NODE_ENV: "test",
      API_PORT: String(port),
      DATABASE_URL: TEST_DATABASE_URL,
      REGISTRATION_RATE_LIMIT_STORE: "memory",
      REGISTRATION_RATE_LIMIT_POINTS: String(points),
      // Phase 4.2.3 added required authentication configuration; the API now
      // refuses to start without a signing secret, so registration tests supply
      // one too. The throttle store stays in-process for speed.
      AUTH_ACCESS_TOKEN_SECRET: "registration-integration-test-secret-value",
      AUTH_RATE_LIMIT_STORE: "memory",
      AUDIT_IP_HASH_SECRET: "registration-integration-test-secret",
      TRUST_PROXY_HOPS: "0",
      AI_GATEWAY_BASE_URL: "http://127.0.0.1:20129/v1",
      AI_GATEWAY_API_KEY: "unit-test-not-real",
      AI_TUTOR_MODEL: "learnpassport-tutor",
    },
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

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`API exited during start-up (${child.exitCode}):\n${output}`);
    }

    try {
      const response = await fetch(`${baseUrl}/health`);

      if (response.ok) {
        return { baseUrl, child, output: () => output };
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
  if (server.child.exitCode !== null) {
    return;
  }

  server.child.kill();
  await Promise.race([once(server.child, "exit"), delay(10_000)]);
}

function postJson(server, path, body, options = {}) {
  const headers = { "content-type": "application/json" };

  if (options.idempotencyKey) {
    headers["idempotency-key"] = options.idempotencyKey;
  }

  if (options.requestId) {
    headers["x-request-id"] = options.requestId;
  }

  return fetch(`${server.baseUrl}/${path}`, {
    method: "POST",
    headers,
    body: options.rawBody ?? JSON.stringify(body),
  });
}

function studentBody(email, overrides = {}) {
  return {
    fullName: "Asha Menon",
    email,
    password: PASSWORD,
    grade: 7,
    language: "english",
    guardianConsent: true,
    acceptedTerms: true,
    ...overrides,
  };
}

function teacherBody(email, overrides = {}) {
  return {
    fullName: "Rahul Nair",
    email,
    password: PASSWORD,
    subjects: ["mathematics", "physics"],
    classes: [6, 7],
    language: "english",
    experienceYears: 6,
    introduction:
      "I teach mathematics and physics to middle-school students in Kochi.",
    acceptedTerms: true,
    ...overrides,
  };
}

function parentBody(email, overrides = {}) {
  return {
    fullName: "Meera Menon",
    email,
    password: PASSWORD,
    acceptedTerms: true,
    ...overrides,
  };
}

/** Removes everything this run created, so the database stays disposable. */
async function cleanup(prisma, tag) {
  await prisma.user.deleteMany({
    where: { normalizedEmail: { startsWith: `${tag}-` } },
  });
  await prisma.idempotencyKey.deleteMany({ where: { key: { startsWith: tag } } });
  await prisma.auditEvent.deleteMany({ where: { requestId: { startsWith: tag } } });
}


describe("registration endpoints", { skip: skipReason }, () => {
  const tag = `regtest-${randomUUID()}`;
  let server;
  let prisma;

  const emailFor = (label) => `${tag}-${label}@${EMAIL_DOMAIN}`;
  const keyFor = (label) => `${tag}-key-${label}`;
  const requestIdFor = (label) => `${tag}-req-${label}`;

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
    await prisma.$connect();
    await cleanup(prisma, tag);
    server = await startApi({ points: 500 });
  });

  after(async () => {
    try {
      if (prisma) {
        await cleanup(prisma, tag);
      }
    } finally {
      await prisma?.$disconnect();

      if (server) {
        await stopApi(server);
      }
    }
  });

  it("serves the liveness probe without touching dependencies", async () => {
    const response = await fetch(`${server.baseUrl}/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body, { status: "ok", service: "learnpassport-api" });
    assert.match(response.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
  });

  it("creates a pending student account with an Argon2id credential and no session", async () => {
    const email = emailFor("student");
    const requestId = requestIdFor("student");
    const response = await postJson(server, "auth/register/student", studentBody(email), {
      idempotencyKey: keyFor("student"),
      requestId,
    });

    assert.equal(response.status, 201);
    assert.equal(response.headers.get("x-request-id"), requestId);
    // No cookie is set: registration never starts a session.
    assert.equal(response.headers.get("set-cookie"), null);

    const body = await response.json();

    assert.deepEqual(body, ACCEPTED_BODY);
    assert.doesNotMatch(JSON.stringify(body), new RegExp(PASSWORD));

    const user = await prisma.user.findUnique({
      where: { normalizedEmail: email },
      include: { credential: true, roles: true, studentProfile: true },
    });

    assert.ok(user, "the account row must exist");
    assert.equal(user.status, "PENDING_VERIFICATION");
    assert.equal(user.emailVerifiedAt, null);
    assert.equal(user.disabledAt, null);
    assert.equal(user.displayName, "Asha Menon");

    assert.equal(user.credential?.algorithm, "ARGON2ID");
    assert.match(user.credential?.passwordHash ?? "", /^\$argon2id\$/);
    assert.ok((user.credential?.passwordHash.length ?? 0) > 50);
    assert.notEqual(user.credential?.passwordHash, PASSWORD);
    assert.ok(!(user.credential?.passwordHash ?? "").includes(PASSWORD));

    assert.deepEqual(
      user.roles.map((row) => [row.role, row.source, row.grantedByUserId]),
      [["STUDENT", "SELF_REGISTRATION", null]],
    );

    assert.equal(user.studentProfile?.grade, 7);
    assert.equal(user.studentProfile?.preferredLanguage, "english");
    const qualaiMapping = await prisma.qualaiStudentMapping.findUnique({
      where: { studentProfileId: user.studentProfile.id },
    });
    assert.ok(qualaiMapping, "the student must get a pending QualAI mapping");
    assert.match(qualaiMapping.externalRef, /^lp-student-[0-9a-f-]+$/);
    assert.equal(qualaiMapping.status, "PENDING");
    assert.equal(qualaiMapping.qualaiOrganizationId, null);
    assert.equal(qualaiMapping.qualaiWalletId, null);

    assert.equal(await prisma.authSession.count({ where: { userId: user.id } }), 0);

    // Phase 4.2.4: registration queues exactly one single-use verification token
    // (digest only) and one durable outbox message. The raw token exists only on
    // the outbox row, never in the response.
    const tokens = await prisma.authToken.findMany({
      where: { userId: user.id },
      select: {
        id: true,
        purpose: true,
        tokenHash: true,
        consumedAt: true,
        revokedAt: true,
        expiresAt: true,
      },
    });

    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].purpose, "EMAIL_VERIFICATION");
    assert.match(tokens[0].tokenHash, /^[0-9a-f]{64}$/);
    assert.equal(tokens[0].consumedAt, null);
    assert.equal(tokens[0].revokedAt, null);
    assert.ok(tokens[0].expiresAt.getTime() > Date.now());

    const queued = await prisma.emailOutboxMessage.findMany({
      where: { userId: user.id },
      select: {
        kind: true,
        status: true,
        attempts: true,
        tokenSecret: true,
        recipientEmail: true,
        authTokenId: true,
      },
    });

    assert.equal(queued.length, 1);
    assert.equal(queued[0].kind, "EMAIL_VERIFICATION");
    assert.equal(queued[0].status, "PENDING");
    assert.equal(queued[0].attempts, 0);
    assert.equal(queued[0].recipientEmail, email);
    assert.match(queued[0].tokenSecret ?? "", /^[A-Za-z0-9_-]{43}$/);
    assert.equal(queued[0].authTokenId, tokens[0].id);
    assert.doesNotMatch(JSON.stringify(body), new RegExp(queued[0].tokenSecret));

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId, action: "REGISTRATION_REQUESTED" },
    });

    assert.ok(audit, "registration must leave an audit trail");
    assert.equal(audit.subjectUserId, user.id);
    assert.equal(audit.actorUserId, null);
    assert.equal(audit.resourceType, "User");
    assert.equal(audit.resourceId, user.id);
    assert.match(audit.ipHash ?? "", /^[0-9a-f]{64}$/);
    assert.doesNotMatch(JSON.stringify(audit.metadata), new RegExp(email));
    assert.doesNotMatch(JSON.stringify(audit.metadata), new RegExp(PASSWORD));
    assert.equal(audit.metadata.guardianConsentAcknowledged, true);
  });

  it("creates a teacher profile with catalogue subjects and no approval", async () => {
    const email = emailFor("teacher");
    const response = await postJson(server, "auth/register/teacher", teacherBody(email), {
      idempotencyKey: keyFor("teacher"),
      requestId: requestIdFor("teacher"),
    });

    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), ACCEPTED_BODY);

    const user = await prisma.user.findUnique({
      where: { normalizedEmail: email },
      include: {
        roles: true,
        teacherProfile: {
          include: {
            subjects: { include: { subject: true } },
            classes: true,
            languages: true,
          },
        },
      },
    });

    assert.ok(user?.teacherProfile, "the teacher profile must exist");
    assert.deepEqual(
      user.roles.map((row) => row.role),
      ["TEACHER"],
    );
    assert.equal(user.teacherProfile.yearsOfExperience, 6);
    assert.match(user.teacherProfile.introduction, /mathematics and physics/);

    // Registration neither verifies identity nor approves a teacher.
    assert.equal(user.teacherProfile.verificationStatus, "NOT_SUBMITTED");
    assert.equal(user.teacherProfile.approvalStatus, "NOT_APPROVED");
    assert.equal(user.teacherProfile.verifiedAt, null);
    assert.equal(user.teacherProfile.approvedAt, null);
    assert.equal(user.teacherProfile.approvedByUserId, null);

    assert.deepEqual(
      user.teacherProfile.subjects.map((row) => row.subject.code).sort(),
      ["mathematics", "physics"],
    );
    assert.deepEqual(
      user.teacherProfile.classes.map((row) => row.grade).sort((a, b) => a - b),
      [6, 7],
    );
    assert.deepEqual(
      user.teacherProfile.languages.map((row) => row.languageCode),
      ["english"],
    );

    // No public teacher DTO exists yet, so nothing about this profile is
    // reachable anonymously.
    assert.equal(await prisma.teacherProfile.count({ where: { userId: user.id } }), 1);
  });

  it("creates a parent profile that grants no guardian link", async () => {
    const email = emailFor("parent");
    const response = await postJson(server, "auth/register/parent", parentBody(email), {
      idempotencyKey: keyFor("parent"),
      requestId: requestIdFor("parent"),
    });

    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), ACCEPTED_BODY);

    const user = await prisma.user.findUnique({
      where: { normalizedEmail: email },
      include: {
        roles: true,
        parentProfile: true,
        studentProfile: true,
        teacherProfile: true,
      },
    });

    assert.ok(user?.parentProfile, "the parent profile must exist");
    assert.deepEqual(
      user.roles.map((row) => row.role),
      ["PARENT"],
    );
    assert.equal(user.studentProfile, null);
    assert.equal(user.teacherProfile, null);
    assert.equal(
      await prisma.guardianStudentRelationship.count({
        where: { parentProfileId: user.parentProfile.id },
      }),
      0,
    );
  });

  it("answers a duplicate address with one generic conflict", async () => {
    const email = emailFor("duplicate");
    const first = await postJson(server, "auth/register/student", studentBody(email), {
      idempotencyKey: keyFor("duplicate-1"),
      requestId: requestIdFor("duplicate-1"),
    });

    assert.equal(first.status, 201);

    const secondRequestId = requestIdFor("duplicate-2");
    const second = await postJson(
      server,
      "auth/register/student",
      studentBody(email, { fullName: "Someone Else" }),
      { idempotencyKey: keyFor("duplicate-2"), requestId: secondRequestId },
    );
    const body = await second.json();

    assert.equal(second.status, 409);
    assert.equal(body.code, "CONFLICT");
    assert.equal(body.requestId, secondRequestId);
    assert.equal(body.details, undefined);
    // The message must not confirm that the address is registered.
    assert.match(body.message, /sign in instead/);
    assert.doesNotMatch(body.message, new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    assert.equal(await prisma.user.count({ where: { normalizedEmail: email } }), 1);

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId: secondRequestId, action: "REGISTRATION_DUPLICATE" },
    });

    assert.ok(audit, "a refused duplicate must be audited");
    assert.equal(audit.subjectUserId, null);
    assert.equal(audit.metadata.reason, "DUPLICATE_EMAIL");
    assert.doesNotMatch(JSON.stringify(audit.metadata), new RegExp(email));
  });

  it("replays the stored response for a retried key without a second account", async () => {
    const email = emailFor("replay");
    const key = keyFor("replay");
    const body = studentBody(email);

    const first = await postJson(server, "auth/register/student", body, {
      idempotencyKey: key,
      requestId: requestIdFor("replay-1"),
    });
    const firstBody = await first.json();

    assert.equal(first.status, 201);
    assert.deepEqual(firstBody, ACCEPTED_BODY);

    const second = await postJson(server, "auth/register/student", body, {
      idempotencyKey: key,
      requestId: requestIdFor("replay-2"),
    });

    assert.equal(second.status, 201);
    assert.deepEqual(await second.json(), firstBody);
    // A replay carries its own request id, not the stored one.
    assert.equal(second.headers.get("x-request-id"), requestIdFor("replay-2"));

    assert.equal(await prisma.user.count({ where: { normalizedEmail: email } }), 1);

    const record = await prisma.idempotencyKey.findUnique({
      where: { scope_key: { scope: "auth.register.student", key } },
    });

    assert.ok(record, "the idempotency ledger must hold the attempt");
    assert.equal(record.responseStatus, 201);
    assert.deepEqual(record.responseBody, ACCEPTED_BODY);
    assert.ok(record.completedAt instanceof Date);
    assert.ok(record.expiresAt.getTime() > Date.now());
    assert.match(record.requestHash, /^[0-9a-f]{64}$/);
    // Neither the stored digest nor the stored body may contain the password.
    assert.doesNotMatch(JSON.stringify(record), new RegExp(PASSWORD));
  });

  it("refuses to reuse a key for a different registration attempt", async () => {
    const key = keyFor("reuse");

    const first = await postJson(
      server,
      "auth/register/parent",
      parentBody(emailFor("reuse-1")),
      { idempotencyKey: key, requestId: requestIdFor("reuse-1") },
    );

    assert.equal(first.status, 201);

    const reusedRequestId = requestIdFor("reuse-2");
    const second = await postJson(
      server,
      "auth/register/parent",
      parentBody(emailFor("reuse-2"), { fullName: "Different Person" }),
      { idempotencyKey: key, requestId: reusedRequestId },
    );
    const body = await second.json();

    assert.equal(second.status, 409);
    assert.equal(body.code, "IDEMPOTENCY_CONFLICT");
    assert.equal(body.requestId, reusedRequestId);
    assert.match(body.message, /already used/);

    assert.equal(
      await prisma.user.count({ where: { normalizedEmail: emailFor("reuse-2") } }),
      0,
    );

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId: reusedRequestId, action: "REGISTRATION_REJECTED" },
    });

    assert.equal(audit?.metadata.reason, "IDEMPOTENCY_KEY_REUSED");
  });

  it("requires an Idempotency-Key of the documented shape", async () => {
    const missingRequestId = requestIdFor("missing-key");
    const missing = await postJson(
      server,
      "auth/register/student",
      studentBody(emailFor("missing-key")),
      { requestId: missingRequestId },
    );
    const missingBody = await missing.json();

    assert.equal(missing.status, 400);
    assert.equal(missingBody.code, "VALIDATION_FAILED");
    assert.equal(missingBody.details[0].field, "Idempotency-Key");
    assert.equal(
      await prisma.user.count({
        where: { normalizedEmail: emailFor("missing-key") },
      }),
      0,
    );

    const invalid = await postJson(
      server,
      "auth/register/student",
      studentBody(emailFor("missing-key")),
      { idempotencyKey: "short", requestId: requestIdFor("short-key") },
    );

    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "VALIDATION_FAILED");
  });

  it("rejects invalid payloads before touching the database", async () => {
    const requestId = requestIdFor("validation");
    const response = await postJson(
      server,
      "auth/register/student",
      studentBody(emailFor("validation"), {
        password: "short",
        email: "not-an-email",
        grade: 13,
        guardianConsent: false,
        acceptedTerms: false,
      }),
      { idempotencyKey: keyFor("validation"), requestId },
    );
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.code, "VALIDATION_FAILED");
    assert.equal(body.requestId, requestId);
    assert.ok(body.details.length >= 4);

    const fields = body.details.map((issue) => issue.field);

    for (const field of [
      "email",
      "password",
      "grade",
      "guardianConsent",
      "acceptedTerms",
    ]) {
      assert.ok(fields.includes(field), `expected an issue for ${field}`);
    }

    // Field issues carry the field name only, never the submitted value.
    assert.doesNotMatch(JSON.stringify(body.details), /not-an-email/);

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId, action: "REGISTRATION_REJECTED" },
    });

    assert.equal(audit?.metadata.reason, "VALIDATION_FAILED");
    assert.ok(Array.isArray(audit?.metadata.fields));

    // A non-object body is refused by the same path.
    const raw = await postJson(server, "auth/register/parent", null, {
      idempotencyKey: keyFor("validation-raw"),
      requestId: requestIdFor("validation-raw"),
      rawBody: "\"just a string\"",
    });

    assert.equal(raw.status, 400);
    assert.equal((await raw.json()).code, "VALIDATION_FAILED");
  });


  it("binds the role to the route instead of the payload", async () => {
    const email = emailFor("role-field");
    const response = await postJson(
      server,
      "auth/register/student",
      { ...studentBody(email), role: "ADMIN" },
      {
        idempotencyKey: keyFor("role-field"),
        requestId: requestIdFor("role-field"),
      },
    );
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.code, "VALIDATION_FAILED");
    assert.ok(body.details.some((issue) => issue.field === "role"));
    assert.equal(await prisma.user.count({ where: { normalizedEmail: email } }), 0);
  });

  it("rejects a teacher subject that is not in the published contract", async () => {
    const response = await postJson(
      server,
      "auth/register/teacher",
      teacherBody(emailFor("teacher-subject"), {
        subjects: ["mathematics", "astrology"],
      }),
      {
        idempotencyKey: keyFor("teacher-subject"),
        requestId: requestIdFor("teacher-subject"),
      },
    );
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.code, "VALIDATION_FAILED");
    assert.ok(body.details.some((issue) => issue.field === "subjects"));
  });

  it("answers an unknown registration role with the shared 404 envelope", async () => {
    const response = await postJson(
      server,
      "auth/register/admin",
      { email: emailFor("admin") },
      { idempotencyKey: keyFor("admin"), requestId: requestIdFor("admin") },
    );
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.equal(body.code, "NOT_FOUND");
    assert.equal(body.requestId, requestIdFor("admin"));
  });
});


describe("registration throttling", { skip: skipReason }, () => {
  const tag = `regtest-throttle-${randomUUID()}`;
  let server;
  let prisma;

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
    await prisma.$connect();
    await cleanup(prisma, tag);
    // A tiny bucket keeps the test fast: two attempts per window.
    server = await startApi({ points: 2 });
  });

  after(async () => {
    try {
      if (prisma) {
        await cleanup(prisma, tag);
      }
    } finally {
      await prisma?.$disconnect();

      if (server) {
        await stopApi(server);
      }
    }
  });

  it("blocks the third attempt from one client with 429 and Retry-After", async () => {
    const attempts = [];

    for (const index of [1, 2]) {
      const response = await postJson(
        server,
        "auth/register/parent",
        parentBody(`${tag}-${index}@${EMAIL_DOMAIN}`),
        {
          idempotencyKey: `${tag}-key-${index}`,
          requestId: `${tag}-req-${index}`,
        },
      );

      attempts.push(response.status);
    }

    assert.deepEqual(attempts, [201, 201]);

    const blockedRequestId = `${tag}-req-3`;
    const blocked = await postJson(
      server,
      "auth/register/parent",
      parentBody(`${tag}-3@${EMAIL_DOMAIN}`),
      { idempotencyKey: `${tag}-key-3`, requestId: blockedRequestId },
    );
    const body = await blocked.json();

    assert.equal(blocked.status, 429);
    assert.equal(body.code, "RATE_LIMITED");
    assert.equal(body.requestId, blockedRequestId);
    assert.match(body.message, /Too many registration attempts/);

    const retryAfter = Number(blocked.headers.get("retry-after"));

    assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1);
    assert.ok(retryAfter <= 900);
    assert.equal(blocked.headers.get("x-request-id"), blockedRequestId);

    // The blocked attempt created nothing.
    assert.equal(
      await prisma.user.count({ where: { normalizedEmail: `${tag}-3@${EMAIL_DOMAIN}` } }),
      0,
    );

    const audit = await prisma.auditEvent.findFirst({
      where: { action: "REGISTRATION_RATE_LIMITED", requestId: { startsWith: tag } },
    });

    assert.ok(audit, "throttling must be audited");
    assert.equal(audit.metadata.throttleScope, "IP");
    assert.equal(audit.metadata.reason, "THROTTLE_QUOTA_EXHAUSTED");
    assert.doesNotMatch(JSON.stringify(audit.metadata), new RegExp(EMAIL_DOMAIN));

    // The block is stored in the bucket, not derived from the refused request:
    // a fresh key and a fresh address from the same client are refused too.
    // Buckets are per role route, so this reuses the parent route.
    const again = await postJson(
      server,
      "auth/register/parent",
      parentBody(`${tag}-5@${EMAIL_DOMAIN}`),
      { idempotencyKey: `${tag}-key-5`, requestId: `${tag}-req-5` },
    );

    assert.equal(again.status, 429);
    assert.equal(
      await prisma.user.count({
        where: { normalizedEmail: `${tag}-5@${EMAIL_DOMAIN}` },
      }),
      0,
    );
  });
});


