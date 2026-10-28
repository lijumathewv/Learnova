import type {
  GuardianConsentPurpose,
  GuardianRelationshipStatus,
  GuardianVerificationStatus,
} from "./enums";

/**
 * Guardian-link invitation contracts (Phase 4.2.5.1).
 *
 * The invitation flow is deliberately parent-initiated and student-redeemed:
 *
 *   parent (authenticated) -> creates an invitation, receives a 256-bit secret
 *   parent -> conveys the secret to their child out of band
 *   student (authenticated, own account) -> redeems the secret
 *   relationship -> PENDING / PENDING_REVIEW (control proven, guardianship not)
 *   staff verification (not implemented) -> would be the only path to ACTIVE
 *
 * Three rules shape every type below:
 *
 * 1. The create request names no student. Any student identifier would make the
 *    endpoint an enumeration oracle for minors' accounts.
 * 2. The create response is the only place a raw secret ever appears. It is not
 *    stored, not logged, not emailed and not replayed by the idempotency ledger.
 * 3. Redemption never returns student data to the parent and never claims legal
 *    guardianship. `guardianshipVerified` is a literal `false` in this phase.
 */

/** Lifecycle of one invitation, mirroring the Prisma enum of the same name. */
export const GUARDIAN_LINK_REQUEST_STATUSES = [
  "PENDING",
  "CONSUMED",
  "CANCELLED",
  "EXPIRED",
] as const;
export type GuardianLinkRequestStatus = (typeof GUARDIAN_LINK_REQUEST_STATUSES)[number];

/** 32 random bytes = 256 bits of entropy, base64url encoded to 43 characters. */
export const GUARDIAN_LINK_CHALLENGE_BYTES = 32;
export const GUARDIAN_LINK_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** `GuardianConsentRecord.policyVersion` is a 1-32 character reference. */
export const MIN_CONSENT_POLICY_VERSION_LENGTH = 1;
export const MAX_CONSENT_POLICY_VERSION_LENGTH = 32;
export const CONSENT_POLICY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;

/**
 * Client-facing copy. Asserted verbatim by the integration tests: the wording is
 * part of the contract, and none of it names a student, an account or a reason
 * that could distinguish "unknown" from "not yours".
 */
export const GUARDIAN_LINK_MESSAGES = {
  /**
   * Returned to the parent. It says an invitation exists, never that a particular
   * child does: no student is consulted when the invitation is created.
   */
  requestCreated:
    "Invitation created. Share the code with your child in person; it works once and expires soon.",
  /** Returned when a student redeems a valid secret. */
  controlConfirmed:
    "Invitation accepted. Your parent or guardian link is awaiting verification and grants no access yet.",
  /** Returned when the link already existed and stays as it was. */
  controlConfirmedExisting:
    "Invitation accepted. This guardian link already exists and keeps its current state.",
  /** Returned when an earlier revocation is still in force. */
  controlConfirmedRevoked:
    "Invitation accepted, but this guardian link was revoked earlier and stays revoked. Contact support to review it.",
  consentRecorded: "Consent recorded for the approved policy version.",
  consentWithdrawn: "Consent withdrawn.",
  linkRevoked: "Guardian link revoked. Access to the student's records has ended.",
} as const;

/** The secret, shown once to the parent that created it. */
export interface GuardianLinkChallenge {
  /** Raw secret. Never persisted, never logged, never part of an audit row. */
  value: string;
  expiresAt: string;
}

export interface GuardianLinkRequestCreatedResponse {
  accepted: true;
  linkRequestId: string;
  status: "PENDING";
  requestedAt: string;
  challenge: GuardianLinkChallenge;
  message: string;
}

/**
 * Status of the caller's own invitation.
 *
 * Carries no student field even after redemption: the parent learns that the code
 * was used and what the resulting relationship state is, not which account used it.
 */
export interface GuardianLinkRequestStatusResponse {
  linkRequestId: string;
  status: GuardianLinkRequestStatus;
  requestedAt: string;
  expiresAt: string;
  relationshipStatus: GuardianRelationshipStatus | null;
  verificationStatus: GuardianVerificationStatus | null;
}

