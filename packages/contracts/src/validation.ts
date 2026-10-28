import {
  GUARDIAN_CONSENT_PURPOSES,
  MAX_GRADE,
  MIN_GRADE,
  SUPPORTED_LANGUAGES,
  SUBJECT_CODES,
  type GuardianConsentPurpose,
  type SessionClientType,
  type SubjectCode,
  type SupportedLanguage,
} from "./enums";
import {
  CONSENT_POLICY_VERSION_PATTERN,
  GUARDIAN_LINK_CHALLENGE_PATTERN,
  MAX_CONSENT_POLICY_VERSION_LENGTH,
  MIN_CONSENT_POLICY_VERSION_LENGTH,
} from "./guardian-linking";
import type { ContractResult, FieldIssue } from "./errors";

/**
 * Request validation shared by the API and clients.
 *
 * These functions are the contract for what the backend will accept once the
 * endpoints exist. Client-side validation is convenience only; the backend must
 * re-run these checks and never trust a supplied role, status or user id.
 */

/**
 * Phase 4.2.2 raised the minimum from 8 to 12 code points. The web layer imports
 * the same constant, so client hints and server errors cannot drift apart.
 */
export const MIN_PASSWORD_LENGTH = 12;
/** Upper bound protects the future Argon2id hashing step from oversized input. */
export const MAX_PASSWORD_LENGTH = 128;
export const MIN_NAME_LENGTH = 2;
export const MAX_NAME_LENGTH = 100;
export const MAX_EMAIL_LENGTH = 254;
export const MIN_INTRODUCTION_LENGTH = 20;
export const MAX_INTRODUCTION_LENGTH = 600;
export const MAX_EXPERIENCE_YEARS = 60;
/** Raw tokens are opaque; only the digest is stored. */
export const MIN_TOKEN_LENGTH = 32;
export const MAX_TOKEN_LENGTH = 512;
/**
 * `Idempotency-Key` bounds. The value is an opaque client-generated identifier:
 * it is stored per route with a request fingerprint, never used as a secret.
 */
export const MIN_IDEMPOTENCY_KEY_LENGTH = 16;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Fields a public registration request cannot set. Role and account state are
 * assigned by the backend; accepting them would be a privilege-escalation path.
 */
export const REGISTRATION_FORBIDDEN_FIELDS = [
  "id",
  "userId",
  "role",
  "roles",
  "status",
  "accountStatus",
  "isAdmin",
  "permissions",
  "emailVerified",
  "emailVerifiedAt",
  "disabledAt",
  "credential",
  "passwordHash",
] as const;

export interface StudentRegistrationRequest {
  fullName: string;
  email: string;
  /** Derived server-side from `email`; never trusted from the client. */
  normalizedEmail: string;
  password: string;
  grade: number;
  language: SupportedLanguage;
  guardianConsent: true;
  acceptedTerms: true;
}

export interface TeacherRegistrationRequest {
  fullName: string;
  email: string;
  /** Derived server-side from `email`; never trusted from the client. */
  normalizedEmail: string;
  password: string;
  subjects: SubjectCode[];
  classes: number[];
  language: SupportedLanguage;
  experienceYears: number;
  introduction: string;
  acceptedTerms: true;
}

export interface ParentRegistrationRequest {
  fullName: string;
  email: string;
  /** Derived server-side from `email`; never trusted from the client. */
  normalizedEmail: string;
  password: string;
  acceptedTerms: true;
}

export interface LoginRequest {
  email: string;
  normalizedEmail: string;
  password: string;
  clientType: SessionClientType;
  rememberMe: boolean;
}

export interface VerifyEmailRequest {
  token: string;
}

export interface ResendVerificationRequest {
  email: string;
  normalizedEmail: string;
}

export interface ForgotPasswordRequest {
  email: string;
  normalizedEmail: string;
}

export interface ResetPasswordRequest {
  token: string;
  password: string;
}

export interface LogoutRequest {
  /** Revoke every session for the user, not just the current one. */
  allDevices: boolean;
}

