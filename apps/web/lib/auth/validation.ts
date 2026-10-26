import type {
  PasswordRequirement,
  PasswordStrengthResult,
  SelectOption,
} from "@learnpassport/ui-web";

/**
 * Client-side validation rules for the Learnova authentication screens.
 *
 * These rules only exist to give immediate, accessible feedback. They are not a
 * security control: password policy, guardian consent, email verification and
 * role authorization must all be enforced by the backend.
 */

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_NAME_LENGTH = 100;
export const MAX_EMAIL_LENGTH = 254;
export const MIN_INTRODUCTION_LENGTH = 20;
export const MAX_INTRODUCTION_LENGTH = 600;
export const MAX_EXPERIENCE_YEARS = 60;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const WHOLE_NUMBER_PATTERN = /^\d+$/;

const STRENGTH_LABELS = ["Too weak", "Weak", "Fair", "Good", "Strong"] as const;

function createClassOptions(): SelectOption[] {
  const options: SelectOption[] = [];

  for (let grade = 1; grade <= 12; grade += 1) {
    options.push({ value: String(grade), label: `Class ${grade}` });
  }

  return options;
}

const CLASS_OPTIONS_LIST = createClassOptions();

/** Classes 1–12 for students. */
export const GRADE_OPTIONS: readonly SelectOption[] = CLASS_OPTIONS_LIST;

/** Classes 1–12 a teacher can teach. */
export const CLASS_OPTIONS: readonly SelectOption[] = CLASS_OPTIONS_LIST;

/**
 * Language options shown in the UI. Selecting a language does not guarantee that
 * AI tutoring or teacher availability exists for it yet.
 */
export const LANGUAGE_OPTIONS: readonly SelectOption[] = [
  { value: "english", label: "English" },
  { value: "hindi", label: "Hindi" },
  { value: "malayalam", label: "Malayalam" },
  { value: "tamil", label: "Tamil" },
];

export const SUBJECT_OPTIONS: readonly SelectOption[] = [
  { value: "mathematics", label: "Mathematics" },
  { value: "science", label: "Science" },
  { value: "english", label: "English" },
  { value: "social-science", label: "Social Science" },
  { value: "physics", label: "Physics" },
  { value: "chemistry", label: "Chemistry" },
  { value: "biology", label: "Biology" },
  { value: "computer-science", label: "Computer Science" },
];

export interface LoginValues {
  email: string;
  password: string;
  rememberMe: boolean;
}

export interface StudentRegistrationValues {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
  grade: string;
  language: string;
  guardianConsent: boolean;
  acceptedTerms: boolean;
}

export interface TeacherRegistrationValues {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
  subjects: string[];
  classes: string[];
  language: string;
  experienceYears: string;
  introduction: string;
  acceptedTerms: boolean;
}

export interface ParentRegistrationValues {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
  acceptedTerms: boolean;
}

export interface ForgotPasswordValues {
  email: string;
}

export interface ResetPasswordValues {
  password: string;
  confirmPassword: string;
}

/** Field-level messages keyed by the id of the invalid control. */
export type AuthFieldErrors = Record<string, string>;

export function validateFullName(value: string): string | undefined {
  const trimmed = value.trim();

  if (!trimmed) {
    return "Enter your full name.";
  }

  if (trimmed.length < 2) {
    return "Enter at least 2 characters.";
  }

  if (trimmed.length > MAX_NAME_LENGTH) {
    return `Use ${MAX_NAME_LENGTH} characters or fewer.`;
  }

  return undefined;
}

export function validateEmail(value: string): string | undefined {
  const trimmed = value.trim();

  if (!trimmed) {
    return "Enter your email address.";
  }

  if (trimmed.length > MAX_EMAIL_LENGTH) {
    return `Use ${MAX_EMAIL_LENGTH} characters or fewer.`;
  }

  if (!EMAIL_PATTERN.test(trimmed)) {
    return "Enter a valid email address, for example name@example.com.";
  }

  return undefined;
}

export function validateNewPassword(value: string): string | undefined {
  if (!value) {
    return "Create a password.";
  }

  if (value.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }

  return undefined;
}

export function validateLoginPassword(value: string): string | undefined {
  if (!value) {
    return "Enter your password.";
  }

  return undefined;
}

export function validatePasswordConfirmation(
  password: string,
  confirmation: string,
): string | undefined {
  if (!confirmation) {
    return "Re-enter your password to confirm it.";
  }

  if (password !== confirmation) {
    return "Passwords do not match.";
  }

  return undefined;
}

export function validateGrade(grade: string): string | undefined {
  if (!grade) {
    return "Select your class.";
  }

  if (!GRADE_OPTIONS.some((option) => option.value === grade)) {
    return "Select a class between 1 and 12.";
  }

  return undefined;
}

export function validateLanguage(
  language: string,
  message = "Select your preferred learning language.",
): string | undefined {
  if (!language) {
    return message;
  }

  if (!LANGUAGE_OPTIONS.some((option) => option.value === language)) {
    return "Select one of the listed languages.";
  }

  return undefined;
}

export function validateSubjectSelection(
  subjects: readonly string[],
): string | undefined {
  if (subjects.length === 0) {
    return "Select at least one subject you teach.";
  }

  return undefined;
}

export function validateClassSelection(
  classes: readonly string[],
): string | undefined {
  if (classes.length === 0) {
    return "Select at least one class you teach.";
  }

  return undefined;
}

