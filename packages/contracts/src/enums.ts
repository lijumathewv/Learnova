/**
 * Learnova identity vocabulary shared by the API and clients.
 *
 * These constants mirror the Prisma enums in `packages/db/prisma/schema.prisma`.
 * Role and account-status values supplied by a client are never authorization
 * evidence: the backend resolves roles from its own storage.
 */

export const ROLES = ["STUDENT", "TEACHER", "PARENT", "ADMIN"] as const;
export type Role = (typeof ROLES)[number];

/**
 * Roles a public registration endpoint may create. ADMIN is intentionally
 * excluded and must be provisioned by trusted administrative processes.
 */
export const PUBLIC_REGISTRATION_ROLES = ["STUDENT", "TEACHER", "PARENT"] as const;
export type PublicRegistrationRole = (typeof PUBLIC_REGISTRATION_ROLES)[number];

export const ACCOUNT_STATUSES = [
  "PENDING_VERIFICATION",
  "ACTIVE",
  "SUSPENDED",
  "DISABLED",
] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const ROLE_ASSIGNMENT_SOURCES = [
  "SELF_REGISTRATION",
  "ADMIN_PROVISIONING",
] as const;
export type RoleAssignmentSource = (typeof ROLE_ASSIGNMENT_SOURCES)[number];

export const SESSION_CLIENT_TYPES = ["WEB", "MOBILE"] as const;
export type SessionClientType = (typeof SESSION_CLIENT_TYPES)[number];

export const SESSION_STATUSES = ["ACTIVE", "EXPIRED", "REVOKED"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SESSION_REVOCATION_REASONS = [
  "USER_LOGOUT",
  "LOGOUT_ALL_DEVICES",
  "PASSWORD_CHANGED",
  "ADMIN_REVOKED",
  "TOKEN_REUSE_DETECTED",
] as const;
export type SessionRevocationReason = (typeof SESSION_REVOCATION_REASONS)[number];

export const AUTH_TOKEN_PURPOSES = ["EMAIL_VERIFICATION", "PASSWORD_RESET"] as const;
export type AuthTokenPurpose = (typeof AUTH_TOKEN_PURPOSES)[number];

export const TEACHER_VERIFICATION_STATUSES = [
  "NOT_SUBMITTED",
  "PENDING_REVIEW",
  "APPROVED",
  "REJECTED",
] as const;
export type TeacherVerificationStatus = (typeof TEACHER_VERIFICATION_STATUSES)[number];

export const TEACHER_APPROVAL_STATUSES = [
  "NOT_APPROVED",
  "PENDING",
  "APPROVED",
  "REJECTED",
  "SUSPENDED",
] as const;
export type TeacherApprovalStatus = (typeof TEACHER_APPROVAL_STATUSES)[number];

export const GUARDIAN_RELATIONSHIP_STATUSES = [
  "PENDING",
  "ACTIVE",
  "REVOKED",
  "REJECTED",
] as const;
export type GuardianRelationshipStatus = (typeof GUARDIAN_RELATIONSHIP_STATUSES)[number];

export const GUARDIAN_VERIFICATION_STATUSES = [
  "UNVERIFIED",
  "PENDING_REVIEW",
  "VERIFIED",
  "REJECTED",
] as const;
export type GuardianVerificationStatus = (typeof GUARDIAN_VERIFICATION_STATUSES)[number];

export const GUARDIAN_CONSENT_PURPOSES = [
  "ACCOUNT_CREATION",
  "AI_TUTORING",
  "TEACHER_BOOKING",
] as const;
export type GuardianConsentPurpose = (typeof GUARDIAN_CONSENT_PURPOSES)[number];

export const GUARDIAN_CONSENT_STATUSES = ["GRANTED", "REVOKED", "EXPIRED"] as const;
export type GuardianConsentStatus = (typeof GUARDIAN_CONSENT_STATUSES)[number];

/** Classes 1-12. The database enforces the same range. */
export const MIN_GRADE = 1;
export const MAX_GRADE = 12;

export const SUPPORTED_LANGUAGES = ["english", "hindi", "malayalam", "tamil"] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

/** Subject codes match the web registration options (`apps/web/lib/auth/validation.ts`). */
export const SUBJECT_CODES = [
  "mathematics",
  "science",
  "english",
  "social-science",
  "physics",
  "chemistry",
  "biology",
  "computer-science",
] as const;
export type SubjectCode = (typeof SUBJECT_CODES)[number];

export type Permission =
  | "profile:self:read"
  | "student:ai:use"
  | "teacher:booking:create"
  | "teacher:profile:update"
  | "teacher:availability:manage"
  | "teacher:earnings:read"
  | "guardian:link:request"
  | "guardian:consent:record"
  | "student:progress:read:linked"
  | "admin:users:read"
  | "admin:users:disable"
  | "admin:roles:grant"
  | "admin:teacher:review"
  | "admin:audit:read";

/**
 * Coarse role capabilities. Resource-level authorization (ownership,
 * guardianship, booking participation) is still required on every request; this
 * matrix only answers "may this role attempt the action at all?".
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  STUDENT: ["profile:self:read", "student:ai:use", "teacher:booking:create"],
  TEACHER: [
    "profile:self:read",
    "teacher:profile:update",
    "teacher:availability:manage",
    "teacher:earnings:read",
  ],
  PARENT: [
    "profile:self:read",
    "guardian:link:request",
    "guardian:consent:record",
    "student:progress:read:linked",
  ],
  ADMIN: [
    "profile:self:read",
    "admin:users:read",
    "admin:users:disable",
    "admin:roles:grant",
    "admin:teacher:review",
    "admin:audit:read",
  ],
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function isPublicRegistrationRole(value: unknown): value is PublicRegistrationRole {
  return (
    typeof value === "string" &&
    (PUBLIC_REGISTRATION_ROLES as readonly string[]).includes(value)
  );
}

/**
 * Union of the permissions granted by the supplied role assignments. Duplicate
 * roles and unknown values are ignored.
 */
export function resolvePermissions(roles: readonly Role[]): Permission[] {
  const permissions = new Set<Permission>();

  for (const role of roles) {
    for (const permission of ROLE_PERMISSIONS[role] ?? []) {
      permissions.add(permission);
    }
  }

  return [...permissions].sort();
}

export function isAdministrator(roles: readonly Role[]): boolean {
  return roles.includes("ADMIN");
}
