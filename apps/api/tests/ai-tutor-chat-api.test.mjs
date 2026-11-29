// Integration tests for Phase 4.3: `POST /api/v1/ai-tutor/chat`.
//
// The suite boots the real Nest application (`tsx src/main.ts`, the same entry
// point as `pnpm dev`) against a disposable local database and drives it over
// HTTP, so the whole chain is exercised end to end: CORS/CSRF posture -> bearer
// session -> account eligibility -> database roles -> permission -> student
// profile -> guardian consent -> idempotency ledger -> provider call ->
// PostgreSQL transaction -> committed conversation, messages and usage row.
//
// The AI provider is a local HTTP server started by this file. It speaks the
// same request/response shape as the OmniRoute gateway, but every answer is
// canned: no live provider is contacted, no real credential is used, and the
// failure modes (upstream 500, malformed payload) are reproduced deliberately.
//
// Two invariants deserve their own assertions because they are the reason this
// endpoint is being landed with billing disabled:
//
// 1. no `StudentCreditWallet` / `StudentCreditTransaction` row is created,
//    reserved or charged by a chat;
// 2. a failed completion commits nothing (the conversation, messages and usage
//    row are written in one transaction) and releases the idempotency
//    reservation, so the student can retry with the same key.
//
// The suite self-skips without TEST_DATABASE_URL and refuses a non-local host.
// Set REQUIRE_DATABASE_TESTS=1 (CI does) to turn that skip into a hard failure.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import prismaModule from "@prisma/client";
import argon2 from "@node-rs/argon2";
import { AI_TUTOR_MAX_MESSAGE_CHARS } from "@learnpassport/contracts";

const { PrismaClient } = prismaModule;
const { hash: argonHash } = argon2;

const API_DIR = fileURLToPath(new URL("../", import.meta.url));
const TSX_CLI = resolve(API_DIR, "node_modules", "tsx", "dist", "cli.mjs");
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const STARTUP_TIMEOUT_MS = 45_000;

const EMAIL_DOMAIN = "ai-tutor-test.example";
const PASSWORD = "correct-horse-battery-42";
const ACCESS_TOKEN_SECRET = "ai-tutor-integration-secret-0123456789abcd";
const AUDIT_SECRET = "ai-tutor-integration-audit-secret";
const ALLOWED_ORIGIN = "http://localhost:3000";

/** Obviously fake: no provider credential is used by this suite. */
const GATEWAY_API_KEY = "ai-tutor-integration-gateway-key-not-a-credential";
const TUTOR_MODEL = "test-tutor-model";
const MAX_OUTPUT_TOKENS = "768";
const CONTEXT_MESSAGES = "4";
const REPLY_TEXT = "Start by writing down what you already know, then test one idea at a time.";
const GATEWAY_PATHS = new Set(["/v1/chat/completions"]);

/** Exactly the keys the endpoint may return. Anything extra is a leak. */
const CHAT_KEYS = ["conversationId", "credits", "messageId", "reply", "usage"];
const USAGE_KEYS = ["completionTokens", "promptTokens", "totalTokens"];

const AI_TUTOR_UNAVAILABLE_MESSAGE =
  "The AI Tutor is temporarily unavailable. Please try again shortly.";
const AI_TUTOR_REUSED_MESSAGE =
  "This Idempotency-Key was already used for a different AI Tutor message.";
const AI_TUTOR_IN_PROGRESS_MESSAGE =
  "An AI Tutor message with this Idempotency-Key is still being processed. Retry shortly.";

