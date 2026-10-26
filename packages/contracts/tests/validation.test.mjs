import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import contracts from "../.test-build/index.js";

const {
  parseForgotPasswordRequest,
  parseLoginRequest,
  parseLogoutRequest,
  parseParentRegistrationRequest,
  parseResendVerificationRequest,
  parseResetPasswordRequest,
  parseSessionIdParam,
  parseStudentRegistrationRequest,
  parseTeacherRegistrationRequest,
  parseVerifyEmailRequest,
  parseRefreshRequest,
} = contracts;

const VALID_TOKEN = "a".repeat(43);

function studentPayload(overrides = {}) {
  return {
    fullName: "Asha Menon",
    email: "  Asha.Menon@Example.COM  ",
    password: "correct horse battery",
    grade: "7",
    language: "english",
    guardianConsent: true,
    acceptedTerms: true,
    ...overrides,
  };
}

function teacherPayload(overrides = {}) {
  return {
    fullName: "Ravi Kumar",
    email: "ravi@example.com",
    password: "correct horse battery",
    subjects: ["mathematics", "physics"],
    classes: ["7", 6, "7"],
    language: "malayalam",
    experienceYears: "5",
    introduction: "I teach mathematics and physics for middle school.",
    acceptedTerms: true,
    ...overrides,
  };
}

function parentPayload(overrides = {}) {
  return {
    fullName: "Meera Menon",
    email: "meera@example.com",
    password: "correct horse battery",
    acceptedTerms: true,
    ...overrides,
  };
}

function fieldNames(result) {
  return result.ok ? [] : result.errors.map((error) => error.field);
}

test("student registration accepts the existing frontend fields", () => {
  const result = parseStudentRegistrationRequest(studentPayload());

  assert.equal(result.ok, true);
  assert.equal(result.value.grade, 7);
  assert.equal(result.value.language, "english");
  assert.equal(result.value.normalizedEmail, "asha.menon@example.com");
  assert.equal(result.value.email, "Asha.Menon@Example.COM");
  assert.equal(result.value.guardianConsent, true);
});

test("student grade must be an integer between 1 and 12", () => {
  for (const grade of [0, 13, -1, "6.5", "", "eleven", null]) {
    const result = parseStudentRegistrationRequest(studentPayload({ grade }));

    assert.equal(result.ok, false, `grade ${String(grade)} should be rejected`);
    assert.equal(fieldNames(result).includes("grade"), true);
  }

  for (const grade of [1, 12, "1", "12"]) {
    assert.equal(
      parseStudentRegistrationRequest(studentPayload({ grade })).ok,
      true,
      `grade ${String(grade)} should be accepted`,
    );
  }
});

test("student registration cannot choose a role, status or id", () => {
  const privileged = [
    { role: "ADMIN" },
    { roles: ["ADMIN"] },
    { status: "ACTIVE" },
    { accountStatus: "ACTIVE" },
    { isAdmin: true },
    { emailVerifiedAt: new Date().toISOString() },
    { id: randomUUID() },
    { passwordHash: "$argon2id$v=19$m=65536,t=3,p=4$abc$def" },
  ];

  for (const override of privileged) {
    const field = Object.keys(override)[0];
    const result = parseStudentRegistrationRequest(studentPayload(override));

    assert.equal(result.ok, false, `${field} must be rejected`);
    assert.equal(fieldNames(result).includes(field), true);
  }
});

test("student registration requires guardian acknowledgement", () => {
  const result = parseStudentRegistrationRequest(
    studentPayload({ guardianConsent: false }),
  );

  assert.equal(result.ok, false);
  assert.equal(fieldNames(result).includes("guardianConsent"), true);
});

test("passwords shorter than eight characters are rejected", () => {
  const result = parseStudentRegistrationRequest(
    studentPayload({ password: "short" }),
  );

  assert.equal(result.ok, false);
  assert.equal(fieldNames(result).includes("password"), true);
});

test("teacher registration accepts subjects, classes and experience", () => {
  const result = parseTeacherRegistrationRequest(teacherPayload());

  assert.equal(result.ok, true);
  assert.deepEqual(result.value.subjects, ["mathematics", "physics"]);
  assert.deepEqual(result.value.classes, [6, 7]);
  assert.equal(result.value.experienceYears, 5);
});

test("teacher experience must stay within 0-60 years", () => {
  for (const experienceYears of [-1, 61, "many", 3.5]) {
    const result = parseTeacherRegistrationRequest(
      teacherPayload({ experienceYears }),
    );

    assert.equal(result.ok, false, `experience ${String(experienceYears)}`);
    assert.equal(fieldNames(result).includes("experienceYears"), true);
  }

  assert.equal(
    parseTeacherRegistrationRequest(teacherPayload({ experienceYears: 0 })).ok,
    true,
  );
  assert.equal(
    parseTeacherRegistrationRequest(teacherPayload({ experienceYears: 60 })).ok,
    true,
  );
});

