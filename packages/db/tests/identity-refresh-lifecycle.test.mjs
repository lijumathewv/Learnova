// Migration tests for the Phase 4.2.3 refresh-token invariants.
//
// These assertions only hold if the additive migration
// `20261027120000_phase4_2_3_auth_sessions` has been applied: a partial unique
// index, a cross-table trigger and two new audit actions.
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

async function createSession(userId, expiresInMinutes = 120) {
  return prisma.authSession.create({
    data: {
      userId,
      clientType: "WEB",
      expiresAt: minutesFromNow(expiresInMinutes),
    },
  });
}

async function createRefreshToken(sessionId, expiresInMinutes = 60) {
  return prisma.sessionRefreshToken.create({
    data: {
      sessionId,
      tokenHash: tokenHash(),
      issuedAt: new Date(Date.now() - 1000),
      expiresAt: minutesFromNow(expiresInMinutes),
    },
  });
}

dbTest("a session can only hold one valid refresh token", async () => {
  const user = await createUser();
  const session = await createSession(user.id);
  const current = await createRefreshToken(session.id);

  await expectDatabaseError(
    createRefreshToken(session.id),
    /SessionRefreshToken_one_active_per_session_key|Unique constraint/i,
  );

  // Consuming the token frees the slot, which is how rotation works.
  await prisma.sessionRefreshToken.update({
    where: { id: current.id },
    data: { consumedAt: new Date() },
  });
  const rotated = await createRefreshToken(session.id);

  // Revoking a token frees it too: logout-all revokes every token of a session.
  await prisma.sessionRefreshToken.update({
    where: { id: rotated.id },
    data: { revokedAt: new Date() },
  });
  const afterRevocation = await createRefreshToken(session.id);

  assert.notEqual(rotated.id, current.id);
  assert.notEqual(afterRevocation.id, rotated.id);
  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("a refresh token may not outlive its session", async () => {
  const user = await createUser();
  const session = await createSession(user.id, 30);

  await expectDatabaseError(
    createRefreshToken(session.id, 120),
    /must not be after AuthSession.expiresAt/,
  );

  const token = await createRefreshToken(session.id, 10);

  // Extending the expiry after the fact is refused as well.
  await expectDatabaseError(
    prisma.sessionRefreshToken.update({
      where: { id: token.id },
      data: { expiresAt: minutesFromNow(240) },
    }),
    /must not be after AuthSession.expiresAt/,
  );

  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("a refresh token can only ever have one successor", async () => {
  const user = await createUser();
  const session = await createSession(user.id);

  const first = await createRefreshToken(session.id);
  await prisma.sessionRefreshToken.update({
    where: { id: first.id },
    data: { consumedAt: new Date() },
  });
  const successor = await createRefreshToken(session.id);

  // `first` now points at `successor`, which occupies the unique slot.
  await prisma.sessionRefreshToken.update({
    where: { id: first.id },
    data: { replacedByTokenId: successor.id },
  });

  const other = await prisma.sessionRefreshToken.create({
    data: {
      sessionId: session.id,
      tokenHash: tokenHash(),
      issuedAt: new Date(Date.now() - 2000),
      expiresAt: minutesFromNow(10),
      consumedAt: new Date(Date.now() - 1000),
    },
  });

  await expectDatabaseError(
    prisma.sessionRefreshToken.update({
      where: { id: other.id },
      data: { replacedByTokenId: successor.id },
    }),
    /SessionRefreshToken_replacedByTokenId_key|Unique constraint/i,
  );

  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("the session audit actions are available to the application", async () => {
  const user = await createUser();

  for (const action of ["SESSION_REFRESHED", "REFRESH_TOKEN_REUSE_DETECTED"]) {
    const event = await prisma.auditEvent.create({
      data: {
        action,
        actorUserId: user.id,
        subjectUserId: user.id,
        resourceType: "User",
        resourceId: user.id,
        requestId: `lifecycle-${action}`,
        metadata: { clientType: "WEB" },
      },
    });

    assert.equal(event.action, action);
    assert.deepEqual(event.metadata, { clientType: "WEB" });
  }

  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("a rotation chain stays valid when each predecessor is consumed first", async () => {
  const user = await createUser();
  const session = await createSession(user.id);
  const consumedIds = [];

  let current = await createRefreshToken(session.id);

  for (let step = 0; step < 3; step += 1) {
    consumedIds.push(current.id);

    await prisma.sessionRefreshToken.update({
      where: { id: current.id },
      data: { consumedAt: new Date() },
    });

    const successor = await createRefreshToken(session.id);

    await prisma.sessionRefreshToken.update({
      where: { id: current.id },
      data: { replacedByTokenId: successor.id },
    });

    current = successor;
  }

  assert.equal(consumedIds.length, 3);
  assert.equal(new Set(consumedIds).size, 3);

  const chain = await prisma.sessionRefreshToken.findMany({
    where: { sessionId: session.id },
    orderBy: { issuedAt: "asc" },
  });

  assert.equal(chain.length, 4);
  assert.equal(chain.filter((token) => token.consumedAt === null).length, 1);
  assert.equal(chain.at(-1).id, current.id);

  const valid = await prisma.sessionRefreshToken.count({
    where: { sessionId: session.id, consumedAt: null, revokedAt: null },
  });

  assert.equal(valid, 1);
  await prisma.user.delete({ where: { id: user.id } });
});