export interface RefreshRequest {
  /** Opaque raw refresh token for native clients; web uses an HttpOnly cookie. */
  refreshToken?: string;
  clientType: SessionClientType;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function beginRegistration(input: unknown): {
  record: Record<string, unknown>;
  errors: FieldIssue[];
} {
  if (!isRecord(input)) {
    return {
      record: {},
      errors: [{ field: "body", message: "Send a JSON object." }],
    };
  }

  const errors: FieldIssue[] = [];

  for (const field of REGISTRATION_FORBIDDEN_FIELDS) {
    if (field in input) {
      errors.push({
        field,
        message: "This field cannot be set during public registration.",
      });
    }
  }

  return { record: input, errors };
}

function readString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  return typeof value === "string" ? value.trim() : "";
}

function parseDisplayName(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): string | null {
  const value = readString(record, "fullName");

  if (value.length < MIN_NAME_LENGTH || value.length > MAX_NAME_LENGTH) {
    errors.push({
      field: "fullName",
      message: `Enter your full name (${MIN_NAME_LENGTH}-${MAX_NAME_LENGTH} characters).`,
    });
    return null;
  }

  return value;
}

function parseEmail(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): { email: string; normalizedEmail: string } | null {
  const email = readString(record, "email");

  if (
    email.length === 0 ||
    email.length > MAX_EMAIL_LENGTH ||
    !EMAIL_PATTERN.test(email)
  ) {
    errors.push({ field: "email", message: "Enter a valid email address." });
    return null;
  }

  return { email, normalizedEmail: normalizeEmail(email) };
}

function parseNewPassword(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): string | null {
  const password = record.password;

  if (
    typeof password !== "string" ||
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    errors.push({
      field: "password",
      message: `Use a password of ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} characters.`,
    });
    return null;
  }

  return password;
}

function parseLoginPassword(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): string | null {
  const password = record.password;

  if (
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    errors.push({ field: "password", message: "Enter your password." });
    return null;
  }

  return password;
}

function parseAcknowledgement(
  record: Record<string, unknown>,
  field: "acceptedTerms" | "guardianConsent",
  message: string,
  errors: FieldIssue[],
): true | null {
  if (record[field] !== true) {
    errors.push({ field, message });
    return null;
  }

  return true;
}

/** Accepts numbers and numeric strings, matching the web form's string values. */
export function parseIntegerInRange(
  value: unknown,
  min: number,
  max: number,
): number | null {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;

  return Number.isInteger(numeric) && numeric >= min && numeric <= max
    ? numeric
    : null;
}

function parseLanguage(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): SupportedLanguage | null {
  const value = readString(record, "language");

  if (!(SUPPORTED_LANGUAGES as readonly string[]).includes(value)) {
    errors.push({
      field: "language",
      message: "Choose a supported learning language.",
    });
    return null;
  }

  return value as SupportedLanguage;
}

function parseGrade(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): number | null {
  const grade = parseIntegerInRange(record.grade, MIN_GRADE, MAX_GRADE);

  if (grade === null) {
    errors.push({
      field: "grade",
      message: `Choose a class between ${MIN_GRADE} and ${MAX_GRADE}.`,
    });
  }

  return grade;
}

export function parseStudentRegistrationRequest(
  input: unknown,
): ContractResult<StudentRegistrationRequest> {
  const { record, errors } = beginRegistration(input);
  const fullName = parseDisplayName(record, errors);
  const email = parseEmail(record, errors);
  const password = parseNewPassword(record, errors);
  const grade = parseGrade(record, errors);
  const language = parseLanguage(record, errors);
  const guardianConsent = parseAcknowledgement(
    record,
    "guardianConsent",
    "A parent or guardian must acknowledge this account.",
    errors,
  );
  const acceptedTerms = parseAcknowledgement(
    record,
    "acceptedTerms",
    "Accept the terms to continue.",
    errors,
  );

  if (
    errors.length > 0 ||
    fullName === null ||
    email === null ||
    password === null ||
    grade === null ||
    language === null ||
    guardianConsent === null ||
    acceptedTerms === null
  ) {
    return {
      ok: false,
      errors:
        errors.length > 0
          ? errors
          : [{ field: "body", message: "Invalid request." }],
    };
  }

  return {
    ok: true,
    value: {
      fullName,
      email: email.email,
      normalizedEmail: email.normalizedEmail,
      password,
      grade,
      language,
      guardianConsent,
      acceptedTerms,
    },
  };
}