export function validateExperienceYears(value: string): string | undefined {
  const trimmed = value.trim();

  if (!trimmed) {
    return "Enter your years of teaching experience.";
  }

  if (!WHOLE_NUMBER_PATTERN.test(trimmed)) {
    return "Enter experience as a whole number of years.";
  }

  if (Number(trimmed) > MAX_EXPERIENCE_YEARS) {
    return `Enter ${MAX_EXPERIENCE_YEARS} years or fewer.`;
  }

  return undefined;
}

export function validateIntroduction(value: string): string | undefined {
  const trimmed = value.trim();

  if (!trimmed) {
    return "Write a short professional introduction.";
  }

  if (trimmed.length < MIN_INTRODUCTION_LENGTH) {
    return `Write at least ${MIN_INTRODUCTION_LENGTH} characters.`;
  }

  if (trimmed.length > MAX_INTRODUCTION_LENGTH) {
    return `Use ${MAX_INTRODUCTION_LENGTH} characters or fewer.`;
  }

  return undefined;
}

export function validateAcknowledgement(
  accepted: boolean,
  message: string,
): string | undefined {
  return accepted ? undefined : message;
}

/** Drops fields that passed validation so only messages survive. */
function compact(
  candidates: Record<string, string | undefined>,
): AuthFieldErrors {
  const errors: AuthFieldErrors = {};

  for (const [field, message] of Object.entries(candidates)) {
    if (message) {
      errors[field] = message;
    }
  }

  return errors;
}

export function validateLogin(values: LoginValues): AuthFieldErrors {
  return compact({
    email: validateEmail(values.email),
    password: validateLoginPassword(values.password),
  });
}

export function validateStudentRegistration(
  values: StudentRegistrationValues,
): AuthFieldErrors {
  return compact({
    fullName: validateFullName(values.fullName),
    email: validateEmail(values.email),
    password: validateNewPassword(values.password),
    confirmPassword: validatePasswordConfirmation(
      values.password,
      values.confirmPassword,
    ),
    grade: validateGrade(values.grade),
    language: validateLanguage(values.language),
    guardianConsent: validateAcknowledgement(
      values.guardianConsent,
      "Confirm that a parent or guardian knows about this account.",
    ),
    acceptedTerms: validateAcknowledgement(
      values.acceptedTerms,
      "Accept the terms to continue.",
    ),
  });
}

export function validateTeacherRegistration(
  values: TeacherRegistrationValues,
): AuthFieldErrors {
  return compact({
    fullName: validateFullName(values.fullName),
    email: validateEmail(values.email),
    password: validateNewPassword(values.password),
    confirmPassword: validatePasswordConfirmation(
      values.password,
      values.confirmPassword,
    ),
    subjects: validateSubjectSelection(values.subjects),
    classes: validateClassSelection(values.classes),
    language: validateLanguage(
      values.language,
      "Select your teaching language.",
    ),
    experienceYears: validateExperienceYears(values.experienceYears),
    introduction: validateIntroduction(values.introduction),
    acceptedTerms: validateAcknowledgement(
      values.acceptedTerms,
      "Accept the terms to continue.",
    ),
  });
}

export function validateParentRegistration(
  values: ParentRegistrationValues,
): AuthFieldErrors {
  return compact({
    fullName: validateFullName(values.fullName),
    email: validateEmail(values.email),
    password: validateNewPassword(values.password),
    confirmPassword: validatePasswordConfirmation(
      values.password,
      values.confirmPassword,
    ),
    acceptedTerms: validateAcknowledgement(
      values.acceptedTerms,
      "Accept the terms to continue.",
    ),
  });
}

export function validateForgotPassword(
  values: ForgotPasswordValues,
): AuthFieldErrors {
  return compact({
    email: validateEmail(values.email),
  });
}

export function validateResetPassword(
  values: ResetPasswordValues,
): AuthFieldErrors {
  return compact({
    password: validateNewPassword(values.password),
    confirmPassword: validatePasswordConfirmation(
      values.password,
      values.confirmPassword,
    ),
  });
}

export function hasErrors(errors: AuthFieldErrors): boolean {
  return Object.keys(errors).length > 0;
}

/** Converts field messages into the shape used by the FormError summary. */
export function toFormErrorItems(
  errors: AuthFieldErrors,
): { fieldId: string; message: string }[] {
  return Object.entries(errors).map(([fieldId, message]) => ({
    fieldId,
    message,
  }));
}

export function computePasswordStrength(
  password: string,
): PasswordStrengthResult {
  const requirements: PasswordRequirement[] = [
    {
      id: "length",
      label: `At least ${MIN_PASSWORD_LENGTH} characters`,
      met: password.length >= MIN_PASSWORD_LENGTH,
    },
    {
      id: "case",
      label: "Upper and lower case letters",
      met: /[a-z]/.test(password) && /[A-Z]/.test(password),
    },
    {
      id: "number",
      label: "At least one number",
      met: /[0-9]/.test(password),
    },
    {
      id: "symbol",
      label: "At least one symbol",
      met: /[^A-Za-z0-9]/.test(password),
    },
  ];

  const score = requirements.filter((requirement) => requirement.met).length;

  return {
    score,
    label: STRENGTH_LABELS[score] ?? STRENGTH_LABELS[0],
    requirements,
  };
}

