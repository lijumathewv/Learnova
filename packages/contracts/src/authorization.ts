import {
  type GuardianConsentPurpose,
  type GuardianConsentStatus,
  type GuardianRelationshipStatus,
  type GuardianVerificationStatus,
  type Permission,
  type Role,
} from "./enums";
import type { RouteIdempotency } from "./routes";

/**
 * Authorization vocabulary (Phase 4.2.5).
 *
 * The contract package owns the *names* of every authorization decision: roles,
 * permissions, denial reasons, guardian actions and the consent purpose each
 * guardian action needs, plus the registry of protected routes. The API owns the
 * enforcement: it resolves roles from PostgreSQL, evaluates the guardian
 * relationship and consent rows, and writes the audit trail.
 *
 * Nothing here is an authorization decision by itself. A client that knows a
 * permission identifier cannot use it as evidence of anything.
 */

/** Global API prefix; protected paths below already include it. */
export const AUTHORIZATION_API_PREFIX = "/api/v1";

/** `AuditAction` written when a sensitive authorization decision is denied. */
export const AUTHORIZATION_AUDIT_ACTION = "AUTHORIZATION_DENIED" as const;

/**
 * Why an authorization decision was refused.
 *
 * A fixed vocabulary, not a message: it is safe to persist in audit metadata and
 * it never names the resource that was refused.
 */
export const AUTHORIZATION_DENIAL_REASONS = [
  /** No usable session proof reached the authorization guard. */
  "AUTHENTICATION_REQUIRED",
  /** The account state or email verification does not permit the action. */
  "ACCOUNT_NOT_ELIGIBLE",
  /** The caller's current role set does not include a required role. */
  "ROLE_REQUIRED",
  /** The caller's current permissions do not include a required permission. */
  "PERMISSION_REQUIRED",
  /** The caller holds no profile row of the required kind. */
  "PROFILE_NOT_FOUND",
  /** The record does not exist or is not visible to this caller. */
  "RESOURCE_NOT_FOUND",
  /** No guardian relationship connects this parent and this student. */
  "NOT_LINKED",
  /** A relationship exists but is pending, rejected or revoked. */
  "RELATIONSHIP_NOT_ACTIVE",
  /** The relationship is active but the required consent is absent or invalid. */
  "CONSENT_REQUIRED",
  /**
   * Consent was requested but no approved consent policy version is configured
   * (Phase 4.2.5.1). The system fails closed: nothing is recorded.
   */
  "CONSENT_POLICY_UNAVAILABLE",
] as const;

export type AuthorizationDenialReason = (typeof AUTHORIZATION_DENIAL_REASONS)[number];

/**
 * Guardian actions that are gated by a consent purpose.
 *
 * `ACCOUNT_CREATION` is the only purpose this phase can enforce, so the two
 * profile-reading actions require it. The mapping is provisional: consent
 * purposes, policy versions and age thresholds still need legal sign-off
 * (`docs/Phase4/IDENTITY_ARCHITECTURE.md` section 14, item 4). Until then the
 * mapping fails closed - a parent without a recorded consent sees nothing.
 */
export const GUARDIAN_STUDENT_ACTIONS = [
  "READ_LINKED_PROFILE",
  "READ_LINKED_PROGRESS",
  "BOOK_TEACHER",
  "USE_AI_TUTOR",
] as const;

export type GuardianStudentAction = (typeof GUARDIAN_STUDENT_ACTIONS)[number];

export const GUARDIAN_ACTION_CONSENT: Readonly<
  Record<GuardianStudentAction, GuardianConsentPurpose>
> = {
  READ_LINKED_PROFILE: "ACCOUNT_CREATION",
  READ_LINKED_PROGRESS: "ACCOUNT_CREATION",
  BOOK_TEACHER: "TEACHER_BOOKING",
  USE_AI_TUTOR: "AI_TUTORING",
};

/** The relationship fields that decide whether a link is currently valid. */
export interface GuardianRelationshipFacts {
  status: GuardianRelationshipStatus;
  verificationStatus: GuardianVerificationStatus;
  verifiedAt?: Date | string | null;
  revokedAt?: Date | string | null;
}

/** The consent fields that decide whether one purpose is currently granted. */
export interface GuardianConsentFacts {
  purpose: GuardianConsentPurpose;
  status: GuardianConsentStatus;
  revokedAt?: Date | string | null;
  expiresAt?: Date | string | null;
}

export interface GuardianAccessDecision {
  allowed: boolean;
  /** `null` when allowed; otherwise a denial reason safe to audit. */
  reason: AuthorizationDenialReason | null;
  /** The consent purpose the action requires, for documentation and audit. */
  requiredPurpose: GuardianConsentPurpose;
}


