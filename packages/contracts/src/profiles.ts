import type {
  GuardianConsentPurpose,
  GuardianRelationshipStatus,
  GuardianVerificationStatus,
  TeacherApprovalStatus,
  TeacherVerificationStatus,
} from "./enums";

/**
 * Response contracts for the Phase 4.2.5 protected profile endpoints.
 *
 * Every serializer copies an explicit allowlist. None of them emits an email
 * address, a normalized email, a password hash, a token, a session id, an IP
 * hash or an audit-internal identifier. The guardian view of a student is a
 * deliberately smaller subset than the student's view of themself.
 */

export interface StudentSelfProfile {
  studentProfileId: string;
  grade: number;
  preferredLanguage: string;
  updatedAt: string;
}

export interface StudentSelfProfileResponse {
  profile: StudentSelfProfile;
}

export interface ParentSelfProfile {
  parentProfileId: string;
  /** Count of links that are ACTIVE and verified; never the students' details. */
  verifiedGuardianLinks: number;
}

export interface ParentSelfProfileResponse {
  profile: ParentSelfProfile;
}

export interface TeacherSelfProfile {
  teacherProfileId: string;
  introduction: string;
  yearsOfExperience: number;
  subjects: string[];
  classes: number[];
  languages: string[];
  verificationStatus: TeacherVerificationStatus;
  approvalStatus: TeacherApprovalStatus;
}

export interface TeacherSelfProfileResponse {
  profile: TeacherSelfProfile;
}

/** One of the caller's own guardian links. Contains no child profile fields. */
export interface GuardianLinkSummary {
  studentProfileId: string;
  relationshipStatus: GuardianRelationshipStatus;
  verificationStatus: GuardianVerificationStatus;
  /** Consent purposes currently granted for this child. */
  grantedConsentPurposes: GuardianConsentPurpose[];
}

export interface GuardianStudentListResponse {
  students: GuardianLinkSummary[];
}

/**
 * The guardian view of a linked student: identifying details a parent needs to
 * recognise their own child, and nothing about the account itself.
 */
export interface GuardianStudentProfile {
  studentProfileId: string;
  displayName: string;
  grade: number;
  preferredLanguage: string;
}

export interface GuardianStudentProfileResponse {
  student: GuardianStudentProfile;
}

/** Source shapes accepted by the serializers; extra fields are ignored. */
export interface SerializableStudentProfile {
  id: string;
  grade: number;
  preferredLanguage: string;
  updatedAt?: Date | string | null;
  [key: string]: unknown;
}

export interface SerializableTeacherProfile {
  id: string;
  introduction: string;
  yearsOfExperience: number;
  verificationStatus: TeacherVerificationStatus;
  approvalStatus: TeacherApprovalStatus;
  updatedAt?: Date | string | null;
  subjects?: readonly { subject: { code: string } }[] | null;
  classLevels?: readonly { grade: number }[] | null;
  languages?: readonly { languageCode: string }[] | null;
  [key: string]: unknown;
}

export interface SerializableGuardianLink {
  studentProfileId: string;
  status: GuardianRelationshipStatus;
  verificationStatus: GuardianVerificationStatus;
  consents?:
    | readonly {
        purpose: GuardianConsentPurpose;
        status: string;
        revokedAt?: Date | string | null;
        expiresAt?: Date | string | null;
      }[]
    | null;
  [key: string]: unknown;
}

export interface SerializableLinkedStudent {
  id: string;
  grade: number;
  preferredLanguage: string;
  user?: { displayName: string } | null;
  [key: string]: unknown;
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);

  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function toRequiredIsoString(value: Date | string | null | undefined): string {
  return toIsoString(value) ?? new Date(0).toISOString();
}

function isUsableConsent(
  consent: NonNullable<SerializableGuardianLink["consents"]>[number],
  now: number,
): boolean {
  if (consent.status !== "GRANTED" || consent.revokedAt) {
    return false;
  }

  if (!consent.expiresAt) {
    return true;
  }

  const expiresAt =
    consent.expiresAt instanceof Date ? consent.expiresAt : new Date(consent.expiresAt);

  return Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() > now;
}

export function serializeStudentSelfProfile(
  profile: SerializableStudentProfile,
): StudentSelfProfile {
  return {
    studentProfileId: profile.id,
    grade: profile.grade,
    preferredLanguage: profile.preferredLanguage,
    updatedAt: toRequiredIsoString(profile.updatedAt),
  };
}

export function serializeParentSelfProfile(
  profileId: string,
  verifiedGuardianLinks: number,
): ParentSelfProfile {
  return {
    parentProfileId: profileId,
    verifiedGuardianLinks: Math.max(0, verifiedGuardianLinks),
  };
}

export function serializeTeacherSelfProfile(
  profile: SerializableTeacherProfile,
): TeacherSelfProfile {
  return {
    teacherProfileId: profile.id,
    introduction: profile.introduction,
    yearsOfExperience: profile.yearsOfExperience,
    subjects: (profile.subjects ?? []).map((entry) => entry.subject.code).sort(),
    classes: (profile.classLevels ?? [])
      .map((entry) => entry.grade)
      .sort((left, right) => left - right),
    languages: (profile.languages ?? []).map((entry) => entry.languageCode).sort(),
    verificationStatus: profile.verificationStatus,
    approvalStatus: profile.approvalStatus,
  };
}

export function serializeGuardianLink(link: SerializableGuardianLink): GuardianLinkSummary {
  const now = Date.now();
  const granted = (link.consents ?? [])
    .filter((consent) => isUsableConsent(consent, now))
    .map((consent) => consent.purpose);

  return {
    studentProfileId: link.studentProfileId,
    relationshipStatus: link.status,
    verificationStatus: link.verificationStatus,
    grantedConsentPurposes: [...new Set(granted)].sort(),
  };
}

export function serializeGuardianStudent(
  student: SerializableLinkedStudent,
): GuardianStudentProfile {
  return {
    studentProfileId: student.id,
    displayName: student.user?.displayName ?? "",
    grade: student.grade,
    preferredLanguage: student.preferredLanguage,
  };
}

