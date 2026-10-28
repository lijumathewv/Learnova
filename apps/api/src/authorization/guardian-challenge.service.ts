import { Inject, Injectable } from "@nestjs/common";
import {
  GUARDIAN_LINK_MESSAGES,
  parseGuardianChallengeConsumeRequest,
  parseIdempotencyKey,
  serializeGuardianChallengeConsumption,
  type GuardianChallengeConsumedResponse,
  type GuardianRelationshipStatus,
  type GuardianVerificationStatus,
} from "@learnpassport/contracts";
import { ApiException, GUARDIAN_MESSAGES } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { resolveRequestContext, readHeader } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import type { Prisma } from "@prisma/client";
import { AuthAuditService } from "../auth/auth-audit.service";
import { RegistrationIdempotencyService } from "../auth/registration-idempotency.service";
import {
  AuthorizationContextService,
  assertAccountEligible,
} from "./authorization-context.service";
import type { AuthorizationRequest } from "./authorization-context";
import {
  digestGuardianChallenge,
  GuardianLinkChallengeRepository,
  type ChallengeClaimOutcome,
} from "./guardian-link-challenge.repository";
import { GuardianRateLimitService } from "./guardian-rate-limit.service";
import { ResourceAuthorizationService } from "./resource-authorization.service";

const CONSUME_ROUTE = "guardian-links.challenges.consume";

/**
 * Idempotency scope for redemption, bound to the authenticated student.
 *
 * The Phase 4.2.2 ledger keys rows by `(scope, key)` only, with no actor column. On
 * an authenticated route that is not enough: two different students could send the
 * same client-chosen `Idempotency-Key` and the second would replay the first one's
 * stored response. Folding the user id into the scope makes a replay necessarily the
 * caller's own, which is why the migration widens the scope namespace to
 * `guardian.*` (the character set and the length bound are unchanged).
 */
export function guardianConsumeScope(userId: string): string {
  const scope = `guardian.challenge.consume.${userId}`;

  // The database CHECK allows at most 100 characters; a UUID scope is 63. Guard the
  // invariant here so a future change to the id format fails loudly.
  if (scope.length > 100) {
    throw new Error("guardian.challenge.consume scope exceeds the IdempotencyKey bound.");
  }

  return scope;
}

/**
 * Student-side redemption of a guardian-link invitation (Phase 4.2.5.1).
 *
 * The secret proves that whoever holds it controls this student account. It does not
 * prove legal guardianship, so the resulting relationship is created as
 * `PENDING` / `PENDING_REVIEW` and grants nothing: the Phase 4.2.5 authorization
 * predicate refuses everything short of an `ACTIVE`, independently verified link, and
 * no approved verification mechanism exists yet.
 *
 * Safety properties:
 *
 * - single use: the claim is one conditional `UPDATE`, so exactly one of several
 *   concurrent requests wins and a replay is reported as used;
 * - no cross-account reuse: the relationship always targets the *caller's own*
 *   student profile, never an id from the request;
 * - no reactivation: a previously revoked link keeps `REVOKED`, because undoing a
 *   revocation requires the (not yet designed) review process;
 * - expiry uses the database clock, not the API instance's;
 * - the raw secret is never logged, never audited and never stored.
 */
