import { Inject, Injectable } from "@nestjs/common";
import { isRole, resolvePermissions, type Role } from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { createRequestId } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import type {
  AuthorizationAccountStatus,
  AuthorizationActor,
  AuthorizationRequest,
} from "./authorization-context";

/**
 * Resolves the caller's authorization facts from PostgreSQL, once per request.
 *
 * Two rules make this the only trusted source in the API:
 *
 * 1. roles come from `UserRole` rows that are not revoked, so a role taken away
 *    stops working on the very next request, not when the access token expires;
 * 2. account status and email verification are read from `User` at the same
 *    time, so an eligibility decision never rests on a stale token.
 *
 * Cheap enough to run per request (one indexed lookup by primary key) and
 * memoized on the request so the three guards and the handler share it.
 */
@Injectable()
export class AuthorizationContextService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async resolve(request: AuthorizationRequest): Promise<AuthorizationActor> {
    if (request.authorizationActor) {
      return request.authorizationActor;
    }

    const auth = request.auth;

    if (!auth) {
      // Reaching an authorization check without `AccessTokenGuard` is a wiring
      // bug; fail closed with the standard 401 instead of guessing an identity.
      throw ApiException.authenticationRequired(requestIdOf(request));
    }

    request.authorizationActorPending ??= this.load(auth.userId, requestIdOf(request));

    const actor = await request.authorizationActorPending;

    request.authorizationActor = actor;

    return actor;
  }

  private async load(userId: string, requestId: string): Promise<AuthorizationActor> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        status: true,
        emailVerifiedAt: true,
        // Revoked grants are excluded in the query itself: filtering afterwards
        // would let a bug in the mapper resurrect a revoked role.
        roles: { where: { revokedAt: null }, select: { role: true } },
      },
    });

    if (!user) {
      // A live session pointing at a deleted account is not a valid session.
      throw ApiException.sessionInvalid(requestId);
    }

    const roles = user.roles
      .map((assignment) => assignment.role)
      .filter((role): role is Role => isRole(role));

    return {
      userId: user.id,
      accountStatus: toAccountStatus(user.status),
      emailVerified: Boolean(user.emailVerifiedAt),
      roles,
      permissions: resolvePermissions(roles),
    };
  }
}

/** The request id middleware guarantees one; the fallback keeps failures typed. */
export function requestIdOf(request: AuthorizationRequest): string {
  return request.requestId ?? createRequestId();
}

/**
 * Maps the database state onto the four statuses the schema defines.
 *
 * Nothing is invented: an unknown value fails closed as
 * `PENDING_VERIFICATION`, which the eligibility check treats as ineligible.
 */
function toAccountStatus(status: string): AuthorizationAccountStatus {
  return status === "ACTIVE" || status === "SUSPENDED" || status === "DISABLED"
    ? status
    : "PENDING_VERIFICATION";
}

/**
 * Denies an account whose own state does not permit protected work.
 *
 * Shared by every guard and application service so the mapping from state to
 * error code exists in exactly one place. Email verification is checked because
 * an unverified address cannot prove ownership of the account, and it is never
 * accepted as a substitute for guardian consent.
 */
export function assertAccountEligible(actor: AuthorizationActor, requestId: string): void {
  if (actor.accountStatus === "DISABLED") {
    throw ApiException.accountDisabled(requestId);
  }

  if (actor.accountStatus === "SUSPENDED") {
    throw ApiException.accountSuspended(requestId);
  }

  if (!actor.emailVerified) {
    throw ApiException.emailNotVerified(requestId);
  }

  if (actor.accountStatus !== "ACTIVE") {
    // PENDING_VERIFICATION with a verified address should not happen; if it
    // does, deny rather than treat an unknown sequence as active.
    throw ApiException.forbidden(requestId);
  }
}
