import test from "node:test";
import assert from "node:assert/strict";

import {
  GRADE_OPTIONS,
  LANGUAGE_OPTIONS,
  MIN_PASSWORD_LENGTH,
  SUBJECT_OPTIONS,
  computePasswordStrength,
  hasErrors,
  toFormErrorItems,
  validateEmail,
  validateExperienceYears,
  validateForgotPassword,
  validateFullName,
  validateGrade,
  validateIntroduction,
  validateLogin,
  validateNewPassword,
  validateParentRegistration,
  validatePasswordConfirmation,
  validateResetPassword,
  validateStudentRegistration,
  validateTeacherRegistration,
} from "../lib/auth/validation.ts";

const VALID_PASSWORD = "Learnova1!";

function validStudentValues(overrides = {}) {
  return {
    fullName: "Ananya Nair",
    email: "ananya@example.com",
    password: VALID_PASSWORD,
    confirmPassword: VALID_PASSWORD,
    grade: "8",
    language: "english",
    guardianConsent: true,
    acceptedTerms: true,
    ...overrides,
  };
}

function validTeacherValues(overrides = {}) {
  return {
    fullName: "Rahul Menon",
    email: "rahul@example.com",
    password: VALID_PASSWORD,
    confirmPassword: VALID_PASSWORD,
    subjects: ["mathematics"],
    classes: ["9", "10"],
    language: "english",
    experienceYears: "6",
    introduction:
      "I teach mathematics for Classes 9 and 10 with weekly practice.",
    acceptedTerms: true,
    ...overrides,
  };
}

test("login requires an email address and a password", () => {
  const errors = validateLogin({ email: "", password: "", rememberMe: false });

  assert.equal(errors.email, "Enter your email address.");
  assert.equal(errors.password, "Enter your password.");
  assert.equal(hasErrors(errors), true);
});

test("login accepts a well-formed email and password", () => {
  const errors = validateLogin({
    email: "student@example.com",
    password: "anything",
    rememberMe: true,
  });

  assert.deepEqual(errors, {});
  assert.equal(hasErrors(errors), false);
});

test("email validation rejects malformed addresses", () => {
  for (const value of [
    "student",
    "student@",
    "student@example",
    "stu dent@example.com",
    "@example.com",
  ]) {
    assert.equal(
      validateEmail(value),
      "Enter a valid email address, for example name@example.com.",
      `expected ${value} to be rejected`,
    );
  }

  assert.equal(validateEmail("  student@example.com  "), undefined);
});

test("full name validation requires at least two characters", () => {
  assert.equal(validateFullName(""), "Enter your full name.");
  assert.equal(validateFullName("   "), "Enter your full name.");
  assert.equal(validateFullName("A"), "Enter at least 2 characters.");
  assert.equal(validateFullName("Ananya Nair"), undefined);
});

