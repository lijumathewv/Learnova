// Integration tests for the Phase 4.2.5 authorization layer.
//
// The suite boots the real Nest application (`tsx src/main.ts`, the same entry
// point as `pnpm dev`) against the disposable local database and drives it over
// HTTP, so the whole pipeline is exercised end to end: live session -> account
// eligibility -> database-backed roles -> permissions -> resource ownership ->
// guardian relationship and consent -> audit. Nothing is stubbed, because the
// central claim of the phase is that identity authorization is decided by
// PostgreSQL on every request and never by the presented token.
//
// Fixtures are written with Prisma directly. Phase 4.2.5 ships no workflow that
// verifies a guardian link or records consent, so the rows a back-office job
// would own are created here instead - and every fixture account carries the
// run's tag so cleanup removes exactly what this file created.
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
import argon2 from "@node-rs/argon2";
import { AUTHORIZATION_ROUTES } from "@learnpassport/contracts";

const { PrismaClient } = prismaModule;
const { hash: argonHash } = argon2;

const API_DIR = fileURLToPath(new URL("../", import.meta.url));
const TSX_CLI = resolve(API_DIR, "node_modules", "tsx", "dist", "cli.mjs");
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const STARTUP_TIMEOUT_MS = 45_000;

const EMAIL_DOMAIN = "authorization-test.example";
const PASSWORD = "correct-horse-battery-42";
const ACCESS_TOKEN_SECRET = "authorization-integration-secret-0123456789ab";
const AUDIT_SECRET = "authorization-integration-audit-secret";
const ALLOWED_ORIGIN = "http://localhost:3000";

/**
 * Client-facing copy is asserted verbatim: the uniform denial body is a security
 * property (it must not distinguish role, permission, state or relationship
 * failures), so changing it has to be a deliberate, visible decision.
 */
const FORBIDDEN_MESSAGE = "You do not have permission to perform this action.";
const NOT_FOUND_MESSAGE = "The requested resource was not found.";
const VALIDATION_MESSAGE = "Some details are not valid. Please check the highlighted fields.";

/** Body keys each protected endpoint may return. Anything else is a leak. */
const STUDENT_PROFILE_KEYS = ["grade", "preferredLanguage", "studentProfileId", "updatedAt"];
const TEACHER_PROFILE_KEYS = [
  "approvalStatus",
  "classes",
  "introduction",
  "languages",
  "subjects",
  "teacherProfileId",
  "verificationStatus",
  "yearsOfExperience",
];
const PARENT_PROFILE_KEYS = ["parentProfileId", "verifiedGuardianLinks"];
const GUARDIAN_LINK_KEYS = [
  "grantedConsentPurposes",
  "relationshipStatus",
  "studentProfileId",
  "verificationStatus",
];
const LINKED_STUDENT_KEYS = ["displayName", "grade", "preferredLanguage", "studentProfileId"];
const AUDIT_EVENT_KEYS = [
  "action",
  "actorUserId",
  "createdAt",
  "id",
  "metadata",
  "requestId",
  "resourceId",
  "resourceType",
  "subjectUserId",
];

/** Values that must never reach a protected response body. */
const SECRET_MARKERS = [
  "passwordHash",
  "normalizedEmail",
  "ipHash",
  "refreshToken",
  "accessToken",
  "credentialVersion",
];

const DENIED_ACTION = "AUTHORIZATION_DENIED";
const CONSENT_PURPOSE = "ACCOUNT_CREATION";
const CONSENT_POLICY_VERSION = "2026-01";
const TEACHER_INTRODUCTION = "I teach mathematics to middle and high school students.";
const UPDATED_INTRODUCTION = "I teach mathematics and physics to classes six to twelve.";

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
    `Authorization API tests are required but cannot run: ${skipReason}. ` +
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
    AI_GATEWAY_BASE_URL: "http://127.0.0.1:20129/v1",
    AI_GATEWAY_API_KEY: "unit-test-not-real",
    AI_TUTOR_MODEL: "learnpassport-tutor",
    TRUST_PROXY_HOPS: "0",
    // Pinned so a developer's exported shell variables cannot change the posture
    // these assertions describe.
    AUTH_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    AUTH_COOKIE_SECURE: "false",
    ...overrides,
  };

  // `API_ENV_FILE` is honoured even under NODE_ENV=test, so an inherited path
  // would reconfigure the application under test.
  if (!("API_ENV_FILE" in overrides)) {
    delete env.API_ENV_FILE;
  }

  return env;
}

/**
 * Starts the API on a free port and waits for the liveness probe.
 *
 * Output is captured so a start-up crash (bad configuration, unreachable
 * database, unapplied migration) is reported instead of timing out silently.
 *
 * `requestIdTag` prefixes the `X-Request-Id` every client sends, which is what
 * makes an audit row written for this run attributable and cleanable.
 */