/** Fields of the persisted rows this suite inspects. */
const USAGE_SELECT = {
  id: true,
  status: true,
  model: true,
  promptTokens: true,
  completionTokens: true,
  totalTokens: true,
  creditsCharged: true,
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
    `AI Tutor chat API tests are required but cannot run: ${skipReason}. ` +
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
 * Local stand-in for the OmniRoute gateway.
 *
 * It records every request (so a test can prove the API sent the prompt it
 * claims) and can be switched into three states:
 *
 * - `fail(status, message)` answers with an upstream error, which the API must
 *   map onto one content-free 503 without leaking the provider text;
 * - `garbage()` answers 200 with a payload that is not a completion;
 * - `hold()` parks the response until `release()` is called, which lets a test
 *   run a genuinely concurrent duplicate request against a reservation that is
 *   still held.
 */
async function startMockGateway() {
  const calls = [];
  const arrivals = [];
  let failure = null;
  let garbage = false;
  let held = false;
  let releaseHeld = null;

  const server = createHttpServer((request, response) => {
    let raw = "";

    request.on("data", (chunk) => {
      raw += chunk;
    });

    request.on("end", () => {
      let body = null;

      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }

      calls.push({
        authorization: request.headers.authorization,
        contentType: request.headers["content-type"],
        method: request.method,
        path: request.url,
        body,
      });

      // Wake anything waiting for the request to reach the fake provider.
      for (const resolveArrival of arrivals.splice(0)) {
        resolveArrival();
      }

      const respond = () => {
        if (!GATEWAY_PATHS.has(request.url)) {
          response.writeHead(404, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: "unknown route" } }));
          return;
        }

        if (failure) {
          response.writeHead(failure.status, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: failure.message } }));
          return;
        }

        if (garbage) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ object: "chat.completion", choices: [] }));
          return;
        }

        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            id: `completion-${randomUUID()}`,
            object: "chat.completion",
            model: TUTOR_MODEL,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: REPLY_TEXT },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 42, completion_tokens: 11, total_tokens: 53 },
          }),
        );
      };

      if (!held) {
        respond();
        return;
      }

      // A held request is answered only when the test releases it.
      void new Promise((resolveRelease) => {
        releaseHeld = resolveRelease;
      }).then(respond);
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));

  const { port } = server.address();

  return {
    server,
    /** Base URL the API receives as `AI_GATEWAY_BASE_URL`. */
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    lastCall: () => calls.at(-1),
    fail: (status, message) => {
      failure = { status, message };
    },
    garbage: () => {
      garbage = true;
    },
    recover: () => {
      failure = null;
      garbage = false;
    },
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      releaseHeld?.();
      releaseHeld = null;
    },
    /** Resolves when the next request reaches the fake provider. */
    nextArrival: () => new Promise((resolveArrival) => arrivals.push(resolveArrival)),
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

/**
 * Environment for the application under test.
 *
 * Every inherited `AI_*` value is removed first so a developer's shell cannot
 * point the application at a real gateway: the mock URL, the placeholder key and
 * the test model are always the ones this suite sets. Rate-limit stores are
 * pinned to the in-process implementation, which keeps the suite independent of
 * Redis and removes throttling as a source of flakiness.
 */
function apiEnv(port, overrides = {}) {
  const env = { ...process.env };

  for (const key of Object.keys(env)) {
    if (key.startsWith("AI_")) {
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
    AUDIT_IP_HASH_SECRET: AUDIT_SECRET,
    TRUST_PROXY_HOPS: "0",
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

/** Starts the API on a free port and waits for the liveness probe. */
async function startApi(overrides = {}, requestIdTag = "aitutortest") {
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
 * Minimal native-client HTTP client: bearer token, no cookies, one request id
 * per call. That is the mobile transport, and the transport that proves the
 * route works without the browser CSRF machinery.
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
    userId: response.body.user.id,
    client: createClient(server, response.body.tokens.accessToken),
  };
}

function assertErrorBody(response, status, code, message) {
  assert.equal(response.status, status, `unexpected status: ${response.text}`);
  assert.equal(response.body?.code, code, `unexpected error code: ${response.text}`);

  if (message !== undefined) {
    assert.equal(response.body?.message, message, `unexpected error message: ${response.text}`);
  }

  assert.equal(typeof response.body?.requestId, "string");
}

function assertSortedKeys(value, expected, label) {
  assert.deepEqual(
    Object.keys(value).sort(),
    [...expected].sort(),
    `${label} has an unexpected key set: ${JSON.stringify(value)}`,
  );
}


/**
 * One fixture account with the credential, role rows and verification state the
 * authorization layer reads.
 */
async function createAccount(prisma, { email, roles = ["STUDENT"], status = "ACTIVE" }) {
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
      displayName: "AI Tutor Test Person",
      status,
      emailVerifiedAt: status === "ACTIVE" ? new Date() : null,
      disabledAt: status === "DISABLED" ? new Date() : null,
      credential: { create: { passwordHash, version: 1, passwordChangedAt: new Date() } },
      roles: { create: roles.map((role) => ({ role })) },
    },
    select: { id: true, email: true },
  });
}

