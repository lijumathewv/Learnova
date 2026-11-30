-- Phase 4.3 AI Tutor idempotency namespace.
--
-- Forward-only. Widen the existing route namespace from auth/guardian to include
-- ai-tutor student-specific scopes. The character set, 100-character bound,
-- key-length constraints and unique (scope,key) index remain unchanged.
ALTER TABLE "IdempotencyKey" DROP CONSTRAINT "IdempotencyKey_scope_check";
ALTER TABLE "IdempotencyKey"
  ADD CONSTRAINT "IdempotencyKey_scope_check"
  CHECK (
    "scope" ~ '^(auth|guardian|ai-tutor)\.[a-z0-9-]+(\.[a-z0-9-]+)*$'
    AND char_length("scope") <= 100
  );
