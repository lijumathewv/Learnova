// Phase 4.2.4 email outbox schema invariants.
//
// These assertions live in the database, not only in the service that writes the
// rows: a future code path that forgets a rule must fail loudly instead of
// leaving a deliverable message with no token, no owner or an unbounded retry
// budget behind.
//
// The suite self-skips without TEST_DATABASE_URL and refuses a non-local host;
// REQUIRE_DATABASE_TESTS=1 turns that skip into a failure in CI.
import { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
  cleanupIdentityTestData,
  createUser,
  dbTest,
  expectDatabaseError,
  prisma,
  skipReason,
} from "./helpers.mjs";

after(async () => {
  if (!skipReason) {
    await cleanupIdentityTestData();
    await prisma.$disconnect();
  }
});

function tokenHash() {
  return `${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
}

async function createAuthToken(userId, purpose = "EMAIL_VERIFICATION") {
  return prisma.authToken.create({
    data: {
      userId,
      purpose,
      tokenHash: tokenHash(),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
    select: { id: true },
  });
}

function message(userId, overrides = {}) {
  return {
    userId,
    kind: "EMAIL_VERIFICATION",
    recipientEmail: "recipient@identity-test.example",
    tokenSecret: "a".repeat(43),
    ...overrides,
  };
}

dbTest("stores a pending message and its token", async () => {
  const user = await createUser();
  const token = await createAuthToken(user.id);

  const created = await prisma.emailOutboxMessage.create({
    data: message(user.id, { authTokenId: token.id }),
  });

  assert.equal(created.status, "PENDING");
  assert.equal(created.attempts, 0);
  assert.equal(created.maxAttempts, 5);
  assert.equal(created.tokenSecret, "a".repeat(43));
  assert.ok(created.nextAttemptAt instanceof Date);
});

dbTest("refuses a token that is not a base64url secret", async () => {
  const user = await createUser();

  await expectDatabaseError(
    prisma.emailOutboxMessage.create({
      data: message(user.id, { tokenSecret: "not a valid token!" }),
    }),
    /EmailOutboxMessage_token_secret_check/,
  );
});

dbTest("refuses a recipient that cannot be delivered to", async () => {
  const user = await createUser();

  await expectDatabaseError(
    prisma.emailOutboxMessage.create({
      data: message(user.id, { recipientEmail: "no-at-sign" }),
    }),
    /EmailOutboxMessage_recipient_email_check/,
  );
});

dbTest("refuses a terminal status without its timestamp or with a token", async () => {
  const user = await createUser();
  const created = await prisma.emailOutboxMessage.create({
    data: message(user.id),
  });

  await expectDatabaseError(
    prisma.emailOutboxMessage.update({
      where: { id: created.id },
      // No token left, but still no timestamp for a terminal status.
      data: { status: "SENT", tokenSecret: null },
    }),
    /EmailOutboxMessage_terminal_timestamp_check/,
  );

  await expectDatabaseError(
    prisma.emailOutboxMessage.update({
      where: { id: created.id },
      data: { status: "SENT", sentAt: new Date() },
    }),
    /EmailOutboxMessage_secret_scrubbed_check/,
  );

  const delivered = await prisma.emailOutboxMessage.update({
    where: { id: created.id },
    data: { status: "SENT", sentAt: new Date(), tokenSecret: null },
  });

  assert.equal(delivered.status, "SENT");
  assert.equal(delivered.tokenSecret, null);
});

dbTest("refuses an attempt count beyond the budget", async () => {
  const user = await createUser();
  const created = await prisma.emailOutboxMessage.create({
    data: message(user.id, { maxAttempts: 2 }),
  });

  await expectDatabaseError(
    prisma.emailOutboxMessage.update({
      where: { id: created.id },
      data: { attempts: 3 },
    }),
    /EmailOutboxMessage_attempt_bounds_check/,
  );
});

dbTest("refuses a free-form failure reason", async () => {
  const user = await createUser();
  const created = await prisma.emailOutboxMessage.create({
    data: message(user.id),
  });

  await expectDatabaseError(
    prisma.emailOutboxMessage.update({
      where: { id: created.id },
      data: { lastErrorCode: "provider said: mailbox does not exist" },
    }),
    /EmailOutboxMessage_error_code_check/,
  );

  const failed = await prisma.emailOutboxMessage.update({
    where: { id: created.id },
    data: {
      status: "FAILED",
      failedAt: new Date(),
      tokenSecret: null,
      lastErrorCode: "PROVIDER_HTTP_550",
    },
  });

  assert.equal(failed.lastErrorCode, "PROVIDER_HTTP_550");
});

dbTest("allows one live message per token and reuses the slot after cancel", async () => {
  const user = await createUser();
  const token = await createAuthToken(user.id);

  const first = await prisma.emailOutboxMessage.create({
    data: message(user.id, { authTokenId: token.id }),
  });

  await expectDatabaseError(
    prisma.emailOutboxMessage.create({
      data: message(user.id, { authTokenId: token.id }),
    }),
    // Prisma reports the partial unique index as a field-level unique failure.
    /Unique constraint failed on the fields/,
  );

  await prisma.emailOutboxMessage.update({
    where: { id: first.id },
    data: { status: "CANCELLED", cancelledAt: new Date(), tokenSecret: null },
  });

  const replacement = await prisma.emailOutboxMessage.create({
    data: message(user.id, { authTokenId: token.id }),
  });

  assert.equal(replacement.status, "PENDING");
});

dbTest("removes messages when their owner is deleted", async () => {
  const user = await createUser();

  await prisma.emailOutboxMessage.create({ data: message(user.id) });
  await prisma.user.delete({ where: { id: user.id } });

  assert.equal(
    await prisma.emailOutboxMessage.count({ where: { userId: user.id } }),
    0,
  );
});
