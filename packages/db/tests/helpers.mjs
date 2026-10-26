// Shared fixtures for Phase 4.2.1 identity schema integration tests.
//
// These tests only run against a local test database supplied through
// TEST_DATABASE_URL (for example learnpassport_test). They never touch the
// development database implicitly, and they are skipped when the variable is
// missing or points at a non-local host.
//
// Set REQUIRE_DATABASE_TESTS=1 (CI does) to turn that skip into a hard failure:
// a required suite must never report success without running.
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";

import prismaModule from "@prisma/client";

const { PrismaClient } = prismaModule;

export const EMAIL_SUFFIX = "@identity-test.example";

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

export const skipReason = resolveSkipReason(process.env.TEST_DATABASE_URL);

if (process.env.REQUIRE_DATABASE_TESTS === "1" && skipReason) {
  throw new Error(
    `Database integration tests are required but cannot run: ${skipReason}. ` +
      "Point TEST_DATABASE_URL at a disposable local or CI database and apply " +
      "migrations with `pnpm --filter @learnpassport/db db:deploy` first.",
  );
}

export const prisma = skipReason
  ? null
  : new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_URL });

export function dbTest(name, fn) {
  test(name, { skip: skipReason }, fn);
}

export function uniqueEmail(prefix = "user") {
  return `${prefix}-${randomUUID()}${EMAIL_SUFFIX}`;
}

export async function createUser(overrides = {}) {
  const email = overrides.email ?? uniqueEmail();

  return prisma.user.create({
    data: {
      displayName: "Identity Test Person",
      ...overrides,
      email,
      normalizedEmail: email.trim().toLowerCase(),
    },
  });
}

export async function expectDatabaseError(promise, pattern) {
  await assert.rejects(promise, (error) => {
    const message = String(error?.message ?? error);

    assert.match(message, pattern);

    return true;
  });
}

export async function cleanupIdentityTestData() {
  const emailFilter = { endsWith: EMAIL_SUFFIX, mode: "insensitive" };

  await prisma.auditEvent.deleteMany({
    where: {
      OR: [
        { actor: { is: { email: emailFilter } } },
        { subject: { is: { email: emailFilter } } },
        // Some constraint tests write an audit row with no actor or subject (a
        // null actor is exactly what they are checking), so the email filter
        // cannot find them. They are identified by the request id the test sets.
        { requestId: "req-identity-test" },
        { requestId: { startsWith: "lifecycle-" } },
        // The resource-pair test deletes its actor itself, which nulls
        // `actorUserId` before this hook runs; the fixture resource identifies it.
        { resourceType: "GuardianConsentRecord", resourceId: "consent-record-id" },
      ],
    },
  });

  // GuardianConsentRecord.studentProfileId is ON DELETE RESTRICT, so consent
  // rows must be removed before the profile-owning users.
  await prisma.guardianConsentRecord.deleteMany({
    where: {
      OR: [
        { studentProfile: { user: { email: emailFilter } } },
        {
          relationship: {
            parentProfile: { user: { email: emailFilter } },
          },
        },
      ],
    },
  });

  // Role rows granted by test users must go first: UserRole.grantedByUserId is
  // ON DELETE RESTRICT.
  await prisma.userRole.deleteMany({
    where: {
      OR: [
        { user: { email: emailFilter } },
        { grantedBy: { is: { email: emailFilter } } },
      ],
    },
  });
  await prisma.user.deleteMany({ where: { email: emailFilter } });
  await prisma.subject.deleteMany({ where: { code: { startsWith: "test-" } } });
}