test("new passwords must meet the minimum length", () => {
  assert.equal(validateNewPassword(""), "Create a password.");
  assert.equal(
    validateNewPassword("a".repeat(MIN_PASSWORD_LENGTH - 1)),
    `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  );
  assert.equal(validateNewPassword("a".repeat(MIN_PASSWORD_LENGTH)), undefined);
});

test("password confirmation reports mismatches", () => {
  assert.equal(
    validatePasswordConfirmation("Learnova1!", ""),
    "Re-enter your password to confirm it.",
  );
  assert.equal(
    validatePasswordConfirmation("Learnova1!", "Learnova2!"),
    "Passwords do not match.",
  );
  assert.equal(
    validatePasswordConfirmation("Learnova1!", "Learnova1!"),
    undefined,
  );
});


test("student registration requires class, language, consent and terms", () => {
  const errors = validateStudentRegistration(
    validStudentValues({
      grade: "",
      language: "",
      guardianConsent: false,
      acceptedTerms: false,
    }),
  );

  assert.equal(errors.grade, "Select your class.");
  assert.equal(errors.language, "Select your preferred learning language.");
  assert.equal(
    errors.guardianConsent,
    "Confirm that a parent or guardian knows about this account.",
  );
  assert.equal(errors.acceptedTerms, "Accept the terms to continue.");
  assert.deepEqual(Object.keys(errors).sort(), [
    "acceptedTerms",
    "grade",
    "guardianConsent",
    "language",
  ]);
});

test("student registration passes with complete, valid values", () => {
  assert.deepEqual(validateStudentRegistration(validStudentValues()), {});
});

test("student registration rejects a class outside 1 to 12", () => {
  assert.equal(
    validateStudentRegistration(validStudentValues({ grade: "13" })).grade,
    "Select a class between 1 and 12.",
  );
  assert.equal(
    validateStudentRegistration(validStudentValues({ grade: "8" })).grade,
    undefined,
  );
});

test("teacher registration requires subjects, classes, experience and introduction", () => {
  const errors = validateTeacherRegistration(
    validTeacherValues({
      subjects: [],
      classes: [],
      experienceYears: "",
      introduction: "",
      acceptedTerms: false,
    }),
  );

  assert.equal(errors.subjects, "Select at least one subject you teach.");
  assert.equal(errors.classes, "Select at least one class you teach.");
  assert.equal(
    errors.experienceYears,
    "Enter your years of teaching experience.",
  );
  assert.equal(errors.introduction, "Write a short professional introduction.");
  assert.equal(errors.acceptedTerms, "Accept the terms to continue.");
});

test("teacher registration passes with complete, valid values", () => {
  assert.deepEqual(validateTeacherRegistration(validTeacherValues()), {});
});

test("experience years must be a whole number within range", () => {
  assert.equal(
    validateExperienceYears("2.5"),
    "Enter experience as a whole number of years.",
  );
  assert.equal(
    validateExperienceYears("-3"),
    "Enter experience as a whole number of years.",
  );
  assert.equal(validateExperienceYears("61"), "Enter 60 years or fewer.");
  assert.equal(validateExperienceYears("0"), undefined);
  assert.equal(validateExperienceYears("12"), undefined);
});

test("introduction enforces minimum and maximum length", () => {
  assert.equal(
    validateIntroduction("too short"),
    "Write at least 20 characters.",
  );
  assert.equal(
    validateIntroduction("x".repeat(601)),
    "Use 600 characters or fewer.",
  );
  assert.equal(validateIntroduction("x".repeat(20)), undefined);
});

test("parent registration requires accepted terms", () => {
  const errors = validateParentRegistration({
    fullName: "Meera Nair",
    email: "meera@example.com",
    password: VALID_PASSWORD,
    confirmPassword: VALID_PASSWORD,
    acceptedTerms: false,
  });

  assert.equal(errors.acceptedTerms, "Accept the terms to continue.");
});

test("password reset validates the new password and confirmation", () => {
  assert.deepEqual(
    validateResetPassword({
      password: VALID_PASSWORD,
      confirmPassword: VALID_PASSWORD,
    }),
    {},
  );

  const errors = validateResetPassword({
    password: "short",
    confirmPassword: "different",
  });

  assert.equal(
    errors.password,
    `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  );
  assert.equal(errors.confirmPassword, "Passwords do not match.");
});


test("error items keep the field ids used as focus targets", () => {
  const errors = validateStudentRegistration(validStudentValues({ grade: "" }));
  const items = toFormErrorItems(errors);

  assert.deepEqual(items, [{ fieldId: "grade", message: "Select your class." }]);
  assert.deepEqual(toFormErrorItems({}), []);
});

test("class options cover Classes 1 to 12", () => {
  assert.equal(GRADE_OPTIONS.length, 12);
  assert.deepEqual(
    GRADE_OPTIONS.map((option) => option.label),
    Array.from({ length: 12 }, (_, index) => `Class ${index + 1}`),
  );
  assert.equal(validateGrade("1"), undefined);
  assert.equal(validateGrade("12"), undefined);
});

test("language and subject options have unique, non-empty values", () => {
  for (const options of [LANGUAGE_OPTIONS, SUBJECT_OPTIONS]) {
    const values = options.map((option) => option.value);

    assert.equal(values.every((value) => value.length > 0), true);
    assert.equal(new Set(values).size, values.length);
    assert.equal(
      options.every((option) => option.label.length > 0),
      true,
    );
  }
});

test("password strength increases with each satisfied requirement", () => {
  assert.equal(computePasswordStrength("").score, 0);
  assert.equal(computePasswordStrength("").label, "Too weak");

  const weak = computePasswordStrength("abc");

  assert.equal(weak.score, 0);
  assert.equal(
    weak.requirements.every((requirement) => !requirement.met),
    true,
  );

  const lengthOnly = computePasswordStrength("abcdefgh");

  assert.equal(lengthOnly.score, 1);
  assert.equal(lengthOnly.label, "Weak");

  const mixedCase = computePasswordStrength("Abcdefgh");

  assert.equal(mixedCase.score, 2);
  assert.equal(mixedCase.label, "Fair");

  const withNumber = computePasswordStrength("Abcdefg1");

  assert.equal(withNumber.score, 3);
  assert.equal(withNumber.label, "Good");

  const strong = computePasswordStrength(VALID_PASSWORD);

  assert.equal(strong.score, 4);
  assert.equal(strong.label, "Strong");
  assert.equal(
    strong.requirements.every((requirement) => requirement.met),
    true,
  );
});

test("forgot password only requires a valid email address", () => {
  assert.equal(
    validateForgotPassword({ email: "" }).email,
    "Enter your email address.",
  );
  assert.deepEqual(validateForgotPassword({ email: "parent@example.com" }), {});
});
