import type { Permission, Role, SessionClientType } from "@learnpassport/contracts";
import type { AuthenticatedRequest } from "../auth/authenticated-request";

/**
 * What an authorization decision is allowed to know about the caller
 * (Phase 4.2.5).
 *
 * Every field is read from PostgreSQL for the current request. A token claim can
 * never populate this structure: access tokens carry no role, no permission and
 * no account status, so a role revoked a second ago is already ineffective.
 */
export type AuthorizationAccountStatus =
  | "PENDING_VERIFICATION"
  | "ACTIVE"
  | "SUSPENDED"
  | "DISABLED";

export interface AuthorizationActor {
  userId: string;
  accountStatus: AuthorizationAccountStatus;
  /** True when `User.emailVerifiedAt` is set. Verification is not consent. */
  emailVerified: boolean;
  /** Roles from `UserRole` with revoked grants already filtered out. */
  roles: Role[];
  /** Union of the permissions those roles grant right now. */
  permissions: Permission[];
}

/**
 * Request carried through the authorization guards and into the handlers.
 *
 * The resolved actor is memoized on the request so the eligibility, role and
 * permission guards plus the application service share one database read
 * instead of four.
 */
export interface AuthorizationRequest extends AuthenticatedRequest {
  authorizationActor?: AuthorizationActor;
  authorizationActorPending?: Promise<AuthorizationActor>;
}

/** The pieces of a request an audit row for a denial needs. */
export interface AuthorizationAuditContext {
  requestId: string;
  clientIp: string;
  sessionId?: string;
  clientType?: SessionClientType;
}
