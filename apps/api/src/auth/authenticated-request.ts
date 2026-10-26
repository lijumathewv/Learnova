import type { Role, SessionClientType } from "@learnpassport/contracts";
import type { RequestLike } from "../common/request-context";

/**
 * What a verified request knows about the caller.
 *
 * `roles` is copied from `UserRole` for this request only. A guard, a service
 * or a future policy check must read them from here (or the database), never
 * from a token claim: access tokens carry no role at all.
 */
export interface AuthenticatedContext {
  userId: string;
  sessionId: string;
  sessionExpiresAt: Date;
  clientType: SessionClientType;
  /** `jti` of the access token that authenticated this request. */
  accessTokenId: string;
  roles: Role[];
  /** How the session was proven: an `HttpOnly` cookie or a Bearer token. */
  transport: "COOKIE" | "BEARER";
}

export interface AuthenticatedRequest extends RequestLike {
  auth?: AuthenticatedContext;
}
