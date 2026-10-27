-- Phase 4.2.4: email verification, password recovery and durable email outbox.
--
-- Additive only. One new table, two new enums and two audit actions; no existing
-- table or column is rewritten, so accounts, sessions and audit rows created in
-- Phases 4.2.1-4.2.3 keep working unchanged. A rollback only needs to drop what
-- this file creates (plus the enum values, which PostgreSQL cannot remove, so
-- they are harmless to leave behind).

-- Audit vocabulary -----------------------------------------------------------
-- Both are new event kinds, so no existing `AuditEvent` row is affected.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'EMAIL_VERIFICATION_RESENT';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'EMAIL_DELIVERY_FAILED';

-- Enums ----------------------------------------------------------------------
CREATE TYPE "EmailMessageKind" AS ENUM ('EMAIL_VERIFICATION', 'PASSWORD_RESET', 'PASSWORD_CHANGED');
CREATE TYPE "EmailMessageStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'CANCELLED');

-- Idempotency scope vocabulary ----------------------------------------------
-- `IdempotencyKey.scope` stores the route id from `AUTH_ROUTES`. Phase 4.2.2
-- allowed `auth.<segment>` with lower-case letters and digits only; the Phase
-- 4.2.4 route ids are `auth.verify-email` and `auth.reset-password`, which
-- contain a hyphen. The check is widened to a superset, so every existing row
-- still satisfies it and no row is rewritten.
ALTER TABLE "IdempotencyKey" DROP CONSTRAINT "IdempotencyKey_scope_check";
ALTER TABLE "IdempotencyKey"
  ADD CONSTRAINT "IdempotencyKey_scope_check"
    CHECK ("scope" ~ '^auth\.[a-z0-9-]+(\.[a-z0-9-]+)*$' AND char_length("scope") <= 100);

-- Outbox ---------------------------------------------------------------------
-- The message row is written inside the transaction that also records the token,
-- so an email cannot be queued for a rolled-back state change and the worker
-- never sees a token that was not committed.
CREATE TABLE "EmailOutboxMessage" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "EmailMessageKind" NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "authTokenId" UUID,
    "tokenSecret" TEXT,
    "status" "EmailMessageStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAttemptAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "lockedAt" TIMESTAMP(3),
    "lockExpiresAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "sentAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailOutboxMessage_pkey" PRIMARY KEY ("id")
);

-- The worker's only hot query: "what is due next".
CREATE INDEX "EmailOutboxMessage_status_nextAttemptAt_idx"
  ON "EmailOutboxMessage"("status", "nextAttemptAt");
CREATE INDEX "EmailOutboxMessage_userId_kind_createdAt_idx"
  ON "EmailOutboxMessage"("userId", "kind", "createdAt");
-- Supports the retention purge.
CREATE INDEX "EmailOutboxMessage_createdAt_idx" ON "EmailOutboxMessage"("createdAt");
CREATE INDEX "EmailOutboxMessage_authTokenId_idx" ON "EmailOutboxMessage"("authTokenId");

ALTER TABLE "EmailOutboxMessage"
  ADD CONSTRAINT "EmailOutboxMessage_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "EmailOutboxMessage_authTokenId_fkey"
    FOREIGN KEY ("authTokenId") REFERENCES "AuthToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Invariants that Prisma cannot express. Same style as Phase 4.2.1: reject the
-- wrong value in the database, not only in the service that wrote it.

-- A recipient is stored exactly as it will be handed to the transport.
ALTER TABLE "EmailOutboxMessage"
  ADD CONSTRAINT "EmailOutboxMessage_recipient_email_check"
    CHECK (
      "recipientEmail" = btrim("recipientEmail")
      AND char_length("recipientEmail") BETWEEN 3 AND 254
      AND "recipientEmail" ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'
    ),
  -- Bounded retries: attempts can never exceed the budget, so an out-of-control
  -- worker cannot loop for ever, and maxAttempts has a hard ceiling.
  ADD CONSTRAINT "EmailOutboxMessage_attempt_bounds_check"
    CHECK ("attempts" >= 0 AND "maxAttempts" BETWEEN 1 AND 20 AND "attempts" <= "maxAttempts"),
  -- The raw token is the only sensitive value in this table: base64url, 32-512
  -- characters (a 32-byte token is 43).
  ADD CONSTRAINT "EmailOutboxMessage_token_secret_check"
    CHECK (
      "tokenSecret" IS NULL
      OR (char_length("tokenSecret") BETWEEN 32 AND 512 AND "tokenSecret" ~ '^[A-Za-z0-9_-]+$')
    ),
  -- Failure reasons are allowlisted codes, never provider text.
  ADD CONSTRAINT "EmailOutboxMessage_error_code_check"
    CHECK ("lastErrorCode" IS NULL OR "lastErrorCode" ~ '^[A-Z0-9_]{1,40}$'),
  -- A terminal status carries its timestamp...
  ADD CONSTRAINT "EmailOutboxMessage_terminal_timestamp_check"
    CHECK (
      ("status" <> 'SENT' OR "sentAt" IS NOT NULL)
      AND ("status" <> 'FAILED' OR "failedAt" IS NOT NULL)
      AND ("status" <> 'CANCELLED' OR "cancelledAt" IS NOT NULL)
    ),
  -- ...and no longer holds the plaintext token/link. This is the retention rule:
  -- a delivered, failed or cancelled message keeps no credential at all, even if
  -- an application path forgets to scrub it.
  ADD CONSTRAINT "EmailOutboxMessage_secret_scrubbed_check"
    CHECK ("status" IN ('PENDING', 'SENDING') OR "tokenSecret" IS NULL),
  -- The claim lease is a pair: a locked row always has an expiry.
  ADD CONSTRAINT "EmailOutboxMessage_lock_pair_check"
    CHECK (("lockedBy" IS NULL) = ("lockExpiresAt" IS NULL));

-- At most one live message per token. A resend revokes the previous token and
-- cancels its message; if an application path forgets, this index fails the
-- insert instead of leaving two deliverable links for one purpose.
CREATE UNIQUE INDEX "EmailOutboxMessage_one_active_per_token_key"
  ON "EmailOutboxMessage" ("authTokenId")
  WHERE "authTokenId" IS NOT NULL AND "status" IN ('PENDING', 'SENDING');