function parseSubjects(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): SubjectCode[] | null {
  const value = record.subjects;

  if (!Array.isArray(value) || value.length === 0) {
    errors.push({ field: "subjects", message: "Choose at least one subject." });
    return null;
  }

  const subjects: SubjectCode[] = [];

  for (const item of value) {
    if (
      typeof item !== "string" ||
      !(SUBJECT_CODES as readonly string[]).includes(item)
    ) {
      errors.push({
        field: "subjects",
        message: "Choose from the supported subject list.",
      });
      return null;
    }

    if (!subjects.includes(item as SubjectCode)) {
      subjects.push(item as SubjectCode);
    }
  }

  return subjects;
}

function parseClasses(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): number[] | null {
  const value = record.classes;

  if (!Array.isArray(value) || value.length === 0) {
    errors.push({ field: "classes", message: "Choose at least one class." });
    return null;
  }

  const classes: number[] = [];

  for (const item of value) {
    const grade = parseIntegerInRange(item, MIN_GRADE, MAX_GRADE);

    if (grade === null) {
      errors.push({
        field: "classes",
        message: `Choose classes between ${MIN_GRADE} and ${MAX_GRADE}.`,
      });
      return null;
    }

    if (!classes.includes(grade)) {
      classes.push(grade);
    }
  }

  return classes.sort((left, right) => left - right);
}

function parseExperience(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): number | null {
  const experience = parseIntegerInRange(
    record.experienceYears,
    0,
    MAX_EXPERIENCE_YEARS,
  );

  if (experience === null) {
    errors.push({
      field: "experienceYears",
      message: `Enter teaching experience between 0 and ${MAX_EXPERIENCE_YEARS} years.`,
    });
  }

  return experience;
}

function parseIntroduction(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): string | null {
  const introduction = readString(record, "introduction");

  if (
    introduction.length < MIN_INTRODUCTION_LENGTH ||
    introduction.length > MAX_INTRODUCTION_LENGTH
  ) {
    errors.push({
      field: "introduction",
      message: `Write a short introduction (${MIN_INTRODUCTION_LENGTH}-${MAX_INTRODUCTION_LENGTH} characters).`,
    });
    return null;
  }

  return introduction;
}

export function parseTeacherRegistrationRequest(
  input: unknown,
): ContractResult<TeacherRegistrationRequest> {
  const { record, errors } = beginRegistration(input);
  const fullName = parseDisplayName(record, errors);
  const email = parseEmail(record, errors);
  const password = parseNewPassword(record, errors);
  const subjects = parseSubjects(record, errors);
  const classes = parseClasses(record, errors);
  const language = parseLanguage(record, errors);
  const experienceYears = parseExperience(record, errors);
  const introduction = parseIntroduction(record, errors);
  const acceptedTerms = parseAcknowledgement(
    record,
    "acceptedTerms",
    "Accept the terms to continue.",
    errors,
  );

  if (
    errors.length > 0 ||
    fullName === null ||
    email === null ||
    password === null ||
    subjects === null ||
    classes === null ||
    language === null ||
    experienceYears === null ||
    introduction === null ||
    acceptedTerms === null
  ) {
    return {
      ok: false,
      errors:
        errors.length > 0
          ? errors
          : [{ field: "body", message: "Invalid request." }],
    };
  }

  return {
    ok: true,
    value: {
      fullName,
      email: email.email,
      normalizedEmail: email.normalizedEmail,
      password,
      subjects,
      classes,
      language,
      experienceYears,
      introduction,
      acceptedTerms,
    },
  };
}