/**
 * A link is valid only when it is `ACTIVE`, independently verified and not
 * revoked. Being related is not the same as being verified: the schema's CHECK
 * constraint already forbids `ACTIVE` without `verifiedAt`, and this predicate
 * re-checks every field so a row written by a maintenance script cannot grant
 * access on its own.
 */
export function isActiveGuardianRelationship(
  facts: GuardianRelationshipFacts | null | undefined,
): boolean {
  return (
    !!facts &&
    facts.status === "ACTIVE" &&
    facts.verificationStatus === "VERIFIED" &&
    !!facts.verifiedAt &&
    !facts.revokedAt
  );
}

/** A consent is valid only when granted, not revoked and not expired. */
export function isGrantedConsent(
  facts: GuardianConsentFacts | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!facts || facts.status !== "GRANTED" || facts.revokedAt) {
    return false;
  }

  if (!facts.expiresAt) {
    return true;
  }

  const expiresAt = facts.expiresAt instanceof Date ? facts.expiresAt : new Date(facts.expiresAt);

  return Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() > now.getTime();
}

/**
 * The single reusable answer to "may this parent do this to this student?".
 *
 * Order matters: relationship first (is there a valid link at all?), then the
 * consent purpose the action needs. Email verification is never accepted as
 * consent, and a missing consent record never implies one.
 *
 * Consent rows are append-only, so one purpose can have several rows over time
 * (granted, withdrawn, granted again after a fresh explicit act). The action is
 * allowed when **any** row for the purpose is currently usable and denied when none
 * is - a withdrawn row can never authorize, and an earlier grant cannot hide a later
 * withdrawal.
 */
export function resolveGuardianAccessDecision(input: {
  relationship: GuardianRelationshipFacts | null | undefined;
  consents: readonly GuardianConsentFacts[];
  action: GuardianStudentAction;
  now?: Date;
}): GuardianAccessDecision {
  const requiredPurpose = GUARDIAN_ACTION_CONSENT[input.action];

  if (!input.relationship) {
    return { allowed: false, reason: "NOT_LINKED", requiredPurpose };
  }

  if (!isActiveGuardianRelationship(input.relationship)) {
    return { allowed: false, reason: "RELATIONSHIP_NOT_ACTIVE", requiredPurpose };
  }

  const usableConsent = input.consents.some(
    (entry) => entry.purpose === requiredPurpose && isGrantedConsent(entry, input.now),
  );

  if (!usableConsent) {
    return { allowed: false, reason: "CONSENT_REQUIRED", requiredPurpose };
  }

  return { allowed: true, reason: null, requiredPurpose };
}

/** Methods used by the protected route registry. */
export type ProtectedHttpMethod = "GET" | "PATCH" | "POST" | "DELETE";

/**
 * How the handler proves the caller may touch the specific record.
 *
 * `GUARDIAN_REQUEST` is the Phase 4.2.5.1 addition: the invitation row must belong
 * to the caller's own `ParentProfile`, so a parent cannot read or cancel somebody
 * else's invitation.
 */
export type ResourceCheckKind =
  | "NONE"
  | "OWN_PROFILE"
  | "GUARDIAN_STUDENT"
  | "GUARDIAN_REQUEST";

export interface AuthorizationRouteDefinition {
  /** Stable route id, also used as the audit `routeId`. */
  id: string;
  method: ProtectedHttpMethod;
  /** Path including the `/api/v1` prefix. */
  path: string;
  /** Every route in this registry requires a session. */
  access: "AUTHENTICATED";
  /** At least one of these roles must be held right now. */
  roles: readonly Role[];
  /** The permission the role set must also grant. */
  permission: Permission;
  /** Resource-level check the handler runs after the guards allow the call. */
  resourceCheck: ResourceCheckKind;
  /**
   * `Idempotency-Key` expectation, matching `AUTH_ROUTES`. Absent means `NONE`,
   * which is what the Phase 4.2.5 read and self-service routes are. The
   * Phase 4.2.5.1 mutations state it explicitly: a retried invitation redemption
   * is exactly the double-submit the ledger exists for.
   */
  idempotency?: RouteIdempotency;
  summary: string;
}

/**
 * The protected surface added in Phase 4.2.5.
 *
 * Every entry pairs a role gate with a permission gate; controllers additionally
 * perform the `resourceCheck`, because a role and a permission can never prove
 * that *this* record belongs to the caller.
 */
