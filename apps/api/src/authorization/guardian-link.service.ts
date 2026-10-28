import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  parseLinkRequestIdParam,
  parseStudentIdParam,
  serializeGuardianLinkRequestCreated,
  serializeGuardianLinkRequestStatus,
  serializeGuardianLinkRevocation,
  type GuardianLinkRequestCancelledResponse,
  type GuardianLinkRequestCreatedResponse,
  type GuardianLinkRequestStatusResponse,
  type GuardianLinkRevokedResponse,
} from "@learnpassport/contracts";
import { ApiException, GUARDIAN_MESSAGES } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { resolveRequestContext } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import { AuthAuditService } from "../auth/auth-audit.service";
import { isUniqueConstraintError } from "../auth/registration-idempotency.service";
import {
  AuthorizationContextService,
  assertAccountEligible,
  requestIdOf,
} from "./authorization-context.service";
import type { AuthorizationRequest } from "./authorization-context";
import { GuardianConfigService } from "./guardian-config.service";
import {
  createGuardianChallenge,
  digestGuardianChallenge,
  GuardianLinkChallengeRepository,
} from "./guardian-link-challenge.repository";
import { GuardianRateLimitService } from "./guardian-rate-limit.service";
import { ResourceAuthorizationService } from "./resource-authorization.service";

const CREATE_ROUTE = "guardian-links.requests.create";
const READ_ROUTE = "guardian-links.requests.read";
const CANCEL_ROUTE = "guardian-links.requests.cancel";
const REVOKE_ROUTE = "parents.me.students.revoke";

/**
 * Guardian-link lifecycle for the parent side (Phase 4.2.5.1).
 *
 * What this service does:
 *
 * - opens an invitation that names **no** student and returns its single-use secret
 *   exactly once, to the authenticated parent;
 * - reports the state of the caller's own invitation without ever returning the
 *   secret again;
 * - cancels the caller's own invitation;
 * - revokes the caller's own guardian link.
 *
 * What it deliberately does not do:
 *
 * - it never creates a relationship (only a redeemed secret does, in
 *   `GuardianChallengeService`);
 * - it never sets `status = ACTIVE` or `verificationStatus = VERIFIED` - there is no
 *   approved guardian-verification mechanism, so no code path here pretends one ran;
 * - it never deletes a relationship or a consent row, and revocation leaves consent
 *   history untouched: a revoked link is not a consent withdrawal;
 * - it never accepts a client-supplied status, relationship id or student id for an
 *   invitation - the parent profile always comes from the authenticated session.
 *
 * Audit rows carry a fixed status vocabulary only. The secret, its digest, the
 * student's identity and the client IP (which is hashed separately by
 * `AuthAuditService`) never reach the audit metadata.
 */