export function parseParentRegistrationRequest(
  input: unknown,
): ContractResult<ParentRegistrationRequest> {
  const { record, errors } = beginRegistration(input);
  const fullName = parseDisplayName(record, errors);
  const email = parseEmail(record, errors);
  const password = parseNewPassword(record, errors);
  const acceptedTerms = parseAcknowledgement(
    record,
    "acceptedTerms",
    "Accept the terms to continue.",
    errors,
  );

  if (
    errors.length > 0 ||
    fullName === null ||
    email === null ||
    password === null ||
    acceptedTerms === null
  ) {
    return {
      ok: false,
      errors:
        errors.length > 0
          ? errors
          : [{ field: "body", message: "Invalid request." }],
    };
  }

  return {
    ok: true,
    value: {
      fullName,
      email: email.email,
      normalizedEmail: email.normalizedEmail,
      password,
      acceptedTerms,
    },
  };
}

function beginObject(input: unknown): {
  record: Record<string, unknown>;
  errors: FieldIssue[];
} {
  return isRecord(input)
    ? { record: input, errors: [] }
    : {
        record: {},
        errors: [{ field: "body", message: "Send a JSON object." }],
      };
}

function parseClientType(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): SessionClientType | null {
  const value = record.clientType;

  if (value === undefined) {
    return "WEB";
  }

  if (value === "WEB" || value === "MOBILE") {
    return value;
  }

  errors.push({ field: "clientType", message: "Unsupported client type." });
  return null;
}

export function parseLoginRequest(input: unknown): ContractResult<LoginRequest> {
  const { record, errors } = beginObject(input);
  const email = parseEmail(record, errors);
  const password = parseLoginPassword(record, errors);
  const clientType = parseClientType(record, errors);
  const rememberMe = record.rememberMe === undefined ? false : record.rememberMe;

  if (typeof rememberMe !== "boolean") {
    errors.push({
      field: "rememberMe",
      message: "rememberMe must be a boolean.",
    });
  }

  if (
    errors.length > 0 ||
    email === null ||
    password === null ||
    clientType === null ||
    typeof rememberMe !== "boolean"
  ) {
    return {
      ok: false,
      errors:
        errors.length > 0
          ? errors
          : [{ field: "body", message: "Invalid request." }],
    };
  }

  return {
    ok: true,
    value: {
      email: email.email,
      normalizedEmail: email.normalizedEmail,
      password,
      clientType,
      rememberMe,
    },
  };
}

function parseRawToken(
  value: unknown,
  errors: FieldIssue[],
  field = "token",
): string | null {
  const token = typeof value === "string" ? value.trim() : "";

  if (
    token.length < MIN_TOKEN_LENGTH ||
    token.length > MAX_TOKEN_LENGTH ||
    !TOKEN_PATTERN.test(token)
  ) {
    errors.push({ field, message: "This link is not valid any more." });
    return null;
  }

  return token;
}

function failed(errors: FieldIssue[]): { ok: false; errors: FieldIssue[] } {
  return {
    ok: false,
    errors:
      errors.length > 0
        ? errors
        : [{ field: "body", message: "Invalid request." }],
  };
}

export function parseVerifyEmailRequest(
  input: unknown,
): ContractResult<VerifyEmailRequest> {
  const { record, errors } = beginObject(input);
  const token = parseRawToken(record.token, errors);

  return errors.length > 0 || token === null
    ? failed(errors)
    : { ok: true, value: { token } };
}

export function parseResendVerificationRequest(
  input: unknown,
): ContractResult<ResendVerificationRequest> {
  const { record, errors } = beginObject(input);
  const email = parseEmail(record, errors);

  return errors.length > 0 || email === null
    ? failed(errors)
    : {
        ok: true,
        value: { email: email.email, normalizedEmail: email.normalizedEmail },
      };
}

export function parseForgotPasswordRequest(
  input: unknown,
): ContractResult<ForgotPasswordRequest> {
  const { record, errors } = beginObject(input);
  const email = parseEmail(record, errors);

  return errors.length > 0 || email === null
    ? failed(errors)
    : {
        ok: true,
        value: { email: email.email, normalizedEmail: email.normalizedEmail },
      };
}

export function parseResetPasswordRequest(
  input: unknown,
): ContractResult<ResetPasswordRequest> {
  const { record, errors } = beginObject(input);
  const token = parseRawToken(record.token, errors);
  const password = parseNewPassword(record, errors);

  return errors.length > 0 || token === null || password === null
    ? failed(errors)
    : { ok: true, value: { token, password } };
}

