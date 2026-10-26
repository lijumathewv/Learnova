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

function sha256Like() {
  return randomBytes(32).toString("hex");
}

dbTest("audit metadata rejects known secret keys", async () => {
  const actor = await createUser({ displayName: "Audit Actor" });

  for (const secretKey of [
    "password",
    "passwordHash",
    "newPassword",
    "token",
    "tokenHash",
    "refreshToken",
    "sessionSecret",
    "authorization",
  ]) {
    await expectDatabaseError(
      prisma.auditEvent.create({
        data: {
          action: "LOGIN_FAILED",
          actorUserId: actor.id,
          metadata: { [secretKey]: "should-never-be-stored" },
        },
      }),
      /AuditEvent_redacted_metadata_check/,
    );
  }

  await prisma.user.delete({ where: { id: actor.id } });
});

dbTest("audit metadata accepts redacted scalar facts", async () => {
  const actor = await createUser({ displayName: "Audit Writer" });
  const event = await prisma.auditEvent.create({
    data: {
      action: "LOGIN_SUCCEEDED",
      actorUserId: actor.id,
      subjectUserId: actor.id,
      requestId: "req-identity-test",
      ipHash: sha256Like(),
      metadata: { method: "password", attempts: 1, mfa: false },
    },
  });

  assert.equal(event.action, "LOGIN_SUCCEEDED");
  assert.deepEqual(event.metadata, {
    method: "password",
    attempts: 1,
    mfa: false,
  });

  await prisma.user.delete({ where: { id: actor.id } });
});

dbTest("audit resources are either fully identified or absent", async () => {
  const actor = await createUser({ displayName: "Audit Resource Writer" });

  await expectDatabaseError(
    prisma.auditEvent.create({
      data: {
        action: "TEACHER_VERIFICATION_UPDATED",
        actorUserId: actor.id,
        resourceType: "TeacherProfile",
      },
    }),
    /AuditEvent_resource_pair_check/,
  );

  await expectDatabaseError(
    prisma.auditEvent.create({
      data: {
        action: "TEACHER_VERIFICATION_UPDATED",
        actorUserId: actor.id,
        resourceId: "teacher-profile-id",
      },
    }),
    /AuditEvent_resource_pair_check/,
  );

  const event = await prisma.auditEvent.create({
    data: {
      action: "GUARDIAN_CONSENT_RECORDED",
      actorUserId: actor.id,
      resourceType: "GuardianConsentRecord",
      resourceId: "consent-record-id",
    },
  });

  assert.equal(event.resourceType, "GuardianConsentRecord");
  await prisma.user.delete({ where: { id: actor.id } });
});

dbTest("audit IP addresses are stored only as digests", async () => {
  const actor = await createUser({ displayName: "Audit IP Writer" });

  await expectDatabaseError(
    prisma.auditEvent.create({
      data: {
        action: "REGISTRATION_REQUESTED",
        ipHash: "203.0.113.10",
      },
    }),
    /AuditEvent_ip_hash_check/,
  );

  const event = await prisma.auditEvent.create({
    data: { action: "REGISTRATION_REQUESTED", ipHash: sha256Like() },
  });

  assert.match(event.ipHash, /^[0-9a-f]{64}$/);
  await prisma.auditEvent.delete({ where: { id: event.id } });
  await prisma.user.delete({ where: { id: actor.id } });
});