async function createStudentProfile(prisma, userId, options = {}) {
  const { grade = 9, preferredLanguage = "english" } = options;

  return prisma.studentProfile.create({
    data: { userId, grade, preferredLanguage },
    select: { id: true },
  });
}

/**
 * An independently verified guardian relationship with `AI_TUTORING` consent.
 *
 * Verification is a fixture, not an API call: no guardian-verification
 * mechanism has been approved for this phase, so the consent endpoint can only
 * produce pending rows. What the chat endpoint must honour is the *result*
 * (verified, granted, not revoked), which is exactly what this writes.
 */
async function grantAiTutorConsent(
  prisma,
  { studentProfileId, parentProfileId, purpose = "AI_TUTORING" },
) {
  const relationship = await prisma.guardianStudentRelationship.create({
    data: {
      parentProfileId,
      studentProfileId,
      status: "ACTIVE",
      verificationStatus: "VERIFIED",
      verifiedAt: new Date(),
    },
    select: { id: true },
  });

  return prisma.guardianConsentRecord.create({
    data: {
      guardianRelationshipId: relationship.id,
      studentProfileId,
      purpose,
      policyVersion: "2026-01",
      status: "GRANTED",
    },
    select: { id: true },
  });
}

/** A funded wallet, so "no credits moved" is a claim about real rows. */
function fundWallet(prisma, studentProfileId, credits) {
  return prisma.studentCreditWallet.create({
    data: { studentProfileId, availableCredits: credits },
    select: { id: true },
  });
}

/**
 * Counts the rows one chat could touch. Every assertion about "nothing was
 * written" and "no credits moved" compares two snapshots of these numbers.
 */
async function snapshotStudent(prisma, studentProfileId) {
  const [conversations, messages, usages, wallet] = await Promise.all([
    prisma.aiTutorConversation.count({ where: { studentProfileId } }),
    prisma.aiTutorMessage.count({ where: { conversation: { studentProfileId } } }),
    prisma.aiTutorUsage.count({ where: { studentProfileId } }),
    prisma.studentCreditWallet.findUnique({
      where: { studentProfileId },
      select: { id: true, availableCredits: true, reservedCredits: true },
    }),
  ]);

  const creditTransactions = wallet
    ? await prisma.studentCreditTransaction.count({ where: { walletId: wallet.id } })
    : 0;

  return { conversations, messages, usages, wallet, creditTransactions };
}


/**
 * Removes everything this run created.
 *
 * Order matters: `AiTutorConversation`/`AiTutorUsage` reach the student profile
 * through `ON DELETE RESTRICT`, and `GuardianConsentRecord` restricts on the
 * student profile as well, so the AI rows and consents go before the accounts
 * (whose profiles, sessions and refresh tokens cascade).
 */
async function cleanup(prisma, tag) {
  const users = await prisma.user.findMany({
    where: { normalizedEmail: { startsWith: tag } },
    select: { id: true },
  });
  const userIds = users.map((user) => user.id);
  const profiles = await prisma.studentProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const profileIds = profiles.map((profile) => profile.id);
  const scopes = userIds.map((userId) => `ai-tutor.chat.create.${userId}`);

  await prisma.aiTutorUsage.deleteMany({ where: { studentProfileId: { in: profileIds } } });
  await prisma.aiTutorMessage.deleteMany({
    where: { conversation: { studentProfileId: { in: profileIds } } },
  });
  await prisma.aiTutorConversation.deleteMany({
    where: { studentProfileId: { in: profileIds } },
  });
  await prisma.studentCreditTransaction.deleteMany({
    where: { wallet: { studentProfileId: { in: profileIds } } },
  });
  await prisma.studentCreditWallet.deleteMany({
    where: { studentProfileId: { in: profileIds } },
  });
  await prisma.guardianConsentRecord.deleteMany({
    where: { studentProfileId: { in: profileIds } },
  });
  await prisma.guardianStudentRelationship.deleteMany({
    where: { studentProfileId: { in: profileIds } },
  });
  await prisma.auditEvent.deleteMany({
    where: { OR: [{ actorUserId: { in: userIds } }, { subjectUserId: { in: userIds } }] },
  });
  await prisma.idempotencyKey.deleteMany({
    where: { OR: [{ scope: { in: scopes } }, { key: { startsWith: tag } }] },
  });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}