export function parseLogoutRequest(
  input: unknown,
): ContractResult<LogoutRequest> {
  const { record, errors } = beginObject(input);
  const allDevices = record.allDevices === undefined ? false : record.allDevices;

  if (typeof allDevices !== "boolean") {
    errors.push({
      field: "allDevices",
      message: "allDevices must be a boolean.",
    });
    return failed(errors);
  }

  return { ok: true, value: { allDevices } };
}

export function parseRefreshRequest(
  input: unknown,
): ContractResult<RefreshRequest> {
  const { record, errors } = beginObject(input);
  const clientType = parseClientType(record, errors);
  const rawRefreshToken = record.refreshToken;
  const refreshToken =
    rawRefreshToken === undefined
      ? undefined
      : (parseRawToken(rawRefreshToken, errors, "refreshToken") ?? undefined);

  if (errors.length > 0 || clientType === null) {
    return failed(errors);
  }

  return refreshToken === undefined
    ? { ok: true, value: { clientType } }
    : { ok: true, value: { refreshToken, clientType } };
}

/** Path parameter for `DELETE /api/v1/auth/sessions/:id`. */
export function parseSessionIdParam(
  input: unknown,
): ContractResult<{ sessionId: string }> {
  return isUuid(input)
    ? { ok: true, value: { sessionId: input } }
    : { ok: false, errors: [{ field: "id", message: "Session id must be a UUID." }] };
}

/**
 * `Idempotency-Key` header for mutations the route registry marks `REQUIRED`.
 *
 * The key is an opaque client-chosen identifier with a bounded character set so
 * it can be stored and indexed safely. Rejecting a malformed key is better than
 * silently ignoring it: the client must know that no replay protection applied.
 */
export function parseIdempotencyKey(input: unknown): ContractResult<string> {
  const key = typeof input === "string" ? input.trim() : "";

  if (
    key.length < MIN_IDEMPOTENCY_KEY_LENGTH ||
    key.length > MAX_IDEMPOTENCY_KEY_LENGTH ||
    !IDEMPOTENCY_KEY_PATTERN.test(key)
  ) {
    return {
      ok: false,
      errors: [
        {
          field: "Idempotency-Key",
          message: `Send an Idempotency-Key header of ${MIN_IDEMPOTENCY_KEY_LENGTH}-${MAX_IDEMPOTENCY_KEY_LENGTH} characters (letters, digits, '.', '_', ':' or '-').`,
        },
      ],
    };
  }

  return { ok: true, value: key };
}

/* -------------------------------------------------------------------------- */
/* Phase 4.2.5 protected profile endpoints                                    */
/* -------------------------------------------------------------------------- */

/** Fields a student may change through `PATCH /students/me`, and nothing else. */
export const STUDENT_PROFILE_UPDATABLE_FIELDS = ["preferredLanguage"] as const;

/** Fields a teacher may change through `PATCH /teachers/me`, and nothing else. */
export const TEACHER_PROFILE_UPDATABLE_FIELDS = ["introduction", "yearsOfExperience"] as const;

export interface UpdateStudentProfileRequest {
  preferredLanguage: SupportedLanguage;
}

export interface UpdateTeacherProfileRequest {
  introduction?: string;
  yearsOfExperience?: number;
}

/**
 * Rejects every field the endpoint does not own.
 *
 * This is the payload-side defence against privilege escalation: a body that
 * tries to set `roles`, `status`, `userId`, `grade`, `verificationStatus` or
 * `approvalStatus` is refused outright instead of being silently ignored, so a
 * client cannot believe a change was applied when it was not.
 */
function rejectUnsupportedFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  errors: FieldIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      errors.push({
        field: key,
        message: "This field cannot be changed by this endpoint.",
      });
    }
  }
}

function parsePreferredLanguage(
  record: Record<string, unknown>,
  errors: FieldIssue[],
): SupportedLanguage | null {
  const value = readString(record, "preferredLanguage");

  if (!(SUPPORTED_LANGUAGES as readonly string[]).includes(value)) {
    errors.push({
      field: "preferredLanguage",
      message: "Choose a supported learning language.",
    });
    return null;
  }

  return value as SupportedLanguage;
}