@Injectable()
export class GuardianChallengeService {
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(ResourceAuthorizationService)
    private readonly resources: ResourceAuthorizationService,
    @Inject(GuardianLinkChallengeRepository)
    private readonly challenges: GuardianLinkChallengeRepository,
    @Inject(GuardianRateLimitService) private readonly rateLimit: GuardianRateLimitService,
    @Inject(RegistrationIdempotencyService)
    private readonly idempotency: RegistrationIdempotencyService,
    @Inject(AuthAuditService) private readonly audit: AuthAuditService,
  ) {}

  async consume(
    body: unknown,
    request: AuthorizationRequest,
  ): Promise<GuardianChallengeConsumedResponse> {
    const context = resolveRequestContext(request, this.hops);
    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, context.requestId);

    // Throttles first: guessing costs a store round trip and no database work.
    await this.rateLimit.consumeChallengeIp({
      clientIp: context.clientIp,
      requestId: context.requestId,
    });

    const parsed = parseGuardianChallengeConsumeRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    await this.rateLimit.consumeChallengeSecret({
      challenge: parsed.value.challenge,
      requestId: context.requestId,
    });

    // The route registry marks this mutation `idempotency: REQUIRED`.
    const key = parseIdempotencyKey(readHeader(request, "idempotency-key") ?? undefined);

    if (!key.ok) {
      throw ApiException.validation(context.requestId, key.errors);
    }

    // Redeeming requires the caller's own student profile; a parent or teacher
    // account cannot redeem on a student's behalf, and a student without a profile is
    // refused rather than guessed at.
    const student = await this.resources.requireStudentProfile(request, CONSUME_ROUTE);

    const challengeHash = digestGuardianChallenge(parsed.value.challenge);
    const scope = guardianConsumeScope(actor.userId);

    const reservation = await this.idempotency.reserve({
      scope,
      key: key.value,
      // The digest, not the secret: this fingerprint is persisted.
      requestHash: this.idempotency.fingerprint(scope, { challengeHash }),
    });

    if (reservation.status === "REPLAY") {
      return readStoredConsumption(reservation.responseBody, context.requestId);
    }

    if (reservation.status === "REUSED") {
      throw ApiException.idempotencyConflict(
        context.requestId,
        "REUSED",
        GUARDIAN_MESSAGES.idempotencyReused,
      );
    }

    if (reservation.status === "IN_PROGRESS") {
      throw ApiException.idempotencyConflict(
        context.requestId,
        "IN_PROGRESS",
        GUARDIAN_MESSAGES.idempotencyInProgress,
      );
    }

    try {
      return await this.prisma.$transaction((tx) =>
        this.redeemWithin(tx, {
          challengeHash,
          studentProfileId: student.id,
          consumedByUserId: actor.userId,
          requestId: context.requestId,
          clientIp: context.clientIp,
          reservationId: reservation.recordId,
        }),
      );
    } catch (error) {
      // A failed attempt must not block the client's next try with the same key.
      await this.idempotency.release(reservation.recordId);
      throw error;
    }
  }

  /**
   * The transactional half of redemption.
   *
   * Everything that must be atomic lives here: the single-use claim, the relationship
   * (created once, never reactivated), the audit row and the idempotency completion.
   * A failure anywhere rolls all of it back, so a consumed secret can never exist
   * without the relationship it produced.
   */
  private async redeemWithin(
    tx: Prisma.TransactionClient,
    input: {
      challengeHash: string;
      studentProfileId: string;
      consumedByUserId: string;
      requestId: string;
      clientIp: string;
      reservationId: string;
    },
  ): Promise<GuardianChallengeConsumedResponse> {
    const claim = await this.challenges.claim(tx, { challengeHash: input.challengeHash });

    if (claim.status !== "CLAIMED") {
      throwForFailedClaim(claim, input.requestId);
    }

    // A parent who also holds a student profile could redeem their own invitation,
    // which would produce a self-link: a row no review can meaningfully act on and
    // one that would blur "guardian" and "student" for the same person. The answer is
    // the same non-disclosing TOKEN_INVALID as an unknown digest, and throwing here
    // rolls the attempt counter back, so the secret stays usable for the child it was
    // meant for.
    if (claim.requestedByUserId === input.consumedByUserId) {
      throw ApiException.guardianChallengeInvalid(input.requestId);
    }

    const existing = await tx.guardianStudentRelationship.findUnique({
      where: {
        parentProfileId_studentProfileId: {
          parentProfileId: claim.parentProfileId,
          studentProfileId: input.studentProfileId,
        },
      },
      select: { id: true, status: true, verificationStatus: true },
    });

    const relationship =
      existing ??
      (await tx.guardianStudentRelationship.create({
        data: {
          parentProfileId: claim.parentProfileId,
          studentProfileId: input.studentProfileId,
          // Control of an account, never proof of guardianship.
          status: "PENDING",
          verificationStatus: "PENDING_REVIEW",
        },
        select: { id: true, status: true, verificationStatus: true },
      }));

    const completed = await this.challenges.complete(tx, {
      requestId: claim.requestId,
      relationshipId: relationship.id,
      consumedByUserId: input.consumedByUserId,
    });

    if (!completed) {
      // Unreachable while the claim holds the row lock; fail closed anyway.
      throw ApiException.guardianChallengeUsed(input.requestId);
    }

    const response = serializeGuardianChallengeConsumption({
      relationshipStatus: relationship.status,
      verificationStatus: relationship.verificationStatus,
    });

    await this.audit.recordInTransaction(tx, {
      action: "GUARDIAN_LINK_CHALLENGE_CONSUMED",
      requestId: input.requestId,
      clientIp: input.clientIp,
      actorUserId: input.consumedByUserId,
      subjectUserId: input.consumedByUserId,
      routeId: CONSUME_ROUTE,
      metadata: {
        relationshipStatus: relationship.status,
        verificationStatus: relationship.verificationStatus,
        guardianshipVerified: false,
      },
    });

    await this.idempotency.completeInTransaction(tx, input.reservationId, 200, {
      ...response,
    });

    return response;
  }
}

/** Maps a lost claim onto the client-facing error, without disclosing anything. */
function throwForFailedClaim(
  outcome: Exclude<ChallengeClaimOutcome, { status: "CLAIMED" }>,
  requestId: string,
): never {
  switch (outcome.status) {
    case "EXPIRED":
      throw ApiException.guardianChallengeExpired(requestId);
    case "CONSUMED":
      throw ApiException.guardianChallengeUsed(requestId);
    default:
      // INVALID and CANCELLED are the same answer on purpose: a superseded code and
      // a code that never existed must be indistinguishable.
      throw ApiException.guardianChallengeInvalid(requestId);
  }
}

/**
 * Rebuilds the stored response for an idempotent replay.
 *
 * The body was written by this service, so a shape mismatch means the ledger row was
 * written by something else or is corrupt. `INTERNAL_ERROR` is the honest answer;
 * inventing a success would report a relationship that may not exist.
 */
function readStoredConsumption(
  value: unknown,
  requestId: string,
): GuardianChallengeConsumedResponse {
  const record = value as
    | {
        status?: unknown;
        message?: unknown;
        relationship?: { relationshipStatus?: unknown; verificationStatus?: unknown };
      }
    | null;

  const relationshipStatus = record?.relationship?.relationshipStatus;
  const verificationStatus = record?.relationship?.verificationStatus;

  if (
    record?.status !== "CONTROL_CONFIRMED" ||
    typeof relationshipStatus !== "string" ||
    typeof verificationStatus !== "string"
  ) {
    throw ApiException.internal(requestId);
  }

  return {
    status: "CONTROL_CONFIRMED",
    guardianshipVerified: false,
    relationship: {
      relationshipStatus: relationshipStatus as GuardianRelationshipStatus,
      verificationStatus: verificationStatus as GuardianVerificationStatus,
    },
    message:
      typeof record.message === "string"
        ? record.message
        : GUARDIAN_LINK_MESSAGES.controlConfirmed,
  };
}
