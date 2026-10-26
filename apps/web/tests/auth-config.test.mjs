import test from "node:test";
import assert from "node:assert/strict";

import {
  ACCOUNT_TYPES,
  getAccountType,
} from "../lib/auth/roles.ts";
import {
  ROLE_NAVIGATION,
  USER_ROLES,
  getRoleNavigation,
  isUserRole,
} from "../lib/auth/navigation.ts";
import { toggleSelection } from "../lib/auth/selection.ts";
import { readResetToken } from "../lib/auth/query.ts";
import {
  AUTH_SERVICE_PENDING_DETAIL,
  AUTH_SERVICE_PENDING_MESSAGE,
  GUARDIAN_CONSENT_NOTICE,
  PASSWORD_RESET_REQUEST_PENDING_DETAIL,
  PASSWORD_RESET_PENDING_DETAIL,
  STUDENT_REGISTRATION_PENDING_DETAIL,
  TEACHER_ONBOARDING_STEPS,
  TEACHER_PAYMENT_PENDING_MESSAGE,
  TEACHER_REGISTRATION_PENDING_DETAIL,
} from "../lib/auth/messages.ts";
import { getPasswordVisibilityToggleLabel } from "../../../packages/ui-web/src/components/passwordInputHelpers.ts";

test("registration offers one link per supported account type", () => {
  assert.deepEqual(
    ACCOUNT_TYPES.map((option) => option.role),
    ["student", "teacher", "parent"],
  );

  for (const option of ACCOUNT_TYPES) {
    assert.equal(option.href, `/register/${option.role}`);
    assert.match(option.actionLabel, /^Register as /);
    assert.equal(option.highlights.length > 0, true);
  }
});

test("account type lookup returns the matching option", () => {
  assert.equal(getAccountType("teacher").title, "I'm a Teacher");
  assert.throws(() => getAccountType("admin"), /Unknown account type/);
});

test("every role has navigation that starts at the dashboard", () => {
  for (const role of USER_ROLES) {
    const items = getRoleNavigation(role);

    assert.equal(items.length > 0, true);
    assert.equal(items[0].href, "/dashboard");

    const hrefs = items.map((item) => item.href);

    assert.equal(new Set(hrefs).size, hrefs.length);
    assert.equal(
      hrefs.every((href) => href.startsWith("/dashboard")),
      true,
    );
  }
});

test("isUserRole only accepts the supported roles", () => {
  assert.equal(isUserRole("student"), true);
  assert.equal(isUserRole("parent"), true);
  assert.equal(isUserRole("admin"), false);
  assert.equal(isUserRole(""), false);
  assert.deepEqual(Object.keys(ROLE_NAVIGATION), [...USER_ROLES]);
});

test("toggleSelection adds and removes values without mutating the input", () => {
  const original = ["mathematics"];

  assert.deepEqual(toggleSelection(original, "science"), [
    "mathematics",
    "science",
  ]);
  assert.deepEqual(toggleSelection(original, "mathematics"), []);
  assert.deepEqual(original, ["mathematics"]);
});

test("reset token parsing accepts a single or repeated query value", () => {
  assert.equal(readResetToken({}), undefined);
  assert.equal(readResetToken({ token: "" }), undefined);
  assert.equal(readResetToken({ token: "   " }), undefined);
  assert.equal(readResetToken({ token: " abc123 " }), "abc123");
  assert.equal(readResetToken({ token: ["first", "second"] }), "first");
});

test("password toggle label describes the action it performs", () => {
  assert.equal(getPasswordVisibilityToggleLabel(false), "Show password");
  assert.equal(getPasswordVisibilityToggleLabel(true), "Hide password");
});

test("pending messages never claim a completed account action", () => {
  const pendingCopies = [
    AUTH_SERVICE_PENDING_MESSAGE,
    AUTH_SERVICE_PENDING_DETAIL,
    STUDENT_REGISTRATION_PENDING_DETAIL,
    TEACHER_REGISTRATION_PENDING_DETAIL,
    PASSWORD_RESET_REQUEST_PENDING_DETAIL,
    PASSWORD_RESET_PENDING_DETAIL,
  ];

  for (const copy of pendingCopies) {
    assert.match(copy, /not (been )?available|coming soon|not been|No /i);
    assert.doesNotMatch(copy, /you are (now )?signed in|welcome back!/i);
  }

  assert.match(AUTH_SERVICE_PENDING_DETAIL, /have not been signed in/);
  assert.match(STUDENT_REGISTRATION_PENDING_DETAIL, /no account was created/i);
});

test("guardian consent copy is not presented as legal proof", () => {
  assert.match(GUARDIAN_CONSENT_NOTICE, /not legal proof/i);
  assert.match(GUARDIAN_CONSENT_NOTICE, /backend/i);
});

test("teacher onboarding lists verification, fee and approval in order", () => {
  assert.deepEqual(
    [...TEACHER_ONBOARDING_STEPS],
    [
      "Account creation",
      "Email verification",
      "Teacher profile completion",
      "Identity and qualification verification",
      "One-time registration fee",
      "Platform approval",
      "Teacher dashboard access",
    ],
  );
  assert.match(TEACHER_PAYMENT_PENDING_MESSAGE, /will be available/i);
});
