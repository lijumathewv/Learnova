-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DISABLED');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('STUDENT', 'TEACHER', 'PARENT', 'ADMIN');

-- CreateEnum
CREATE TYPE "RoleAssignmentSource" AS ENUM ('SELF_REGISTRATION', 'ADMIN_PROVISIONING');

-- CreateEnum
CREATE TYPE "PasswordHashAlgorithm" AS ENUM ('ARGON2ID');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "SessionClientType" AS ENUM ('WEB', 'MOBILE');

-- CreateEnum
CREATE TYPE "SessionRevocationReason" AS ENUM ('USER_LOGOUT', 'LOGOUT_ALL_DEVICES', 'PASSWORD_CHANGED', 'ADMIN_REVOKED', 'TOKEN_REUSE_DETECTED');

-- CreateEnum
CREATE TYPE "AuthTokenPurpose" AS ENUM ('EMAIL_VERIFICATION', 'PASSWORD_RESET');

-- CreateEnum
CREATE TYPE "TeacherVerificationStatus" AS ENUM ('NOT_SUBMITTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "TeacherApprovalStatus" AS ENUM ('NOT_APPROVED', 'PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "GuardianRelationshipStatus" AS ENUM ('PENDING', 'ACTIVE', 'REVOKED', 'REJECTED');

-- CreateEnum
CREATE TYPE "GuardianVerificationStatus" AS ENUM ('UNVERIFIED', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "GuardianConsentPurpose" AS ENUM ('ACCOUNT_CREATION', 'AI_TUTORING', 'TEACHER_BOOKING');

-- CreateEnum
CREATE TYPE "GuardianConsentStatus" AS ENUM ('GRANTED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM ('REGISTRATION_REQUESTED', 'EMAIL_VERIFICATION_REQUESTED', 'EMAIL_VERIFIED', 'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'LOGOUT_SUCCEEDED', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET_COMPLETED', 'SESSION_REVOKED', 'ROLE_CHANGED', 'USER_STATUS_CHANGED', 'TEACHER_VERIFICATION_UPDATED', 'TEACHER_APPROVAL_UPDATED', 'GUARDIAN_LINK_VERIFIED', 'GUARDIAN_CONSENT_RECORDED', 'GUARDIAN_CONSENT_REVOKED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "disabledAt" TIMESTAMP(3),
ADD COLUMN     "displayName" TEXT NOT NULL,
ADD COLUMN     "email" TEXT NOT NULL,
ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "normalizedEmail" TEXT NOT NULL,
ADD COLUMN     "status" "AccountStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION';

-- CreateTable
CREATE TABLE "UserCredential" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "algorithm" "PasswordHashAlgorithm" NOT NULL DEFAULT 'ARGON2ID',
    "version" INTEGER NOT NULL DEFAULT 1,
    "passwordChangedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserRole" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "source" "RoleAssignmentSource" NOT NULL DEFAULT 'SELF_REGISTRATION',
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "grantedByUserId" UUID,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudentProfile" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "grade" INTEGER NOT NULL,
    "preferredLanguage" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ParentProfile" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ParentProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subject" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Subject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeacherProfile" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "introduction" TEXT NOT NULL,
    "yearsOfExperience" INTEGER NOT NULL,
    "verificationStatus" "TeacherVerificationStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
    "approvalStatus" "TeacherApprovalStatus" NOT NULL DEFAULT 'NOT_APPROVED',
    "submittedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "approvedByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeacherProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeacherSubject" (
    "id" UUID NOT NULL,
    "teacherProfileId" UUID NOT NULL,
    "subjectId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeacherSubject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeacherClassLevel" (
    "id" UUID NOT NULL,
    "teacherProfileId" UUID NOT NULL,
    "grade" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeacherClassLevel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeacherLanguage" (
    "id" UUID NOT NULL,
    "teacherProfileId" UUID NOT NULL,
    "languageCode" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeacherLanguage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GuardianStudentRelationship" (
    "id" UUID NOT NULL,
    "parentProfileId" UUID NOT NULL,
    "studentProfileId" UUID NOT NULL,
    "status" "GuardianRelationshipStatus" NOT NULL DEFAULT 'PENDING',
    "verificationStatus" "GuardianVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "verificationEvidenceRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "GuardianStudentRelationship_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GuardianConsentRecord" (
    "id" UUID NOT NULL,
    "guardianRelationshipId" UUID NOT NULL,
    "studentProfileId" UUID NOT NULL,
    "purpose" "GuardianConsentPurpose" NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "status" "GuardianConsentStatus" NOT NULL DEFAULT 'GRANTED',
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "evidenceRef" TEXT,
    "recordedByUserId" UUID,

    CONSTRAINT "GuardianConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthSession" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "clientType" "SessionClientType" NOT NULL,
    "credentialVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" "SessionRevocationReason",
    "deviceLabel" TEXT,
    "userAgent" TEXT,
    "ipHash" TEXT,

    CONSTRAINT "AuthSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionRefreshToken" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "replacedByTokenId" UUID,

    CONSTRAINT "SessionRefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "purpose" "AuthTokenPurpose" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AuthToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" UUID NOT NULL,
    "action" "AuditAction" NOT NULL,
    "actorUserId" UUID,
    "subjectUserId" UUID,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "requestId" TEXT,
    "ipHash" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserCredential_userId_key" ON "UserCredential"("userId");

-- CreateIndex
CREATE INDEX "UserRole_role_idx" ON "UserRole"("role");

-- CreateIndex
CREATE UNIQUE INDEX "UserRole_userId_role_key" ON "UserRole"("userId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "StudentProfile_userId_key" ON "StudentProfile"("userId");

-- CreateIndex
CREATE INDEX "StudentProfile_grade_idx" ON "StudentProfile"("grade");

-- CreateIndex
CREATE UNIQUE INDEX "ParentProfile_userId_key" ON "ParentProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Subject_code_key" ON "Subject"("code");

-- CreateIndex
CREATE UNIQUE INDEX "TeacherProfile_userId_key" ON "TeacherProfile"("userId");

-- CreateIndex
CREATE INDEX "TeacherProfile_verificationStatus_approvalStatus_idx" ON "TeacherProfile"("verificationStatus", "approvalStatus");

-- CreateIndex
CREATE UNIQUE INDEX "TeacherSubject_teacherProfileId_subjectId_key" ON "TeacherSubject"("teacherProfileId", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "TeacherClassLevel_teacherProfileId_grade_key" ON "TeacherClassLevel"("teacherProfileId", "grade");

-- CreateIndex
CREATE UNIQUE INDEX "TeacherLanguage_teacherProfileId_languageCode_key" ON "TeacherLanguage"("teacherProfileId", "languageCode");

-- CreateIndex
CREATE INDEX "GuardianStudentRelationship_studentProfileId_status_idx" ON "GuardianStudentRelationship"("studentProfileId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GuardianStudentRelationship_parentProfileId_studentProfileI_key" ON "GuardianStudentRelationship"("parentProfileId", "studentProfileId");

-- CreateIndex
CREATE INDEX "GuardianConsentRecord_guardianRelationshipId_purpose_status_idx" ON "GuardianConsentRecord"("guardianRelationshipId", "purpose", "status");

-- CreateIndex
CREATE INDEX "GuardianConsentRecord_studentProfileId_purpose_status_idx" ON "GuardianConsentRecord"("studentProfileId", "purpose", "status");

-- CreateIndex
CREATE INDEX "AuthSession_userId_status_idx" ON "AuthSession"("userId", "status");

-- CreateIndex
CREATE INDEX "AuthSession_expiresAt_idx" ON "AuthSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SessionRefreshToken_tokenHash_key" ON "SessionRefreshToken"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "SessionRefreshToken_replacedByTokenId_key" ON "SessionRefreshToken"("replacedByTokenId");

-- CreateIndex
CREATE INDEX "SessionRefreshToken_sessionId_consumedAt_idx" ON "SessionRefreshToken"("sessionId", "consumedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuthToken_tokenHash_key" ON "AuthToken"("tokenHash");

-- CreateIndex
CREATE INDEX "AuthToken_userId_purpose_createdAt_idx" ON "AuthToken"("userId", "purpose", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_action_createdAt_idx" ON "AuditEvent"("action", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_subjectUserId_createdAt_idx" ON "AuditEvent"("subjectUserId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_createdAt_idx" ON "AuditEvent"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_normalizedEmail_key" ON "User"("normalizedEmail");

-- CreateIndex
CREATE INDEX "User_status_idx" ON "User"("status");

-- AddForeignKey
ALTER TABLE "UserCredential" ADD CONSTRAINT "UserCredential_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentProfile" ADD CONSTRAINT "StudentProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParentProfile" ADD CONSTRAINT "ParentProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherProfile" ADD CONSTRAINT "TeacherProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherProfile" ADD CONSTRAINT "TeacherProfile_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherSubject" ADD CONSTRAINT "TeacherSubject_teacherProfileId_fkey" FOREIGN KEY ("teacherProfileId") REFERENCES "TeacherProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherSubject" ADD CONSTRAINT "TeacherSubject_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherClassLevel" ADD CONSTRAINT "TeacherClassLevel_teacherProfileId_fkey" FOREIGN KEY ("teacherProfileId") REFERENCES "TeacherProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherLanguage" ADD CONSTRAINT "TeacherLanguage_teacherProfileId_fkey" FOREIGN KEY ("teacherProfileId") REFERENCES "TeacherProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuardianStudentRelationship" ADD CONSTRAINT "GuardianStudentRelationship_parentProfileId_fkey" FOREIGN KEY ("parentProfileId") REFERENCES "ParentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuardianStudentRelationship" ADD CONSTRAINT "GuardianStudentRelationship_studentProfileId_fkey" FOREIGN KEY ("studentProfileId") REFERENCES "StudentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuardianConsentRecord" ADD CONSTRAINT "GuardianConsentRecord_guardianRelationshipId_fkey" FOREIGN KEY ("guardianRelationshipId") REFERENCES "GuardianStudentRelationship"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuardianConsentRecord" ADD CONSTRAINT "GuardianConsentRecord_studentProfileId_fkey" FOREIGN KEY ("studentProfileId") REFERENCES "StudentProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuardianConsentRecord" ADD CONSTRAINT "GuardianConsentRecord_recordedByUserId_fkey" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionRefreshToken" ADD CONSTRAINT "SessionRefreshToken_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AuthSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionRefreshToken" ADD CONSTRAINT "SessionRefreshToken_replacedByTokenId_fkey" FOREIGN KEY ("replacedByTokenId") REFERENCES "SessionRefreshToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthToken" ADD CONSTRAINT "AuthToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_subjectUserId_fkey" FOREIGN KEY ("subjectUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ============================================================================
-- Phase 4.2.1 identity invariants that Prisma cannot express.
-- Keep in sync with docs/Phase4/IDENTITY_ARCHITECTURE.md.
-- ============================================================================

-- User -----------------------------------------------------------------------
ALTER TABLE "User"
  ADD CONSTRAINT "User_email_trimmed_check"
    CHECK ("email" = btrim("email") AND char_length("email") BETWEEN 3 AND 254),
  ADD CONSTRAINT "User_email_format_check"
    CHECK ("email" ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'),
  ADD CONSTRAINT "User_normalized_email_check"
    CHECK ("normalizedEmail" = lower(btrim("email"))),
  ADD CONSTRAINT "User_display_name_check"
    CHECK (char_length(btrim("displayName")) BETWEEN 2 AND 100),
  ADD CONSTRAINT "User_active_requires_verification_check"
    CHECK ("status" <> 'ACTIVE' OR "emailVerifiedAt" IS NOT NULL),
  ADD CONSTRAINT "User_disabled_requires_timestamp_check"
    CHECK ("status" <> 'DISABLED' OR "disabledAt" IS NOT NULL);

-- UserCredential -------------------------------------------------------------
-- Rejects plaintext or any non-Argon2id value written by mistake.
ALTER TABLE "UserCredential"
  ADD CONSTRAINT "UserCredential_argon2id_hash_check"
    CHECK ("algorithm" = 'ARGON2ID' AND "passwordHash" LIKE '$argon2id$%' AND char_length("passwordHash") >= 32),
  ADD CONSTRAINT "UserCredential_version_positive_check"
    CHECK ("version" >= 1);

-- UserRole -------------------------------------------------------------------
-- Public registration can never create an ADMIN role: an ADMIN row must come
-- from ADMIN_PROVISIONING, name a different granting administrator, and have
-- that administrator's user id.
ALTER TABLE "UserRole"
  ADD CONSTRAINT "UserRole_admin_provisioning_check"
    CHECK (
      "role" <> 'ADMIN' OR (
        "source" = 'ADMIN_PROVISIONING'
        AND "grantedByUserId" IS NOT NULL
        AND "grantedByUserId" <> "userId"
      )
    );

-- StudentProfile -------------------------------------------------------------
ALTER TABLE "StudentProfile"
  ADD CONSTRAINT "StudentProfile_grade_range_check"
    CHECK ("grade" BETWEEN 1 AND 12),
  ADD CONSTRAINT "StudentProfile_language_check"
    CHECK (
      "preferredLanguage" = lower(btrim("preferredLanguage"))
      AND char_length("preferredLanguage") BETWEEN 2 AND 32
    );

-- Subject --------------------------------------------------------------------
ALTER TABLE "Subject"
  ADD CONSTRAINT "Subject_code_check"
    CHECK ("code" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  ADD CONSTRAINT "Subject_title_check"
    CHECK (char_length(btrim("title")) BETWEEN 1 AND 120);

-- TeacherProfile -------------------------------------------------------------
-- Approval is never implied by verification or payment: an APPROVED profile
-- needs approved verification, an approving administrator and approvedAt.
ALTER TABLE "TeacherProfile"
  ADD CONSTRAINT "TeacherProfile_experience_range_check"
    CHECK ("yearsOfExperience" BETWEEN 0 AND 60),
  ADD CONSTRAINT "TeacherProfile_introduction_length_check"
    CHECK (char_length(btrim("introduction")) BETWEEN 20 AND 600),
  ADD CONSTRAINT "TeacherProfile_verified_timestamp_check"
    CHECK ("verificationStatus" <> 'APPROVED' OR "verifiedAt" IS NOT NULL),
  ADD CONSTRAINT "TeacherProfile_approval_check"
    CHECK (
      "approvalStatus" <> 'APPROVED' OR (
        "verificationStatus" = 'APPROVED'
        AND "verifiedAt" IS NOT NULL
        AND "approvedAt" IS NOT NULL
        AND "approvedByUserId" IS NOT NULL
      )
    ),
  ADD CONSTRAINT "TeacherProfile_no_self_approval_check"
    CHECK ("approvedByUserId" IS NULL OR "approvedByUserId" <> "userId");

-- TeacherClassLevel / TeacherLanguage ---------------------------------------
ALTER TABLE "TeacherClassLevel"
  ADD CONSTRAINT "TeacherClassLevel_grade_range_check"
    CHECK ("grade" BETWEEN 1 AND 12);

ALTER TABLE "TeacherLanguage"
  ADD CONSTRAINT "TeacherLanguage_code_check"
    CHECK (
      "languageCode" = lower(btrim("languageCode"))
      AND char_length("languageCode") BETWEEN 2 AND 32
    );

-- GuardianStudentRelationship -------------------------------------------------
-- ACTIVE access requires a verified link with a verification timestamp and no
-- revocation. Supplying a student's email or id is never sufficient.
ALTER TABLE "GuardianStudentRelationship"
  ADD CONSTRAINT "GuardianRelationship_active_requires_verified_check"
    CHECK (
      "status" <> 'ACTIVE' OR (
        "verificationStatus" = 'VERIFIED'
        AND "verifiedAt" IS NOT NULL
        AND "revokedAt" IS NULL
      )
    ),
  ADD CONSTRAINT "GuardianRelationship_verified_timestamp_check"
    CHECK ("verificationStatus" <> 'VERIFIED' OR "verifiedAt" IS NOT NULL),
  ADD CONSTRAINT "GuardianRelationship_revoked_timestamp_check"
    CHECK ("status" <> 'REVOKED' OR "revokedAt" IS NOT NULL);

-- GuardianConsentRecord -------------------------------------------------------
ALTER TABLE "GuardianConsentRecord"
  ADD CONSTRAINT "GuardianConsent_status_timestamp_check"
    CHECK (
      ("status" = 'GRANTED' AND "revokedAt" IS NULL)
      OR "status" <> 'REVOKED'
      OR "revokedAt" IS NOT NULL
    ),
  ADD CONSTRAINT "GuardianConsent_policy_version_check"
    CHECK (char_length(btrim("policyVersion")) BETWEEN 1 AND 32);

-- The direct student reference must match the student of the linked
-- relationship. Composite foreign keys cannot express this without duplicating
-- scalar fields, so a trigger enforces it at write time.
CREATE FUNCTION "enforce_guardian_consent_student_match"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "GuardianStudentRelationship" AS relationship
    WHERE relationship."id" = NEW."guardianRelationshipId"
      AND relationship."studentProfileId" = NEW."studentProfileId"
  ) THEN
    RAISE EXCEPTION
      'GuardianConsentRecord.studentProfileId must match the student of guardianRelationshipId'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "GuardianConsentRecord_student_match"
BEFORE INSERT OR UPDATE OF "guardianRelationshipId", "studentProfileId"
ON "GuardianConsentRecord"
FOR EACH ROW EXECUTE FUNCTION "enforce_guardian_consent_student_match"();

-- AuthSession -----------------------------------------------------------------
ALTER TABLE "AuthSession"
  ADD CONSTRAINT "AuthSession_expiry_check"
    CHECK ("expiresAt" > "createdAt"),
  ADD CONSTRAINT "AuthSession_credential_version_check"
    CHECK ("credentialVersion" >= 1),
  ADD CONSTRAINT "AuthSession_revocation_state_check"
    CHECK (
      ("status" = 'ACTIVE' AND "revokedAt" IS NULL)
      OR ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL AND "revokedReason" IS NOT NULL)
      OR ("status" = 'EXPIRED' AND "revokedAt" IS NULL)
    ),
  ADD CONSTRAINT "AuthSession_ip_hash_check"
    CHECK ("ipHash" IS NULL OR "ipHash" ~ '^[0-9a-f]{64}$');

-- SessionRefreshToken ---------------------------------------------------------
ALTER TABLE "SessionRefreshToken"
  ADD CONSTRAINT "SessionRefreshToken_hash_check"
    CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "SessionRefreshToken_expiry_check"
    CHECK ("expiresAt" > "issuedAt"),
  ADD CONSTRAINT "SessionRefreshToken_consumed_check"
    CHECK ("consumedAt" IS NULL OR "consumedAt" >= "issuedAt");

-- AuthToken -------------------------------------------------------------------
-- Only SHA-256 hex digests may be stored, and at most one active token may
-- exist per user and purpose. Consumption must be a conditional UPDATE inside a
-- transaction so a token is used exactly once.
ALTER TABLE "AuthToken"
  ADD CONSTRAINT "AuthToken_hash_check"
    CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "AuthToken_expiry_check"
    CHECK ("expiresAt" > "createdAt"),
  ADD CONSTRAINT "AuthToken_consumed_check"
    CHECK ("consumedAt" IS NULL OR "consumedAt" >= "createdAt");

CREATE UNIQUE INDEX "AuthToken_one_active_per_user_purpose_key"
  ON "AuthToken" ("userId", "purpose")
  WHERE "consumedAt" IS NULL AND "revokedAt" IS NULL;

-- AuditEvent ------------------------------------------------------------------
-- Metadata may only carry redacted scalar facts; known secret keys are rejected.
ALTER TABLE "AuditEvent"
  ADD CONSTRAINT "AuditEvent_redacted_metadata_check"
    CHECK (
      "metadata" IS NULL OR NOT ("metadata" ?| ARRAY[
        'password',
        'passwordHash',
        'rawPassword',
        'newPassword',
        'token',
        'tokenHash',
        'rawToken',
        'refreshToken',
        'refreshTokenHash',
        'sessionSecret',
        'secret',
        'authorization'
      ])
    ),
  ADD CONSTRAINT "AuditEvent_resource_pair_check"
    CHECK (("resourceType" IS NULL) = ("resourceId" IS NULL)),
  ADD CONSTRAINT "AuditEvent_ip_hash_check"
    CHECK ("ipHash" IS NULL OR "ipHash" ~ '^[0-9a-f]{64}$');


