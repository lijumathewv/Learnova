import test from "node:test";
import assert from "node:assert/strict";

import contracts from "../.test-build/index.js";

const {
  ACCOUNT_STATUSES,
  AUTH_API_PREFIX,
  AUTH_ROUTES,
  GUARDIAN_CONSENT_PURPOSES,
  PUBLIC_REGISTRATION_ROLES,
  ROLE_PERMISSIONS,
  ROLES,
  TEACHER_VERIFICATION_STATUSES,
  findAuthRoute,
  isAdministrator,
  isPublicRegistrationRole,
  isRole,
  resolvePermissions,
} = contracts;

test("role vocabulary matches the Prisma enum", () => {
  assert.deepEqual([...ROLES], ["STUDENT", "TEACHER", "PARENT", "ADMIN"]);
});

test("public registration roles exclude ADMIN", () => {
  assert.deepEqual(
    [...PUBLIC_REGISTRATION_ROLES],
    ["STUDENT", "TEACHER", "PARENT"],
  );
  assert.equal(PUBLIC_REGISTRATION_ROLES.includes("ADMIN"), false);
  for (const role of PUBLIC_REGISTRATION_ROLES) {
    assert.equal(ROLES.includes(role), true);
  }
});

test("account status vocabulary is explicit", () => {
  assert.deepEqual([...ACCOUNT_STATUSES], [
    "PENDING_VERIFICATION",
    "ACTIVE",
    "SUSPENDED",
    "DISABLED",
  ]);
});

test("teacher verification distinguishes review states", () => {
  assert.deepEqual([...TEACHER_VERIFICATION_STATUSES], [
    "NOT_SUBMITTED",
    "PENDING_REVIEW",
    "APPROVED",
    "REJECTED",
  ]);
});

test("guardian consent purposes are limited to reviewed purposes", () => {
  assert.deepEqual([...GUARDIAN_CONSENT_PURPOSES], [
    "ACCOUNT_CREATION",
    "AI_TUTORING",
    "TEACHER_BOOKING",
  ]);
});

test("isRole rejects unknown, mixed-case and non-string values", () => {
  assert.equal(isRole("STUDENT"), true);
  assert.equal(isRole("admin"), false);
  assert.equal(isRole("SUPER_ADMIN"), false);
  assert.equal(isRole(undefined), false);
  assert.equal(isRole({ role: "ADMIN" }), false);
});

test("isPublicRegistrationRole never accepts ADMIN", () => {
  assert.equal(isPublicRegistrationRole("ADMIN"), false);
  assert.equal(isPublicRegistrationRole("TEACHER"), true);
});

test("student permissions never include administrative capabilities", () => {
  const permissions = resolvePermissions(["STUDENT"]);

  assert.equal(permissions.includes("admin:audit:read"), false);
  assert.equal(permissions.includes("admin:roles:grant"), false);
  assert.equal(permissions.includes("student:ai:use"), true);
  assert.equal(isAdministrator(["STUDENT"]), false);
});

test("administrator permissions include review and audit capabilities", () => {
  const permissions = resolvePermissions(["ADMIN"]);

  assert.equal(permissions.includes("admin:teacher:review"), true);
  assert.equal(permissions.includes("admin:audit:read"), true);
  assert.equal(isAdministrator(["ADMIN"]), true);
});

test("multiple roles union their permissions without duplicates", () => {
  const permissions = resolvePermissions(["PARENT", "TEACHER", "PARENT"]);

  assert.equal(permissions.length, new Set(permissions).size);
  assert.equal(permissions.includes("guardian:consent:record"), true);
  assert.equal(permissions.includes("teacher:profile:update"), true);
  assert.equal(permissions.includes("profile:self:read"), true);
  assert.equal(permissions.includes("admin:users:read"), false);
});

test("every role in the enum has a permission entry", () => {
  assert.deepEqual(Object.keys(ROLE_PERMISSIONS).sort(), [...ROLES].sort());
});

test("auth routes are versioned under the existing API prefix", () => {
  assert.equal(AUTH_API_PREFIX, "/api/v1");
  // 13 contract routes from Phase 4.2.1 plus `auth.logout-all` (Phase 4.2.3).
  assert.equal(AUTH_ROUTES.length, 14);

  for (const route of AUTH_ROUTES) {
    assert.equal(route.path.startsWith(`${AUTH_API_PREFIX}/auth`), true, route.id);
  }
});

test("registration routes exist for student, teacher and parent only", () => {
  const paths = AUTH_ROUTES.filter((route) =>
    route.path.includes("/register/"),
  ).map((route) => route.path);

  assert.deepEqual(paths.sort(), [
    "/api/v1/auth/register/parent",
    "/api/v1/auth/register/student",
    "/api/v1/auth/register/teacher",
  ]);
  assert.equal(paths.some((path) => path.endsWith("/admin")), false);
});

test("registration routes require idempotency and are public", () => {
  for (const route of AUTH_ROUTES) {
    if (route.path.includes("/register/")) {
      assert.equal(route.idempotency, "REQUIRED", route.id);
      assert.equal(route.access, "PUBLIC", route.id);
    }
  }
});

test("protected routes are marked authenticated", () => {
  assert.equal(findAuthRoute("auth.me").access, "AUTHENTICATED");
  assert.equal(findAuthRoute("auth.logout").access, "AUTHENTICATED");
  assert.equal(findAuthRoute("auth.logout-all").access, "AUTHENTICATED");
  assert.equal(findAuthRoute("auth.sessions.list").access, "AUTHENTICATED");
  assert.equal(findAuthRoute("auth.sessions.revoke").access, "AUTHENTICATED");
  assert.equal(findAuthRoute("auth.sessions.revoke").path, "/api/v1/auth/sessions/:id");
});

test("login and refresh stay public and session-bound routes are POST", () => {
  assert.equal(findAuthRoute("auth.login").access, "PUBLIC");
  assert.equal(findAuthRoute("auth.refresh").access, "PUBLIC");
  assert.equal(findAuthRoute("auth.login").method, "POST");
  assert.equal(findAuthRoute("auth.refresh").method, "POST");
  assert.equal(findAuthRoute("auth.logout-all").method, "POST");
  assert.equal(
    findAuthRoute("auth.logout-all").path,
    "/api/v1/auth/logout-all",
  );
  assert.equal(findAuthRoute("auth.logout-all").responseContract, "LogoutResponse");
});

test("token consuming routes declare single-use idempotency", () => {
  assert.equal(findAuthRoute("auth.verify-email").idempotency, "REQUIRED");
  assert.equal(findAuthRoute("auth.reset-password").idempotency, "REQUIRED");
});

test("route ids are unique and resolvable", () => {
  const ids = AUTH_ROUTES.map((route) => route.id);

  assert.equal(new Set(ids).size, ids.length);
  assert.equal(findAuthRoute("does-not-exist"), undefined);
});
