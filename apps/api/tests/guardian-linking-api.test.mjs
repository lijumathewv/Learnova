// Integration tests for Phase 4.2.5.1: guardian-link invitations, the single-use
// challenge, relationship lifecycle and consent capture.
//
// Like the Phase 4.2.5 suite, this boots the real Nest application (`tsx
// src/main.ts`, the same entry point as `pnpm dev`) against a disposable local
// database and drives it over HTTP, so every claim is exercised end to end: live
// session -> account eligibility -> database roles -> permissions -> invitation
// ownership -> challenge claim -> relationship state -> consent -> audit.
//
// Two things are fixtures rather than API calls, because this phase deliberately does
// not implement them:
//
// 1. an *independently verified* relationship (no guardian-verification mechanism has
//    been approved, so the API can only produce PENDING / PENDING_REVIEW);
// 2. consent-policy approval, which is supplied to a second API instance as the
//    operator configuration `GUARDIAN_CONSENT_POLICY_VERSIONS` - the default
//    deployment has none, and consent capture must fail closed there.
//
// The suite self-skips without TEST_DATABASE_URL and refuses a non-local host. Set
// REQUIRE_DATABASE_TESTS=1 (CI does) to turn that skip into a hard failure.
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
import { AUTHORIZATION_ROUTES } from "@learnpassport/contracts";

const { PrismaClient } = prismaModule;
const { hash: argonHash } = argon2;

const API_DIR = fileURLToPath(new URL("../", import.meta.url));
const TSX_CLI = resolve(API_DIR, "node_modules", "tsx", "dist", "cli.mjs");
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const STARTUP_TIMEOUT_MS = 45_000;

const EMAIL_DOMAIN = "guardian-link-test.example";
const PASSWORD = "correct-horse-battery-42";
const ACCESS_TOKEN_SECRET = "guardian-link-integration-secret-0123456789ab";
const AUDIT_SECRET = "guardian-link-integration-audit-secret";
const ALLOWED_ORIGIN = "http://localhost:3000";

/** Client-facing copy asserted verbatim, because the wording is part of the contract. */
const FORBIDDEN_MESSAGE = "You do not have permission to perform this action.";
const NOT_FOUND_MESSAGE = "The requested resource was not found.";
const VALIDATION_MESSAGE = "Some details are not valid. Please check the highlighted fields.";
const CHALLENGE_INVALID_MESSAGE =
  "This invitation code is not valid. Ask your parent or guardian for a new one.";
const CHALLENGE_EXPIRED_MESSAGE =
  "This invitation code has expired. Ask your parent or guardian for a new one.";
const CHALLENGE_USED_MESSAGE = "This invitation code has already been used.";
const CONSENT_UNAVAILABLE_MESSAGE =
  "Consent cannot be recorded yet because the approved consent policy is not configured.";
const REQUEST_RATE_LIMITED_MESSAGE =
  "Too many invitation requests. Please wait before trying again.";

/** Exactly the keys each endpoint may return. Anything extra is a leak. */
const INVITATION_KEYS = [
  "accepted",
  "challenge",
  "linkRequestId",
  "message",
  "requestedAt",
  "status",
];
const INVITATION_STATUS_KEYS = [
  "expiresAt",
  "linkRequestId",
  "relationshipStatus",
  "requestedAt",
  "status",
  "verificationStatus",
];
const CONTROL_CONFIRMED_KEYS = [
  "guardianshipVerified",
  "message",
  "relationship",
  "status",
];
const CONSENT_GRANTED_KEYS = ["policyVersion", "purpose", "recordedAt", "status"];
const CONSENT_REVOKED_KEYS = ["purpose", "revokedAt", "status"];
const LINK_REVOKED_KEYS = ["revokedAt", "status"];

/** Values that must never appear in a response body or an audit row. */
const SECRET_MARKERS = [
  "passwordHash",
  "normalizedEmail",
  "ipHash",
  "refreshToken",
  "accessToken",
  "challengeHash",
];

const DENIED_ACTION = "AUTHORIZATION_DENIED";
const CHALLENGE_BYTES = 32;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const APPROVED_POLICY_VERSION = "2026-01";
const UNKNOWN_POLICY_VERSION = "2025-99";
const CONSENT_PURPOSE = "ACCOUNT_CREATION";
const OTHER_PURPOSE = "TEACHER_BOOKING";
const TEACHER_INTRODUCTION = "I teach mathematics to middle and high school students.";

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
    `Guardian-link API tests are required but cannot run: ${skipReason}. ` +
      "Point TEST_DATABASE_URL at a disposable local or CI database and apply " +
      "migrations with `pnpm --filter @learnpassport/db db:deploy` first.",
  );
}

/**
 * A Redis store is only meaningfully exercised when one is configured. With
 * REQUIRE_REDIS_TESTS=1 a missing URL is a failure rather than a silent downgrade to
 * the in-process store, which would make the "distributed" claim untested.
 */
