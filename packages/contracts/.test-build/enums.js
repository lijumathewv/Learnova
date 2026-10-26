"use strict";
/**
 * Learnova identity vocabulary shared by the API and clients.
 *
 * These constants mirror the Prisma enums in `packages/db/prisma/schema.prisma`.
 * Role and account-status values supplied by a client are never authorization
 * evidence: the backend resolves roles from its own storage.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.ROLE_PERMISSIONS = exports.SUBJECT_CODES = exports.SUPPORTED_LANGUAGES = exports.MAX_GRADE = exports.MIN_GRADE = exports.GUARDIAN_CONSENT_STATUSES = exports.GUARDIAN_CONSENT_PURPOSES = exports.GUARDIAN_VERIFICATION_STATUSES = exports.GUARDIAN_RELATIONSHIP_STATUSES = exports.TEACHER_APPROVAL_STATUSES = exports.TEACHER_VERIFICATION_STATUSES = exports.AUTH_TOKEN_PURPOSES = exports.SESSION_REVOCATION_REASONS = exports.SESSION_STATUSES = exports.SESSION_CLIENT_TYPES = exports.ROLE_ASSIGNMENT_SOURCES = exports.ACCOUNT_STATUSES = exports.PUBLIC_REGISTRATION_ROLES = exports.ROLES = void 0;
exports.isRole = isRole;
exports.isPublicRegistrationRole = isPublicRegistrationRole;
exports.resolvePermissions = resolvePermissions;
exports.isAdministrator = isAdministrator;
exports.ROLES = ["STUDENT", "TEACHER", "PARENT", "ADMIN"];
/**
 * Roles a public registration endpoint may create. ADMIN is intentionally
 * excluded and must be provisioned by trusted administrative processes.
 */
exports.PUBLIC_REGISTRATION_ROLES = ["STUDENT", "TEACHER", "PARENT"];
exports.ACCOUNT_STATUSES = [
    "PENDING_VERIFICATION",
    "ACTIVE",
    "SUSPENDED",
    "DISABLED",
];
exports.ROLE_ASSIGNMENT_SOURCES = [
    "SELF_REGISTRATION",
    "ADMIN_PROVISIONING",
];
exports.SESSION_CLIENT_TYPES = ["WEB", "MOBILE"];
exports.SESSION_STATUSES = ["ACTIVE", "EXPIRED", "REVOKED"];
exports.SESSION_REVOCATION_REASONS = [
    "USER_LOGOUT",
    "LOGOUT_ALL_DEVICES",
    "PASSWORD_CHANGED",
    "ADMIN_REVOKED",
    "TOKEN_REUSE_DETECTED",
];
exports.AUTH_TOKEN_PURPOSES = ["EMAIL_VERIFICATION", "PASSWORD_RESET"];
exports.TEACHER_VERIFICATION_STATUSES = [
    "NOT_SUBMITTED",
    "PENDING_REVIEW",
    "APPROVED",
    "REJECTED",
];
exports.TEACHER_APPROVAL_STATUSES = [
    "NOT_APPROVED",
    "PENDING",
    "APPROVED",
    "REJECTED",
    "SUSPENDED",
];
exports.GUARDIAN_RELATIONSHIP_STATUSES = [
    "PENDING",
    "ACTIVE",
    "REVOKED",
    "REJECTED",
];
exports.GUARDIAN_VERIFICATION_STATUSES = [
    "UNVERIFIED",
    "PENDING_REVIEW",
    "VERIFIED",
    "REJECTED",
];
exports.GUARDIAN_CONSENT_PURPOSES = [
    "ACCOUNT_CREATION",
    "AI_TUTORING",
    "TEACHER_BOOKING",
];
exports.GUARDIAN_CONSENT_STATUSES = ["GRANTED", "REVOKED", "EXPIRED"];
/** Classes 1-12. The database enforces the same range. */
exports.MIN_GRADE = 1;
exports.MAX_GRADE = 12;
exports.SUPPORTED_LANGUAGES = ["english", "hindi", "malayalam", "tamil"];
/** Subject codes match the web registration options (`apps/web/lib/auth/validation.ts`). */
exports.SUBJECT_CODES = [
    "mathematics",
    "science",
    "english",
    "social-science",
    "physics",
    "chemistry",
    "biology",
    "computer-science",
];
/**
 * Coarse role capabilities. Resource-level authorization (ownership,
 * guardianship, booking participation) is still required on every request; this
 * matrix only answers "may this role attempt the action at all?".
 */
exports.ROLE_PERMISSIONS = {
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
function isRole(value) {
    return typeof value === "string" && exports.ROLES.includes(value);
}
function isPublicRegistrationRole(value) {
    return (typeof value === "string" &&
        exports.PUBLIC_REGISTRATION_ROLES.includes(value));
}
/**
 * Union of the permissions granted by the supplied role assignments. Duplicate
 * roles and unknown values are ignored.
 */
function resolvePermissions(roles) {
    const permissions = new Set();
    for (const role of roles) {
        for (const permission of exports.ROLE_PERMISSIONS[role] ?? []) {
            permissions.add(permission);
        }
    }
    return [...permissions].sort();
}
function isAdministrator(roles) {
    return roles.includes("ADMIN");
}