export function parseUpdateStudentProfileRequest(
  input: unknown,
): ContractResult<UpdateStudentProfileRequest> {
  const { record, errors } = beginObject(input);

  rejectUnsupportedFields(record, STUDENT_PROFILE_UPDATABLE_FIELDS, errors);

  const preferredLanguage = parsePreferredLanguage(record, errors);

  return errors.length > 0 || preferredLanguage === null
    ? failed(errors)
    : { ok: true, value: { preferredLanguage } };
}

export function parseUpdateTeacherProfileRequest(
  input: unknown,
): ContractResult<UpdateTeacherProfileRequest> {
  const { record, errors } = beginObject(input);

  rejectUnsupportedFields(record, TEACHER_PROFILE_UPDATABLE_FIELDS, errors);

  const value: UpdateTeacherProfileRequest = {};

  if (record.introduction !== undefined) {
    const introduction = readString(record, "introduction");

    if (
      introduction.length < MIN_INTRODUCTION_LENGTH ||
      introduction.length > MAX_INTRODUCTION_LENGTH
    ) {
      errors.push({
        field: "introduction",
        message: `Write ${MIN_INTRODUCTION_LENGTH}-${MAX_INTRODUCTION_LENGTH} characters.`,
      });
    } else {
      value.introduction = introduction;
    }
  }

  if (record.yearsOfExperience !== undefined) {
    const years = parseIntegerInRange(record.yearsOfExperience, 0, MAX_EXPERIENCE_YEARS);

    if (years === null) {
      errors.push({
        field: "yearsOfExperience",
        message: `Enter a whole number of years between 0 and ${MAX_EXPERIENCE_YEARS}.`,
      });
    } else {
      value.yearsOfExperience = years;
    }
  }

  if (errors.length === 0 && Object.keys(value).length === 0) {
    errors.push({
      field: "body",
      message: "Send at least one field to update.",
    });
  }

  return errors.length > 0
    ? failed(errors)
    : { ok: true, value };
}

/** Path parameter for `GET /parents/me/students/:studentId`. */
export function parseStudentIdParam(
  input: unknown,
): ContractResult<{ studentId: string }> {
  return isUuid(input)
    ? { ok: true, value: { studentId: input } }
    : { ok: false, errors: [{ field: "studentId", message: "Student id must be a UUID." }] };
}

/**
 * `?limit=` for the administrative audit read.
 *
 * A query value arrives as a string, and an out-of-range or non-numeric limit is
 * an error rather than a silent clamp: a caller asking for 10 000 rows must learn
 * that it did not get them.
 */
export function parseAuditEventLimit(
  input: unknown,
  fallback: number,
  max: number,
): ContractResult<number> {
  if (input === undefined || input === null || input === "") {
    return { ok: true, value: fallback };
  }

  const value = typeof input === "number" ? String(input) : input;

  if (typeof value !== "string" || !/^\d{1,4}$/.test(value.trim())) {
    return {
      ok: false,
      errors: [{ field: "limit", message: `limit must be a whole number between 1 and ${max}.` }],
    };
  }

  const limit = Number(value.trim());

  return limit >= 1 && limit <= max
    ? { ok: true, value: limit }
    : {
        ok: false,
        errors: [{ field: "limit", message: `limit must be a whole number between 1 and ${max}.` }],
      };
}





/* -------------------------------------------------------------------------- */
/* Phase 4.2.5.1 guardian-link invitations and consent capture                */
/* -------------------------------------------------------------------------- */

/** Body for `POST /api/v1/guardian-links/challenges/consume`. */
export interface GuardianChallengeConsumeRequest {
  /** The 43-character base64url secret the parent received exactly once. */
  challenge: string;
}

/**
 * Body for `POST /api/v1/parents/me/students/:studentId/consents`.
 *
 * `granted` must be the literal `true`. A missing, `false` or truthy-but-not-true
 * value is refused, so a pre-checked form control or an accidental default can
 * never be mistaken for an explicit consent act.
 */
export interface GuardianConsentGrantRequest {
  purpose: GuardianConsentPurpose;
  /** Reference to an *approved* consent text version. Never invented here. */
  policyVersion: string;
  granted: true;
}

