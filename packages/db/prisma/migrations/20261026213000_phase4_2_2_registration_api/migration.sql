-- Phase 4.2.2 registration API.
--
-- Forward-only. Adds:
--   1. Three `AuditAction` values so registration refusals are auditable
--      without inventing a new table.
--   2. `IdempotencyKey`: the durable idempotency ledger required by
--      `AUTH_ROUTES` (`idempotency: "REQUIRED"`) for the three registration
--      endpoints. It is a table rather than process memory so a retry survives a
--      restart and is shared by every application instance.
--   3. The canonical `Subject` catalogue rows that teacher registration links
--      against. Registration never creates subjects from user input.
--
-- No existing table, column, row or constraint is dropped or rewritten.

-- AlterEnum ------------------------------------------------------------------
-- PostgreSQL 12+ allows ADD VALUE inside a transaction as long as the value is
-- not used in the same transaction; this migration only adds them.
ALTER TYPE "AuditAction" ADD VALUE 'REGISTRATION_REJECTED';
ALTER TYPE "AuditAction" ADD VALUE 'REGISTRATION_RATE_LIMITED';
ALTER TYPE "AuditAction" ADD VALUE 'REGISTRATION_DUPLICATE';

-- CreateTable ----------------------------------------------------------------
CREATE TABLE "IdempotencyKey" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "completedAt" TIMESTAMP(3),
    "responseStatus" INTEGER,
    "responseBody" JSONB,
    "lockExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IdempotencyKey_expiresAt_idx" ON "IdempotencyKey"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyKey_scope_key_key" ON "IdempotencyKey"("scope", "key");

-- Idempotency invariants ------------------------------------------------------
-- The unique index above is the concurrency control: exactly one insert wins for
-- a (scope, key) pair, so two parallel retries cannot both create an account.
ALTER TABLE "IdempotencyKey"
  ADD CONSTRAINT "IdempotencyKey_scope_check"
    CHECK ("scope" ~ '^auth\.[a-z0-9]+(\.[a-z0-9]+)*$' AND char_length("scope") <= 100),
  ADD CONSTRAINT "IdempotencyKey_key_check"
    CHECK (
      char_length("key") BETWEEN 16 AND 128
      AND "key" = btrim("key")
      AND "key" ~ '^[A-Za-z0-9._:-]+$'
    ),
  ADD CONSTRAINT "IdempotencyKey_request_hash_check"
    CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "IdempotencyKey_response_pair_check"
    CHECK (("responseStatus" IS NULL) = ("responseBody" IS NULL)),
  ADD CONSTRAINT "IdempotencyKey_response_status_check"
    CHECK ("responseStatus" IS NULL OR "responseStatus" BETWEEN 200 AND 299),
  ADD CONSTRAINT "IdempotencyKey_lock_before_expiry_check"
    CHECK ("lockExpiresAt" <= "expiresAt"),
  ADD CONSTRAINT "IdempotencyKey_expiry_check"
    CHECK ("expiresAt" > "createdAt");

COMMENT ON TABLE "IdempotencyKey" IS
  'Durable idempotency ledger: route-scoped key + secret-free request digest + first response.';
COMMENT ON COLUMN "IdempotencyKey"."requestHash" IS
  'SHA-256 of the canonical request fingerprint. Passwords are never part of the fingerprint.';

-- Reference data --------------------------------------------------------------
-- The same eight codes as `SUBJECT_CODES` in @learnpassport/contracts, with the
-- titles already used by the web registration options. Idempotent: re-running
-- the migration cannot duplicate or rename an existing catalogue entry.
INSERT INTO "Subject" ("id", "code", "title", "active")
VALUES
  (gen_random_uuid(), 'mathematics', 'Mathematics', true),
  (gen_random_uuid(), 'science', 'Science', true),
  (gen_random_uuid(), 'english', 'English', true),
  (gen_random_uuid(), 'social-science', 'Social Science', true),
  (gen_random_uuid(), 'physics', 'Physics', true),
  (gen_random_uuid(), 'chemistry', 'Chemistry', true),
  (gen_random_uuid(), 'biology', 'Biology', true),
  (gen_random_uuid(), 'computer-science', 'Computer Science', true)
ON CONFLICT ("code") DO NOTHING;
