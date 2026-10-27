// Outbox, worker, transport and template tests for Phase 4.2.4.
//
// These run against a disposable local database (TEST_DATABASE_URL) but do not
// boot the API: the outbox and worker are exercised directly with a fake
// transport, so delivery timing, retries and concurrency are deterministic.
//
// The suite self-skips without TEST_DATABASE_URL and refuses a non-local host.
// Set REQUIRE_DATABASE_TESTS=1 (CI does) to turn that skip into a hard failure.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import prismaModule from "@prisma/client";

import { EmailOutboxService } from "../src/email/email-outbox.service.ts";
import { EmailOutboxWorker } from "../src/email/email-outbox.worker.ts";
import { EmailAuditService } from "../src/email/email-audit.service.ts";
import { EmailDeliveryError } from "../src/email/email-transport.ts";
import {
  escapeHtml,
  formatDuration,
  renderPasswordChangedEmail,
  renderPasswordResetEmail,
  renderVerificationEmail,
} from "../src/email/email-templates.ts";
import { backoffSeconds, resolveEmailConfig } from "../src/common/email-config.ts";

const { PrismaClient } = prismaModule;

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = "@outbox-test.example";
const TAG = `outbox-${randomUUID().slice(0, 8)}`;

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
    `Email outbox tests are required but cannot run: ${skipReason}. ` +
      "Point TEST_DATABASE_URL at a disposable local or CI database and apply " +
      "migrations with `pnpm --filter @learnpassport/db db:deploy` first.",
  );
}

const prisma = skipReason
  ? null
  : new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });

/** Records what a transport would have sent, and can be told to fail. */
class FakeTransport {
  name = "fake";

  constructor(behaviour = () => undefined) {
    this.sent = [];
    this.behaviour = behaviour;
  }

  async send(message) {
    this.behaviour(message);

    this.sent.push(message);
  }
}

before(() => {
  // Read by `resolveEmailConfig()` when the worker/outbox services are built.
  // Pinned so a developer's shell cannot change retry timing mid-test.
  process.env.NODE_ENV = "test";
  process.env.EMAIL_TRANSPORT = "console";
  process.env.EMAIL_OUTBOX_WORKER_ENABLED = "false";
  process.env.EMAIL_CONSOLE_OUTBOX_DIR = "";
  process.env.EMAIL_FROM_ADDRESS = "no-reply@learnova.example";
  process.env.EMAIL_FROM_NAME = "Learnova";
  process.env.LEARNOVA_WEB_URL = "http://localhost:3000";
  process.env.EMAIL_OUTBOX_BASE_BACKOFF_SECONDS = "30";
  process.env.EMAIL_OUTBOX_MAX_BACKOFF_SECONDS = "300";
  process.env.EMAIL_OUTBOX_LOCK_SECONDS = "60";
  process.env.EMAIL_OUTBOX_RETENTION_HOURS = "72";
});

after(async () => {
  if (!prisma) {
    return;
  }

  const users = await prisma.user.findMany({
    where: { normalizedEmail: { startsWith: TAG } },
    select: { id: true },
  });
  const userIds = users.map((user) => user.id);

  if (userIds.length > 0) {
    await prisma.auditEvent.deleteMany({ where: { subjectUserId: { in: userIds } } });
    // Tokens and outbox rows cascade with the user.
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }

  await prisma.$disconnect();
});

/**
 * Creates a bare account for outbox tests. No credential or profile is needed:
 * these tests never authenticate.
 */
async function createUser(prefix = "user") {
  const email = `${TAG}-${prefix}-${randomUUID()}${EMAIL_DOMAIN}`;

  return prisma.user.create({
    data: {
      email,
      normalizedEmail: email,
      displayName: "Outbox Test Person",
    },
    select: { id: true, email: true, displayName: true },
  });
}