test("teacher classes must be within 1-12 and subjects must be supported", () => {
  const badClass = parseTeacherRegistrationRequest(
    teacherPayload({ classes: ["13"] }),
  );
  const badSubject = parseTeacherRegistrationRequest(
    teacherPayload({ subjects: ["astrology"] }),
  );
  const emptySubjects = parseTeacherRegistrationRequest(
    teacherPayload({ subjects: [] }),
  );

  assert.equal(badClass.ok, false);
  assert.equal(fieldNames(badClass).includes("classes"), true);
  assert.equal(badSubject.ok, false);
  assert.equal(fieldNames(badSubject).includes("subjects"), true);
  assert.equal(emptySubjects.ok, false);
});

test("teacher introduction must meet the minimum length", () => {
  const result = parseTeacherRegistrationRequest(
    teacherPayload({ introduction: "Too short" }),
  );

  assert.equal(result.ok, false);
  assert.equal(fieldNames(result).includes("introduction"), true);
});

test("parent registration requires only identity, credential and terms", () => {
  const result = parseParentRegistrationRequest(parentPayload());

  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.value).sort(), [
    "acceptedTerms",
    "email",
    "fullName",
    "normalizedEmail",
    "password",
  ]);
});

test("login defaults to a web session and rejects unsupported client types", () => {
  const defaults = parseLoginRequest({
    email: "Student@Example.com",
    password: "correct horse battery",
  });

  assert.equal(defaults.ok, true);
  assert.equal(defaults.value.clientType, "WEB");
  assert.equal(defaults.value.rememberMe, false);
  assert.equal(defaults.value.normalizedEmail, "student@example.com");

  const mobile = parseLoginRequest({
    email: "student@example.com",
    password: "correct horse battery",
    clientType: "MOBILE",
    rememberMe: true,
  });

  assert.equal(mobile.ok, true);
  assert.equal(mobile.value.clientType, "MOBILE");
  assert.equal(mobile.value.rememberMe, true);

  const invalid = parseLoginRequest({
    email: "student@example.com",
    password: "correct horse battery",
    clientType: "DESKTOP",
  });

  assert.equal(invalid.ok, false);
  assert.equal(fieldNames(invalid).includes("clientType"), true);
});

test("login rejects an empty password", () => {
  const result = parseLoginRequest({
    email: "student@example.com",
    password: "",
  });

  assert.equal(result.ok, false);
  assert.equal(fieldNames(result).includes("password"), true);
});

test("verification and reset tokens must look like opaque tokens", () => {
  assert.equal(parseVerifyEmailRequest({ token: VALID_TOKEN }).ok, true);
  assert.equal(parseVerifyEmailRequest({ token: "short" }).ok, false);
  assert.equal(
    parseVerifyEmailRequest({ token: `${"a".repeat(40)} has space` }).ok,
    false,
  );

  const reset = parseResetPasswordRequest({
    token: VALID_TOKEN,
    password: "another secure password",
  });

  assert.equal(reset.ok, true);

  const weakReset = parseResetPasswordRequest({
    token: VALID_TOKEN,
    password: "short",
  });

  assert.equal(weakReset.ok, false);
  assert.equal(fieldNames(weakReset).includes("password"), true);
});

test("resend verification and forgot password normalise the email", () => {
  const resend = parseResendVerificationRequest({
    email: " Student@Example.COM ",
  });
  const forgot = parseForgotPasswordRequest({ email: "Student@Example.COM" });

  assert.equal(resend.ok, true);
  assert.equal(resend.value.normalizedEmail, "student@example.com");
  assert.equal(forgot.ok, true);
  assert.equal(forgot.value.normalizedEmail, "student@example.com");
});

test("logout defaults to the current device only", () => {
  const defaults = parseLogoutRequest({});
  const allDevices = parseLogoutRequest({ allDevices: true });

  assert.deepEqual(defaults, { ok: true, value: { allDevices: false } });
  assert.deepEqual(allDevices, { ok: true, value: { allDevices: true } });
  assert.equal(parseLogoutRequest({ allDevices: "yes" }).ok, false);
});

test("refresh requests accept a mobile token but no secrets are required", () => {
  const web = parseRefreshRequest({});
  const mobile = parseRefreshRequest({
    clientType: "MOBILE",
    refreshToken: VALID_TOKEN,
  });

  assert.deepEqual(web, { ok: true, value: { clientType: "WEB" } });
  assert.equal(mobile.ok, true);
  assert.equal(mobile.value.refreshToken, VALID_TOKEN);
});

test("session id path parameter must be a UUID", () => {
  assert.equal(parseSessionIdParam(randomUUID()).ok, true);
  assert.equal(parseSessionIdParam("abc").ok, false);
  assert.equal(parseSessionIdParam(undefined).ok, false);
});

