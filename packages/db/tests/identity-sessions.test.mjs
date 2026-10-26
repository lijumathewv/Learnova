import { after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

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
  return randomBytes(32).toString("hex");
}

function minutesFromNow(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000);
}

async function createSession(userId, overrides = {}) {
  return prisma.authSession.create({
    data: {
      userId,
      clientType: "WEB",
      // Longer than every refresh token below, so the trigger added in Phase
      // 4.2.3 (a token may not outlive its session) is satisfied.
      expiresAt: minutesFromNow(120),
      ...overrides,
    },
  });
}

dbTest("auth tokens only store SHA-256 hex digests", async () => {
  const user = await createUser();

  await expectDatabaseError(
    prisma.authToken.create({
      data: {
        userId: user.id,
        purpose: "EMAIL_VERIFICATION",
        tokenHash: "raw-token-value",
        expiresAt: minutesFromNow(30),
      },
    }),
    /AuthToken_hash_check/,
  );

  const stored = await prisma.authToken.create({
    data: {
      userId: user.id,
      purpose: "EMAIL_VERIFICATION",
      tokenHash: tokenHash(),
      expiresAt: minutesFromNow(30),
    },
  });

  assert.match(stored.tokenHash, /^[0-9a-f]{64}$/);
  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("at most one active token may exist per user and purpose", async () => {
  const user = await createUser();
  const first = await prisma.authToken.create({
    data: {
      userId: user.id,
      purpose: "PASSWORD_RESET",
      tokenHash: tokenHash(),
      expiresAt: minutesFromNow(30),
    },
  });

  await expectDatabaseError(
    prisma.authToken.create({
      data: {
        userId: user.id,
        purpose: "PASSWORD_RESET",
        tokenHash: tokenHash(),
        expiresAt: minutesFromNow(30),
      },
    }),
    /AuthToken_one_active_per_user_purpose_key|Unique constraint/i,
  );

  // A different purpose is allowed, and consuming the active token frees the slot.
  await prisma.authToken.create({
    data: {
      userId: user.id,
      purpose: "EMAIL_VERIFICATION",
      tokenHash: tokenHash(),
      expiresAt: minutesFromNow(30),
    },
  });

  await prisma.authToken.update({
    where: { id: first.id },
    data: { consumedAt: new Date() },
  });

  const replacement = await prisma.authToken.create({
    data: {
      userId: user.id,
      purpose: "PASSWORD_RESET",
      tokenHash: tokenHash(),
      expiresAt: minutesFromNow(30),
    },
  });

  assert.notEqual(replacement.id, first.id);
  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("token expiry must be in the future relative to creation", async () => {
  const user = await createUser();
  const createdAt = new Date(Date.now() - 60 * 60 * 1000);

  await expectDatabaseError(
    prisma.authToken.create({
      data: {
        userId: user.id,
        purpose: "EMAIL_VERIFICATION",
        tokenHash: tokenHash(),
        createdAt,
        expiresAt: new Date(createdAt.getTime() - 1000),
      },
    }),
    /AuthToken_expiry_check/,
  );

  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("sessions must expire after they are created", async () => {
  const user = await createUser();
  const createdAt = new Date(Date.now() - 60 * 60 * 1000);

  await expectDatabaseError(
    createSession(user.id, {
      createdAt,
      expiresAt: new Date(createdAt.getTime() - 1000),
    }),
    /AuthSession_expiry_check/,
  );

  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("revoked sessions require a timestamp and a reason", async () => {
  const user = await createUser();

  await expectDatabaseError(
    createSession(user.id, { status: "REVOKED" }),
    /AuthSession_revocation_state_check/,
  );

  await expectDatabaseError(
    createSession(user.id, {
      status: "REVOKED",
      revokedAt: new Date(),
    }),
    /AuthSession_revocation_state_check/,
  );

  const session = await createSession(user.id);

  await expectDatabaseError(
    prisma.authSession.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    }),
    /AuthSession_revocation_state_check/,
  );

  const revoked = await prisma.authSession.update({
    where: { id: session.id },
    data: {
      status: "REVOKED",
      revokedAt: new Date(),
      revokedReason: "USER_LOGOUT",
    },
  });

  assert.equal(revoked.status, "REVOKED");
  assert.equal(revoked.revokedReason, "USER_LOGOUT");
  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("refresh token digests are unique, hashed and rotatable", async () => {
  const user = await createUser();
  const session = await createSession(user.id);
  const issuedAt = new Date(Date.now() - 1000);
  const digest = tokenHash();

  await expectDatabaseError(
    prisma.sessionRefreshToken.create({
      data: {
        sessionId: session.id,
        tokenHash: "not-a-digest",
        issuedAt,
        expiresAt: minutesFromNow(60),
      },
    }),
    /SessionRefreshToken_hash_check/,
  );

  const first = await prisma.sessionRefreshToken.create({
    data: {
      sessionId: session.id,
      tokenHash: digest,
      issuedAt,
      expiresAt: minutesFromNow(60),
    },
  });

  await expectDatabaseError(
    prisma.sessionRefreshToken.create({
      data: {
        sessionId: session.id,
        tokenHash: digest,
        issuedAt,
        expiresAt: minutesFromNow(60),
      },
    }),
    /SessionRefreshToken_tokenHash_key|Unique constraint/i,
  );

  // Since Phase 4.2.3 a session holds at most one valid token at a time.
  await expectDatabaseError(
    prisma.sessionRefreshToken.create({
      data: {
        sessionId: session.id,
        tokenHash: tokenHash(),
        issuedAt,
        expiresAt: minutesFromNow(60),
      },
    }),
    /SessionRefreshToken_one_active_per_session_key|Unique constraint/i,
  );

  // Rotation order: consume the current token, insert its successor, then link.
  await prisma.sessionRefreshToken.update({
    where: { id: first.id },
    data: { consumedAt: new Date() },
  });

  const second = await prisma.sessionRefreshToken.create({
    data: {
      sessionId: session.id,
      tokenHash: tokenHash(),
      issuedAt,
      expiresAt: minutesFromNow(60),
    },
  });

  const rotated = await prisma.sessionRefreshToken.update({
    where: { id: first.id },
    data: { replacedByTokenId: second.id },
  });

  assert.equal(rotated.replacedByTokenId, second.id);
  assert.notEqual(second.id, first.id);
  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("session IP addresses are stored only as digests", async () => {
  const user = await createUser();

  await expectDatabaseError(
    createSession(user.id, { ipHash: "203.0.113.10" }),
    /AuthSession_ip_hash_check/,
  );

  const session = await createSession(user.id, { ipHash: tokenHash() });

  assert.match(session.ipHash, /^[0-9a-f]{64}$/);
  await prisma.user.delete({ where: { id: user.id } });
});