/**
 * Fields a consent request may not set.
 *
 * Status, relationship, student and recording-actor columns are decided by the
 * server from the authenticated caller and its own relationship rows. Accepting
 * any of them would be consent forgery.
 */
export const CONSENT_FORBIDDEN_FIELDS = [
  "id",
  "status",
  "relationshipId",
  "guardianRelationshipId",
  "studentProfileId",
  "studentId",
  "recordedByUserId",
  "recordedAt",
  "revokedAt",
  "evidenceRef",
] as const;

const CONSENT_ALLOWED_FIELDS = ["purpose", "policyVersion", "granted"] as const;

/**
 * Validates the invitation secret *shape* only.
 *
 * Shape validation happens before hashing so a malformed value never reaches the
 * database or a Redis key. A well-formed but wrong secret is indistinguishable
 * from an unknown one to the caller.
 */
export function parseGuardianChallengeConsumeRequest(
  input: unknown,
): ContractResult<GuardianChallengeConsumeRequest> {
  const { record, errors } = beginObject(input);
  const challenge = record.challenge;

  if (typeof challenge !== "string" || !GUARDIAN_LINK_CHALLENGE_PATTERN.test(challenge)) {
    errors.push({
      field: "challenge",
      message: "Send the invitation code exactly as you received it.",
    });

    return failed(errors);
  }

  return errors.length > 0 ? failed(errors) : { ok: true, value: { challenge } };
}

export function parseGuardianConsentGrantRequest(
  input: unknown,
): ContractResult<GuardianConsentGrantRequest> {
  const { record, errors } = beginObject(input);

  for (const field of CONSENT_FORBIDDEN_FIELDS) {
    if (field in record) {
      errors.push({
        field,
        message: "This field cannot be set by a consent request.",
      });
    }
  }

  rejectUnsupportedFields(record, CONSENT_ALLOWED_FIELDS, errors);

  const purpose = readString(record, "purpose");

  if (!(GUARDIAN_CONSENT_PURPOSES as readonly string[]).includes(purpose)) {
    errors.push({ field: "purpose", message: "Choose a supported consent purpose." });
  }

  const policyVersion = readString(record, "policyVersion");

  if (
    policyVersion.length < MIN_CONSENT_POLICY_VERSION_LENGTH ||
    policyVersion.length > MAX_CONSENT_POLICY_VERSION_LENGTH ||
    !CONSENT_POLICY_VERSION_PATTERN.test(policyVersion)
  ) {
    errors.push({
      field: "policyVersion",
      message: `Send the approved policy version (${MIN_CONSENT_POLICY_VERSION_LENGTH}-${MAX_CONSENT_POLICY_VERSION_LENGTH} characters).`,
    });
  }

  if (record.granted !== true) {
    errors.push({
      field: "granted",
      message: "Consent must be granted explicitly.",
    });
  }

  return errors.length > 0
    ? failed(errors)
    : {
        ok: true,
        value: {
          purpose: purpose as GuardianConsentPurpose,
          policyVersion,
          granted: true,
        },
      };
}

/** Path parameter for `GET|DELETE /guardian-links/requests/:requestId`. */
export function parseLinkRequestIdParam(
  input: unknown,
): ContractResult<{ requestId: string }> {
  return isUuid(input)
    ? { ok: true, value: { requestId: input } }
    : {
        ok: false,
        errors: [{ field: "requestId", message: "Invitation id must be a UUID." }],
      };
}

/**
 * Path parameter for `DELETE /parents/me/students/:studentId/consents/:purpose`.
 *
 * Only the three purposes the schema defines are accepted; an unknown value is a
 * validation error rather than an empty result.
 */
export function parseConsentPurposeParam(
  input: unknown,
): ContractResult<{ purpose: GuardianConsentPurpose }> {
  return typeof input === "string" &&
    (GUARDIAN_CONSENT_PURPOSES as readonly string[]).includes(input)
    ? { ok: true, value: { purpose: input as GuardianConsentPurpose } }
    : {
        ok: false,
        errors: [{ field: "purpose", message: "Choose a supported consent purpose." }],
      };
}

