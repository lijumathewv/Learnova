import {
  isRole,
  type AccountStatus,
  type Role,
  type SessionClientType,
  type SessionStatus,
  type TeacherApprovalStatus,
  type TeacherVerificationStatus,
} from "./enums";

/**
 * Safe public representations.
 *
 * Serializers copy an explicit allowlist of fields. They never emit password
 * hashes, normalized email, tokens, token digests, IP hashes, audit metadata or
 * any other internal security field, even if the source record contains them.
 */

export interface StudentProfileSummary {
  grade: number;
  preferredLanguage: string;
}

export interface TeacherProfileSummary {
  introduction: string;
  yearsOfExperience: number;
  subjects: string[];
  classes: number[];
  languages: string[];
  verificationStatus: TeacherVerificationStatus;
  approvalStatus: TeacherApprovalStatus;
}

export interface ParentProfileSummary {
  /** Count of verified, non-revoked guardian links. */
  verifiedGuardianLinks: number;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
  status: AccountStatus;
  roles: Role[];
  emailVerifiedAt: string | null;
  createdAt: string;
  studentProfile?: StudentProfileSummary;
  teacherProfile?: TeacherProfileSummary;
  parentProfile?: ParentProfileSummary;
}

export interface SessionSummary {
  id: string;
  clientType: SessionClientType;
  status: SessionStatus;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  revokedAt: string | null;
  deviceLabel: string | null;
  userAgent: string | null;
}

export interface MobileTokenPair {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

/**
 * Phase 4.2.2 registration acknowledgement.
 *
 * The literal types are deliberate. This response is only sent when an account
 * row exists; it cannot claim that a verification email was delivered, that a
 * session exists or that the account is active. Phase 4.2.4 widens
 * `verificationEmailSent` to `boolean` once the delivery handoff exists.
 */
export interface RegistrationAcceptedResponse {
  accepted: true;
  nextStep: "VERIFY_EMAIL";
  /** Always `PENDING_VERIFICATION`; never `ACTIVE` straight after sign-up. */
  accountStatus: "PENDING_VERIFICATION";
  /** No cookie is set and no token is issued by registration. */
  sessionCreated: false;
  /** Email verification delivery is not implemented in Phase 4.2.2. */
  verificationEmailSent: false;
}

export interface UserResponse {
  user: AuthenticatedUser;
}

export interface LoginResponse extends UserResponse {
  session: SessionSummary;
  /** Present for MOBILE only; web clients receive HttpOnly cookies instead. */
  tokens?: MobileTokenPair;
}

export interface RefreshResponse {
  session: SessionSummary;
  /** Present for MOBILE only; web clients receive rotated HttpOnly cookies. */
  tokens?: MobileTokenPair;
}

export interface LogoutResponse {
  revokedSessions: number;
}

export interface SessionListResponse {
  sessions: SessionSummary[];
}

export interface RevokeSessionResponse {
  revoked: true;
  sessionId: string;
}

/** Shape accepted by the serializers; unknown fields are ignored. */
export interface SerializableUser {
  id: string;
  email: string;
  displayName: string;
  status: AccountStatus;
  emailVerifiedAt?: Date | string | null;
  createdAt: Date | string;
  roles?: readonly (Role | { role: Role })[] | null;
  studentProfile?: { grade: number; preferredLanguage: string } | null;
  teacherProfile?: {
    introduction: string;
    yearsOfExperience: number;
    verificationStatus: TeacherVerificationStatus;
    approvalStatus: TeacherApprovalStatus;
    subjects?: readonly { subject: { code: string } }[] | null;
    classLevels?: readonly { grade: number }[] | null;
    languages?: readonly { languageCode: string }[] | null;
  } | null;
  parentProfile?: { verifiedGuardianLinks?: number } | null;
  [key: string]: unknown;
}

export interface SerializableSession {
  id: string;
  clientType: SessionClientType;
  status: SessionStatus;
  createdAt: Date | string;
  lastActivityAt: Date | string;
  expiresAt: Date | string;
  revokedAt?: Date | string | null;
  deviceLabel?: string | null;
  userAgent?: string | null;
  [key: string]: unknown;
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function toRequiredIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Active role names in a stable order. Callers must filter out revoked
 * assignments before serializing: only `revokedAt IS NULL` rows are effective.
 */
function normalizeRoles(
  roles: readonly (Role | { role: Role })[] | null | undefined,
): Role[] {
  const names = (roles ?? []).map((entry) =>
    typeof entry === "string" ? entry : entry.role,
  );

  return [...new Set(names)].filter(isRole).sort();
}

export function serializeAuthenticatedUser(
  user: SerializableUser,
): AuthenticatedUser {
  const result: AuthenticatedUser = {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    roles: normalizeRoles(user.roles),
    emailVerifiedAt: toIsoString(user.emailVerifiedAt),
    createdAt: toRequiredIsoString(user.createdAt),
  };

  if (user.studentProfile) {
    result.studentProfile = {
      grade: user.studentProfile.grade,
      preferredLanguage: user.studentProfile.preferredLanguage,
    };
  }

  if (user.teacherProfile) {
    const profile = user.teacherProfile;

    result.teacherProfile = {
      introduction: profile.introduction,
      yearsOfExperience: profile.yearsOfExperience,
      verificationStatus: profile.verificationStatus,
      approvalStatus: profile.approvalStatus,
      subjects: (profile.subjects ?? []).map((entry) => entry.subject.code).sort(),
      classes: (profile.classLevels ?? [])
        .map((entry) => entry.grade)
        .sort((left, right) => left - right),
      languages: (profile.languages ?? [])
        .map((entry) => entry.languageCode)
        .sort(),
    };
  }

  if (user.parentProfile) {
    result.parentProfile = {
      verifiedGuardianLinks: Math.max(
        0,
        user.parentProfile.verifiedGuardianLinks ?? 0,
      ),
    };
  }

  return result;
}

export function serializeSessionSummary(
  session: SerializableSession,
): SessionSummary {
  return {
    id: session.id,
    clientType: session.clientType,
    status: session.status,
    createdAt: toRequiredIsoString(session.createdAt),
    lastActiveAt: toRequiredIsoString(session.lastActivityAt),
    expiresAt: toRequiredIsoString(session.expiresAt),
    revokedAt: toIsoString(session.revokedAt),
    deviceLabel: session.deviceLabel ?? null,
    userAgent: session.userAgent ?? null,
  };
}

export function serializeSessionList(
  sessions: readonly SerializableSession[],
): SessionSummary[] {
  return sessions.map(serializeSessionSummary);
}

