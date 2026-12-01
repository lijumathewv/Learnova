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

/**
 * Permission identifiers.
 *
 * A permission answers "may this role attempt this action at all?". It is never
 * sufficient on its own: routes that touch a specific record also run a
 * resource-level check (ownership, guardianship, consent) in the API. Identifiers
 * marked `reserved` below are declared so the vocabulary is stable, but no route
 * enforces them yet because the resource they would gate does not exist.
 */
export const PERMISSIONS = [
  /** Read the caller's own profile (student, parent, teacher or admin). */
  "profile:self:read",
  /** Update the caller's own profile through a supported, allowlisted field set. */
  "profile:self:update",
  /** Reserved: student learning workspace (no learning resource exists yet). */
  "student:learning:read:self",
  /** Reserved: student learning workspace mutations. */
  "student:learning:manage:self",
  /** Reserved: AI tutor sessions arrive with the Phase 4.3 service. */
  "student:ai:use",
  "student:credits:purchase",
  "student:credits:read",
  "student:credits:purchase",
  "student:credits:read",
  "student:credits:purchase",
  "student:credits:read",
  /** Reserved: booking flow (Phase 4.4). */
  "teacher:booking:create",
  "teacher:profile:update",
  /** Reserved: availability calendar. */
  "teacher:availability:manage",
  /** Reserved: earnings and payouts. */
  "teacher:earnings:read",
  /** Reserved: teacher-owned resources (subjects, classes, materials). */
  "teacher:resources:read:own",
  /** Reserved: teacher-owned resource mutations. */
  "teacher:resources:manage:own",
  /** Open a guardian-link invitation for a child (Phase 4.2.5.1). */
  "guardian:link:request",
  /** Redeem a guardian-link invitation from the student's own account. */
  "guardian:link:confirm",
  /** Revoke the caller's own guardian link. */
  "guardian:link:revoke",
  /** Record guardian consent for an approved policy version. */
  "guardian:consent:record",
  /** Withdraw a guardian's own recorded consent. */
  "guardian:consent:revoke",
  /** Reserved: linked student progress reporting. */
  "student:progress:read:linked",
  /** Read the limited profile of a linked student, subject to consent. */
  "guardian:student:read:linked",
  /** Reserved: guard-editable parts of a linked student's record. */
  "guardian:student:manage:linked",
  "student:credits:purchase",
  "student:credits:read",
  "student:credits:purchase",
  "admin:users:read",
  /** Reserved: administrative user mutations. */
  "admin:users:manage",
  /** Reserved: account suspension. */
  "admin:users:disable",
  /** Reserved: administrative role provisioning. */
  "admin:roles:grant",
  /** Reserved: teacher verification and approval review. */
  "admin:teacher:review",
  /** Read the redacted audit trail. */
  "admin:audit:read",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Coarse role capabilities. Resource-level authorization (ownership,
 * guardianship, booking participation) is still required on every request; this
 * matrix only answers "may this role attempt the action at all?".
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  STUDENT: [
    "profile:self:read",
    "profile:self:update",
    "student:learning:read:self",
    "student:learning:manage:self",
    "student:ai:use",
    "student:credits:read",
    "student:credits:purchase",
    "teacher:booking:create",
    /** Redeeming a parent's invitation is the student's own act. */
    "guardian:link:confirm",
  ],
  TEACHER: [
    "profile:self:read",
    "profile:self:update",
    "teacher:profile:update",
    "teacher:availability:manage",
    "teacher:earnings:read",
    "teacher:resources:read:own",
    "teacher:resources:manage:own",
  ],
  PARENT: [
    "profile:self:read",
    "profile:self:update",
    "guardian:link:request",
    "guardian:link:revoke",
    "guardian:consent:record",
    "guardian:consent:revoke",
    "student:progress:read:linked",
    "guardian:student:read:linked",
    "guardian:student:manage:linked",
  ],
  ADMIN: [
    "profile:self:read",
    "profile:self:update",
    /** Never granted by registration; see `PUBLIC_REGISTRATION_ROLES`. */
    "admin:users:read",
    "admin:users:manage",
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

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && (PERMISSIONS as readonly string[]).includes(value);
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