/** A 64 hex-character digest, as the database CHECK requires. */
function fakeTokenHash() {
  return `${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
}

async function createToken(userId, options = {}) {
  const { purpose = "EMAIL_VERIFICATION", ttlSeconds = 3_600 } = options;

  return prisma.authToken.create({
    data: {
      userId,
      purpose,
      tokenHash: fakeTokenHash(),
      expiresAt: new Date(Date.now() + ttlSeconds * 1_000),
    },
    select: { id: true },
  });
}

function buildWorker(transport) {
  const outbox = new EmailOutboxService(prisma);
  const audit = new EmailAuditService(prisma);

  return {
    outbox,
    audit,
    worker: new EmailOutboxWorker(outbox, audit, transport),
  };
}

/**
 * Claims until the given row is in hand, or `maxClaims` attempts are used.
 *
 * The outbox table is shared by every test in this file, so a claim may
 * legitimately return another test's row; this helper keeps each assertion
 * about the row it cares about.
 */
async function claimSpecific(outbox, workerId, id, maxClaims = 20) {
  for (let attempt = 0; attempt < maxClaims; attempt += 1) {
    const claimed = await outbox.claimNext({ workerId, leaseSeconds: 60 });

    if (!claimed) {
      return null;
    }

    if (claimed.id === id) {
      return claimed;
    }
  }

  return null;
}

/**
 * Retires anything still deliverable.
 *
 * `claimNext` is deliberately global (that is what makes it a queue), so a test
 * that captured a row and never finished it would otherwise be picked up by the
 * next test. Tests run sequentially in this file, so cancelling here keeps every
 * assertion about the rows the test itself created.
 */
async function quiesceOutbox() {
  await prisma.emailOutboxMessage.updateMany({
    where: { status: { in: ["PENDING", "SENDING"] } },
    data: {
      status: "CANCELLED",
      cancelledAt: new Date(),
      tokenSecret: null,
      lockedBy: null,
      lockedAt: null,
      lockExpiresAt: null,
    },
  });
}

const RAW_TOKEN = "a".repeat(43);

describe("email outbox", { skip: skipReason }, () => {
  it("persists a pending message with the token it will deliver", async () => {
    await quiesceOutbox();
    const user = await createUser("enqueue");
    const { outbox } = buildWorker(new FakeTransport());
    const token = await createToken(user.id);

    const { id } = await outbox.enqueue(prisma, {
      userId: user.id,
      kind: "EMAIL_VERIFICATION",
      recipientEmail: user.email,
      authTokenId: token.id,
      tokenSecret: RAW_TOKEN,
      maxAttempts: 5,
    });

    const row = await prisma.emailOutboxMessage.findUnique({ where: { id } });

    assert.equal(row.status, "PENDING");
    assert.equal(row.kind, "EMAIL_VERIFICATION");
    assert.equal(row.attempts, 0);
    assert.equal(row.maxAttempts, 5);
    assert.equal(row.tokenSecret, RAW_TOKEN);
    assert.equal(row.authTokenId, token.id);
    assert.equal(row.recipientEmail, user.email);
    assert.equal(row.lockedBy, null);
    assert.ok(row.nextAttemptAt.getTime() <= Date.now());
  });

  it("gives a claimed message to exactly one worker", async () => {
    await quiesceOutbox();
    const user = await createUser("claim");
    const { outbox } = buildWorker(new FakeTransport());

    for (const [suffix, purpose] of [
      ["one", "EMAIL_VERIFICATION"],
      ["two", "PASSWORD_RESET"],
    ]) {
      // One active token per user and purpose (partial unique index), so the two
      // messages use the two purposes.
      const token = await createToken(user.id, { purpose });

      await outbox.enqueue(prisma, {
        userId: user.id,
        kind: "EMAIL_VERIFICATION",
        recipientEmail: `${suffix}-${user.email}`,
        authTokenId: token.id,
        tokenSecret: RAW_TOKEN,
        maxAttempts: 5,
      });
    }

    // Two claimers racing: each row goes to exactly one of them.
    const [first, second] = await Promise.all([
      outbox.claimNext({ workerId: "worker-a", leaseSeconds: 60 }),
      outbox.claimNext({ workerId: "worker-b", leaseSeconds: 60 }),
    ]);

    assert.ok(first);
    assert.ok(second);
    assert.notEqual(first.id, second.id);

    const claimed = await prisma.emailOutboxMessage.findMany({
      where: { id: { in: [first.id, second.id] } },
      select: { status: true, attempts: true, lockedBy: true },
    });

    assert.deepEqual(
      claimed.map((row) => row.status),
      ["SENDING", "SENDING"],
    );
    assert.deepEqual(
      claimed.map((row) => row.attempts),
      [1, 1],
    );
    assert.notEqual(claimed[0].lockedBy, claimed[1].lockedBy);
  });

  it("scrubs the token and records delivery on success", async () => {
    await quiesceOutbox();
    const user = await createUser("sent");
    const transport = new FakeTransport();
    const { outbox, worker } = buildWorker(transport);
    const token = await createToken(user.id);

    const { id } = await outbox.enqueue(prisma, {
      userId: user.id,
      kind: "EMAIL_VERIFICATION",
      recipientEmail: user.email,
      authTokenId: token.id,
      tokenSecret: RAW_TOKEN,
      maxAttempts: 5,
    });

    const summary = await worker.runOnce(5);

    assert.deepEqual(summary, {
      claimed: 1,
      sent: 1,
      retried: 0,
      failed: 0,
      cancelled: 0,
    });
    assert.equal(transport.sent.length, 1);

    // The rendered message carries the link and nothing else identifying.
    const [message] = transport.sent;

    assert.equal(message.to, user.email);
    assert.match(message.text, /http:\/\/localhost:3000\/verify-email\?token=/);
    assert.match(message.html, /verify-email\?token=/);
    assert.ok(message.text.includes(RAW_TOKEN));
    assert.match(message.text, /expires in 24 hours/);

    const row = await prisma.emailOutboxMessage.findUnique({ where: { id } });

    assert.equal(row.status, "SENT");
    assert.equal(row.attempts, 1);
    assert.equal(row.tokenSecret, null, "the raw token must not survive delivery");
    assert.ok(row.sentAt instanceof Date);
    assert.equal(row.lockedBy, null);
    assert.equal(row.lockExpiresAt, null);
  });

  it("retries a transient failure with bounded exponential backoff", async () => {
    await quiesceOutbox();
    const user = await createUser("retry");
    const transport = new FakeTransport(() => {
      throw new EmailDeliveryError("PROVIDER_TIMEOUT", "TRANSIENT", "timed out");
    });
    const { outbox, worker } = buildWorker(transport);
    const token = await createToken(user.id);

    const { id } = await outbox.enqueue(prisma, {
      userId: user.id,
      kind: "EMAIL_VERIFICATION",
      recipientEmail: user.email,
      authTokenId: token.id,
      tokenSecret: RAW_TOKEN,
      maxAttempts: 5,
    });

    const first = await worker.runOnce(1);

    assert.equal(first.retried, 1);
    assert.equal(transport.sent.length, 0);

    let row = await prisma.emailOutboxMessage.findUnique({ where: { id } });

    assert.equal(row.status, "PENDING");
    assert.equal(row.attempts, 1);
    assert.equal(row.lastErrorCode, "PROVIDER_TIMEOUT");
    assert.equal(row.tokenSecret, RAW_TOKEN, "a retry keeps the token it still needs");

    const firstDelay = row.nextAttemptAt.getTime() - Date.now();

    // Base backoff is pinned to 30s in `before()`.
    assert.ok(firstDelay > 20_000 && firstDelay <= 31_000, `first backoff ${firstDelay}ms`);

    // Pretend the delay elapsed.
    await prisma.emailOutboxMessage.update({
      where: { id },
      data: { nextAttemptAt: new Date(Date.now() - 1_000) },
    });

    const second = await worker.runOnce(1);

    assert.equal(second.retried, 1);

    row = await prisma.emailOutboxMessage.findUnique({ where: { id } });

    assert.equal(row.attempts, 2);

    const secondDelay = row.nextAttemptAt.getTime() - Date.now();

    assert.ok(secondDelay > 50_000 && secondDelay <= 61_000, `second backoff ${secondDelay}ms`);
  });

  it("stops after the retry budget and audits the failure once", async () => {
    await quiesceOutbox();
    const user = await createUser("bounded");
    const transport = new FakeTransport(() => {
      throw new EmailDeliveryError("PROVIDER_HTTP_503", "TRANSIENT", "unavailable");
    });
    const { outbox, worker } = buildWorker(transport);
    const token = await createToken(user.id);

    const { id } = await outbox.enqueue(prisma, {
      userId: user.id,
      kind: "EMAIL_VERIFICATION",
      recipientEmail: user.email,
      authTokenId: token.id,
      tokenSecret: RAW_TOKEN,
      maxAttempts: 2,
    });

    // Attempt 1 of 2: retried.
    assert.equal((await worker.runOnce(1)).retried, 1);
    await prisma.emailOutboxMessage.update({
      where: { id },
      data: { nextAttemptAt: new Date(Date.now() - 1_000) },
    });

    // Attempt 2 of 2: the budget is spent, so the failure is terminal.
    assert.equal((await worker.runOnce(1)).failed, 1);

    const row = await prisma.emailOutboxMessage.findUnique({ where: { id } });

    assert.equal(row.status, "FAILED");
    assert.equal(row.attempts, 2);
    assert.equal(row.lastErrorCode, "PROVIDER_HTTP_503");
    assert.equal(row.tokenSecret, null);
    assert.ok(row.failedAt instanceof Date);

    const audits = await prisma.auditEvent.findMany({
      where: { action: "EMAIL_DELIVERY_FAILED", subjectUserId: user.id },
    });

    assert.equal(audits.length, 1);

    const [audit] = audits;

    assert.equal(audit.requestId, null);
    assert.equal(audit.actorUserId, null);
    assert.equal(audit.resourceType, "EmailOutboxMessage");
    assert.equal(audit.resourceId, id);
    assert.deepEqual(Object.keys(audit.metadata).sort(), [
      "attempts",
      "errorCode",
      "kind",
      "maxAttempts",
      "transport",
    ]);
    assert.doesNotMatch(JSON.stringify(audit.metadata), new RegExp(RAW_TOKEN));
    assert.doesNotMatch(JSON.stringify(audit.metadata), new RegExp(user.email));
  });

  it("cancels a message whose token was already consumed", async () => {
    await quiesceOutbox();
    const user = await createUser("deadlink");
    const transport = new FakeTransport();
    const { outbox, worker } = buildWorker(transport);
    const token = await createToken(user.id);

    await prisma.authToken.update({
      where: { id: token.id },
      data: { consumedAt: new Date() },
    });

    const { id } = await outbox.enqueue(prisma, {
      userId: user.id,
      kind: "EMAIL_VERIFICATION",
      recipientEmail: user.email,
      authTokenId: token.id,
      tokenSecret: RAW_TOKEN,
      maxAttempts: 5,
    });

    assert.equal((await worker.runOnce(1)).cancelled, 1);
    assert.equal(transport.sent.length, 0, "a dead link must never be mailed");

    const row = await prisma.emailOutboxMessage.findUnique({ where: { id } });

    assert.equal(row.status, "CANCELLED");
    assert.equal(row.tokenSecret, null);
    assert.ok(row.cancelledAt instanceof Date);
  });

  it("lets another worker take over an expired lease but not a live one", async () => {
    await quiesceOutbox();
    const user = await createUser("lease");
    const { outbox } = buildWorker(new FakeTransport());
    const token = await createToken(user.id);

    const { id } = await outbox.enqueue(prisma, {
      userId: user.id,
      kind: "EMAIL_VERIFICATION",
      recipientEmail: user.email,
      authTokenId: token.id,
      tokenSecret: RAW_TOKEN,
      maxAttempts: 5,
    });

    assert.ok(await claimSpecific(outbox, "lease-a", id));

    assert.equal(
      await claimSpecific(outbox, "lease-b", id, 1),
      null,
      "a live lease must not be stolen",
    );

    // Simulate the owning worker dying: the lease expires, the row is claimable.
    await prisma.emailOutboxMessage.update({
      where: { id },
      data: { lockExpiresAt: new Date(Date.now() - 1_000) },
    });

    const takenOver = await claimSpecific(outbox, "lease-b", id);

    assert.ok(takenOver);
    assert.equal(takenOver.attempts, 2);
  });

  it("purges terminal messages past the retention window and keeps pending ones", async () => {
    await quiesceOutbox();
    const user = await createUser("purge");
    const { outbox } = buildWorker(new FakeTransport());

    const sentToken = await createToken(user.id);
    const sent = await outbox.enqueue(prisma, {
      userId: user.id,
      kind: "EMAIL_VERIFICATION",
      recipientEmail: user.email,
      authTokenId: sentToken.id,
      tokenSecret: RAW_TOKEN,
      maxAttempts: 5,
    });

    const pendingToken = await createToken(user.id, { purpose: "PASSWORD_RESET" });
    const pending = await outbox.enqueue(prisma, {
      userId: user.id,
      kind: "EMAIL_VERIFICATION",
      recipientEmail: user.email,
      authTokenId: pendingToken.id,
      tokenSecret: RAW_TOKEN,
      maxAttempts: 5,
    });

    assert.ok(await claimSpecific(outbox, "purge", sent.id));
    await outbox.markSent({ messageId: sent.id, workerId: "purge" });
    await prisma.emailOutboxMessage.update({
      where: { id: sent.id },
      data: { createdAt: new Date(Date.now() - 10 * 24 * 3_600_000) },
    });

    const purged = await outbox.purgeCompleted(new Date(Date.now() - 72 * 3_600_000));

    assert.ok(purged >= 1);
    assert.equal(await prisma.emailOutboxMessage.count({ where: { id: sent.id } }), 0);
    assert.equal(await prisma.emailOutboxMessage.count({ where: { id: pending.id } }), 1);

    // Leave nothing deliverable behind for the other files in this run.
    await outbox.cancelPending({ userId: user.id, kind: "EMAIL_VERIFICATION" });
  });
});

// ---------------------------------------------------------------------------
// Configuration, backoff and templates: no database required.
// ---------------------------------------------------------------------------

describe("email configuration", () => {
  const baseEnv = {
    NODE_ENV: "development",
    EMAIL_FROM_ADDRESS: "no-reply@learnova.example",
    LEARNOVA_WEB_URL: "http://localhost:3000",
  };

  it("defaults to the local no-send transport with the agreed link lifetimes", () => {
    const config = resolveEmailConfig(baseEnv);

    assert.equal(config.transport, "console");
    assert.equal(config.fromAddress, "no-reply@learnova.example");
    assert.equal(config.fromName, "Learnova");
    assert.equal(config.webBaseUrl, "http://localhost:3000");
    assert.equal(config.verificationTtlSeconds, 86_400);
    assert.equal(config.passwordResetTtlSeconds, 1_800);
    assert.equal(config.outbox.maxAttempts, 5);
    assert.equal(config.outbox.workerEnabled, true);
    assert.equal(config.outbox.retentionHours, 72);
    assert.equal(config.consoleDirectory, null);
  });

  it("keeps the outbox worker off in tests unless it is asked for", () => {
    assert.equal(resolveEmailConfig({ ...baseEnv, NODE_ENV: "test" }).outbox.workerEnabled, false);
    assert.equal(
      resolveEmailConfig({
        ...baseEnv,
        NODE_ENV: "test",
        EMAIL_OUTBOX_WORKER_ENABLED: "true",
      }).outbox.workerEnabled,
      true,
    );
    assert.throws(
      () => resolveEmailConfig({ ...baseEnv, EMAIL_OUTBOX_WORKER_ENABLED: "sometimes" }),
      /EMAIL_OUTBOX_WORKER_ENABLED must be a boolean/,
    );
  });

  it("refuses to start a production deployment without real email delivery", () => {
    const production = {
      NODE_ENV: "production",
      EMAIL_FROM_ADDRESS: "no-reply@learnova.example",
      LEARNOVA_WEB_URL: "https://learnova.com",
    };

    assert.throws(() => resolveEmailConfig(production), /EMAIL_TRANSPORT=console is not allowed/);

    assert.throws(
      () =>
        resolveEmailConfig({
          ...production,
          EMAIL_TRANSPORT: "http",
          EMAIL_PROVIDER_API_KEY: "key",
        }),
      /EMAIL_HTTP_ENDPOINT is required/,
    );

    assert.throws(
      () =>
        resolveEmailConfig({
          ...production,
          EMAIL_TRANSPORT: "http",
          EMAIL_HTTP_ENDPOINT: "https://mail.example/send",
        }),
      /EMAIL_PROVIDER_API_KEY is required/,
    );

    assert.throws(
      () =>
        resolveEmailConfig({
          ...production,
          EMAIL_TRANSPORT: "http",
          EMAIL_HTTP_ENDPOINT: "http://mail.example/send",
          EMAIL_PROVIDER_API_KEY: "key",
        }),
      /EMAIL_HTTP_ENDPOINT must use https/,
    );

    assert.throws(
      () =>
        resolveEmailConfig({
          ...production,
          LEARNOVA_WEB_URL: "http://learnova.com",
          EMAIL_TRANSPORT: "http",
          EMAIL_HTTP_ENDPOINT: "https://mail.example/send",
          EMAIL_PROVIDER_API_KEY: "key",
        }),
      /LEARNOVA_WEB_URL must use https/,
    );

    assert.throws(
      () =>
        resolveEmailConfig({
          ...production,
          EMAIL_FROM_ADDRESS: "",
          EMAIL_TRANSPORT: "http",
          EMAIL_HTTP_ENDPOINT: "https://mail.example/send",
          EMAIL_PROVIDER_API_KEY: "key",
        }),
      /EMAIL_FROM_ADDRESS is required/,
    );

    const valid = resolveEmailConfig({
      ...production,
      EMAIL_TRANSPORT: "http",
      EMAIL_HTTP_ENDPOINT: "https://mail.example/send",
      EMAIL_PROVIDER_API_KEY: "key",
    });

    assert.equal(valid.transport, "http");
    assert.equal(valid.http.endpoint, "https://mail.example/send");
    assert.equal(valid.outbox.workerEnabled, true);
  });

  it("rejects an unknown transport and out-of-range lifetimes instead of clamping", () => {
    assert.throws(
      () => resolveEmailConfig({ ...baseEnv, EMAIL_TRANSPORT: "smtp" }),
      /EMAIL_TRANSPORT must be either 'console' or 'http'/,
    );
    assert.throws(
      () => resolveEmailConfig({ ...baseEnv, EMAIL_VERIFICATION_TTL_SECONDS: "60" }),
      /EMAIL_VERIFICATION_TTL_SECONDS must be between 300 and 604800/,
    );
    assert.throws(
      () => resolveEmailConfig({ ...baseEnv, PASSWORD_RESET_TTL_SECONDS: "abc" }),
      /PASSWORD_RESET_TTL_SECONDS must be a whole number/,
    );
    assert.throws(
      () => resolveEmailConfig({ ...baseEnv, LEARNOVA_WEB_URL: "/relative" }),
      /LEARNOVA_WEB_URL must be an absolute URL/,
    );
  });

  it("backs off exponentially and stops at the ceiling", () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => backoffSeconds(attempt, 30, 600)),
      [30, 60, 120, 240, 480, 600, 600, 600],
    );
    assert.equal(backoffSeconds(0, 30, 600), 30);
  });
});

describe("email templates", () => {
  const link = `http://localhost:3000/verify-email?token=${RAW_TOKEN}`;

  it("renders verification copy with an expiry and no third-party assets", () => {
    const email = renderVerificationEmail({
      displayName: "Asha Menon",
      link,
      ttlSeconds: 86_400,
    });

    assert.match(email.subject, /Verify your email address/);
    assert.match(email.text, /Hi Asha Menon,/);
    assert.ok(email.text.includes(link));
    assert.match(email.text, /expires in 24 hours/);
    assert.match(email.text, /ignore this message/);
    assert.match(email.html, /<html lang="en">/);
    assert.ok(email.html.includes(link));
    assert.doesNotMatch(email.html, /<img/i, "no tracking pixels or remote images");
    assert.doesNotMatch(email.html, /<script/i);
    assert.doesNotMatch(email.html, /utm_|pixel|tracking/i);
    assert.doesNotMatch(email.text, /@/, "the body must not repeat the address");
  });

  it("renders reset copy that does not claim anyone was signed out yet", () => {
    const email = renderPasswordResetEmail({
      displayName: "Asha Menon",
      link: "http://localhost:3000/reset-password?token=" + RAW_TOKEN,
      ttlSeconds: 1_800,
    });

    assert.match(email.subject, /Reset your Learnova password/);
    assert.match(email.text, /expires in 30 minutes/);
    assert.match(email.text, /Nobody is signed out until a new password is saved/);
    assert.ok(email.html.includes("/reset-password?token="));
    assert.doesNotMatch(email.text, /password:/i);
  });

  it("renders the password-changed notice without any secret or link", () => {
    const email = renderPasswordChangedEmail({
      displayName: "Asha Menon",
      changedAtIso: "2026-10-27T10:00:00.000Z",
    });

    assert.match(email.subject, /password was changed/);
    assert.match(email.text, /2026-10-27T10:00:00.000Z/);
    assert.match(email.text, /signed out/);
    assert.doesNotMatch(email.text, /token/i);
    assert.doesNotMatch(email.html, /href=/);
  });

  it("escapes interpolated names and formats durations", () => {
    assert.equal(escapeHtml('<script>"x"</script>'), "&lt;script&gt;&quot;x&quot;&lt;/script&gt;");

    const email = renderVerificationEmail({
      displayName: "<b>Asha</b>",
      link,
      ttlSeconds: 3_600,
    });

    assert.doesNotMatch(email.html, /<b>/);
    assert.match(email.text, /expires in 1 hour/);

    assert.equal(formatDuration(86_400), "24 hours");
    assert.equal(formatDuration(172_800), "2 days");
    assert.equal(formatDuration(1_800), "30 minutes");
    assert.equal(formatDuration(45), "1 minute");
  });
});
