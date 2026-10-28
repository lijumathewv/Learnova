-- Phase 4.2.5.1: guardian-link invitations, challenge digests and the
-- relationship-lifecycle audit vocabulary.
--
-- Why a new table instead of reusing GuardianStudentRelationship:
--
-- An invitation must be created *before* any student is named. Naming a student on
-- the create endpoint would turn it into an enumeration oracle ("does this child
-- have an account?") and would let an unrelated adult probe minors' accounts. The
-- relationship row cannot represent "an invitation with no student yet", because
-- `studentProfileId` is NOT NULL there.
--
-- The invitation stores only a SHA-256 hex digest of the 256-bit secret. The raw
-- secret exists in exactly two places: the 201 response of the authenticated
-- parent who created it, and the request that redeems it. It is never logged, never
-- emailed and never written to this database.
--
-- Nothing in this migration activates a guardian link. Redemption moves the new
-- relationship to PENDING / PENDING_REVIEW, and the existing
-- "GuardianRelationship_active_requires_verified_check" constraint still refuses
-- ACTIVE without an independent verification decision.

-- GuardianLinkRequestStatus ---------------------------------------------------
CREATE TYPE "GuardianLinkRequestStatus" AS ENUM ('PENDING', 'CONSUMED', 'CANCELLED', 'EXPIRED');

-- AuditAction -----------------------------------------------------------------
-- Each ADD VALUE is guarded so a re-run against a partially applied database is a
-- no-op instead of an error.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'GUARDIAN_LINK_REQUESTED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'GUARDIAN_LINK_REQUEST_CANCELLED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'GUARDIAN_LINK_CHALLENGE_CONSUMED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'GUARDIAN_LINK_REVOKED';

-- GuardianLinkRequest ---------------------------------------------------------
CREATE TABLE "GuardianLinkRequest" (
    "id" UUID NOT NULL,
    "parentProfileId" UUID NOT NULL,
    "requestedByUserId" UUID NOT NULL,
    "consumedByUserId" UUID,
    "status" "GuardianLinkRequestStatus" NOT NULL DEFAULT 'PENDING',
    "challengeHash" TEXT NOT NULL,
    "challengeExpiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "consumedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "relationshipId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuardianLinkRequest_pkey" PRIMARY KEY ("id")
);

-- A digest can address at most one invitation. `relationshipId` is indexed but NOT
-- unique: a parent may re-invite the same child after an earlier invitation lapsed,
-- and each redeemed invitation is separate history pointing at one relationship.
CREATE UNIQUE INDEX "GuardianLinkRequest_challengeHash_key" ON "GuardianLinkRequest"("challengeHash");
CREATE INDEX "GuardianLinkRequest_relationshipId_idx" ON "GuardianLinkRequest"("relationshipId");

CREATE INDEX "GuardianLinkRequest_parentProfileId_status_createdAt_idx" ON "GuardianLinkRequest"("parentProfileId", "status", "createdAt");
-- Supports the lazy expiry sweep and any future cleanup job.
CREATE INDEX "GuardianLinkRequest_status_challengeExpiresAt_idx" ON "GuardianLinkRequest"("status", "challengeExpiresAt");

ALTER TABLE "GuardianLinkRequest" ADD CONSTRAINT "GuardianLinkRequest_parentProfileId_fkey" FOREIGN KEY ("parentProfileId") REFERENCES "ParentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GuardianLinkRequest" ADD CONSTRAINT "GuardianLinkRequest_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GuardianLinkRequest" ADD CONSTRAINT "GuardianLinkRequest_consumedByUserId_fkey" FOREIGN KEY ("consumedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GuardianLinkRequest" ADD CONSTRAINT "GuardianLinkRequest_relationshipId_fkey" FOREIGN KEY ("relationshipId") REFERENCES "GuardianStudentRelationship"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One live invitation per parent.
--
-- Creating a new invitation supersedes the previous one (the old row becomes
-- CANCELLED in the same transaction), so a parent can never hold two redeemable
-- secrets and a shared code stops working the moment it is replaced. The index -
-- not application code - decides which concurrent create wins.
CREATE UNIQUE INDEX "GuardianLinkRequest_one_pending_per_parent_key"
  ON "GuardianLinkRequest"("parentProfileId")
  WHERE "status" = 'PENDING';

-- State invariants ------------------------------------------------------------
-- Every terminal status records the timestamp that made it terminal, and only a
-- CONSUMED invitation may point at a relationship. The API cannot write a status
-- the state machine does not allow, even through a bug.
--
-- The CONSUMED branch deliberately does not require `relationshipId`: the foreign
-- key is `ON DELETE SET NULL`, so deleting a relationship (or the student account)
-- detaches the invitation instead of failing the delete. The trailing clause keeps
-- the original meaning - nothing else may hold a relationship reference.
ALTER TABLE "GuardianLinkRequest"
  ADD CONSTRAINT "GuardianLinkRequest_challenge_hash_check"
    CHECK ("challengeHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "GuardianLinkRequest_attempts_check"
    CHECK ("attempts" >= 0 AND "maxAttempts" BETWEEN 1 AND 100 AND "attempts" <= "maxAttempts"),
  ADD CONSTRAINT "GuardianLinkRequest_status_state_check"
    CHECK (
      (
        ("status" = 'PENDING'
          AND "consumedAt" IS NULL
          AND "cancelledAt" IS NULL
          AND "relationshipId" IS NULL)
        OR ("status" = 'CONSUMED'
          AND "consumedAt" IS NOT NULL
          AND "consumedByUserId" IS NOT NULL)
        OR ("status" = 'CANCELLED'
          AND "cancelledAt" IS NOT NULL
          AND "consumedAt" IS NULL
          AND "relationshipId" IS NULL)
        OR ("status" = 'EXPIRED'
          AND "consumedAt" IS NULL
          AND "relationshipId" IS NULL)
      )
      AND ("relationshipId" IS NULL OR "status" = 'CONSUMED')
    );

-- IdempotencyKey scope namespace ---------------------------------------------
-- Phase 4.2.2 opened the ledger to `auth.*` scopes only. Challenge redemption is
-- scoped to the authenticated actor (`guardian.challenge.consume.<userId>`) so a
-- replayed Idempotency-Key can only ever return that actor's own stored response
-- and never another account's. The pattern is widened, nothing is relaxed: the
-- character set, the length bound and the unique `(scope, key)` pair are unchanged.
ALTER TABLE "IdempotencyKey" DROP CONSTRAINT "IdempotencyKey_scope_check";
ALTER TABLE "IdempotencyKey" ADD CONSTRAINT "IdempotencyKey_scope_check"
  CHECK (
    "scope" ~ '^(auth|guardian)\.[a-z0-9-]+(\.[a-z0-9-]+)*$'
    AND char_length("scope") <= 100
  );