export const AUTHORIZATION_ROUTES = [
  {
    id: "students.me.read",
    method: "GET",
    path: "/api/v1/students/me",
    access: "AUTHENTICATED",
    roles: ["STUDENT"],
    permission: "profile:self:read",
    resourceCheck: "OWN_PROFILE",
    summary: "Read the authenticated student's own profile.",
  },
  {
    id: "students.me.update",
    method: "PATCH",
    path: "/api/v1/students/me",
    access: "AUTHENTICATED",
    roles: ["STUDENT"],
    permission: "profile:self:update",
    resourceCheck: "OWN_PROFILE",
    summary: "Update the authenticated student's preferred language.",
  },
  {
    id: "parents.me.read",
    method: "GET",
    path: "/api/v1/parents/me",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "profile:self:read",
    resourceCheck: "OWN_PROFILE",
    summary: "Read the authenticated parent's own profile.",
  },
  {
    id: "parents.me.students.list",
    method: "GET",
    path: "/api/v1/parents/me/students",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "guardian:student:read:linked",
    resourceCheck: "GUARDIAN_STUDENT",
    summary: "List the caller's own guardian links and consent state.",
  },
  {
    id: "parents.me.students.read",
    method: "GET",
    path: "/api/v1/parents/me/students/:studentId",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "guardian:student:read:linked",
    resourceCheck: "GUARDIAN_STUDENT",
    summary: "Read a linked student's limited profile (active link plus consent).",
  },
  {
    id: "teachers.me.read",
    method: "GET",
    path: "/api/v1/teachers/me",
    access: "AUTHENTICATED",
    roles: ["TEACHER"],
    permission: "profile:self:read",
    resourceCheck: "OWN_PROFILE",
    summary: "Read the authenticated teacher's own profile.",
  },
  {
    id: "teachers.me.update",
    method: "PATCH",
    path: "/api/v1/teachers/me",
    access: "AUTHENTICATED",
    roles: ["TEACHER"],
    permission: "teacher:profile:update",
    resourceCheck: "OWN_PROFILE",
    summary: "Update the authenticated teacher's own editable profile fields.",
  },
  {
    id: "admin.audit-events.list",
    method: "GET",
    path: "/api/v1/admin/audit-events",
    access: "AUTHENTICATED",
    roles: ["ADMIN"],
    permission: "admin:audit:read",
    resourceCheck: "NONE",
    summary: "Read the most recent redacted audit events.",
  },
  /* ---------------------------------------------------------------------- */
  /* Phase 4.2.5.1 guardian-link invitations, consent and revocation          */
  /* ---------------------------------------------------------------------- */
  {
    id: "guardian-links.requests.create",
    method: "POST",
    path: "/api/v1/guardian-links/requests",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "guardian:link:request",
    resourceCheck: "OWN_PROFILE",
    /**
     * Deliberately outside the idempotency ledger: the response is the only place
     * the raw challenge appears, and the ledger persists response bodies. A repeat
     * call supersedes the previous invitation in one transaction, so a double
     * submit leaves exactly one redeemable secret either way.
     */
    idempotency: "NONE",
    summary: "Open a guardian-link invitation and return its single-use secret.",
  },
  {
    id: "guardian-links.requests.read",
    method: "GET",
    path: "/api/v1/guardian-links/requests/:requestId",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "guardian:link:request",
    resourceCheck: "GUARDIAN_REQUEST",
    idempotency: "NONE",
    summary: "Read the caller's own invitation state. Never returns the secret.",
  },
  {
    id: "guardian-links.requests.cancel",
    method: "DELETE",
    path: "/api/v1/guardian-links/requests/:requestId",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "guardian:link:request",
    resourceCheck: "GUARDIAN_REQUEST",
    idempotency: "NONE",
    summary: "Cancel the caller's own pending invitation, invalidating its secret.",
  },
  {
    id: "guardian-links.challenges.consume",
    method: "POST",
    path: "/api/v1/guardian-links/challenges/consume",
    access: "AUTHENTICATED",
    roles: ["STUDENT"],
    permission: "guardian:link:confirm",
    resourceCheck: "OWN_PROFILE",
    /**
     * Required: a retried redemption must replay the first response instead of
     * reporting a failure for work that already committed. The ledger scope is
     * bound to the caller's user id (see `GuardianChallengeService`), so the
     * replay can only ever return this actor's own outcome.
     */
    idempotency: "REQUIRED",
    summary:
      "Redeem an invitation secret from the student's own account; the link stays pending verification.",
  },
  {
    id: "parents.me.students.revoke",
    method: "DELETE",
    path: "/api/v1/parents/me/students/:studentId",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "guardian:link:revoke",
    resourceCheck: "GUARDIAN_STUDENT",
    idempotency: "NONE",
    summary: "Revoke the caller's own guardian link. Consent rows are left intact.",
  },
  {
    id: "parents.me.students.consents.grant",
    method: "POST",
    path: "/api/v1/parents/me/students/:studentId/consents",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "guardian:consent:record",
    resourceCheck: "GUARDIAN_STUDENT",
    idempotency: "NONE",
    summary:
      "Record explicit consent for one purpose and an approved policy version. Fails closed when no policy is configured.",
  },
  {
    id: "parents.me.students.consents.revoke",
    method: "DELETE",
    path: "/api/v1/parents/me/students/:studentId/consents/:purpose",
    access: "AUTHENTICATED",
    roles: ["PARENT"],
    permission: "guardian:consent:revoke",
    resourceCheck: "GUARDIAN_STUDENT",
    idempotency: "NONE",
    summary: "Withdraw the caller's own consent for one purpose. History is preserved.",
  },
  {
    id: "ai-tutor.chat.create",
    method: "POST",
    path: "/api/v1/ai-tutor/chat",
    access: "AUTHENTICATED",
    roles: ["STUDENT"],
    permission: "student:ai:use",
    resourceCheck: "OWN_PROFILE",
    idempotency: "REQUIRED",
    summary: "Send a message to the AI Tutor as the authenticated student.",
  },
  {
    id: "ai-tutor.conversations.list",
    method: "GET",
    path: "/api/v1/ai-tutor/conversations",
    access: "AUTHENTICATED",
    roles: ["STUDENT"],
    permission: "student:ai:use",
    resourceCheck: "OWN_PROFILE",
    idempotency: "NONE",
    summary: "List the authenticated student's AI Tutor conversations.",
  },
  {
    id: "ai-tutor.conversations.read",
    method: "GET",
    path: "/api/v1/ai-tutor/conversations/:conversationId",
    access: "AUTHENTICATED",
    roles: ["STUDENT"],
    permission: "student:ai:use",
    resourceCheck: "OWN_PROFILE",
    idempotency: "NONE",
    summary: "Read an owned AI Tutor conversation and its messages.",
  },
  {
    id: "ai-tutor.qualai-status",
    method: "GET",
    path: "/api/v1/ai-tutor/qualai-status",
    access: "AUTHENTICATED",
    roles: ["STUDENT"],
    permission: "student:ai:use",
    resourceCheck: "OWN_PROFILE",
    idempotency: "NONE",
    summary: "Read the authenticated student's QualAI provisioning status.",
  },
  {
    id: "ai-tutor.qualai-provision",
    method: "POST",
    path: "/api/v1/ai-tutor/qualai-provision",
    access: "AUTHENTICATED",
    roles: ["STUDENT"],
    permission: "student:ai:use",
    resourceCheck: "OWN_PROFILE",
    idempotency: "REQUIRED",
    summary: "Provision or recover the authenticated student's QualAI organization.",
  },
  {
    id: "payments.packages",
    method: "GET",
    path: "/api/v1/payments/packages",
    access: "AUTHENTICATED",
    roles: ["STUDENT", "PARENT"],
    permission: "student:credits:read",
    resourceCheck: "NONE",
    idempotency: "NONE",
    summary: "Read configured synthetic credit packages.",
  },
  {
    id: "payments.purchase",
    method: "POST",
    path: "/api/v1/payments/purchases",
    access: "AUTHENTICATED",
    roles: ["STUDENT", "PARENT"],
    permission: "student:credits:purchase",
    resourceCheck: "OWN_PROFILE",
    idempotency: "REQUIRED",
    summary: "Initiate a simulated credit purchase.",
  },
  {
    id: "payments.confirm",
    method: "POST",
    path: "/api/v1/payments/purchases/:purchaseId/simulate-confirm",
    access: "AUTHENTICATED",
    roles: ["STUDENT", "PARENT"],
    permission: "student:credits:purchase",
    resourceCheck: "OWN_PROFILE",
    idempotency: "REQUIRED",
    summary: "Confirm a simulated payment server-side.",
  },
  {
    id: "payments.allocate",
    method: "POST",
    path: "/api/v1/payments/purchases/:purchaseId/allocate",
    access: "AUTHENTICATED",
    roles: ["STUDENT", "PARENT"],
    permission: "student:credits:purchase",
    resourceCheck: "OWN_PROFILE",
    idempotency: "REQUIRED",
    summary: "Allocate a verified payment to QualAI.",
  },
] as const satisfies readonly AuthorizationRouteDefinition[];

export function findAuthorizationRoute(
  id: string,
): AuthorizationRouteDefinition | undefined {
  return (AUTHORIZATION_ROUTES as readonly AuthorizationRouteDefinition[]).find(
    (route) => route.id === id,
  );
}