export interface GuardianLinkRequestCancelledResponse {
  linkRequestId: string;
  status: "CANCELLED";
  cancelledAt: string;
}

/**
 * Result of redeeming a secret.
 *
 * `CONTROL_CONFIRMED` means "the holder of this secret controls this student
 * account". It is not a guardianship claim, so `guardianshipVerified` is the
 * literal `false`: no approved verification mechanism exists yet, and this phase
 * must not pretend one ran.
 */
export interface GuardianChallengeConsumedResponse {
  status: "CONTROL_CONFIRMED";
  guardianshipVerified: false;
  relationship: {
    relationshipStatus: GuardianRelationshipStatus;
    verificationStatus: GuardianVerificationStatus;
  };
  message: string;
}

export interface GuardianLinkRevokedResponse {
  status: "REVOKED";
  revokedAt: string;
}

export interface GuardianConsentGrantedResponse {
  purpose: GuardianConsentPurpose;
  status: "GRANTED";
  policyVersion: string;
  recordedAt: string;
}

export interface GuardianConsentRevokedResponse {
  purpose: GuardianConsentPurpose;
  status: "REVOKED";
  revokedAt: string;
}

function toIso(value: Date | string): string {
  return typeof value === "string" ? value : value.toISOString();
}

export function serializeGuardianLinkRequestCreated(input: {
  linkRequestId: string;
  requestedAt: Date | string;
  challenge: { value: string; expiresAt: Date | string };
}): GuardianLinkRequestCreatedResponse {
  return {
    accepted: true,
    linkRequestId: input.linkRequestId,
    status: "PENDING",
    requestedAt: toIso(input.requestedAt),
    challenge: { value: input.challenge.value, expiresAt: toIso(input.challenge.expiresAt) },
    message: GUARDIAN_LINK_MESSAGES.requestCreated,
  };
}

export function serializeGuardianLinkRequestStatus(input: {
  linkRequestId: string;
  status: GuardianLinkRequestStatus;
  requestedAt: Date | string;
  expiresAt: Date | string;
  relationshipStatus?: GuardianRelationshipStatus | null;
  verificationStatus?: GuardianVerificationStatus | null;
}): GuardianLinkRequestStatusResponse {
  return {
    linkRequestId: input.linkRequestId,
    status: input.status,
    requestedAt: toIso(input.requestedAt),
    expiresAt: toIso(input.expiresAt),
    relationshipStatus: input.relationshipStatus ?? null,
    verificationStatus: input.verificationStatus ?? null,
  };
}

export function serializeGuardianChallengeConsumption(input: {
  relationshipStatus: GuardianRelationshipStatus;
  verificationStatus: GuardianVerificationStatus;
}): GuardianChallengeConsumedResponse {
  const message =
    input.relationshipStatus === "REVOKED"
      ? GUARDIAN_LINK_MESSAGES.controlConfirmedRevoked
      : input.relationshipStatus === "PENDING"
        ? GUARDIAN_LINK_MESSAGES.controlConfirmed
        : GUARDIAN_LINK_MESSAGES.controlConfirmedExisting;

  return {
    status: "CONTROL_CONFIRMED",
    guardianshipVerified: false,
    relationship: {
      relationshipStatus: input.relationshipStatus,
      verificationStatus: input.verificationStatus,
    },
    message,
  };
}

export function serializeGuardianLinkRevocation(revokedAt: Date | string): GuardianLinkRevokedResponse {
  return { status: "REVOKED", revokedAt: toIso(revokedAt) };
}

export function serializeGuardianConsentGrant(input: {
  purpose: GuardianConsentPurpose;
  policyVersion: string;
  recordedAt: Date | string;
}): GuardianConsentGrantedResponse {
  return {
    purpose: input.purpose,
    status: "GRANTED",
    policyVersion: input.policyVersion,
    recordedAt: toIso(input.recordedAt),
  };
}

export function serializeGuardianConsentRevocation(input: {
  purpose: GuardianConsentPurpose;
  revokedAt: Date | string;
}): GuardianConsentRevokedResponse {
  return {
    purpose: input.purpose,
    status: "REVOKED",
    revokedAt: toIso(input.revokedAt),
  };
}

