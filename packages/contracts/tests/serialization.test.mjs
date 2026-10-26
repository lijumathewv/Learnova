import test from "node:test";
import assert from "node:assert/strict";

import contracts from "../.test-build/index.js";

const {
  GENERIC_AUTH_ERROR_MESSAGE,
  createApiError,
  serializeAuthenticatedUser,
  serializeSessionList,
  serializeSessionSummary,
  toValidationApiError,
} = contracts;

const CREATED_AT = new Date("2026-01-02T03:04:05.000Z");

function userRecord(overrides = {}) {
  return {
    id: "6f1a1c7a-4d34-4a1a-9c1c-3b7c7f5c2a11",
    email: "Asha@Example.com",
    displayName: "Asha Menon",
    status: "PENDING_VERIFICATION",
    emailVerifiedAt: null,
    createdAt: CREATED_AT,
    roles: [{ role: "STUDENT" }],
    studentProfile: { grade: 7, preferredLanguage: "english" },
    // Everything below must never reach a public response.
    normalizedEmail: "asha@example.com",
    passwordHash: "$argon2id$v=19$m=65536,t=3,p=4$hash$digest",
    credential: { passwordHash: "$argon2id$secret" },
    ipHash: "f".repeat(64),
    tokenHash: "e".repeat(64),
    sessions: [{ id: "session", refreshTokenHash: "d".repeat(64) }],
    auditEvents: [{ metadata: { ipHash: "c".repeat(64) } }],
    ...overrides,
  };
}

test("public user representation is an allowlist", () => {
  const safe = serializeAuthenticatedUser(userRecord());

  assert.deepEqual(Object.keys(safe).sort(), [
    "createdAt",
    "displayName",
    "email",
    "emailVerifiedAt",
    "id",
    "roles",
    "status",
    "studentProfile",
  ]);
  assert.deepEqual(safe.studentProfile, {
    grade: 7,
    preferredLanguage: "english",
  });
  assert.equal(safe.createdAt, "2026-01-02T03:04:05.000Z");
  assert.equal(safe.emailVerifiedAt, null);

  const serialized = JSON.stringify(safe);

  for (const secret of [
    "argon2",
    "passwordHash",
    "normalizedEmail",
    "ipHash",
    "tokenHash",
    "refreshTokenHash",
  ]) {
    assert.equal(serialized.includes(secret), false, secret);
  }
});

test("roles are deduplicated, sorted and restricted to known values", () => {
  const safe = serializeAuthenticatedUser(
    userRecord({
      roles: [
        { role: "TEACHER" },
        { role: "STUDENT" },
        "STUDENT",
        { role: "SUPERUSER" },
        { role: "PARENT" },
      ],
      studentProfile: null,
    }),
  );

  assert.deepEqual(safe.roles, ["PARENT", "STUDENT", "TEACHER"]);
  assert.equal("studentProfile" in safe, false);
});

test("teacher profile summary exposes courses but no review internals", () => {
  const safe = serializeAuthenticatedUser(
    userRecord({
      roles: [{ role: "TEACHER" }],
      studentProfile: null,
      teacherProfile: {
        introduction: "I teach mathematics and physics for middle school.",
        yearsOfExperience: 5,
        verificationStatus: "PENDING_REVIEW",
        approvalStatus: "PENDING",
        subjects: [{ subject: { code: "physics" } }, { subject: { code: "mathematics" } }],
        classLevels: [{ grade: 7 }, { grade: 6 }],
        languages: [{ languageCode: "english" }, { languageCode: "malayalam" }],
        reviewedByUserId: "internal-reviewer-id",
        paymentStatus: "PAID",
      },
    }),
  );

  assert.deepEqual(safe.teacherProfile.subjects, ["mathematics", "physics"]);
  assert.deepEqual(safe.teacherProfile.classes, [6, 7]);
  assert.deepEqual(safe.teacherProfile.languages, ["english", "malayalam"]);
  assert.equal(safe.teacherProfile.verificationStatus, "PENDING_REVIEW");
  assert.equal(safe.teacherProfile.approvalStatus, "PENDING");
  assert.equal("reviewedByUserId" in safe.teacherProfile, false);
  assert.equal("paymentStatus" in safe.teacherProfile, false);
});

test("session summary never exposes refresh-token digests", () => {
  const summary = serializeSessionSummary({
    id: "8b1a1c7a-4d34-4a1a-9c1c-3b7c7f5c2b22",
    clientType: "MOBILE",
    status: "ACTIVE",
    createdAt: CREATED_AT,
    lastActivityAt: "2026-01-02T04:00:00.000Z",
    expiresAt: "2026-02-01T03:04:05.000Z",
    revokedAt: null,
    revokedReason: null,
    deviceLabel: "iPhone 15",
    userAgent: "Learnova/1.0",
    ipHash: "a".repeat(64),
    tokenHash: "b".repeat(64),
    sessionSecret: "raw-secret",
  });

  assert.deepEqual(Object.keys(summary).sort(), [
    "clientType",
    "createdAt",
    "deviceLabel",
    "expiresAt",
    "id",
    "lastActiveAt",
    "revokedAt",
    "status",
    "userAgent",
  ]);
  assert.equal(summary.lastActiveAt, "2026-01-02T04:00:00.000Z");
  assert.equal(summary.revokedAt, null);

  const serialized = JSON.stringify(summary);

  for (const secret of ["raw-secret", "tokenHash", "ipHash"]) {
    assert.equal(serialized.includes(secret), false, secret);
  }
});

test("session lists serialize every entry", () => {
  const base = {
    clientType: "WEB",
    status: "REVOKED",
    createdAt: CREATED_AT,
    lastActivityAt: CREATED_AT,
    expiresAt: "2026-02-01T03:04:05.000Z",
    revokedAt: "2026-01-03T00:00:00.000Z",
  };

  const summaries = serializeSessionList([
    { ...base, id: "one" },
    { ...base, id: "two" },
  ]);

  assert.deepEqual(
    summaries.map((summary) => summary.id),
    ["one", "two"],
  );
  assert.equal(summaries[0].deviceLabel, null);
  assert.equal(summaries[1].userAgent, null);
});

test("standard error envelope keeps the documented shape", () => {
  const error = createApiError(
    "INVALID_CREDENTIALS",
    GENERIC_AUTH_ERROR_MESSAGE,
    "req-1",
  );

  assert.deepEqual(error, {
    code: "INVALID_CREDENTIALS",
    message: GENERIC_AUTH_ERROR_MESSAGE,
    requestId: "req-1",
  });
  assert.equal(error.message.includes("email"), false);
  assert.equal(error.message.includes("password"), false);
});

test("validation errors map field issues into details", () => {
  const error = toValidationApiError(
    [{ field: "grade", message: "Choose a class between 1 and 12." }],
    "req-2",
  );

  assert.equal(error.code, "VALIDATION_FAILED");
  assert.deepEqual(error.details, [
    { field: "grade", message: "Choose a class between 1 and 12." },
  ]);
});