if (
  process.env.REQUIRE_REDIS_TESTS === "1" &&
  skipReason === false &&
  !process.env.AUTH_TEST_REDIS_URL
) {
  throw new Error(
    "REQUIRE_REDIS_TESTS=1 is set but AUTH_TEST_REDIS_URL is empty, so the " +
      "Redis-backed guardian throttle could not be verified.",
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
 * Environment for the application under test.
 *
 * Every `GUARDIAN_*` value inherited from the developer's shell is removed first, so
 * a local `.env` cannot change the posture these assertions describe. In particular
 * `GUARDIAN_CONSENT_POLICY_VERSIONS` stays empty unless a test asks for it: the
 * default deployment must have no approved consent policy.
 */
function apiEnv(port, overrides = {}) {
  const env = { ...process.env };

  for (const key of Object.keys(env)) {
    if (key.startsWith("GUARDIAN_")) {
      delete env[key];
    }
  }

  Object.assign(env, {
    NODE_ENV: "test",
    API_PORT: String(port),
    DATABASE_URL: TEST_DATABASE_URL,
    REGISTRATION_RATE_LIMIT_STORE: "memory",
    AUTH_ACCESS_TOKEN_SECRET: ACCESS_TOKEN_SECRET,
    AUTH_RATE_LIMIT_STORE: "memory",
    GUARDIAN_RATE_LIMIT_STORE: "memory",
    AUDIT_IP_HASH_SECRET: AUDIT_SECRET,
    TRUST_PROXY_HOPS: "0",
    AI_GATEWAY_BASE_URL: "http://127.0.0.1:20129/v1",
    AI_GATEWAY_API_KEY: "unit-test-not-real",
    AI_TUTOR_MODEL: "learnpassport-tutor",
    AUTH_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    AUTH_COOKIE_SECURE: "false",
    ...overrides,
  });

  // `API_ENV_FILE` is honoured even under NODE_ENV=test.
  if (!("API_ENV_FILE" in overrides)) {
    delete env.API_ENV_FILE;
  }

  return env;
}

/**
 * Starts the API on a free port and waits for the liveness probe.
 *
 * `requestIdTag` prefixes every `X-Request-Id` the client sends, which is what makes
 * the audit rows of this run attributable and cleanable.
 */
async function startApi(overrides = {}, requestIdTag = "guardiantest") {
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
 * Minimal native-client HTTP client: bearer token, no cookies, one request id per
 * call. That is both the mobile transport and the transport that proves these routes
 * work without the CSRF machinery.
 */
function createClient(server, token) {
  async function request(method, path, config = {}) {
    const headers = { ...(config.headers ?? {}) };
    const requestId = headers["x-request-id"] ?? server.nextRequestId();

    headers["x-request-id"] = requestId;

    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    if (config.body !== undefined) {
      headers["content-type"] = "application/json";
    }

    const response = await fetch(`${server.baseUrl}/${path}`, {
      method,
      headers,
      body: config.body === undefined ? undefined : JSON.stringify(config.body),
      redirect: "manual",
    });

    const text = await response.text();
    let body = null;

    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }

    return { status: response.status, body, text, headers: response.headers, requestId };
  }

  return {
    request,
    get: (path, config) => request("GET", path, config),
    post: (path, body, config) => request("POST", path, { ...config, body }),
    delete: (path, config) => request("DELETE", path, config),
  };
}

/** Signs in as a native client and returns a ready-to-use authenticated client. */
async function signIn(server, email) {
  const anonymous = createClient(server);
  const response = await anonymous.post("auth/login", {
    email,
    password: PASSWORD,
    clientType: "MOBILE",
  });

  assert.equal(response.status, 200, `sign-in failed for ${email}: ${response.text}`);
  assert.ok(response.body?.tokens?.accessToken, "a mobile login must return an access token");

  return {
    token: response.body.tokens.accessToken,
    sessionId: response.body.session.id,
    userId: response.body.user.id,
    client: createClient(server, response.body.tokens.accessToken),
  };
}

function assertErrorBody(response, status, code, message) {
  assert.equal(response.status, status, `unexpected status: ${response.text}`);
  assert.equal(response.body?.code, code, `unexpected error code: ${response.text}`);
  assert.equal(response.body?.message, message, `unexpected error message: ${response.text}`);
  assert.equal(typeof response.body?.requestId, "string");
}

function assertSortedKeys(value, expected, label) {
  assert.deepEqual(
    Object.keys(value).sort(),
    [...expected].sort(),
    `${label} has an unexpected key set: ${JSON.stringify(value)}`,
  );
}

function assertNoSecretMarkers(text, label) {
  for (const marker of SECRET_MARKERS) {
    assert.equal(text.includes(marker), false, `${label} leaked ${marker}`);
  }
}

function digest(secret) {
  return createHash("sha256").update(secret).digest("hex");
}

/** A well-formed secret this suite generates itself (the API only ever returns one). */
function generateSecret() {
  return createHash("sha256")
    .update(randomUUID())
    .digest("base64url")
    .slice(0, 43);
}

/** Issues an invitation and returns the secret, asserting the response shape. */
async function openInvitation(client, body = {}) {
  const response = await client.post("guardian-links/requests", body);

  assert.equal(response.status, 201, `invitation creation failed: ${response.text}`);
  assertSortedKeys(response.body, INVITATION_KEYS, "invitation response");
  assert.equal(response.body.accepted, true);
  assert.equal(response.body.status, "PENDING");
  assert.equal(CHALLENGE_PATTERN.test(response.body.challenge.value), true);
  assert.equal(
    response.body.challenge.value.length,
    Math.ceil((CHALLENGE_BYTES * 4) / 3),
    "the secret must carry 256 bits of entropy",
  );

  return {
    linkRequestId: response.body.linkRequestId,
    secret: response.body.challenge.value,
    expiresAt: response.body.challenge.expiresAt,
    response,
  };
}

/** Redeems a secret the way a student client does. */
function redeem(client, secret, idempotencyKey = `redeem-${randomUUID()}`) {
  return client.post(
    "guardian-links/challenges/consume",
    { challenge: secret },
    { headers: { "idempotency-key": idempotencyKey } },
  );
}


/**
 * One fixture account with the credential, role rows and verification state the
 * authorization layer reads. `roles` is an array so a multi-role account is an
 * ordinary fixture rather than a special case.
 */
async function createUser(prisma, { email, roles = ["STUDENT"], status = "ACTIVE" }) {
  const passwordHash = await argonHash(PASSWORD, {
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
      displayName: "Guardian Link Test Person",
      status,
      emailVerifiedAt: status === "ACTIVE" || status === "SUSPENDED" ? new Date() : null,
      disabledAt: status === "DISABLED" ? new Date() : null,
      credential: { create: { passwordHash, version: 1, passwordChangedAt: new Date() } },
      roles: { create: roles.map((role) => ({ role })) },
    },
    select: { id: true, email: true },
  });
}

function addStudentProfile(prisma, userId, options = {}) {
  const { grade = 9, preferredLanguage = "english" } = options;

  return prisma.studentProfile.create({
    data: { userId, grade, preferredLanguage },
    select: { id: true },
  });
}

function addParentProfile(prisma, userId) {
  return prisma.parentProfile.create({ data: { userId }, select: { id: true } });
}

async function addTeacherProfile(prisma, userId) {
  const subjects = await prisma.subject.findMany({
    where: { code: { in: ["mathematics"] } },
    select: { id: true },
  });

  assert.equal(subjects.length, 1, "the subject catalogue must be seeded by migration");

  return prisma.teacherProfile.create({
    data: {
      userId,
      introduction: TEACHER_INTRODUCTION,
      yearsOfExperience: 4,
      subjects: { create: subjects.map((subject) => ({ subjectId: subject.id })) },
      classes: { create: [{ grade: 9 }] },
      languages: { create: [{ languageCode: "english" }] },
    },
    select: { id: true },
  });
}

/**
 * Creates a relationship in one of the three states the API distinguishes.
 *
 * `ACTIVE` requires `verificationStatus = VERIFIED` and a `verifiedAt` timestamp - the
 * database CHECK refuses anything else - so a verified link cannot be faked by
 * omitting the audit trail.
 */
function linkGuardian(prisma, { parentProfileId, studentProfileId, state = "ACTIVE" }) {
  const now = new Date();
  const states = {
    ACTIVE: {
      status: "ACTIVE",
      verificationStatus: "VERIFIED",
      verifiedAt: now,
      revokedAt: null,
    },
    PENDING: {
      status: "PENDING",
      verificationStatus: "PENDING_REVIEW",
      verifiedAt: null,
      revokedAt: null,
    },
    REVOKED: {
      status: "REVOKED",
      verificationStatus: "VERIFIED",
      verifiedAt: now,
      revokedAt: now,
    },
  };

  return prisma.guardianStudentRelationship.create({
    data: { parentProfileId, studentProfileId, ...states[state] },
    select: { id: true, status: true },
  });
}

function recordConsent(
  prisma,
  { relationshipId, studentProfileId, status = "GRANTED", purpose = CONSENT_PURPOSE },
) {
  const now = new Date();

  return prisma.guardianConsentRecord.create({
    data: {
      guardianRelationshipId: relationshipId,
      studentProfileId,
      purpose,
      policyVersion: APPROVED_POLICY_VERSION,
      status,
      recordedAt: now,
      revokedAt: status === "REVOKED" ? now : null,
    },
    select: { id: true },
  });
}

/**
 * Writes an invitation row directly.
 *
 * Used for cases the API refuses to produce on purpose: an already expired secret and
 * an already cancelled one. The digest - never the secret - is what lands in the
 * database, exactly as the API does it.
 */
async function seedInvitation(
  prisma,
  { parentProfileId, requestedByUserId, secret, expiresAt, status = "PENDING" },
) {
  return prisma.guardianLinkRequest.create({
    data: {
      parentProfileId,
      requestedByUserId,
      challengeHash: digest(secret),
      challengeExpiresAt: expiresAt,
      status,
      ...(status === "CANCELLED" ? { cancelledAt: new Date() } : {}),
    },
    select: { id: true },
  });
}

function auditRows(prisma, requestId) {
  return prisma.auditEvent.findMany({
    where: { requestId },
    select: { action: true, actorUserId: true, subjectUserId: true, metadata: true },
  });
}

function denialRows(prisma, requestId) {
  return prisma.auditEvent.findMany({
    where: { requestId, action: DENIED_ACTION },
    select: { action: true, metadata: true },
  });
}


/**
 * Removes everything this run created.
 *
 * Order matters: an invitation row can reference a relationship, consent rows
 * reference a relationship with `ON DELETE RESTRICT`, and a provisioned ADMIN row
 * references its grantor with `ON DELETE RESTRICT`. Every later assertion is made
 * against the ids collected here, so a missed table shows up as a residue failure
 * instead of silent growth of the test database.
 */
async function cleanup(prisma, tag) {
  const users = await prisma.user.findMany({
    where: { normalizedEmail: { startsWith: tag } },
    select: {
      id: true,
      parentProfile: { select: { id: true } },
      studentProfile: { select: { id: true } },
    },
  });

  const userIds = users.map((user) => user.id);
  const parentProfileIds = users.map((user) => user.parentProfile?.id).filter(Boolean);
  const studentProfileIds = users.map((user) => user.studentProfile?.id).filter(Boolean);

  const invitations = userIds.length
    ? await prisma.guardianLinkRequest.findMany({
        where: { requestedByUserId: { in: userIds } },
        select: { id: true },
      })
    : [];
  const linkRequestIds = invitations.map((invitation) => invitation.id);

  if (linkRequestIds.length > 0) {
    await prisma.guardianLinkRequest.deleteMany({ where: { id: { in: linkRequestIds } } });
  }

  let relationshipIds = [];
  let consentIds = [];

  if (parentProfileIds.length > 0 || studentProfileIds.length > 0) {
    const relationships = await prisma.guardianStudentRelationship.findMany({
      where: {
        OR: [
          { parentProfileId: { in: parentProfileIds } },
          { studentProfileId: { in: studentProfileIds } },
        ],
      },
      select: { id: true },
    });

    relationshipIds = relationships.map((relationship) => relationship.id);

    if (relationshipIds.length > 0) {
      const consents = await prisma.guardianConsentRecord.findMany({
        where: {
          OR: [
            { guardianRelationshipId: { in: relationshipIds } },
            { studentProfileId: { in: studentProfileIds } },
          ],
        },
        select: { id: true },
      });

      consentIds = consents.map((consent) => consent.id);

      await prisma.guardianConsentRecord.deleteMany({ where: { id: { in: consentIds } } });
      await prisma.guardianStudentRelationship.deleteMany({
        where: { id: { in: relationshipIds } },
      });
    }
  }

  const idempotencyScopes = userIds.map((userId) => `guardian.challenge.consume.${userId}`);

  if (idempotencyScopes.length > 0) {
    await prisma.idempotencyKey.deleteMany({
      where: { scope: { in: idempotencyScopes } },
    });
  }

  if (userIds.length > 0) {
    await prisma.auditEvent.deleteMany({
      where: { OR: [{ actorUserId: { in: userIds } }, { subjectUserId: { in: userIds } }] },
    });

    await prisma.userRole.deleteMany({ where: { grantedByUserId: { in: userIds } } });

    // Sessions, refresh tokens, credentials, roles and profiles cascade here.
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }

  await prisma.auditEvent.deleteMany({ where: { requestId: { startsWith: tag } } });

  return { userIds, relationshipIds, consentIds, linkRequestIds, idempotencyScopes };
}

/**
 * Fails the suite when a fixture row survived, so a regression in `cleanup` shows up
 * as a red test instead of slow growth of the test database.
 */
async function assertNoResidue(prisma, tag, removed) {
  const [users, auditEvents, relationships, consents, sessions, invitations, idempotency] =
    await Promise.all([
      prisma.user.count({ where: { normalizedEmail: { startsWith: tag } } }),
      prisma.auditEvent.count({ where: { requestId: { startsWith: tag } } }),
      prisma.guardianStudentRelationship.count({
        where: { id: { in: removed.relationshipIds } },
      }),
      prisma.guardianConsentRecord.count({ where: { id: { in: removed.consentIds } } }),
      prisma.authSession.count({ where: { userId: { in: removed.userIds } } }),
      prisma.guardianLinkRequest.count({ where: { id: { in: removed.linkRequestIds } } }),
      prisma.idempotencyKey.count({ where: { scope: { in: removed.idempotencyScopes } } }),
    ]);

  assert.deepEqual(
    { users, auditEvents, relationships, consents, sessions, invitations, idempotency },
    {
      users: 0,
      auditEvents: 0,
      relationships: 0,
      consents: 0,
      sessions: 0,
      invitations: 0,
      idempotency: 0,
    },
    `fixture rows remain for ${tag}`,
  );
}


describe("guardian links, consent capture and relationship lifecycle", { skip: skipReason }, () => {
  const tag = `guardian4251-${randomUUID().slice(0, 8)}`;
  const emailFor = (label) => `${tag}-${label}@${EMAIL_DOMAIN}`;

  let server;
  /** Second instance: the only one that has an approved consent policy configured. */
  let policyServer;
  let prisma;

  /** Stable ids so a test can assert against the rows it depends on. */
  const people = {};
  const actors = {};
  /** Seeded relationships this suite reads and revokes. */
  const links = {};

  let removed = {
    userIds: [],
    relationshipIds: [],
    consentIds: [],
    linkRequestIds: [],
    idempotencyScopes: [],
  };

  before(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });

    server = await startApi(
      {
        // This suite makes far more than a production-shaped handful of requests, so
        // the counters are raised here; the rate-limit behaviour itself is asserted
        // against a separate, tightly configured instance below.
        GUARDIAN_REQUEST_POINTS: "500",
        GUARDIAN_REQUEST_IP_POINTS: "1000",
        GUARDIAN_CHALLENGE_POINTS: "500",
        GUARDIAN_CHALLENGE_IP_POINTS: "1000",
      },
      `${tag}-a`,
    );
    // Operators, not this phase, decide which consent policy versions are approved.
    policyServer = await startApi(
      {
        GUARDIAN_CONSENT_POLICY_VERSIONS: APPROVED_POLICY_VERSION,
        GUARDIAN_REQUEST_POINTS: "500",
        GUARDIAN_REQUEST_IP_POINTS: "1000",
        GUARDIAN_CHALLENGE_POINTS: "500",
        GUARDIAN_CHALLENGE_IP_POINTS: "1000",
      },
      `${tag}-b`,
    );

    people.parent1 = await createUser(prisma, { email: emailFor("parent-1"), roles: ["PARENT"] });
    people.parentProfile1 = await addParentProfile(prisma, people.parent1.id);

    people.parent2 = await createUser(prisma, { email: emailFor("parent-2"), roles: ["PARENT"] });
    people.parentProfile2 = await addParentProfile(prisma, people.parent2.id);

    people.student1 = await createUser(prisma, {
      email: emailFor("student-1"),
      roles: ["STUDENT"],
    });
    people.studentProfile1 = await addStudentProfile(prisma, people.student1.id, { grade: 8 });

    people.student2 = await createUser(prisma, {
      email: emailFor("student-2"),
      roles: ["STUDENT"],
    });
    people.studentProfile2 = await addStudentProfile(prisma, people.student2.id, { grade: 10 });

    people.teacher = await createUser(prisma, {
      email: emailFor("teacher-1"),
      roles: ["TEACHER"],
    });
    await addTeacherProfile(prisma, people.teacher.id);

    people.suspended = await createUser(prisma, {
      email: emailFor("parent-suspended"),
      roles: ["PARENT"],
    });
    await addParentProfile(prisma, people.suspended.id);

    people.disabled = await createUser(prisma, {
      email: emailFor("parent-disabled"),
      roles: ["PARENT"],
    });
    await addParentProfile(prisma, people.disabled.id);

    people.revokedRole = await createUser(prisma, {
      email: emailFor("parent-role-revoked"),
      roles: ["PARENT"],
    });
    await addParentProfile(prisma, people.revokedRole.id);

    /** No role at all: every protected route must refuse this account. */
    people.roleless = await createUser(prisma, {
      email: emailFor("account-no-role"),
      roles: [],
    });

    /**
     * One account holding both roles, with both profiles.
     *
     * It can therefore open an invitation as a parent and redeem it as a student -
     * which must not become a link from the account to itself.
     */
    people.dualRole = await createUser(prisma, {
      email: emailFor("account-parent-and-student"),
      roles: ["PARENT", "STUDENT"],
    });
    people.dualParentProfile = await addParentProfile(prisma, people.dualRole.id);
    people.dualStudentProfile = await addStudentProfile(prisma, people.dualRole.id, {
      grade: 11,
    });

    /**
     * A parent↔child pair that is already active and independently verified.
     *
     * This phase cannot create one: there is no approved guardian-verification
     * mechanism, so the API only ever produces PENDING / PENDING_REVIEW. The row is
     * therefore seeded exactly as a back-office review would leave it - and the
     * database CHECK still requires `verificationStatus = VERIFIED` with a
     * `verifiedAt` timestamp for `ACTIVE`.
     */
    links.activeNoConsent = await linkGuardian(prisma, {
      parentProfileId: people.parentProfile2.id,
      studentProfileId: people.studentProfile1.id,
      state: "ACTIVE",
    });

    /** Same parent, second child: verified and consenting, revoked later in this run. */
    links.activeWithConsent = await linkGuardian(prisma, {
      parentProfileId: people.parentProfile2.id,
      studentProfileId: people.studentProfile2.id,
      state: "ACTIVE",
    });

    await recordConsent(prisma, {
      relationshipId: links.activeWithConsent.id,
      studentProfileId: people.studentProfile2.id,
    });

    // Sessions are opened while every account is still eligible, so a later state
    // change is what the request has to notice.
    actors.parent1 = await signIn(server, people.parent1.email);
    actors.parent2 = await signIn(server, people.parent2.email);
    actors.student1 = await signIn(server, people.student1.email);
    actors.student2 = await signIn(server, people.student2.email);
    actors.teacher = await signIn(server, people.teacher.email);
    actors.suspended = await signIn(server, people.suspended.email);
    actors.disabled = await signIn(server, people.disabled.email);
    actors.revokedRole = await signIn(server, people.revokedRole.email);
    actors.dualRole = await signIn(server, people.dualRole.email);
    actors.roleless = await signIn(server, people.roleless.email);

    await prisma.user.update({
      where: { id: people.suspended.id },
      data: { status: "SUSPENDED" },
    });
    await prisma.user.update({
      where: { id: people.disabled.id },
      data: { status: "DISABLED", disabledAt: new Date() },
    });
    await prisma.userRole.updateMany({
      where: { userId: people.revokedRole.id, role: "PARENT" },
      data: { revokedAt: new Date() },
    });

    // The same sessions, driven against the instance that has an approved consent
    // policy. Access tokens are signed with the same secret and sessions live in
    // PostgreSQL, so this is the same authenticated caller, not a second login.
    actors.parent1Policy = createClient(policyServer, actors.parent1.token);
    actors.parent2Policy = createClient(policyServer, actors.parent2.token);
  });

  after(async () => {
    await stopApi(policyServer);
    await stopApi(server);

    if (!prisma) {
      return;
    }

    removed = await cleanup(prisma, tag);
    await assertNoResidue(prisma, tag, removed);
    await prisma.$disconnect();
  });


  describe("invitation creation", () => {
    it("refuses an unauthenticated request", async () => {
      const anonymous = createClient(server);
      const response = await anonymous.post("guardian-links/requests", {});

      assertErrorBody(response, 401, "SESSION_INVALID", "Authentication is required.");
    });

    it("refuses a student and a teacher: invitation creation is a parent action", async () => {
      for (const actor of [actors.student1, actors.teacher]) {
        const response = await actor.client.post("guardian-links/requests", {});

        assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);
      }
    });

    it("opens a pending invitation, names no student and stores only a digest", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const rows = await prisma.guardianLinkRequest.findMany({
        where: { parentProfileId: people.parentProfile1.id },
        select: {
          id: true,
          status: true,
          parentProfileId: true,
          requestedByUserId: true,
          consumedByUserId: true,
          challengeHash: true,
          challengeExpiresAt: true,
          attempts: true,
          maxAttempts: true,
          consumedAt: true,
          cancelledAt: true,
          relationshipId: true,
          createdAt: true,
        },
      });

      assert.equal(rows.length, 1, "one invitation must exist");
      const [row] = rows;

      assert.equal(row.status, "PENDING");
      assert.equal(row.parentProfileId, people.parentProfile1.id);
      assert.equal(row.requestedByUserId, people.parent1.id);
      assert.equal(row.consumedByUserId, null);
      assert.equal(row.relationshipId, null);
      assert.equal(row.consumedAt, null);
      assert.equal(row.cancelledAt, null);
      assert.equal(row.attempts, 0);
      assert.ok(row.maxAttempts >= 1);
      assert.equal(row.createdAt.toISOString(), invitation.response.body.requestedAt);
      assert.equal(row.challengeExpiresAt.toISOString(), invitation.expiresAt);

      // Only the SHA-256 digest is stored, and the raw secret is nowhere in the row.
      assert.equal(row.challengeHash, digest(invitation.secret));
      assert.equal(/^[0-9a-f]{64}$/.test(row.challengeHash), true);
      assert.equal(JSON.stringify(row).includes(invitation.secret), false);

      // A linking request is not a relationship.
      assert.equal(
        await prisma.guardianStudentRelationship.count({
          where: { parentProfileId: people.parentProfile1.id },
        }),
        0,
      );

      // The response names no student and carries no account data.
      const serialized = JSON.stringify(invitation.response.body);

      for (const marker of ["studentId", "studentProfileId", "email", "displayName"]) {
        assert.equal(serialized.includes(marker), false, `the response exposed ${marker}`);
      }

      assertNoSecretMarkers(serialized, "the invitation response");

      const audit = await auditRows(prisma, invitation.response.requestId);

      assert.equal(audit.length, 1);
      assert.equal(audit[0].action, "GUARDIAN_LINK_REQUESTED");
      assert.equal(audit[0].metadata.requestStatus, "PENDING");
      assert.equal(JSON.stringify(audit[0]).includes(invitation.secret), false);

      removed.linkRequestIds.push(invitation.linkRequestId);
    });

    it("supersedes the previous invitation so only one secret is redeemable", async () => {
      const first = await openInvitation(actors.parent1.client);
      const second = await openInvitation(actors.parent1.client);

      const pending = await prisma.guardianLinkRequest.count({
        where: { parentProfileId: people.parentProfile1.id, status: "PENDING" },
      });

      assert.equal(pending, 1, "a parent must never hold two live invitations");
      assert.notEqual(first.secret, second.secret, "each invitation needs a fresh secret");

      const superseded = await prisma.guardianLinkRequest.findUnique({
        where: { id: first.linkRequestId },
        select: { status: true, cancelledAt: true },
      });

      assert.equal(superseded.status, "CANCELLED");
      assert.ok(superseded.cancelledAt);

      // The old code is dead: redemption answers exactly as an unknown code does.
      const replay = await redeem(actors.student1.client, first.secret);

      assertErrorBody(replay, 401, "TOKEN_INVALID", CHALLENGE_INVALID_MESSAGE);

      // A duplicate request therefore converges on one usable invitation instead of
      // leaving two attack surfaces, and the newest secret still works.
      const usable = await redeem(actors.student1.client, second.secret);

      assert.equal(usable.status, 200, usable.text);

      removed.linkRequestIds.push(first.linkRequestId, second.linkRequestId);
    });
  });


  describe("invitation ownership and enumeration", () => {
    it("answers 404 for another parent's invitation and for an unknown id", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const foreign = await actors.parent2.client.get(
        `guardian-links/requests/${invitation.linkRequestId}`,
      );
      const unknown = await actors.parent2.client.get(`guardian-links/requests/${randomUUID()}`);

      assertErrorBody(foreign, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);
      assertErrorBody(unknown, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);
      assert.deepEqual(
        { code: foreign.body.code, message: foreign.body.message },
        { code: unknown.body.code, message: unknown.body.message },
        "both answers must be identical",
      );

      const cancelled = await actors.parent2.client.delete(
        `guardian-links/requests/${invitation.linkRequestId}`,
      );

      assertErrorBody(cancelled, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);

      // The owner still sees it as pending, so the attempt changed nothing.
      const own = await actors.parent1.client.get(
        `guardian-links/requests/${invitation.linkRequestId}`,
      );

      assert.equal(own.status, 200, own.text);
      assertSortedKeys(own.body, INVITATION_STATUS_KEYS, "invitation status");
      assert.equal(own.body.status, "PENDING");
      assert.equal(own.body.relationshipStatus, null);
      assert.equal(JSON.stringify(own.body).includes(invitation.secret), false);

      removed.linkRequestIds.push(invitation.linkRequestId);
    });

    it("does not accept or echo a student identifier", async () => {
      // Two creates that differ only by the student-ish fields a client might send.
      // The responses must be structurally identical, or the endpoint would be an
      // oracle for "does this child have an account?".
      const withIdentifiers = await openInvitation(actors.parent1.client, {
        studentId: people.studentProfile1.id,
        studentEmail: people.student1.email,
        studentProfileId: people.studentProfile1.id,
      });
      const without = await openInvitation(actors.parent1.client, {});

      assert.deepEqual(
        Object.keys(withIdentifiers.response.body).sort(),
        Object.keys(without.response.body).sort(),
      );
      assert.equal(
        JSON.stringify(withIdentifiers.response.body).includes(people.student1.email),
        false,
      );
      assert.equal(
        JSON.stringify(withIdentifiers.response.body).includes(people.studentProfile1.id),
        false,
      );

      removed.linkRequestIds.push(withIdentifiers.linkRequestId, without.linkRequestId);
    });

    it("cancels an invitation, rejects its secret and is idempotent", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const cancelled = await actors.parent1.client.delete(
        `guardian-links/requests/${invitation.linkRequestId}`,
      );

      assert.equal(cancelled.status, 200, cancelled.text);
      assert.equal(cancelled.body.status, "CANCELLED");
      assert.equal(cancelled.body.linkRequestId, invitation.linkRequestId);
      assert.equal(typeof cancelled.body.cancelledAt, "string");

      const repeat = await actors.parent1.client.delete(
        `guardian-links/requests/${invitation.linkRequestId}`,
      );

      assert.equal(repeat.status, 200, repeat.text);
      assert.equal(repeat.body.cancelledAt, cancelled.body.cancelledAt);

      const response = await redeem(actors.student1.client, invitation.secret);

      assertErrorBody(response, 401, "TOKEN_INVALID", CHALLENGE_INVALID_MESSAGE);

      const audit = await auditRows(prisma, cancelled.requestId);

      assert.equal(
        audit.filter((row) => row.action === "GUARDIAN_LINK_REQUEST_CANCELLED").length,
        1,
      );

      removed.linkRequestIds.push(invitation.linkRequestId);
    });

    it("rejects a malformed invitation id and an unusable secret", async () => {
      const badId = await actors.parent1.client.get("guardian-links/requests/not-a-uuid");

      assertErrorBody(badId, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);

      const badSecret = await redeem(actors.student1.client, "too-short");

      assertErrorBody(badSecret, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      assert.equal(badSecret.body.details[0].field, "challenge");

      // A well-formed but unknown secret is indistinguishable from an expired one in
      // shape: one generic 401 with a fixed message.
      const unknown = await redeem(actors.student1.client, generateSecret());

      assertErrorBody(unknown, 401, "TOKEN_INVALID", CHALLENGE_INVALID_MESSAGE);
    });
  });


  describe("challenge redemption", () => {
    it("refuses redemption by a parent or a teacher", async () => {
      const invitation = await openInvitation(actors.parent1.client);

      for (const actor of [actors.parent1, actors.teacher]) {
        const response = await redeem(actor.client, invitation.secret);

        assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);
      }

      removed.linkRequestIds.push(invitation.linkRequestId);
    });

    it("requires an Idempotency-Key", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const response = await actors.student1.client.post("guardian-links/challenges/consume", {
        challenge: invitation.secret,
      });

      assertErrorBody(response, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      assert.equal(response.body.details[0].field, "Idempotency-Key");

      removed.linkRequestIds.push(invitation.linkRequestId);
    });

    it("rejects an expired secret with its own error, not the generic one", async () => {
      const secret = generateSecret();

      await seedInvitation(prisma, {
        parentProfileId: people.parentProfile2.id,
        requestedByUserId: people.parent2.id,
        secret,
        expiresAt: new Date(Date.now() - 60_000),
      });

      const response = await redeem(actors.student1.client, secret);

      assertErrorBody(response, 401, "TOKEN_EXPIRED", CHALLENGE_EXPIRED_MESSAGE);
    });

    it("confirms control only: the link stays pending verification and grants nothing", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const response = await redeem(actors.student1.client, invitation.secret);

      assert.equal(response.status, 200, response.text);
      assertSortedKeys(response.body, CONTROL_CONFIRMED_KEYS, "control confirmation");
      assert.equal(response.body.status, "CONTROL_CONFIRMED");
      assert.equal(
        response.body.guardianshipVerified,
        false,
        "no approved verification mechanism exists, so guardianship cannot be claimed",
      );
      assert.deepEqual(response.body.relationship, {
        relationshipStatus: "PENDING",
        verificationStatus: "PENDING_REVIEW",
      });

      const relationship = await prisma.guardianStudentRelationship.findUnique({
        where: {
          parentProfileId_studentProfileId: {
            parentProfileId: people.parentProfile1.id,
            studentProfileId: people.studentProfile1.id,
          },
        },
        select: {
          id: true,
          status: true,
          verificationStatus: true,
          verifiedAt: true,
          revokedAt: true,
          verificationEvidenceRef: true,
        },
      });

      assert.equal(relationship.status, "PENDING");
      assert.equal(relationship.verificationStatus, "PENDING_REVIEW");
      assert.equal(relationship.verifiedAt, null, "no verification event may be fabricated");
      assert.equal(relationship.revokedAt, null);
      assert.equal(relationship.verificationEvidenceRef, null);

      const consumed = await prisma.guardianLinkRequest.findUnique({
        where: { id: invitation.linkRequestId },
        select: { status: true, consumedAt: true, consumedByUserId: true, relationshipId: true },
      });

      assert.equal(consumed.status, "CONSUMED");
      assert.ok(consumed.consumedAt);
      assert.equal(consumed.consumedByUserId, people.student1.id);
      assert.equal(consumed.relationshipId, relationship.id);

      // A pending link grants nothing: not a listing, not a profile, not consent.
      const list = await actors.parent1.client.get("parents/me/students");

      assert.equal(list.status, 200, list.text);
      assert.deepEqual(list.body.students, [], "a pending link must not be listed");

      const profile = await actors.parent1.client.get(
        `parents/me/students/${people.studentProfile1.id}`,
      );

      assertErrorBody(profile, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const consent = await actors.parent1.client.post(
        `parents/me/students/${people.studentProfile1.id}/consents`,
        { purpose: CONSENT_PURPOSE, policyVersion: APPROVED_POLICY_VERSION, granted: true },
      );

      assertErrorBody(consent, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      // The parent sees that the code was used, and nothing about who used it.
      const status = await actors.parent1.client.get(
        `guardian-links/requests/${invitation.linkRequestId}`,
      );

      assert.equal(status.status, 200, status.text);
      assert.equal(status.body.status, "CONSUMED");
      assert.equal(status.body.relationshipStatus, "PENDING");
      assert.equal(status.body.verificationStatus, "PENDING_REVIEW");
      assert.equal(JSON.stringify(status.body).includes(people.studentProfile1.id), false);

      const audit = await auditRows(prisma, response.requestId);

      assert.equal(audit.length, 1);
      assert.equal(audit[0].action, "GUARDIAN_LINK_CHALLENGE_CONSUMED");
      assert.equal(audit[0].metadata.relationshipStatus, "PENDING");
      assert.equal(audit[0].metadata.guardianshipVerified, false);
      assert.equal(JSON.stringify(audit[0]).includes(invitation.secret), false);

      removed.linkRequestIds.push(invitation.linkRequestId);
    });

    it("rejects a replayed secret", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const first = await redeem(actors.student1.client, invitation.secret);

      assert.equal(first.status, 200, first.text);

      const replay = await redeem(actors.student1.client, invitation.secret);

      assertErrorBody(replay, 401, "TOKEN_ALREADY_CONSUMED", CHALLENGE_USED_MESSAGE);

      removed.linkRequestIds.push(invitation.linkRequestId);
    });

    it("refuses a dual-role account redeeming its own invitation", async () => {
      const invitation = await openInvitation(actors.dualRole.client);
      const response = await redeem(actors.dualRole.client, invitation.secret);

      // The same non-disclosing answer as an unknown digest: a self-link is never
      // created, and the attempt does not burn the secret for the child it was meant
      // for.
      assertErrorBody(response, 401, "TOKEN_INVALID", CHALLENGE_INVALID_MESSAGE);

      assert.equal(
        await prisma.guardianStudentRelationship.count({
          where: {
            parentProfileId: people.dualParentProfile.id,
            studentProfileId: people.dualStudentProfile.id,
          },
        }),
        0,
        "a self-link must never be created",
      );

      // Retrying the same secret still reaches the single-use claim, not a used code.
      const retried = await redeem(actors.student1.client, invitation.secret);

      assert.equal(retried.status, 200, retried.text);

      removed.linkRequestIds.push(invitation.linkRequestId);
    });
  });


  describe("redemption idempotency and concurrency", () => {
    it("replays a stored response instead of consuming twice", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const key = `replay-${randomUUID()}`;
      const first = await redeem(actors.student1.client, invitation.secret, key);

      assert.equal(first.status, 200, first.text);

      const replay = await redeem(actors.student1.client, invitation.secret, key);

      assert.equal(replay.status, 200, replay.text);
      assert.deepEqual(replay.body, first.body, "a replay must return the stored body");

      // Same key, different payload: the client reused a key by mistake.
      const otherInvitation = await openInvitation(actors.parent1.client);
      const reused = await redeem(actors.student1.client, otherInvitation.secret, key);

      assertErrorBody(
        reused,
        409,
        "IDEMPOTENCY_CONFLICT",
        "This Idempotency-Key was already used for a different invitation attempt.",
      );

      // The ledger scope is the *caller's* id, so another student sending the same key
      // gets their own answer instead of the first student's stored response.
      const otherStudent = await redeem(actors.student2.client, invitation.secret, key);

      assertErrorBody(otherStudent, 401, "TOKEN_ALREADY_CONSUMED", CHALLENGE_USED_MESSAGE);

      removed.linkRequestIds.push(invitation.linkRequestId, otherInvitation.linkRequestId);
    });

    it("lets exactly one of several concurrent redemptions win", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const attempts = await Promise.all(
        Array.from({ length: 5 }, () => redeem(actors.student1.client, invitation.secret)),
      );

      const winners = attempts.filter((response) => response.status === 200);
      const losers = attempts.filter((response) => response.status === 401);

      assert.equal(winners.length, 1, "exactly one redemption may commit");
      assert.equal(losers.length, 4);
      for (const loser of losers) {
        assert.equal(loser.body.code, "TOKEN_ALREADY_CONSUMED");
      }

      const consumers = (
        await Promise.all(attempts.map((attempt) => auditRows(prisma, attempt.requestId)))
      ).flat().filter((row) => row.action === "GUARDIAN_LINK_CHALLENGE_CONSUMED");

      assert.equal(consumers.length, 1, "losing attempts must not write an audit row");

      const relationshipCount = await prisma.guardianStudentRelationship.count({
        where: {
          parentProfileId: people.parentProfile1.id,
          studentProfileId: people.studentProfile1.id,
        },
      });

      assert.equal(relationshipCount, 1, "concurrency must not create a duplicate link");

      removed.linkRequestIds.push(invitation.linkRequestId);
    });

    it("does not reactivate a revoked link", async () => {
      const revoked = await linkGuardian(prisma, {
        parentProfileId: people.parentProfile1.id,
        studentProfileId: people.studentProfile2.id,
        state: "REVOKED",
      });
      const before = await prisma.guardianStudentRelationship.findUnique({
        where: { id: revoked.id },
        select: { revokedAt: true },
      });

      const invitation = await openInvitation(actors.parent1.client);
      const response = await redeem(actors.student2.client, invitation.secret);

      assert.equal(response.status, 200, response.text);
      assert.equal(response.body.guardianshipVerified, false);
      assert.equal(response.body.relationship.relationshipStatus, "REVOKED");

      const after = await prisma.guardianStudentRelationship.findUnique({
        where: { id: revoked.id },
        select: { status: true, verificationStatus: true, revokedAt: true, verifiedAt: true },
      });

      assert.equal(after.status, "REVOKED");
      assert.equal(after.revokedAt.toISOString(), before.revokedAt.toISOString());
      assert.equal(after.verifiedAt !== null, true, "the earlier verification stays on record");

      // The revoked link still grants nothing.
      const profile = await actors.parent1.client.get(
        `parents/me/students/${people.studentProfile2.id}`,
      );

      assertErrorBody(profile, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      removed.linkRequestIds.push(invitation.linkRequestId);
      removed.relationshipIds.push(revoked.id);
    });
  });


  describe("consent capture", () => {
    const path = () => `parents/me/students/${people.studentProfile1.id}/consents`;
    const approvedBody = {
      purpose: CONSENT_PURPOSE,
      policyVersion: APPROVED_POLICY_VERSION,
      granted: true,
    };

    it("fails closed while no approved consent policy is configured", async () => {
      const response = await actors.parent2.client.post(path(), approvedBody);

      assertErrorBody(response, 503, "SERVICE_UNAVAILABLE", CONSENT_UNAVAILABLE_MESSAGE);
      assert.equal(
        await prisma.guardianConsentRecord.count({
          where: { guardianRelationshipId: links.activeNoConsent.id },
        }),
        0,
        "nothing may be recorded without an approved policy",
      );

      const denials = await denialRows(prisma, response.requestId);

      assert.equal(denials.length, 1);
      assert.equal(denials[0].metadata.denialReason, "CONSENT_POLICY_UNAVAILABLE");
      assert.equal(denials[0].metadata.consentPurpose, CONSENT_PURPOSE);
    });

    it("requires an explicit grant and refuses server-owned fields", async () => {
      const forged = [
        { purpose: CONSENT_PURPOSE, policyVersion: APPROVED_POLICY_VERSION },
        { purpose: CONSENT_PURPOSE, policyVersion: APPROVED_POLICY_VERSION, granted: false },
        { purpose: CONSENT_PURPOSE, policyVersion: APPROVED_POLICY_VERSION, granted: "true" },
        { ...approvedBody, status: "GRANTED" },
        { ...approvedBody, recordedByUserId: people.parent2.id },
        { ...approvedBody, studentProfileId: people.studentProfile1.id },
        { ...approvedBody, relationshipId: links.activeNoConsent.id },
      ];

      for (const body of forged) {
        const response = await actors.parent2Policy.post(path(), body);

        assertErrorBody(response, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      }

      assert.equal(
        await prisma.guardianConsentRecord.count({
          where: { guardianRelationshipId: links.activeNoConsent.id },
        }),
        0,
      );
    });

    it("rejects a purpose or policy version outside the contract", async () => {
      const unknownPurpose = await actors.parent2Policy.post(path(), {
        ...approvedBody,
        purpose: "MARKETING",
      });

      assertErrorBody(unknownPurpose, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      assert.equal(unknownPurpose.body.details[0].field, "purpose");

      const unknownVersion = await actors.parent2Policy.post(path(), {
        ...approvedBody,
        policyVersion: UNKNOWN_POLICY_VERSION,
      });

      assertErrorBody(unknownVersion, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      assert.deepEqual(unknownVersion.body.details, [
        { field: "policyVersion", message: "Send an approved consent policy version." },
      ]);
    });
  });


  describe("consent records and withdrawal", () => {
    const path = () => `parents/me/students/${people.studentProfile1.id}/consents`;
    const approvedBody = {
      purpose: CONSENT_PURPOSE,
      policyVersion: APPROVED_POLICY_VERSION,
      granted: true,
    };

    it("records purpose-specific consent for the caller's own verified link", async () => {
      const first = await actors.parent2Policy.post(path(), approvedBody);

      assert.equal(first.status, 200, first.text);
      assertSortedKeys(first.body, CONSENT_GRANTED_KEYS, "consent grant");
      assert.equal(first.body.purpose, CONSENT_PURPOSE);
      assert.equal(first.body.status, "GRANTED");
      assert.equal(first.body.policyVersion, APPROVED_POLICY_VERSION);

      const second = await actors.parent2Policy.post(path(), {
        ...approvedBody,
        purpose: OTHER_PURPOSE,
      });

      assert.equal(second.status, 200, second.text);
      assert.equal(second.body.purpose, OTHER_PURPOSE);

      const rows = await prisma.guardianConsentRecord.findMany({
        where: { guardianRelationshipId: links.activeNoConsent.id },
        select: { purpose: true, status: true, policyVersion: true, recordedByUserId: true },
      });

      assert.deepEqual(
        rows.map((row) => row.purpose).sort(),
        [CONSENT_PURPOSE, OTHER_PURPOSE].sort(),
        "consent must be recorded per purpose",
      );
      assert.equal(rows.every((row) => row.status === "GRANTED"), true);
      assert.equal(rows.every((row) => row.policyVersion === APPROVED_POLICY_VERSION), true);
      assert.equal(rows.every((row) => row.recordedByUserId === people.parent2.id), true);

      // Gated access is now allowed for the granted purpose.
      const profile = await actors.parent2.client.get(
        `parents/me/students/${people.studentProfile1.id}`,
      );

      assert.equal(profile.status, 200, profile.text);

      const audit = await auditRows(prisma, first.requestId);

      assert.equal(audit.length, 1);
      assert.equal(audit[0].action, "GUARDIAN_CONSENT_RECORDED");
      assert.equal(audit[0].metadata.consentPurpose, CONSENT_PURPOSE);
      assert.equal(audit[0].metadata.policyVersion, APPROVED_POLICY_VERSION);
    });

    it("does not append a second row for a repeated grant", async () => {
      const before = await prisma.guardianConsentRecord.count({
        where: { guardianRelationshipId: links.activeNoConsent.id, purpose: CONSENT_PURPOSE },
      });
      const response = await actors.parent2Policy.post(path(), approvedBody);

      assert.equal(response.status, 200, response.text);
      assert.equal(
        await prisma.guardianConsentRecord.count({
          where: { guardianRelationshipId: links.activeNoConsent.id, purpose: CONSENT_PURPOSE },
        }),
        before,
      );
    });

    it("refuses consent on a pending link and on a link the caller does not own", async () => {
      // parent1's link with student1 is PENDING / PENDING_REVIEW.
      const pending = await actors.parent1Policy.post(
        `parents/me/students/${people.studentProfile1.id}/consents`,
        approvedBody,
      );

      assertErrorBody(pending, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const unknown = await actors.parent2Policy.post(
        `parents/me/students/${randomUUID()}/consents`,
        approvedBody,
      );

      assertErrorBody(unknown, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);
    });
  });


  describe("consent withdrawal", () => {
    const path = () => `parents/me/students/${people.studentProfile1.id}/consents`;

    it("denies gated access immediately and keeps the evidence row", async () => {
      const before = await prisma.guardianConsentRecord.findFirst({
        where: {
          guardianRelationshipId: links.activeNoConsent.id,
          purpose: CONSENT_PURPOSE,
          status: "GRANTED",
        },
        select: { id: true, recordedAt: true },
      });

      assert.ok(before, "the grant from the previous suite must exist");

      const withdrawn = await actors.parent2.client.delete(`${path()}/${CONSENT_PURPOSE}`);

      assert.equal(withdrawn.status, 200, withdrawn.text);
      assertSortedKeys(withdrawn.body, CONSENT_REVOKED_KEYS, "consent withdrawal");
      assert.equal(withdrawn.body.status, "REVOKED");
      assert.equal(withdrawn.body.purpose, CONSENT_PURPOSE);

      const stored = await prisma.guardianConsentRecord.findUnique({
        where: { id: before.id },
        select: { status: true, revokedAt: true, recordedAt: true, policyVersion: true },
      });

      assert.equal(stored.status, "REVOKED");
      assert.ok(stored.revokedAt, "the withdrawal must be timestamped");
      assert.equal(
        stored.recordedAt.toISOString(),
        before.recordedAt.toISOString(),
        "the original grant timestamp must be preserved",
      );
      assert.equal(stored.policyVersion, APPROVED_POLICY_VERSION);

      // The evidence row is kept, not deleted.
      assert.equal(
        await prisma.guardianConsentRecord.count({
          where: { guardianRelationshipId: links.activeNoConsent.id, purpose: CONSENT_PURPOSE },
        }),
        1,
      );

      // Access is denied on the very next request.
      const profile = await actors.parent2.client.get(
        `parents/me/students/${people.studentProfile1.id}`,
      );

      assertErrorBody(profile, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      // Only the still-granted purpose survives in the listing.
      const list = await actors.parent2.client.get("parents/me/students");

      assert.equal(list.status, 200, list.text);
      assert.deepEqual(list.body.students.map((student) => student.grantedConsentPurposes), [
        [OTHER_PURPOSE],
        [CONSENT_PURPOSE],
      ]);

      // Repeating the withdrawal is idempotent.
      const repeat = await actors.parent2.client.delete(`${path()}/${CONSENT_PURPOSE}`);

      assert.equal(repeat.status, 200, repeat.text);
      assert.equal(repeat.body.revokedAt, withdrawn.body.revokedAt);

      const audit = await auditRows(prisma, withdrawn.requestId);

      assert.equal(audit.length, 1);
      assert.equal(audit[0].action, "GUARDIAN_CONSENT_REVOKED");
      assert.equal(audit[0].metadata.consentStatus, "REVOKED");
    });

    it("refuses a withdrawal for consent that was never recorded", async () => {
      const missing = await actors.parent2.client.delete(`${path()}/AI_TUTORING`);

      assertErrorBody(missing, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);
    });

    it("refuses a withdrawal on a link the caller does not own, or an unknown purpose", async () => {
      // Withdrawing needs the caller's own relationship; a student id the caller has
      // no link with answers 404, exactly like an unknown id.
      const foreign = await actors.parent2.client.delete(
        `parents/me/students/${randomUUID()}/consents/${OTHER_PURPOSE}`,
      );

      assertErrorBody(foreign, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);

      const badPurpose = await actors.parent2.client.delete(`${path()}/marketing`);

      assertErrorBody(badPurpose, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
    });
  });


  describe("relationship revocation", () => {
    it("ends the parent's access immediately and keeps the child's account", async () => {
      const before = await actors.parent2.client.get(
        `parents/me/students/${people.studentProfile2.id}`,
      );

      assert.equal(before.status, 200, before.text);

      const revoked = await actors.parent2.client.delete(
        `parents/me/students/${people.studentProfile2.id}`,
      );

      assert.equal(revoked.status, 200, revoked.text);
      assertSortedKeys(revoked.body, LINK_REVOKED_KEYS, "link revocation");
      assert.equal(revoked.body.status, "REVOKED");

      const after = await actors.parent2.client.get(
        `parents/me/students/${people.studentProfile2.id}`,
      );

      assertErrorBody(after, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const list = await actors.parent2.client.get("parents/me/students");

      assert.equal(list.status, 200, list.text);
      assert.deepEqual(
        list.body.students.map((student) => student.studentProfileId),
        [people.studentProfile1.id],
        "a revoked link must disappear from the listing",
      );

      const row = await prisma.guardianStudentRelationship.findUnique({
        where: { id: links.activeWithConsent.id },
        select: {
          status: true,
          revokedAt: true,
          verificationStatus: true,
          verifiedAt: true,
          studentProfile: { select: { id: true, user: { select: { status: true } } } },
        },
      });

      assert.equal(row.status, "REVOKED");
      assert.ok(row.revokedAt);
      // The earlier verification is history, not something to erase.
      assert.equal(row.verificationStatus, "VERIFIED");
      assert.ok(row.verifiedAt);
      // The student's account is untouched.
      assert.equal(row.studentProfile.id, people.studentProfile2.id);
      assert.equal(row.studentProfile.user.status, "ACTIVE");

      const audit = await auditRows(prisma, revoked.requestId);

      assert.equal(audit.length, 1);
      assert.equal(audit[0].action, "GUARDIAN_LINK_REVOKED");
      assert.equal(audit[0].metadata.relationshipStatus, "REVOKED");
    });

    it("does not fabricate a consent withdrawal or touch unrelated links", async () => {
      const consents = await prisma.guardianConsentRecord.findMany({
        where: { guardianRelationshipId: links.activeWithConsent.id },
        select: { status: true, revokedAt: true },
      });

      assert.equal(consents.length, 1);
      assert.equal(consents[0].status, "GRANTED", "revocation must not withdraw consent");
      assert.equal(consents[0].revokedAt, null);

      // The other child's relationship is a separate row and keeps its own state.
      const sibling = await prisma.guardianStudentRelationship.findUnique({
        where: {
          parentProfileId_studentProfileId: {
            parentProfileId: people.parentProfile2.id,
            studentProfileId: people.studentProfile1.id,
          },
        },
        select: { status: true, verificationStatus: true, revokedAt: true },
      });

      assert.equal(sibling.status, "ACTIVE");
      assert.equal(sibling.verificationStatus, "VERIFIED");
      assert.equal(sibling.revokedAt, null);
    });

    it("is idempotent and revoked once", async () => {
      const first = await prisma.auditEvent.count({
        where: { action: "GUARDIAN_LINK_REVOKED", subjectUserId: people.parent2.id },
      });
      const response = await actors.parent2.client.delete(
        `parents/me/students/${people.studentProfile2.id}`,
      );

      assert.equal(response.status, 200, response.text);

      const second = await prisma.auditEvent.count({
        where: { action: "GUARDIAN_LINK_REVOKED", subjectUserId: people.parent2.id },
      });

      assert.equal(first, 1);
      assert.equal(second, 1, "a repeated revocation must not write another audit row");
    });

    it("lets a parent revoke their own pending link", async () => {
      const response = await actors.parent1.client.delete(
        `parents/me/students/${people.studentProfile1.id}`,
      );

      assert.equal(response.status, 200, response.text);
      assert.equal(response.body.status, "REVOKED");

      const row = await prisma.guardianStudentRelationship.findUnique({
        where: {
          parentProfileId_studentProfileId: {
            parentProfileId: people.parentProfile1.id,
            studentProfileId: people.studentProfile1.id,
          },
        },
        select: { status: true, revokedAt: true, verificationStatus: true, verifiedAt: true },
      });

      assert.equal(row.status, "REVOKED");
      assert.ok(row.revokedAt);
      // It was never verified, and revocation must not pretend it was.
      assert.equal(row.verificationStatus, "PENDING_REVIEW");
      assert.equal(row.verifiedAt, null);
    });

    it("answers 404 for a student the caller has no link with", async () => {
      const response = await actors.parent1.client.delete(
        `parents/me/students/${randomUUID()}`,
      );

      assertErrorBody(response, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);
    });

    it("refuses revocation by a student or a teacher", async () => {
      for (const actor of [actors.student1, actors.teacher]) {
        const response = await actor.client.delete(
          `parents/me/students/${people.studentProfile1.id}`,
        );

        assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);
      }
    });
  });


  describe("account eligibility", () => {
    it("refuses a suspended parent", async () => {
      const response = await actors.suspended.client.post("guardian-links/requests", {});

      assertErrorBody(
        response,
        403,
        "ACCOUNT_SUSPENDED",
        "This account is suspended. Contact support if you believe this is a mistake.",
      );
    });

    it("refuses a disabled parent", async () => {
      const response = await actors.disabled.client.post("guardian-links/requests", {});

      assertErrorBody(
        response,
        403,
        "ACCOUNT_DISABLED",
        "This account is disabled. Contact support if you believe this is a mistake.",
      );
    });

    it("refuses a parent whose role was revoked after sign-in", async () => {
      const response = await actors.revokedRole.client.post("guardian-links/requests", {});

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);
    });

    it("refuses a suspended student redeeming a secret", async () => {
      const invitation = await openInvitation(actors.parent1.client);

      await prisma.user.update({
        where: { id: people.student2.id },
        data: { status: "SUSPENDED" },
      });

      try {
        const response = await redeem(actors.student2.client, invitation.secret);

        assertErrorBody(
          response,
          403,
          "ACCOUNT_SUSPENDED",
          "This account is suspended. Contact support if you believe this is a mistake.",
        );
      } finally {
        await prisma.user.update({
          where: { id: people.student2.id },
          data: { status: "ACTIVE", emailVerifiedAt: new Date() },
        });
      }

      removed.linkRequestIds.push(invitation.linkRequestId);
    });
  });

  describe("rate limiting", () => {
    let limitedServer;
    let limitedClient;
    const redisUrl = process.env.AUTH_TEST_REDIS_URL;
    const skip = redisUrl ? false : "AUTH_TEST_REDIS_URL is not set";

    before(async () => {
      if (skip) {
        return;
      }

      limitedServer = await startApi(
        {
          GUARDIAN_RATE_LIMIT_STORE: "redis",
          REDIS_URL: redisUrl,
          GUARDIAN_REQUEST_POINTS: "2",
          GUARDIAN_REQUEST_IP_POINTS: "100",
        },
        tag,
      );
      limitedClient = createClient(limitedServer, actors.parent1.token);
    });

    after(async () => {
      await stopApi(limitedServer);
    });

    it("blocks invitation creation with 429 and a Retry-After header", { skip }, async () => {
      const first = await limitedClient.post("guardian-links/requests", {});
      const second = await limitedClient.post("guardian-links/requests", {});
      const third = await limitedClient.post("guardian-links/requests", {});

      assert.equal(first.status, 201, first.text);
      assert.equal(second.status, 201, second.text);
      assertErrorBody(third, 429, "RATE_LIMITED", REQUEST_RATE_LIMITED_MESSAGE);
      assert.equal(Number(third.headers.get("retry-after")) >= 1, true);

      // The throttle answers before any write, so the blocked attempt created nothing.
      const pending = await prisma.guardianLinkRequest.count({
        where: { parentProfileId: people.parentProfile1.id, status: "PENDING" },
      });

      assert.equal(pending, 1);
    });
  });


  describe("registry coverage and audit hygiene", () => {
    /** `AUTHORIZATION_ROUTES` paths include the API prefix; the client adds it. */
    const mountedPath = (path) =>
      path
        .replace(/^\/api\/v1\//, "")
        .replace(":studentId", randomUUID())
        .replace(":requestId", randomUUID())
        .replace(":purpose", "ACCOUNT_CREATION");

    it("declares the guardian-link routes and their idempotency expectation", () => {
      const byId = new Map(AUTHORIZATION_ROUTES.map((route) => [route.id, route]));

      for (const id of [
        "guardian-links.requests.create",
        "guardian-links.requests.read",
        "guardian-links.requests.cancel",
        "guardian-links.challenges.consume",
        "parents.me.students.revoke",
        "parents.me.students.consents.grant",
        "parents.me.students.consents.revoke",
      ]) {
        assert.ok(byId.has(id), `${id} is missing from AUTHORIZATION_ROUTES`);
      }

      // Redemption is the double-submit the ledger exists for; invitation creation is
      // deliberately outside it because its response is the only copy of the secret.
      assert.equal(byId.get("guardian-links.challenges.consume").idempotency, "REQUIRED");
      assert.equal(byId.get("guardian-links.requests.create").idempotency, "NONE");
      assert.equal(byId.get("guardian-links.requests.create").permission, "guardian:link:request");
      assert.equal(
        byId.get("guardian-links.challenges.consume").permission,
        "guardian:link:confirm",
      );
    });

    it("guards every registered route, including the new ones", async () => {
      for (const route of AUTHORIZATION_ROUTES) {
        const response = await actors.roleless.client.request(
          route.method,
          mountedPath(route.path),
        );

        assert.equal(
          response.status,
          403,
          `${route.id} (${route.method} ${route.path}) is not guarded: ${response.status} ${response.text}`,
        );
      }
    });

    it("requires a session on every registered route", async () => {
      for (const route of AUTHORIZATION_ROUTES) {
        const response = await createClient(server).request(route.method, mountedPath(route.path));

        assert.equal(
          response.status,
          401,
          `${route.id} answered ${response.status} without a session`,
        );
      }
    });

    it("keeps secrets, digests and student identifiers out of the audit trail", async () => {
      const users = await prisma.user.findMany({
        where: { normalizedEmail: { startsWith: tag } },
        select: { id: true },
      });
      const userIds = users.map((user) => user.id);
      const rows = await prisma.auditEvent.findMany({
        where: {
          OR: [{ actorUserId: { in: userIds } }, { subjectUserId: { in: userIds } }],
        },
        select: { action: true, metadata: true },
      });

      assert.ok(rows.length > 0, "this run must have written audit rows");

      const forbiddenKeys = [
        "challenge",
        "challengeHash",
        "token",
        "tokenHash",
        "passwordHash",
        "normalizedEmail",
        "ipHash",
        "refreshToken",
        "accessToken",
      ];
      const forbiddenValues = [
        ...SECRET_MARKERS,
        people.studentProfile1.id,
        people.studentProfile2.id,
        people.student1.email,
      ];

      for (const row of rows) {
        const metadata = row.metadata ?? {};

        for (const key of Object.keys(metadata)) {
          assert.equal(
            forbiddenKeys.includes(key),
            false,
            `${row.action} stored a ${key} field`,
          );
        }

        for (const value of Object.values(metadata)) {
          const serialized = JSON.stringify(value);

          assert.equal(
            /[A-Za-z0-9_-]{43}/.test(serialized),
            false,
            `${row.action} stored something shaped like an invitation secret`,
          );
          assert.equal(
            /[0-9a-f]{64}/.test(serialized),
            false,
            `${row.action} stored something shaped like a digest`,
          );
          assert.equal(
            serialized.includes("@"),
            false,
            `${row.action} stored an email address`,
          );

          for (const marker of forbiddenValues) {
            assert.equal(serialized.includes(marker), false, `${row.action} stored ${marker}`);
          }
        }
      }
    });

    it("never returns an invitation secret twice", async () => {
      const invitation = await openInvitation(actors.parent1.client);
      const again = await actors.parent1.client.get(
        `guardian-links/requests/${invitation.linkRequestId}`,
      );

      assert.equal(again.status, 200, again.text);
      assert.equal(again.text.includes(invitation.secret), false);
      assert.equal(again.body.challenge, undefined);
      assertNoSecretMarkers(again.text, "the invitation read");

      removed.linkRequestIds.push(invitation.linkRequestId);
    });
  });
});