/** Fails the suite when a fixture row survived, so a cleanup bug is visible. */
async function assertNoResidue(prisma, tag) {
  const [users, conversations, idempotencyKeys, messages] = await Promise.all([
    prisma.user.count({ where: { normalizedEmail: { startsWith: tag } } }),
    prisma.aiTutorConversation.count({
      where: { studentProfile: { user: { normalizedEmail: { startsWith: tag } } } },
    }),
    prisma.idempotencyKey.count({ where: { key: { startsWith: tag } } }),
    prisma.aiTutorMessage.count({ where: { content: { startsWith: "rollback probe" } } }),
  ]);

  assert.deepEqual(
    { users, conversations, idempotencyKeys, messages },
    { users: 0, conversations: 0, idempotencyKeys: 0, messages: 0 },
    `fixture rows remain for ${tag}`,
  );
}


const QUESTIONS = {
  first: "Why is the sky blue?",
  second: "Why does it change colour at sunset?",
  third: "What does scattering mean?",
  fourth: "Can you give me one example?",
};

describe("AI Tutor chat endpoint", { skip: skipReason }, () => {
  const tag = `aitutortest-${randomUUID().slice(0, 8)}`;
  const state = {};
  const fixtures = {};
  let prisma;
  let server;
  let gateway;

  const emailFor = (label) => `${tag}-${label}@${EMAIL_DOMAIN}`;
  const keyFor = (label) => `${tag}-${label}-${randomUUID()}`;
  const chat = (client, body, key) =>
    client.post("ai-tutor/chat", body, { headers: { "idempotency-key": key } });

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
    await prisma.$connect();
    await cleanup(prisma, tag);

    gateway = await startMockGateway();
    server = await startApi(
      {
        AI_GATEWAY_BASE_URL: gateway.url,
        AI_GATEWAY_API_KEY: GATEWAY_API_KEY,
        AI_TUTOR_MODEL: TUTOR_MODEL,
        AI_TUTOR_MAX_OUTPUT_TOKENS: MAX_OUTPUT_TOKENS,
        AI_TUTOR_CONTEXT_MESSAGES: CONTEXT_MESSAGES,
      },
      tag,
    );

    const guardian = await createAccount(prisma, { email: emailFor("guardian"), roles: ["PARENT"] });
    const guardianProfile = await prisma.parentProfile.create({
      data: { userId: guardian.id },
      select: { id: true },
    });

    /** A verified guardian whose consent covers AI tutoring. */
    const consenting = { parentProfileId: guardianProfile.id };

    const funded = await createAccount(prisma, { email: emailFor("student") });
    const fundedProfile = await createStudentProfile(prisma, funded.id, { grade: 9 });
    await grantAiTutorConsent(prisma, { studentProfileId: fundedProfile.id, ...consenting });
    await fundWallet(prisma, fundedProfile.id, 100);

    fixtures.student = {
      userId: funded.id,
      profileId: fundedProfile.id,
      client: (await signIn(server, funded.email)).client,
    };

    const unfunded = await createAccount(prisma, { email: emailFor("unfunded") });
    const unfundedProfile = await createStudentProfile(prisma, unfunded.id, { grade: 7 });
    await grantAiTutorConsent(prisma, { studentProfileId: unfundedProfile.id, ...consenting });

    fixtures.unfundedStudent = {
      userId: unfunded.id,
      profileId: unfundedProfile.id,
      client: (await signIn(server, unfunded.email)).client,
    };

    const other = await createAccount(prisma, { email: emailFor("other") });
    const otherProfile = await createStudentProfile(prisma, other.id, { grade: 11 });
    await grantAiTutorConsent(prisma, { studentProfileId: otherProfile.id, ...consenting });

    fixtures.otherStudent = {
      userId: other.id,
      profileId: otherProfile.id,
      client: (await signIn(server, other.email)).client,
    };

    // A student whose guardian has not consented to AI tutoring.
    const unconsented = await createAccount(prisma, { email: emailFor("unconsented") });
    const unconsentedProfile = await createStudentProfile(prisma, unconsented.id);

    fixtures.unconsentedStudent = {
      userId: unconsented.id,
      profileId: unconsentedProfile.id,
      client: (await signIn(server, unconsented.email)).client,
    };

    // A parent account: authenticated, eligible, but without `student:ai:use`.
    fixtures.parent = { client: (await signIn(server, guardian.email)).client };

    // An account with no effective role at all.
    const roleless = await createAccount(prisma, { email: emailFor("roleless"), roles: [] });

    fixtures.roleless = { client: (await signIn(server, roleless.email)).client };
  });

  after(async () => {
    try {
      await stopApi(server);
      if (prisma) {
        await cleanup(prisma, tag);
        await assertNoResidue(prisma, tag);
      }
    } finally {
      await prisma?.$disconnect();
      await gateway?.close();
    }
  });

  it("refuses an unauthenticated request without touching the provider", async () => {
    const callsBefore = gateway.calls.length;
    const before = await snapshotStudent(prisma, fixtures.student.profileId);
    const response = await createClient(server).post(
      "ai-tutor/chat",
      { message: QUESTIONS.first },
      { headers: { "idempotency-key": keyFor("anonymous") } },
    );

    assertErrorBody(response, 401, "SESSION_INVALID");
    assert.equal(gateway.calls.length, callsBefore, "no provider call may be made");
    assert.deepEqual(
      await snapshotStudent(prisma, fixtures.student.profileId),
      before,
      "an unauthenticated request must not write anything",
    );
  });

  it("refuses an authenticated account without the STUDENT role", async () => {
    const callsBefore = gateway.calls.length;
    const response = await chat(
      fixtures.parent.client,
      { message: QUESTIONS.first },
      keyFor("parent"),
    );

    assertErrorBody(response, 403, "FORBIDDEN");
    assert.equal(gateway.calls.length, callsBefore);
  });

  it("refuses an account with no effective role", async () => {
    const response = await chat(
      fixtures.roleless.client,
      { message: QUESTIONS.first },
      keyFor("roleless"),
    );

    assertErrorBody(response, 403, "FORBIDDEN");
  });

  it("refuses a student whose guardian has not granted AI_TUTORING consent", async () => {
    const callsBefore = gateway.calls.length;
    const before = await snapshotStudent(prisma, fixtures.unconsentedStudent.profileId);
    const response = await chat(
      fixtures.unconsentedStudent.client,
      { message: QUESTIONS.first },
      keyFor("unconsented"),
    );

    assertErrorBody(response, 403, "FORBIDDEN");
    // Consent is checked before the reservation and the provider call, so
    // neither a conversation nor an idempotency row may appear.
    assert.equal(gateway.calls.length, callsBefore);
    assert.deepEqual(
      await snapshotStudent(prisma, fixtures.unconsentedStudent.profileId),
      before,
    );
    assert.equal(
      await prisma.idempotencyKey.count({
        where: { scope: `ai-tutor.chat.create.${fixtures.unconsentedStudent.userId}` },
      }),
      0,
    );
  });

  it("requires an Idempotency-Key", async () => {
    const response = await fixtures.student.client.post("ai-tutor/chat", {
      message: QUESTIONS.first,
    });

    assertErrorBody(response, 400, "VALIDATION_FAILED");
    assert.equal(
      response.body.details.some((issue) => issue.field === "Idempotency-Key"),
      true,
    );
  });

  it("rejects a message beyond the contract bound", async () => {
    const response = await chat(
      fixtures.student.client,
      { message: "x".repeat(AI_TUTOR_MAX_MESSAGE_CHARS + 1) },
      keyFor("too-long"),
    );

    assertErrorBody(response, 400, "VALIDATION_FAILED");
    assert.equal(
      response.body.details.some((issue) => issue.field === "message"),
      true,
    );
  });


  it("answers with the committed turn and charges no credits", async () => {
    const callsBefore = gateway.calls.length;
    const key = keyFor("first");

    const response = await chat(fixtures.student.client, { message: QUESTIONS.first }, key);

    assert.equal(response.status, 200, `chat failed: ${response.text}`);
    assertSortedKeys(response.body, CHAT_KEYS, "chat response");
    assert.equal(response.body.reply, REPLY_TEXT);
    assert.equal(response.body.credits, null, "billing is disabled");
    assertSortedKeys(response.body.usage, USAGE_KEYS, "usage");
    assert.deepEqual(response.body.usage, {
      promptTokens: 42,
      completionTokens: 11,
      totalTokens: 53,
    });

    // The prompt the API actually sent.
    assert.equal(gateway.calls.length, callsBefore + 1);
    const call = gateway.lastCall();

    assert.equal(call.method, "POST");
    assert.equal(call.path, "/v1/chat/completions");
    assert.equal(call.authorization, `Bearer ${GATEWAY_API_KEY}`);
    assert.equal(call.body.model, TUTOR_MODEL);
    assert.equal(call.body.stream, false);
    assert.equal(call.body.max_tokens, Number(MAX_OUTPUT_TOKENS));
    assert.equal(call.body.messages[0].role, "system");
    assert.match(call.body.messages[0].content, /grade 9/);
    assert.match(call.body.messages[0].content, /english/);
    assert.equal(call.body.messages.at(-1).role, "user");
    assert.equal(call.body.messages.at(-1).content, QUESTIONS.first);

    // The rows the API committed.
    const conversation = await prisma.aiTutorConversation.findUnique({
      where: { id: response.body.conversationId },
      select: { id: true, studentProfileId: true, status: true },
    });

    assert.equal(conversation?.studentProfileId, fixtures.student.profileId);
    assert.equal(conversation?.status, "ACTIVE");

    const messages = await prisma.aiTutorMessage.findMany({
      where: { conversationId: response.body.conversationId },
      orderBy: [{ createdAt: "asc" }, { role: "asc" }],
      select: { id: true, role: true, content: true },
    });

    assert.deepEqual(messages.map((message) => message.role), ["USER", "ASSISTANT"]);
    assert.equal(messages[0].content, QUESTIONS.first);
    assert.equal(messages[1].content, REPLY_TEXT);
    assert.equal(response.body.messageId, messages[1].id);

    const usage = await prisma.aiTutorUsage.findMany({
      where: { conversationId: response.body.conversationId },
      select: USAGE_SELECT,
    });

    assert.equal(usage.length, 1);
    assert.equal(usage[0].status, "COMPLETED");
    assert.equal(usage[0].model, TUTOR_MODEL);
    assert.equal(usage[0].creditsCharged, 0);
    assert.equal(usage[0].promptTokens, 42);
    assert.equal(usage[0].completionTokens, 11);
    assert.equal(usage[0].totalTokens, 53);

    // No credits moved: the funded wallet is unchanged and no transaction row
    // was written.
    const after = await snapshotStudent(prisma, fixtures.student.profileId);

    assert.deepEqual(after.wallet, {
      id: after.wallet.id,
      availableCredits: 100,
      reservedCredits: 0,
    });
    assert.equal(after.creditTransactions, 0);

    state.firstTurn = { key, question: QUESTIONS.first, body: response.body };
  });

  it("never creates a wallet when the student has none", async () => {
    const before = await snapshotStudent(prisma, fixtures.unfundedStudent.profileId);

    assert.equal(before.wallet, null);

    const response = await chat(
      fixtures.unfundedStudent.client,
      { message: QUESTIONS.third },
      keyFor("unfunded"),
    );

    assert.equal(response.status, 200, `chat failed: ${response.text}`);
    assert.equal((await snapshotStudent(prisma, fixtures.unfundedStudent.profileId)).wallet, null);
  });


  it("continues a conversation, bumps updatedAt and sends bounded history", async () => {
    const conversationId = state.firstTurn.body.conversationId;
    const before = await prisma.aiTutorConversation.findUnique({
      where: { id: conversationId },
      select: { updatedAt: true },
    });

    const second = await chat(
      fixtures.student.client,
      { conversationId, message: QUESTIONS.second },
      keyFor("second"),
    );

    assert.equal(second.status, 200, `second turn failed: ${second.text}`);
    assert.equal(second.body.conversationId, conversationId, "the conversation must be reused");

    const third = await chat(
      fixtures.student.client,
      { conversationId, message: QUESTIONS.third },
      keyFor("third"),
    );

    assert.equal(third.status, 200, `third turn failed: ${third.text}`);

    const fourth = await chat(
      fixtures.student.client,
      { conversationId, message: QUESTIONS.fourth },
      keyFor("fourth"),
    );

    assert.equal(fourth.status, 200, `fourth turn failed: ${fourth.text}`);

    // Six stored messages, newest four in the prompt: the first turn is dropped.
    const prompt = gateway.lastCall().body.messages;

    assert.deepEqual(
      prompt.map((message) => message.role),
      ["system", "user", "assistant", "user", "assistant", "user"],
      "history must alternate and start with the student's turn",
    );
    assert.equal(prompt[1].content, QUESTIONS.second);
    assert.equal(prompt[3].content, QUESTIONS.third);
    assert.equal(prompt[5].content, QUESTIONS.fourth);
    assert.equal(
      prompt.some((message) => message.content === QUESTIONS.first),
      false,
      "the bounded window must exclude the oldest turn",
    );

    const after = await prisma.aiTutorConversation.findUnique({
      where: { id: conversationId },
      select: { updatedAt: true },
    });

    assert.ok(
      after.updatedAt.getTime() > before.updatedAt.getTime(),
      "reusing a conversation must bump updatedAt",
    );

    const counts = await snapshotStudent(prisma, fixtures.student.profileId);

    assert.equal(counts.messages, 8, "four turns must store eight messages");
    assert.equal(counts.usages, 4);
    assert.equal(counts.creditTransactions, 0);
  });

  it("replays a completed request without a second provider call", async () => {
    const { key, question, body } = state.firstTurn;
    const callsBefore = gateway.calls.length;
    const before = await snapshotStudent(prisma, fixtures.student.profileId);

    const replay = await chat(fixtures.student.client, { message: question }, key);

    assert.equal(replay.status, 200, `replay failed: ${replay.text}`);
    assert.deepEqual(replay.body, body, "a replay must return the stored response");
    assert.equal(gateway.calls.length, callsBefore, "a replay must not call the provider");
    assert.deepEqual(await snapshotStudent(prisma, fixtures.student.profileId), before);
  });

  it("rejects a reused key with a different message", async () => {
    const { key, body } = state.firstTurn;
    const callsBefore = gateway.calls.length;
    const before = await snapshotStudent(prisma, fixtures.student.profileId);

    const reuse = await chat(
      fixtures.student.client,
      { conversationId: body.conversationId, message: QUESTIONS.third },
      key,
    );

    assertErrorBody(reuse, 409, "IDEMPOTENCY_CONFLICT", AI_TUTOR_REUSED_MESSAGE);
    assert.equal(gateway.calls.length, callsBefore);
    assert.deepEqual(await snapshotStudent(prisma, fixtures.student.profileId), before);
  });

  it("does not reveal a conversation owned by another student", async () => {
    const callsBefore = gateway.calls.length;
    const foreign = await chat(
      fixtures.otherStudent.client,
      { conversationId: state.firstTurn.body.conversationId, message: QUESTIONS.first },
      keyFor("foreign"),
    );
    const unknown = await chat(
      fixtures.student.client,
      { conversationId: randomUUID(), message: QUESTIONS.first },
      keyFor("unknown"),
    );

    assertErrorBody(foreign, 404, "NOT_FOUND");
    assertErrorBody(unknown, 404, "NOT_FOUND");
    // Both answers must be indistinguishable, and neither may reach the model.
    assert.deepEqual(
      { code: foreign.body.code, message: foreign.body.message },
      { code: unknown.body.code, message: unknown.body.message },
    );
    assert.equal(gateway.calls.length, callsBefore);
    assert.equal(
      await prisma.aiTutorConversation.count({
        where: { studentProfileId: fixtures.otherStudent.profileId },
      }),
      0,
      "a rejected request must not create a conversation",
    );
  });


  it("releases the reservation when the provider fails", async () => {
    const key = keyFor("provider-down");
    const before = await snapshotStudent(prisma, fixtures.student.profileId);

    gateway.fail(500, "upstream exploded for model omni-secret-model");

    try {
      const response = await chat(
        fixtures.student.client,
        { message: QUESTIONS.fourth },
        key,
      );

      assertErrorBody(response, 503, "SERVICE_UNAVAILABLE", AI_TUTOR_UNAVAILABLE_MESSAGE);
      assert.equal(response.headers.get("retry-after"), "5");
      assert.equal(
        response.text.includes("omni-secret-model"),
        false,
        "provider detail must not reach the client",
      );
    } finally {
      gateway.recover();
    }

    // Nothing was committed and the reservation is gone, so the same key can be
    // retried instead of being burned by a transient outage.
    assert.deepEqual(await snapshotStudent(prisma, fixtures.student.profileId), before);
    assert.equal(
      await prisma.idempotencyKey.findUnique({
        where: {
          scope_key: {
            scope: `ai-tutor.chat.create.${fixtures.student.userId}`,
            key,
          },
        },
        select: { id: true },
      }),
      null,
    );

    const retry = await chat(fixtures.student.client, { message: QUESTIONS.fourth }, key);

    assert.equal(retry.status, 200, `retry failed: ${retry.text}`);
    assert.equal(retry.body.credits, null);
  });

  it("maps a malformed provider payload onto the same 503", async () => {
    gateway.garbage();

    try {
      const response = await chat(
        fixtures.student.client,
        { message: QUESTIONS.fourth },
        keyFor("provider-garbage"),
      );

      assertErrorBody(response, 503, "SERVICE_UNAVAILABLE", AI_TUTOR_UNAVAILABLE_MESSAGE);
      assert.equal(response.headers.get("retry-after"), "5");
    } finally {
      gateway.recover();
    }
  });

  it("rejects a concurrent duplicate while the first attempt is in flight", async () => {
    const key = keyFor("concurrent");
    const callsBefore = gateway.calls.length;
    const before = await snapshotStudent(prisma, fixtures.student.profileId);

    // Hold the provider answer: the first request keeps its idempotency
    // reservation while the second one arrives, which is the real race.
    gateway.hold();

    const first = chat(fixtures.student.client, { message: QUESTIONS.second }, key);
    const arrival = gateway.nextArrival();
    let conflict;

    try {
      await arrival;
      conflict = await chat(fixtures.student.client, { message: QUESTIONS.second }, key);
    } finally {
      gateway.release();
    }

    const firstResult = await first;

    assertErrorBody(
      conflict,
      409,
      "IDEMPOTENCY_CONFLICT",
      AI_TUTOR_IN_PROGRESS_MESSAGE,
    );
    assert.equal(conflict.headers.get("retry-after"), "1");
    assert.equal(firstResult.status, 200, `first attempt failed: ${firstResult.text}`);

    // Exactly one turn was written and the provider was asked once.
    const after = await snapshotStudent(prisma, fixtures.student.profileId);

    assert.equal(after.conversations, before.conversations + 1);
    assert.equal(after.messages, before.messages + 2);
    assert.equal(after.usages, before.usages + 1);
    assert.equal(gateway.calls.length, callsBefore + 1);
  });

  it("rolls back a partially written conversation", async () => {
    const before = await snapshotStudent(prisma, fixtures.otherStudent.profileId);

    await assert.rejects(
      prisma.$transaction(async (tx) => {
        const conversation = await tx.aiTutorConversation.create({
          data: { studentProfileId: fixtures.otherStudent.profileId },
          select: { id: true },
        });

        await tx.aiTutorMessage.create({
          data: { conversationId: conversation.id, role: "USER", content: "rollback probe" },
        });
        await tx.aiTutorUsage.create({
          data: {
            requestId: randomUUID(),
            conversationId: conversation.id,
            studentProfileId: fixtures.otherStudent.profileId,
            status: "COMPLETED",
            creditsCharged: 0,
          },
        });

        throw new Error("forced rollback");
      }),
      /forced rollback/,
    );

    assert.deepEqual(
      await snapshotStudent(prisma, fixtures.otherStudent.profileId),
      before,
      "a rolled back transaction must leave no conversation, message or usage row",
    );
    assert.equal(
      await prisma.aiTutorMessage.count({ where: { content: "rollback probe" } }),
      0,
    );
  });
});
