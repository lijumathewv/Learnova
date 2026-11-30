-- QualAI external student provisioning mapping.
-- Forward-only. No Learnova local wallet becomes authoritative.
CREATE TYPE "QualaiProvisioningStatus" AS ENUM (
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'RETRYABLE',
  'REVIEW_REQUIRED',
  'SUSPENDED'
);

CREATE TABLE "QualaiStudentMapping" (
  "id" UUID NOT NULL,
  "studentProfileId" UUID NOT NULL,
  "externalRef" TEXT NOT NULL,
  "qualaiOrganizationId" UUID,
  "qualaiWalletId" UUID,
  "status" "QualaiProvisioningStatus" NOT NULL DEFAULT 'PENDING',
  "idempotencyKey" TEXT NOT NULL,
  "retryCount" INTEGER NOT NULL DEFAULT 0,
  "nextRetryAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "QualaiStudentMapping_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "QualaiStudentMapping_studentProfileId_fkey"
    FOREIGN KEY ("studentProfileId") REFERENCES "StudentProfile"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "QualaiStudentMapping_retry_count_check"
    CHECK ("retryCount" >= 0),
  CONSTRAINT "QualaiStudentMapping_completed_mapping_check"
    CHECK (
      ("status" <> 'COMPLETED')
      OR ("qualaiOrganizationId" IS NOT NULL AND "qualaiWalletId" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "QualaiStudentMapping_studentProfileId_key"
  ON "QualaiStudentMapping"("studentProfileId");
CREATE UNIQUE INDEX "QualaiStudentMapping_externalRef_key"
  ON "QualaiStudentMapping"("externalRef");
CREATE UNIQUE INDEX "QualaiStudentMapping_idempotencyKey_key"
  ON "QualaiStudentMapping"("idempotencyKey");
CREATE INDEX "QualaiStudentMapping_status_nextRetryAt_idx"
  ON "QualaiStudentMapping"("status", "nextRetryAt");
