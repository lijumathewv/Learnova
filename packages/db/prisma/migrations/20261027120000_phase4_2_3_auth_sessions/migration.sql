-- Phase 4.2.3: secure login, sessions, refresh-token rotation and logout.
--
-- Additive only: two audit actions and two invariants for rotating refresh
-- tokens. No table is rewritten and no existing row is modified, so accounts
-- created in Phase 4.2.2 keep working and a rollback only needs to drop what
-- this file creates.

-- Audit vocabulary ------------------------------------------------------------
-- `SESSION_REFRESHED` records a successful rotation; `REFRESH_TOKEN_REUSE_DETECTED`
-- records a replay that revoked a session chain. Both are new event kinds, so
-- no existing `AuditEvent` row is affected.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'SESSION_REFRESHED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'REFRESH_TOKEN_REUSE_DETECTED';

-- One valid refresh token per session ----------------------------------------
-- Rotation consumes the current token and inserts its successor in one
-- transaction. This partial unique index is the database-level guarantee that a
-- concurrent or duplicated rotation cannot leave two simultaneously valid
-- successors behind, even if an application path forgets the conditional update.
CREATE UNIQUE INDEX "SessionRefreshToken_one_active_per_session_key"
  ON "SessionRefreshToken" ("sessionId")
  WHERE "consumedAt" IS NULL AND "revokedAt" IS NULL;

-- A refresh token may never outlive its session ------------------------------
-- The condition spans two tables, which a CHECK constraint cannot express, so a
-- trigger enforces it on insert and whenever the expiry or the session changes.
-- The application already truncates the new expiry to the session expiry; this
-- makes that rule true even for a future caller that does not.
CREATE FUNCTION "enforce_refresh_token_within_session"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  session_expiry "AuthSession"."expiresAt"%TYPE;
BEGIN
  SELECT "expiresAt" INTO session_expiry
  FROM "AuthSession"
  WHERE "id" = NEW."sessionId";

  IF session_expiry IS NULL THEN
    RAISE EXCEPTION
      'SessionRefreshToken.sessionId must reference an existing session'
      USING ERRCODE = '23503';
  END IF;

  IF NEW."expiresAt" > session_expiry THEN
    RAISE EXCEPTION
      'SessionRefreshToken.expiresAt must not be after AuthSession.expiresAt'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "SessionRefreshToken_within_session_check"
BEFORE INSERT OR UPDATE OF "expiresAt", "sessionId"
ON "SessionRefreshToken"
FOR EACH ROW EXECUTE FUNCTION "enforce_refresh_token_within_session"();