@Injectable()
export class GuardianLinkService {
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
    @Inject(GuardianConfigService) private readonly guardianConfig: GuardianConfigService,
    @Inject(AuthAuditService) private readonly audit: AuthAuditService,
  ) {}

  /**
   * Opens an invitation and returns its secret.
   *
   * Order matters: the account is proven eligible and both throttles are consumed
   * before any database write, so an abusive caller costs a store round trip and
   * nothing else. A second call supersedes the first invitation, so a parent holds at
   * most one redeemable secret.
   */
  async createRequest(
    request: AuthorizationRequest,
  ): Promise<GuardianLinkRequestCreatedResponse> {
    const context = resolveRequestContext(request, this.hops);
    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, context.requestId);

    await this.rateLimit.consumeRequestIp({
      clientIp: context.clientIp,
      requestId: context.requestId,
    });
    await this.rateLimit.consumeRequestAccount({
      userId: actor.userId,
      requestId: context.requestId,
    });

    const parent = await this.resources.requireParentProfile(request, CREATE_ROUTE);

    const challenge = createGuardianChallenge();
    const challengeExpiresAt = new Date(
      Date.now() + this.guardianConfig.config.requestTtlSeconds * 1_000,
    );

    const created = await this.insertInvitation({
      parentProfileId: parent.id,
      requestedByUserId: actor.userId,
      challengeHash: digestGuardianChallenge(challenge),
      challengeExpiresAt,
      requestId: context.requestId,
      clientIp: context.clientIp,
    });

    return serializeGuardianLinkRequestCreated({
      linkRequestId: created.id,
      requestedAt: created.createdAt,
      // The raw secret leaves the process here and nowhere else.
      challenge: { value: challenge, expiresAt: created.challengeExpiresAt },
    });
  }

  /**
   * State of the caller's own invitation.
   *
   * The secret is never returned again and no student field is exposed: the parent
   * learns whether their code was redeemed and what the relationship state became,
   * not which account redeemed it. An invitation belonging to another parent answers
   * `404` with the same body as an unknown id, so the route cannot be used to test
   * whether another parent's invitation exists.
   */
  async readRequest(
    request: AuthorizationRequest,
    rawRequestId: unknown,
  ): Promise<GuardianLinkRequestStatusResponse> {
    const requestId = requestIdOf(request);
    const parsed = parseLinkRequestIdParam(rawRequestId);

    if (!parsed.ok) {
      throw ApiException.validation(requestId, parsed.errors);
    }

    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, requestId);

    const parent = await this.resources.requireParentProfile(request, READ_ROUTE);

    const invitation = await this.prisma.guardianLinkRequest.findFirst({
      where: { id: parsed.value.requestId, parentProfileId: parent.id },
      select: {
        id: true,
        status: true,
        createdAt: true,
        challengeExpiresAt: true,
        relationship: { select: { status: true, verificationStatus: true } },
      },
    });

    if (!invitation) {
      throw ApiException.notFound(requestId);
    }

    // A row that is still PENDING but past its deadline is reported as EXPIRED
    // without a write: the claim predicate already refuses it, and the status is
    // swept the next time this parent creates an invitation.
    const status =
      invitation.status === "PENDING" &&
      invitation.challengeExpiresAt.getTime() <= Date.now()
        ? "EXPIRED"
        : invitation.status;

    return serializeGuardianLinkRequestStatus({
      linkRequestId: invitation.id,
      status,
      requestedAt: invitation.createdAt,
      expiresAt: invitation.challengeExpiresAt,
      relationshipStatus: invitation.relationship?.status ?? null,
      verificationStatus: invitation.relationship?.verificationStatus ?? null,
    });
  }

  /**
   * Cancels the caller's own invitation, invalidating its secret.
   *
   * Idempotent for an already-cancelled invitation. A redeemed invitation answers
   * `409`: the relationship it produced already exists and cancelling cannot undo
   * that - revoking the link is the correct operation.
   */
  async cancelRequest(
    request: AuthorizationRequest,
    rawRequestId: unknown,
  ): Promise<GuardianLinkRequestCancelledResponse> {
    const context = resolveRequestContext(request, this.hops);
    const parsed = parseLinkRequestIdParam(rawRequestId);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, context.requestId);

    const parent = await this.resources.requireParentProfile(request, CANCEL_ROUTE);

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.guardianLinkRequest.findFirst({
        where: { id: parsed.value.requestId, parentProfileId: parent.id },
        select: { id: true, status: true, cancelledAt: true },
      });

      if (!existing) {
        throw ApiException.notFound(context.requestId);
      }

      if (existing.status === "CONSUMED") {
        throw ApiException.of(
          HttpStatus.CONFLICT,
          "CONFLICT",
          GUARDIAN_MESSAGES.requestAlreadyUsed,
          context.requestId,
        );
      }

      if (existing.status === "CANCELLED" && existing.cancelledAt) {
        return {
          linkRequestId: existing.id,
          status: "CANCELLED" as const,
          cancelledAt: existing.cancelledAt.toISOString(),
        };
      }

      const cancelledAt = new Date();
      const updated = await tx.guardianLinkRequest.updateMany({
        where: { id: existing.id, status: { in: ["PENDING", "EXPIRED"] } },
        data: { status: "CANCELLED", cancelledAt },
      });

      if (updated.count === 0) {
        // Lost a race with a redemption: the row is CONSUMED now.
        throw ApiException.of(
          HttpStatus.CONFLICT,
          "CONFLICT",
          GUARDIAN_MESSAGES.requestAlreadyUsed,
          context.requestId,
        );
      }

      await this.audit.recordInTransaction(tx, {
        action: "GUARDIAN_LINK_REQUEST_CANCELLED",
        requestId: context.requestId,
        clientIp: context.clientIp,
        actorUserId: actor.userId,
        subjectUserId: actor.userId,
        routeId: CANCEL_ROUTE,
        metadata: { requestStatus: "CANCELLED" },
      });

      return {
        linkRequestId: existing.id,
        status: "CANCELLED" as const,
        cancelledAt: cancelledAt.toISOString(),
      };
    });
  }

  /**
   * Revokes the caller's own guardian link.
   *
   * The transaction changes exactly one row: this parent's relationship with this
   * student. Other guardians of the same child keep their own independent links, the
   * student's account is untouched, and consent rows are deliberately left as they
   * are - a revoked relationship is not a consent withdrawal, and fabricating one
   * would corrupt the evidence trail.
   *
   * Immediately after commit, every guardian resource read for this pair fails: the
   * contract predicate requires `status = ACTIVE`, so the read answers `403` with the
   * same non-disclosing body it gave before.
   *
   * Idempotent: revoking an already revoked link returns its original `revokedAt` and
   * writes no second audit row.
   */
  async revokeLink(
    request: AuthorizationRequest,
    rawStudentId: unknown,
  ): Promise<GuardianLinkRevokedResponse> {
    const context = resolveRequestContext(request, this.hops);
    const parsed = parseStudentIdParam(rawStudentId);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    const relationship = await this.resources.requireOwnGuardianRelationship({
      request,
      routeId: REVOKE_ROUTE,
      studentProfileId: parsed.value.studentId,
    });

    if (relationship.status === "REVOKED" && relationship.revokedAt) {
      return serializeGuardianLinkRevocation(relationship.revokedAt);
    }

    const actor = await this.context.resolve(request);
    const revokedAt = new Date();

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.guardianStudentRelationship.updateMany({
        where: { id: relationship.id, status: { not: "REVOKED" } },
        data: { status: "REVOKED", revokedAt },
      });

      if (updated.count === 0) {
        // A concurrent request revoked it first; that attempt wrote the audit row.
        return;
      }

      await this.audit.recordInTransaction(tx, {
        action: "GUARDIAN_LINK_REVOKED",
        requestId: context.requestId,
        clientIp: context.clientIp,
        actorUserId: actor.userId,
        subjectUserId: actor.userId,
        routeId: REVOKE_ROUTE,
        metadata: { relationshipStatus: "REVOKED" },
      });
    });

    return serializeGuardianLinkRevocation(revokedAt);
  }

  /**
   * Inserts the invitation after superseding this parent's live ones.
   *
   * The partial unique index allows one `PENDING` invitation per parent, so two
   * concurrent creates cannot both win. The loser retries once - by then the winner's
   * row exists and is cancelled by this attempt - and a persistent conflict fails
   * closed with `409` instead of leaving two redeemable secrets behind.
   */
  private async insertInvitation(input: {
    parentProfileId: string;
    requestedByUserId: string;
    challengeHash: string;
    challengeExpiresAt: Date;
    requestId: string;
    clientIp: string;
  }): Promise<{ id: string; createdAt: Date; challengeExpiresAt: Date }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          await this.challenges.expireStaleForParent(tx, input.parentProfileId);
          await this.challenges.cancelPendingForParent(tx, input.parentProfileId);

          const created = await tx.guardianLinkRequest.create({
            data: {
              parentProfileId: input.parentProfileId,
              requestedByUserId: input.requestedByUserId,
              challengeHash: input.challengeHash,
              challengeExpiresAt: input.challengeExpiresAt,
              maxAttempts: this.guardianConfig.config.challengeMaxAttempts,
            },
            select: { id: true, createdAt: true, challengeExpiresAt: true },
          });

          await this.audit.recordInTransaction(tx, {
            action: "GUARDIAN_LINK_REQUESTED",
            requestId: input.requestId,
            clientIp: input.clientIp,
            actorUserId: input.requestedByUserId,
            subjectUserId: input.requestedByUserId,
            routeId: CREATE_ROUTE,
            metadata: { requestStatus: "PENDING" },
          });

          return created;
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) {
          throw error;
        }
      }
    }

    throw ApiException.of(
      HttpStatus.CONFLICT,
      "CONFLICT",
      GUARDIAN_MESSAGES.requestConflict,
      input.requestId,
    );
  }
}