async function startApi(overrides = {}, requestIdTag = "authztest") {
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
 * Minimal native-client HTTP client.
 *
 * It sends `Authorization: Bearer` and no cookies, which is the transport a
 * mobile client uses. That matters twice: it proves the protected routes work
 * without the cookie/CSRF machinery, and it means a failure here cannot be
 * blamed on CSRF. Each call gets its own request id so the audit trail can be
 * asserted per request.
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
    patch: (path, body, config) => request("PATCH", path, { ...config, body }),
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

/**
 * One fixture account with the credential, role rows and verification state the
 * authorization layer reads. `roles` is an array so a multi-role account is an
 * ordinary fixture rather than a special case.
 *
 * `grantedBy` is required for ADMIN: a migration check constraint refuses an
 * ADMIN row unless it came from ADMIN_PROVISIONING and names a *different*
 * granting administrator, so the fixture cannot cut that corner either.
 */
async function createUser(prisma, { email, roles = ["STUDENT"], status = "ACTIVE", grantedBy }) {
  const passwordHash = await argonHash(PASSWORD, {
    algorithm: argon2.Algorithm.Argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });

  const roleRows = roles.map((role) =>
    role === "ADMIN"
      ? { role, source: "ADMIN_PROVISIONING", grantedByUserId: grantedBy }
      : { role },
  );

  if (roles.includes("ADMIN") && !grantedBy) {
    throw new Error("an ADMIN fixture needs the id of a different provisioning administrator");
  }

  return prisma.user.create({
    data: {
      email,
      normalizedEmail: email.trim().toLowerCase(),
      displayName: "Authorization Test Person",
      status,
      emailVerifiedAt: status === "ACTIVE" || status === "SUSPENDED" ? new Date() : null,
      disabledAt: status === "DISABLED" ? new Date() : null,
      credential: { create: { passwordHash, version: 1, passwordChangedAt: new Date() } },
      roles: { create: roleRows },
    },
    select: { id: true, email: true },
  });
}

async function addStudentProfile(prisma, userId, options = {}) {
  const { grade = 9, preferredLanguage = "english" } = options;

  return prisma.studentProfile.create({
    data: { userId, grade, preferredLanguage },
    select: { id: true },
  });
}

async function addParentProfile(prisma, userId) {
  return prisma.parentProfile.create({ data: { userId }, select: { id: true } });
}

async function addTeacherProfile(prisma, userId, options = {}) {
  const {
    subjectCodes = ["mathematics"],
    grades = [9, 10],
    languageCodes = ["english"],
    introduction = TEACHER_INTRODUCTION,
    yearsOfExperience = 4,
  } = options;

  const subjects = await prisma.subject.findMany({
    where: { code: { in: subjectCodes } },
    select: { id: true, code: true },
  });

  assert.equal(
    subjects.length,
    subjectCodes.length,
    "the subject catalogue must be seeded by the registration migration",
  );

  return prisma.teacherProfile.create({
    data: {
      userId,
      introduction,
      yearsOfExperience,
      subjects: { create: subjects.map((subject) => ({ subjectId: subject.id })) },
      classes: { create: grades.map((grade) => ({ grade })) },
      languages: { create: languageCodes.map((languageCode) => ({ languageCode })) },
    },
    select: { id: true },
  });
}

/**
 * Records one consent row.
 *
 * The schema has no expiry column (`GuardianConsentRecord` carries `recordedAt`
 * and `revokedAt` only), so "no longer granted" is expressed as a revoked row.
 * The contract keeps an optional `expiresAt` for a later retention policy; this
 * phase does not invent one.
 */
async function recordConsent(
  prisma,
  { relationshipId, studentProfileId, status = "GRANTED", purpose = CONSENT_PURPOSE },
) {
  const now = new Date();

  return prisma.guardianConsentRecord.create({
    data: {
      guardianRelationshipId: relationshipId,
      studentProfileId,
      purpose,
      policyVersion: CONSENT_POLICY_VERSION,
      status,
      recordedAt: now,
      revokedAt: status === "REVOKED" ? now : null,
    },
    select: { id: true },
  });
}

/**
 * Creates a guardian link in one of the three states the API distinguishes:
 * verified and active, still pending verification, or revoked.
 */
async function linkGuardian(prisma, { parentProfileId, studentProfileId, state = "ACTIVE" }) {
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
      verificationStatus: "UNVERIFIED",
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
    select: { id: true },
  });
}

async function denialRows(prisma, requestId) {
  return prisma.auditEvent.findMany({
    where: { requestId, action: DENIED_ACTION },
    select: {
      action: true,
      actorUserId: true,
      subjectUserId: true,
      resourceType: true,
      resourceId: true,
      metadata: true,
    },
  });
}

async function denialCount(prisma, requestId) {
  return prisma.auditEvent.count({ where: { requestId, action: DENIED_ACTION } });
}

/**
 * Removes every row this run created.
 *
 * Consents and relationships are deleted explicitly before the accounts: the
 * consent foreign key is `ON DELETE RESTRICT`, so relying on the cascade from
 * `StudentProfile` would fail as soon as a consent exists. Audit rows go before
 * the users because `AuditEvent.actorUserId`/`subjectUserId` are `ON DELETE SET
 * NULL`, which would otherwise leave unattributable rows behind.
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
    await prisma.guardianStudentRelationship.deleteMany({ where: { id: { in: relationshipIds } } });
  }

  if (userIds.length > 0) {
    await prisma.auditEvent.deleteMany({
      where: { OR: [{ actorUserId: { in: userIds } }, { subjectUserId: { in: userIds } }] },
    });

    // A provisioned ADMIN row references its grantor with `ON DELETE RESTRICT`,
    // so the grant has to go before the grantor account can.
    await prisma.userRole.deleteMany({ where: { grantedByUserId: { in: userIds } } });

    // Sessions, refresh tokens, credentials, roles and profiles cascade here.
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }

  await prisma.auditEvent.deleteMany({ where: { requestId: { startsWith: tag } } });

  return { userIds, relationshipIds, consentIds };
}

/**
 * Fails the suite when a fixture row survived, so a regression in `cleanup`
 * shows up as a red test instead of slow growth of the test database.
 */
