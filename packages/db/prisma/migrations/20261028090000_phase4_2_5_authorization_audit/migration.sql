-- Phase 4.2.5: role-based access control and resource-level authorization.
--
-- Additive only: one new audit action. No table, column, index or constraint of
-- Phases 4.2.1-4.2.4 is rewritten, so existing accounts, sessions, consents and
-- audit rows keep working unchanged.
--
-- Why an audit action was required instead of a new authorization table:
-- permissions are derived from the existing `UserRole` assignments, the existing
-- `GuardianStudentRelationship` / `GuardianConsentRecord` rows and a typed
-- permission registry in `@learnpassport/contracts`. A permission table would
-- duplicate role data that the database already owns and could drift from it.
-- The only fact the schema could not express was "a sensitive authorization
-- decision was denied", which is a new event kind.
--
-- PostgreSQL cannot remove an enum value, so a rollback leaves this value behind
-- harmlessly; it is never referenced by older code.

ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'AUTHORIZATION_DENIED';