async function assertNoResidue(prisma, tag, removed) {
  const [users, auditEvents, relationships, consents, sessions] = await Promise.all([
    prisma.user.count({ where: { normalizedEmail: { startsWith: tag } } }),
    prisma.auditEvent.count({ where: { requestId: { startsWith: tag } } }),
    prisma.guardianStudentRelationship.count({ where: { id: { in: removed.relationshipIds } } }),
    prisma.guardianConsentRecord.count({ where: { id: { in: removed.consentIds } } }),
    prisma.authSession.count({ where: { userId: { in: removed.userIds } } }),
  ]);

  assert.deepEqual(
    { users, auditEvents, relationships, consents, sessions },
    { users: 0, auditEvents: 0, relationships: 0, consents: 0, sessions: 0 },
    `fixture rows remain for ${tag}`,
  );
}

describe("protected routes and resource authorization", { skip: skipReason }, () => {
  const tag = `authztest-${randomUUID().slice(0, 8)}`;
  const emailFor = (label) => `${tag}-${label}@${EMAIL_DOMAIN}`;

  let server;
  let prisma;
  let removed = { userIds: [], relationshipIds: [], consentIds: [] };

  const actors = {};
  const children = {};

  // Behaviour, not throttling: this suite signs in a lot of fixture accounts
  // from one address, so the login buckets are widened as the auth suite does.
  const generousThrottle = {
    AUTH_LOGIN_POINTS: "5000",
    AUTH_LOGIN_IP_POINTS: "5000",
    AUTH_REFRESH_POINTS: "5000",
    AUTH_REFRESH_IP_POINTS: "5000",
  };

  /**
   * Creates one account with the requested role rows and profile rows, then
   * signs it in as a native client. Roles are written to `UserRole`, which is
   * the only source the guards read, so the token issued here does not need to
   * mention them.
   */
  async function seedActor(
    label,
    { roles = ["STUDENT"], status = "ACTIVE", student, parent, teacher, grantedBy } = {},
  ) {
    const account = await createUser(prisma, { email: emailFor(label), roles, status, grantedBy });
    const studentProfile = student ? await addStudentProfile(prisma, account.id, student) : null;
    const parentProfile = parent ? await addParentProfile(prisma, account.id) : null;
    const teacherProfile = teacher ? await addTeacherProfile(prisma, account.id, teacher) : null;
    const session = await signIn(server, account.email);

    return {
      id: account.id,
      email: account.email,
      studentProfileId: studentProfile?.id,
      parentProfileId: parentProfile?.id,
      teacherProfileId: teacherProfile?.id,
      token: session.token,
      sessionId: session.sessionId,
      client: session.client,
    };
  }

  /** A student that exists only as a resource other people may or may not read. */
  async function seedChild(label, profile = {}) {
    const account = await createUser(prisma, { email: emailFor(label) });
    const studentProfile = await addStudentProfile(prisma, account.id, profile);

    return { userId: account.id, email: account.email, profileId: studentProfile.id };
  }

  /**
   * One guardian link, optionally with consent in a given state.
   *
   * A revoked consent is modelled the way a revoke operation would leave the row:
   * the original grant is flipped to REVOKED with a timestamp, so the history is
   * intact and no grant is left standing.
   */
  async function seedLink(parentProfileId, studentProfileId, state, consent) {
    const relationship = await linkGuardian(prisma, { parentProfileId, studentProfileId, state });

    if (consent === "GRANTED") {
      await recordConsent(prisma, { relationshipId: relationship.id, studentProfileId });
    }

    if (consent === "REVOKED") {
      const granted = await recordConsent(prisma, {
        relationshipId: relationship.id,
        studentProfileId,
      });

      await prisma.guardianConsentRecord.update({
        where: { id: granted.id },
        data: { status: "REVOKED", revokedAt: new Date() },
      });
    }

    return relationship;
  }

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
    await prisma.$connect();
    // A previous crashed run may have left rows behind; the tag makes this safe.
    removed = await cleanup(prisma, tag);
    server = await startApi(generousThrottle, tag);

    assert.ok(
      (await prisma.subject.count()) > 0,
      "the subject catalogue must be seeded by the registration migration",
    );

    actors.student = await seedActor("student", {
      roles: ["STUDENT"],
      student: { grade: 9, preferredLanguage: "english" },
    });
    actors.teacher = await seedActor("teacher", { roles: ["TEACHER"], teacher: {} });
    actors.parent = await seedActor("parent", { roles: ["PARENT"], parent: true });
    // An ADMIN row must come from a different provisioning administrator, so the
    // fixture provisions one first and names it as the grantor.
    const provisioner = await createUser(prisma, { email: emailFor("provisioner"), roles: [] });
    actors.admin = await seedActor("admin", { roles: ["ADMIN"], grantedBy: provisioner.id });
    // No roles at all: proves every registry entry is mounted *and* guarded,
    // because each one has to refuse this account.
    actors.roleless = await seedActor("roleless", { roles: [] });
    // Dedicated writers, so a PATCH in one test cannot change what another reads.
    actors.editableStudent = await seedActor("editable-student", {
      roles: ["STUDENT"],
      student: { grade: 8, preferredLanguage: "english" },
    });
    actors.editableTeacher = await seedActor("editable-teacher", {
      roles: ["TEACHER"],
      teacher: {},
    });
    actors.multiRole = await seedActor("multi-role", {
      roles: ["STUDENT", "PARENT"],
      student: { grade: 11, preferredLanguage: "tamil" },
      parent: true,
    });
    // Holds the role but not the profile row of that kind.
    actors.withoutStudentProfile = await seedActor("no-student-profile", { roles: ["STUDENT"] });
    actors.withoutParentProfile = await seedActor("no-parent-profile", { roles: ["PARENT"] });
    actors.otherParent = await seedActor("other-parent", { roles: ["PARENT"], parent: true });

    // Students that exist only as resources: no session is issued for them,
    // because an authorization test never needs the subject to be signed in.
    children.consented = await seedChild("child-consented", { grade: 7 });
    children.unconsented = await seedChild("child-no-consent", { grade: 6 });
    children.revokedConsent = await seedChild("child-revoked-consent", { grade: 5 });
    children.pendingLink = await seedChild("child-pending-link", { grade: 4 });
    children.revokedLink = await seedChild("child-revoked-link", { grade: 3 });
    children.stranger = await seedChild("child-stranger", { grade: 10 });
    children.otherParentsChild = await seedChild("child-other-parent", { grade: 12 });

    // One link per state the decision logic distinguishes, all for the same
    // parent, so the list endpoint can be asserted against a known set.
    await seedLink(actors.parent.parentProfileId, children.consented.profileId, "ACTIVE", "GRANTED");
    await seedLink(actors.parent.parentProfileId, children.unconsented.profileId, "ACTIVE", null);
    await seedLink(
      actors.parent.parentProfileId,
      children.revokedConsent.profileId,
      "ACTIVE",
      "REVOKED",
    );
    await seedLink(actors.parent.parentProfileId, children.pendingLink.profileId, "PENDING", "GRANTED");
    await seedLink(actors.parent.parentProfileId, children.revokedLink.profileId, "REVOKED", "GRANTED");
    // A child of another family: linked and consented, but not to this parent.
    await seedLink(
      actors.otherParent.parentProfileId,
      children.otherParentsChild.profileId,
      "ACTIVE",
      "GRANTED",
    );
  });

  after(async () => {
    try {
      if (prisma) {
        // The ids have to come from this cleanup: the set captured in `before`
        // describes a *previous* run, so checking it would assert nothing.
        removed = await cleanup(prisma, tag);
        await assertNoResidue(prisma, tag, removed);
      }
    } finally {
      await prisma?.$disconnect();
      await stopApi(server);
    }
  });

  describe("session and account eligibility", () => {
    it("refuses a protected route without a session and records no denial", async () => {
      const client = createClient(server);
      const response = await client.get("students/me");

      assertErrorBody(response, 401, "SESSION_INVALID", "Authentication is required.");
      // An unauthenticated probe is answered by the session guard, not by the
      // authorization layer, so it must not become an audit row.
      assert.equal(await denialCount(prisma, response.requestId), 0);
    });

    it("refuses an Authorization header it cannot parse instead of falling back", async () => {
      const client = createClient(server, null);
      const response = await client.get("students/me", {
        headers: { authorization: "Token not-a-bearer-token" },
      });

      assertErrorBody(response, 401, "SESSION_INVALID", "Authentication is required.");
    });

    it("issues access tokens that carry no roles, permissions or account status", async () => {
      const [, payload] = actors.student.token.split(".");
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));

      // The token names a session and a user; every authorization fact is read
      // from the database on each request instead, so a stale token cannot
      // outlive a revoked role or a suspended account.
      for (const claim of ["roles", "permissions", "status", "accountStatus", "emailVerified"]) {
        assert.equal(claim in claims, false, `access token must not carry ${claim}`);
      }
    });

    it("refuses a suspended account", async () => {
      const actor = await seedActor("suspended", {
        roles: ["STUDENT"],
        student: { grade: 9, preferredLanguage: "english" },
      });

      await prisma.user.update({ where: { id: actor.id }, data: { status: "SUSPENDED" } });

      const response = await actor.client.get("students/me");

      assertErrorBody(
        response,
        403,
        "ACCOUNT_SUSPENDED",
        "This account is suspended. Contact support if you believe this is a mistake.",
      );
    });

    it("refuses a disabled account", async () => {
      const actor = await seedActor("disabled", {
        roles: ["STUDENT"],
        student: { grade: 9, preferredLanguage: "english" },
      });

      await prisma.user.update({
        where: { id: actor.id },
        data: { status: "DISABLED", disabledAt: new Date() },
      });

      const response = await actor.client.get("students/me");

      assertErrorBody(
        response,
        403,
        "ACCOUNT_DISABLED",
        "This account is disabled. Contact support if you believe this is a mistake.",
      );
    });

    it("treats an unverified account as ineligible even with valid consent", async () => {
      const actor = await seedActor("unverified", {
        roles: ["PARENT"],
        parent: true,
      });

      await seedLink(actor.parentProfileId, children.consented.profileId, "ACTIVE", "GRANTED");
      // The link and its consent are untouched: only the account's own email
      // verification is missing, and that alone must close the route. A database
      // check forbids ACTIVE without a verified address, so the account moves to
      // the pending state it would really be in. This is the "verification is not
      // consent, and consent is not verification" rule.
      await prisma.user.update({
        where: { id: actor.id },
        data: { status: "PENDING_VERIFICATION", emailVerifiedAt: null },
      });

      const response = await actor.client.get(
        `parents/me/students/${children.consented.profileId}`,
      );

      assertErrorBody(
        response,
        403,
        "EMAIL_NOT_VERIFIED",
        "Verify your email address before signing in. Check your inbox for the verification link.",
      );
    });

    it("refuses a session revoked after the token was issued", async () => {
      const actor = await seedActor("revoked-session", {
        roles: ["STUDENT"],
        student: { grade: 9, preferredLanguage: "english" },
      });

      await prisma.authSession.update({
        where: { id: actor.sessionId },
        data: { status: "REVOKED", revokedAt: new Date(), revokedReason: "USER_LOGOUT" },
      });

      const response = await actor.client.get("students/me");

      assertErrorBody(response, 401, "SESSION_INVALID", "Your session has ended. Sign in again.");
    });

    it("refuses a session whose credential version moved (password reset)", async () => {
      const actor = await seedActor("password-reset", {
        roles: ["STUDENT"],
        student: { grade: 9, preferredLanguage: "english" },
      });

      await prisma.userCredential.update({
        where: { userId: actor.id },
        data: { version: { increment: 1 }, passwordChangedAt: new Date() },
      });

      const response = await actor.client.get("students/me");

      assertErrorBody(response, 401, "SESSION_INVALID", "Your session has ended. Sign in again.");

      // The guard revokes the stale session lazily, so a retry cannot succeed
      // even before the token's own expiry.
      const session = await prisma.authSession.findUnique({
        where: { id: actor.sessionId },
        select: { status: true, revokedReason: true },
      });

      assert.deepEqual(session, { status: "REVOKED", revokedReason: "PASSWORD_CHANGED" });
    });

    it("applies a role revoked after sign-in on the next request", async () => {
      const actor = await seedActor("role-revoked", {
        roles: ["STUDENT"],
        student: { grade: 9, preferredLanguage: "english" },
      });

      // No new token is minted: the same token must stop working because the
      // role set is read from `UserRole` on every request.
      await prisma.userRole.updateMany({
        where: { userId: actor.id, role: "STUDENT" },
        data: { revokedAt: new Date() },
      });

      const response = await actor.client.get("students/me");

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);
      // A plain role mismatch on a self-service route is not audited, so a
      // caller cannot amplify writes into the append-only table by repeating it.
      assert.equal(await denialCount(prisma, response.requestId), 0);
    });

    it("applies a role granted after sign-in on the next request", async () => {
      const actor = await seedActor("role-granted", {
        roles: [],
        student: { grade: 10, preferredLanguage: "hindi" },
      });

      const before = await actor.client.get("students/me");

      assertErrorBody(before, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      await prisma.userRole.create({
        data: { userId: actor.id, role: "STUDENT", source: "SELF_REGISTRATION" },
      });

      const after = await actor.client.get("students/me");

      assert.equal(after.status, 200, after.text);
      assert.equal(after.body.profile.studentProfileId, actor.studentProfileId);
    });
  });

  describe("student self-service", () => {
    it("returns the caller's own profile and nothing else", async () => {
      const response = await actors.student.client.get("students/me");

      assert.equal(response.status, 200, response.text);
      assert.deepEqual(Object.keys(response.body), ["profile"]);
      assertSortedKeys(response.body.profile, STUDENT_PROFILE_KEYS, "student profile");
      assert.equal(response.body.profile.studentProfileId, actors.student.studentProfileId);
      assert.equal(response.body.profile.grade, 9);
      assert.equal(response.body.profile.preferredLanguage, "english");
      assert.match(response.body.profile.updatedAt, /^\d{4}-\d{2}-\d{2}T/);

      // No account data: not the id, not the address, not the credential.
      assertNoSecretMarkers(response.text, "student profile");
      assert.equal(response.text.includes(actors.student.email), false);
      assert.equal(response.text.includes(actors.student.id), false);
    });

    it("updates only the preferred language and returns the stored row", async () => {
      const response = await actors.editableStudent.client.patch("students/me", {
        preferredLanguage: "malayalam",
      });

      assert.equal(response.status, 200, response.text);
      assertSortedKeys(response.body.profile, STUDENT_PROFILE_KEYS, "updated student profile");
      assert.equal(response.body.profile.preferredLanguage, "malayalam");
      // Grade is not part of the update and must be untouched.
      assert.equal(response.body.profile.grade, 8);

      const stored = await prisma.studentProfile.findUnique({
        where: { id: actors.editableStudent.studentProfileId },
        select: { grade: true, preferredLanguage: true },
      });

      assert.deepEqual(stored, { grade: 8, preferredLanguage: "malayalam" });
    });

    it("refuses a field the endpoint does not own and leaves the row unchanged", async () => {
      const response = await actors.editableStudent.client.patch("students/me", {
        grade: 12,
        preferredLanguage: "malayalam",
      });

      assertErrorBody(response, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      assert.deepEqual(response.body.details, [
        { field: "grade", message: "This field cannot be changed by this endpoint." },
      ]);

      const stored = await prisma.studentProfile.findUnique({
        where: { id: actors.editableStudent.studentProfileId },
        select: { grade: true },
      });

      assert.equal(stored.grade, 8);
    });

    it("refuses a language the product does not support", async () => {
      const response = await actors.editableStudent.client.patch("students/me", {
        preferredLanguage: "klingon",
      });

      assertErrorBody(response, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      assert.deepEqual(response.body.details, [
        { field: "preferredLanguage", message: "Choose a supported learning language." },
      ]);
      // The rejected value is never echoed back.
      assert.equal(response.text.includes("klingon"), false);
    });
  });

  describe("teacher self-service", () => {
    it("returns the caller's own teaching profile with sorted catalogue values", async () => {
      const response = await actors.teacher.client.get("teachers/me");

      assert.equal(response.status, 200, response.text);
      assert.deepEqual(Object.keys(response.body), ["profile"]);
      assertSortedKeys(response.body.profile, TEACHER_PROFILE_KEYS, "teacher profile");
      assert.equal(response.body.profile.teacherProfileId, actors.teacher.teacherProfileId);
      assert.deepEqual(response.body.profile.subjects, ["mathematics"]);
      assert.deepEqual(response.body.profile.classes, [9, 10]);
      assert.deepEqual(response.body.profile.languages, ["english"]);

      // Verification and approval are review outcomes, not properties a teacher
      // can assert: a usable account is neither verified nor approved yet.
      assert.equal(response.body.profile.verificationStatus, "NOT_SUBMITTED");
      assert.equal(response.body.profile.approvalStatus, "NOT_APPROVED");

      assertNoSecretMarkers(response.text, "teacher profile");
      assert.equal(response.text.includes(actors.teacher.email), false);
    });

    it("updates the introduction and years of experience", async () => {
      const response = await actors.editableTeacher.client.patch("teachers/me", {
        introduction: UPDATED_INTRODUCTION,
        yearsOfExperience: 9,
      });

      assert.equal(response.status, 200, response.text);
      assertSortedKeys(response.body.profile, TEACHER_PROFILE_KEYS, "updated teacher profile");
      assert.equal(response.body.profile.introduction, UPDATED_INTRODUCTION);
      assert.equal(response.body.profile.yearsOfExperience, 9);

      const stored = await prisma.teacherProfile.findUnique({
        where: { id: actors.editableTeacher.teacherProfileId },
        select: { introduction: true, yearsOfExperience: true },
      });

      assert.deepEqual(stored, { introduction: UPDATED_INTRODUCTION, yearsOfExperience: 9 });
    });

    it("refuses a self-granted verification or approval status", async () => {
      const response = await actors.editableTeacher.client.patch("teachers/me", {
        verificationStatus: "VERIFIED",
        approvalStatus: "APPROVED",
      });

      assertErrorBody(response, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      assert.deepEqual(response.body.details, [
        { field: "verificationStatus", message: "This field cannot be changed by this endpoint." },
        { field: "approvalStatus", message: "This field cannot be changed by this endpoint." },
      ]);

      // Rejected fields are rejected, not ignored: the row still says NOT_SUBMITTED
      // and NOT_APPROVED after the attempt.
      const stored = await prisma.teacherProfile.findUnique({
        where: { id: actors.editableTeacher.teacherProfileId },
        select: { verificationStatus: true, approvalStatus: true },
      });

      assert.deepEqual(stored, { verificationStatus: "NOT_SUBMITTED", approvalStatus: "NOT_APPROVED" });
    });
  });

  describe("role isolation between the self-service routes", () => {
    it("refuses a parent on a student route without disclosing why", async () => {
      const response = await actors.parent.client.get("students/me");

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);
      // The body is identical to every other denial, so the caller cannot infer
      // that this route exists for students only.
      assert.equal(await denialCount(prisma, response.requestId), 0);
    });

    it("serves both self-service routes to an account holding both roles", async () => {
      const [studentResponse, parentResponse] = await Promise.all([
        actors.multiRole.client.get("students/me"),
        actors.multiRole.client.get("parents/me"),
      ]);

      assert.equal(studentResponse.status, 200, studentResponse.text);
      assert.equal(parentResponse.status, 200, parentResponse.text);
      // The union of the two role grants is used; neither endpoint sees the
      // other role's profile.
      assert.equal(studentResponse.body.profile.studentProfileId, actors.multiRole.studentProfileId);
      assert.equal(parentResponse.body.profile.parentProfileId, actors.multiRole.parentProfileId);
    });

    it("refuses a role holder who has no profile row of that kind", async () => {
      const response = await actors.withoutStudentProfile.client.get("students/me");

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const rows = await denialRows(prisma, response.requestId);

      assert.equal(rows.length, 1);
      assert.equal(rows[0].metadata.denialReason, "PROFILE_NOT_FOUND");
      assert.equal(rows[0].metadata.routeId, "students.me.read");
      assert.equal(rows[0].resourceType, "User");
      assert.equal(rows[0].resourceId, actors.withoutStudentProfile.id);
    });

    it("refuses a parent route to a parent-role account without a parent profile", async () => {
      const response = await actors.withoutParentProfile.client.get("parents/me");

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const rows = await denialRows(prisma, response.requestId);

      assert.equal(rows.length, 1);
      assert.equal(rows[0].metadata.denialReason, "PROFILE_NOT_FOUND");
      assert.equal(rows[0].metadata.routeId, "parents.me.read");
    });
  });

  describe("parent and guardian resource checks", () => {
    it("returns only the caller's own parent profile and a verified link count", async () => {
      const response = await actors.parent.client.get("parents/me");

      assert.equal(response.status, 200, response.text);
      assert.deepEqual(Object.keys(response.body), ["profile"]);
      assertSortedKeys(response.body.profile, PARENT_PROFILE_KEYS, "parent profile");
      assert.equal(response.body.profile.parentProfileId, actors.parent.parentProfileId);
      // Three links are ACTIVE and independently verified; the pending and the
      // revoked one are not counted.
      assert.equal(response.body.profile.verifiedGuardianLinks, 3);

      assertNoSecretMarkers(response.text, "parent profile");
      assert.equal(response.text.includes(actors.parent.email), false);
      assert.equal(response.text.includes(children.consented.email), false);
    });

    it("lists only verified, unrevoked links and their granted purposes", async () => {
      const response = await actors.parent.client.get("parents/me/students");

      assert.equal(response.status, 200, response.text);
      assert.deepEqual(Object.keys(response.body), ["students"]);

      const byStudentId = new Map(
        response.body.students.map((link) => [link.studentProfileId, link]),
      );

      // The pending link and the revoked link are absent: a pending request is
      // not permission to know that a student exists.
      assert.deepEqual(
        [...byStudentId.keys()].sort(),
        [
          children.consented.profileId,
          children.revokedConsent.profileId,
          children.unconsented.profileId,
        ].sort(),
      );

      for (const link of response.body.students) {
        assertSortedKeys(link, GUARDIAN_LINK_KEYS, "guardian link");
        assert.equal(link.relationshipStatus, "ACTIVE");
        assert.equal(link.verificationStatus, "VERIFIED");
      }

      assert.deepEqual(byStudentId.get(children.consented.profileId).grantedConsentPurposes, [
        CONSENT_PURPOSE,
      ]);
      // A revoked grant and an absent grant both read as "nothing granted".
      assert.deepEqual(byStudentId.get(children.revokedConsent.profileId).grantedConsentPurposes, []);
      assert.deepEqual(byStudentId.get(children.unconsented.profileId).grantedConsentPurposes, []);

      // No child detail, no account detail and no consent evidence reference.
      for (const child of Object.values(children)) {
        assert.equal(response.text.includes(child.email), false);
        assert.equal(response.text.includes(child.userId), false);
      }
    });

    it("returns the limited view of a linked, consenting student", async () => {
      const response = await actors.parent.client.get(
        `parents/me/students/${children.consented.profileId}`,
      );

      assert.equal(response.status, 200, response.text);
      assert.deepEqual(Object.keys(response.body), ["student"]);
      assertSortedKeys(response.body.student, LINKED_STUDENT_KEYS, "linked student");
      assert.deepEqual(response.body.student, {
        studentProfileId: children.consented.profileId,
        displayName: "Authorization Test Person",
        grade: 7,
        preferredLanguage: "english",
      });

      // The guardian view deliberately stops at what a parent needs to recognise
      // their own child: no address, no account id, no credential, no consent id.
      assert.equal(response.text.includes(children.consented.email), false);
      assert.equal(response.text.includes(children.consented.userId), false);
      assertNoSecretMarkers(response.text, "linked student");
    });

    it("refuses a linked student with no recorded consent", async () => {
      const response = await actors.parent.client.get(
        `parents/me/students/${children.unconsented.profileId}`,
      );

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const rows = await denialRows(prisma, response.requestId);

      assert.equal(rows.length, 1);
      assert.equal(rows[0].metadata.denialReason, "CONSENT_REQUIRED");
      // The purpose is part of the fixed vocabulary and is safe to store; the
      // student id the caller asked for is not.
      assert.equal(rows[0].metadata.consentPurpose, CONSENT_PURPOSE);
      assert.equal(rows[0].metadata.routeId, "parents.me.students.read");
    });

    it("refuses a linked student whose consent was revoked", async () => {
      const response = await actors.parent.client.get(
        `parents/me/students/${children.revokedConsent.profileId}`,
      );

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const rows = await denialRows(prisma, response.requestId);

      assert.equal(rows.length, 1);
      assert.equal(rows[0].metadata.denialReason, "CONSENT_REQUIRED");
    });

    it("refuses a link that is still pending verification, even with consent", async () => {
      const response = await actors.parent.client.get(
        `parents/me/students/${children.pendingLink.profileId}`,
      );

      // 403 rather than 404: the caller does have a relationship, it is just not
      // usable yet. The consent row exists and is deliberately not enough.
      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const rows = await denialRows(prisma, response.requestId);

      assert.equal(rows.length, 1);
      assert.equal(rows[0].metadata.denialReason, "RELATIONSHIP_NOT_ACTIVE");
    });

    it("refuses a revoked link, even with consent still on file", async () => {
      const response = await actors.parent.client.get(
        `parents/me/students/${children.revokedLink.profileId}`,
      );

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const rows = await denialRows(prisma, response.requestId);

      assert.equal(rows.length, 1);
      assert.equal(rows[0].metadata.denialReason, "RELATIONSHIP_NOT_ACTIVE");
    });

    it("cannot tell an unlinked student apart from an unknown id (IDOR)", async () => {
      const unlinked = await actors.parent.client.get(
        `parents/me/students/${children.stranger.profileId}`,
      );
      const unknown = await actors.parent.client.get(`parents/me/students/${randomUUID()}`);

      // Same status, same code, same message: the endpoint cannot be used to
      // discover which student ids exist.
      assertErrorBody(unlinked, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);
      assertErrorBody(unknown, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);
      assert.deepEqual(
        { ...unlinked.body, requestId: undefined },
        { ...unknown.body, requestId: undefined },
      );

      for (const response of [unlinked, unknown]) {
        const rows = await denialRows(prisma, response.requestId);

        assert.equal(rows.length, 1);
        assert.equal(rows[0].metadata.denialReason, "NOT_LINKED");
        assert.equal(rows[0].resourceId, actors.parent.id);
      }
    });

    it("refuses a student id that is not a UUID without writing an audit row", async () => {
      const response = await actors.parent.client.get("parents/me/students/not-a-uuid");

      assertErrorBody(response, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
      assert.deepEqual(response.body.details, [
        { field: "studentId", message: "Student id must be a UUID." },
      ]);
      assert.equal(response.text.includes("not-a-uuid"), false);
      // A malformed id is not a resource attempt, so it is not audited.
      assert.equal(await denialCount(prisma, response.requestId), 0);
    });

    it("refuses another parent's linked child with the same not-found body", async () => {
      const response = await actors.parent.client.get(
        `parents/me/students/${children.otherParentsChild.profileId}`,
      );

      assertErrorBody(response, 404, "NOT_FOUND", NOT_FOUND_MESSAGE);

      const rows = await denialRows(prisma, response.requestId);

      assert.equal(rows.length, 1);
      assert.equal(rows[0].metadata.denialReason, "NOT_LINKED");
      // The audit row names the caller, never the child that was probed.
      assert.equal(rows[0].resourceId, actors.parent.id);
      assert.equal(JSON.stringify(rows[0].metadata).includes(children.otherParentsChild.profileId), false);
    });
  });

  describe("administrative audit read", () => {
    /**
     * Mirrors the serializer's redaction rule: identifier-shaped keys and short
     * scalar values. The trail also holds login and lifecycle events, so this
     * asserts the shape an administrator may see rather than one action's keys.
     */
    const METADATA_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

    it("returns a redacted, newest-first page for an administrator", async () => {
      const response = await actors.admin.client.get("admin/audit-events?limit=25");

      assert.equal(response.status, 200, response.text);
      assert.deepEqual(Object.keys(response.body), ["events"]);
      assert.ok(response.body.events.length > 0, "the audit trail should already hold events");

      for (const event of response.body.events) {
        assertSortedKeys(event, AUDIT_EVENT_KEYS, "audit event");
        assert.match(event.createdAt, /^\d{4}-\d{2}-\d{2}T/);

        if (event.metadata) {
          for (const [key, value] of Object.entries(event.metadata)) {
            assert.match(key, METADATA_KEY_PATTERN, `unexpected metadata key ${key}`);
            assert.ok(
              typeof value === "number" ||
                typeof value === "boolean" ||
                (typeof value === "string" && value.length <= 64),
              `metadata ${key} must be a short scalar, got ${JSON.stringify(value)}`,
            );
          }
        }
      }

      const timestamps = response.body.events.map((event) => Date.parse(event.createdAt));

      assert.deepEqual(
        timestamps,
        [...timestamps].sort((left, right) => right - left),
        "events must be ordered newest first",
      );

      // Nothing the serializer refuses to expose may appear in the payload.
      for (const marker of ["ipHash", "@", "passwordHash", "refreshToken"]) {
        for (const event of response.body.events) {
          assert.equal(
            JSON.stringify(event.metadata ?? {}).includes(marker),
            false,
            `audit metadata exposed ${marker}`,
          );
        }
      }
    });

    it("honours a limit inside the contract bounds", async () => {
      const single = await actors.admin.client.get("admin/audit-events?limit=1");

      assert.equal(single.status, 200, single.text);
      assert.equal(single.body.events.length, 1);
    });

    it("refuses a limit outside the contract bounds", async () => {
      for (const limit of ["0", "101", "abc", "-5"]) {
        const response = await actors.admin.client.get(`admin/audit-events?limit=${limit}`);

        assertErrorBody(response, 400, "VALIDATION_FAILED", VALIDATION_MESSAGE);
        assert.deepEqual(response.body.details, [
          { field: "limit", message: "limit must be a whole number between 1 and 100." },
        ]);
      }
    });

    it("denies a non-administrator and records the attempt without content", async () => {
      const response = await actors.student.client.get("admin/audit-events");

      assertErrorBody(response, 403, "FORBIDDEN", FORBIDDEN_MESSAGE);

      const rows = await denialRows(prisma, response.requestId);

      assert.equal(rows.length, 1);
      assert.equal(rows[0].action, DENIED_ACTION);
      assert.equal(rows[0].metadata.denialReason, "ROLE_REQUIRED");
      // The role that would have been needed is public vocabulary, so it may be
      // recorded; the attempted record and the request path may not.
      assert.equal(rows[0].metadata.requiredRole, "ADMIN");
      assert.equal(rows[0].metadata.routeId, "admin.audit-events.list");
      assert.equal(rows[0].metadata.clientType, "MOBILE");
      assert.equal(rows[0].resourceType, "User");
      assert.equal(rows[0].resourceId, actors.student.id);

      const stored = await prisma.auditEvent.findFirst({
        where: { requestId: response.requestId, action: DENIED_ACTION },
      });

      const serialized = JSON.stringify(stored);

      assert.equal(serialized.includes("/admin/audit-events"), false, "the path must not be stored");
      assert.equal(serialized.includes(actors.student.email), false, "an address must not be stored");
      assert.equal(serialized.includes(actors.student.id), true, "the caller must stay attributable");
    });
  });

  describe("route registry coverage", () => {
    /** `AUTHORIZATION_ROUTES` paths include the API prefix; the client adds it. */
    const mountedPath = (path) =>
      path
        .replace(/^\/api\/v1\//, "")
        .replace(":studentId", randomUUID())
        // Phase 4.2.5.1 params: a real UUID and a real purpose keep the request at
        // the guard stage instead of failing validation.
        .replace(":requestId", randomUUID())
        .replace(":purpose", "ACCOUNT_CREATION");

    it("mounts every registered route behind the authorization pipeline", async () => {
      // An account with no roles must be refused by every entry. A 404 or a 405
      // here would mean the registry and the controllers have drifted apart.
      for (const route of AUTHORIZATION_ROUTES) {
        const response = await actors.roleless.client.request(route.method, mountedPath(route.path));

        assert.equal(
          response.status,
          403,
          `${route.id} (${route.method} ${route.path}) is not guarded: ${response.status} ${response.text}`,
        );
        assert.equal(response.body.code, "FORBIDDEN");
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
        assert.equal(response.body.code, "SESSION_INVALID");
      }
    });

    it("still answers 404 for a path that is not in the registry", async () => {
      // Proves the 403s above come from real guards rather than a catch-all.
      const response = await actors.admin.client.get("admin/does-not-exist");

      assert.equal(response.status, 404, response.text);
    });
  });
});

