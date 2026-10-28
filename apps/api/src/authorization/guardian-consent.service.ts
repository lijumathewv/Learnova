import { Inject, Injectable } from "@nestjs/common";
import {
  parseConsentPurposeParam,
  parseGuardianConsentGrantRequest,
  parseStudentIdParam,
  serializeGuardianConsentGrant,
  serializeGuardianConsentRevocation,
  type GuardianConsentGrantedResponse,
  type GuardianConsentRevokedResponse,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { resolveRequestContext } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import { AuthAuditService } from "../auth/auth-audit.service";
import { AuthorizationAuditService } from "./authorization-audit.service";
import {
  AuthorizationContextService,
  assertAccountEligible,
} from "./authorization-context.service";
import type { AuthorizationRequest } from "./authorization-context";
import { GuardianConfigService } from "./guardian-config.service";
import { ResourceAuthorizationService } from "./resource-authorization.service";

const GRANT_ROUTE = "parents.me.students.consents.grant";
const REVOKE_ROUTE = "parents.me.students.consents.revoke";

/**
 * Guardian consent capture and withdrawal (Phase 4.2.5.1).
 *
 * This is the storage and validation foundation, and it is deliberately narrow:
 *
 * - a consent row can only be written for the caller's **own** relationship, and only
 *   when that relationship is currently `ACTIVE` and independently verified. Consent
 *   cannot be attached to a pending link, so a redeemed invitation alone can never
 *   produce a consent-gated permission;
 * - the purpose must be one of the three the schema defines, and the policy version
 *   must be on the operator-supplied allowlist
 *   (`GUARDIAN_CONSENT_POLICY_VERSIONS`). With no allowlist configured - the default -
 *   every grant answers `503` and nothing is written. No purpose mapping, age
 *   threshold, policy text or version number is invented here;
 * - the record is append-only: a withdrawal flips the row to `REVOKED` with a
 *   timestamp and never deletes it, and a later grant inserts a new row instead of
 *   editing history;
 * - only the parent that owns the relationship can grant or withdraw. Another
 *   guardian's independent link and consent are never touched, and a student's own
 *   account cannot consent on a guardian's behalf.
 *
 * The corresponding DENY behaviour lives in the contract predicate
 * (`resolveGuardianAccessDecision`), which requires a usable `GRANTED` row for the
 * exact purpose the action needs, so a withdrawal takes effect on the next request.
 */
@Injectable()
export class GuardianConsentService {
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(ResourceAuthorizationService)
    private readonly resources: ResourceAuthorizationService,
    @Inject(GuardianConfigService) private readonly guardianConfig: GuardianConfigService,
    @Inject(AuthorizationAuditService) private readonly authorizationAudit: AuthorizationAuditService,
    @Inject(AuthAuditService) private readonly audit: AuthAuditService,
  ) {}

  /**
   * Records explicit consent for one purpose.
   *
   * The request body must literally say `granted: true`; the parser refuses a missing,
   * false or merely truthy value, so a pre-checked control cannot be mistaken for an
   * act of consent.
   */
  async grant(
    body: unknown,
    request: AuthorizationRequest,
    rawStudentId: unknown,
  ): Promise<GuardianConsentGrantedResponse> {
    const context = resolveRequestContext(request, this.hops);
    const parsedStudent = parseStudentIdParam(rawStudentId);

    if (!parsedStudent.ok) {
      throw ApiException.validation(context.requestId, parsedStudent.errors);
    }

    const parsed = parseGuardianConsentGrantRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, context.requestId);

    const relationship = await this.resources.requireOwnGuardianRelationship({
      request,
      routeId: GRANT_ROUTE,
      studentProfileId: parsedStudent.value.studentId,
      // Consent on a pending or revoked link would be meaningless: nothing can use it.
      requireActive: true,
    });

    // Fail closed while no approved policy version exists. The denial is audited as a
    // consent-gated guardian decision, and the caller gets a 503 that names no policy.
    if (!this.guardianConfig.hasApprovedConsentPolicy) {
      await this.authorizationAudit.recordDenied({
        request,
        actor,
        reason: "CONSENT_POLICY_UNAVAILABLE",
        routeId: GRANT_ROUTE,
        consentPurpose: parsed.value.purpose,
      });

      throw ApiException.consentPolicyUnavailable(context.requestId);
    }

    if (!this.guardianConfig.isApprovedPolicyVersion(parsed.value.policyVersion)) {
      // The list of approved versions is not echoed back: it is operator
      // configuration, not client data.
      throw ApiException.validation(context.requestId, [
        { field: "policyVersion", message: "Send an approved consent policy version." },
      ]);
    }

    const existing = await this.prisma.guardianConsentRecord.findFirst({
      where: {
        guardianRelationshipId: relationship.id,
        purpose: parsed.value.purpose,
        status: "GRANTED",
        revokedAt: null,
      },
      select: { purpose: true, policyVersion: true, recordedAt: true },
    });

    if (existing) {
      // Idempotent re-grant: the same purpose is already granted and nothing is
      // rewritten, so the original timestamp and version stay the evidence.
      return serializeGuardianConsentGrant({
        purpose: existing.purpose,
        policyVersion: existing.policyVersion,
        recordedAt: existing.recordedAt,
      });
    }

    const recordedAt = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.guardianConsentRecord.create({
        data: {
          guardianRelationshipId: relationship.id,
          // The database trigger independently rejects a student id that does not
          // match the relationship's student.
          studentProfileId: parsedStudent.value.studentId,
          purpose: parsed.value.purpose,
          policyVersion: parsed.value.policyVersion,
          status: "GRANTED",
          recordedAt,
          recordedByUserId: actor.userId,
        },
        select: { id: true },
      });

      await this.audit.recordInTransaction(tx, {
        action: "GUARDIAN_CONSENT_RECORDED",
        requestId: context.requestId,
        clientIp: context.clientIp,
        actorUserId: actor.userId,
        subjectUserId: actor.userId,
        routeId: GRANT_ROUTE,
        metadata: {
          consentPurpose: parsed.value.purpose,
          policyVersion: parsed.value.policyVersion,
          consentStatus: "GRANTED",
        },
      });
    });

    return serializeGuardianConsentGrant({
      purpose: parsed.value.purpose,
      policyVersion: parsed.value.policyVersion,
      recordedAt,
    });
  }

  /**
   * Withdraws the caller's own consent for one purpose.
   *
   * Withdrawal does not require an active relationship: a parent whose link was
   * revoked, or whose consent is the only thing left to retire, must still be able to
   * record the withdrawal. It is limited to the caller's own relationship, so one
   * guardian can never withdraw another guardian's consent.
   *
   * The row is flipped to `REVOKED` with a timestamp and kept - consent evidence is
   * never deleted - and the very next guardian read for that purpose is denied because
   * the contract predicate only accepts a usable `GRANTED` row.
   */
  async revoke(
    request: AuthorizationRequest,
    rawStudentId: unknown,
    rawPurpose: unknown,
  ): Promise<GuardianConsentRevokedResponse> {
    const context = resolveRequestContext(request, this.hops);
    const parsedStudent = parseStudentIdParam(rawStudentId);

    if (!parsedStudent.ok) {
      throw ApiException.validation(context.requestId, parsedStudent.errors);
    }

    const parsedPurpose = parseConsentPurposeParam(rawPurpose);

    if (!parsedPurpose.ok) {
      throw ApiException.validation(context.requestId, parsedPurpose.errors);
    }

    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, context.requestId);

    const relationship = await this.resources.requireOwnGuardianRelationship({
      request,
      routeId: REVOKE_ROUTE,
      studentProfileId: parsedStudent.value.studentId,
    });

    const latest = await this.prisma.guardianConsentRecord.findFirst({
      where: {
        guardianRelationshipId: relationship.id,
        purpose: parsedPurpose.value.purpose,
      },
      orderBy: { recordedAt: "desc" },
      select: { id: true, status: true, revokedAt: true },
    });

    if (!latest) {
      // Nothing was ever recorded for this purpose, so there is nothing to withdraw.
      throw ApiException.notFound(context.requestId);
    }

    if (latest.status === "REVOKED" && latest.revokedAt) {
      // Idempotent: repeating a withdrawal changes nothing and writes no second row.
      return serializeGuardianConsentRevocation({
        purpose: parsedPurpose.value.purpose,
        revokedAt: latest.revokedAt,
      });
    }

    const revokedAt = new Date();

    const revoked = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.guardianConsentRecord.updateMany({
        where: {
          guardianRelationshipId: relationship.id,
          purpose: parsedPurpose.value.purpose,
          status: "GRANTED",
        },
        data: { status: "REVOKED", revokedAt },
      });

      if (updated.count === 0) {
        return false;
      }

      await this.audit.recordInTransaction(tx, {
        action: "GUARDIAN_CONSENT_REVOKED",
        requestId: context.requestId,
        clientIp: context.clientIp,
        actorUserId: actor.userId,
        subjectUserId: actor.userId,
        routeId: REVOKE_ROUTE,
        metadata: {
          consentPurpose: parsedPurpose.value.purpose,
          consentStatus: "REVOKED",
        },
      });

      return true;
    });

    if (!revoked) {
      // The row was not GRANTED after all (a concurrent withdrawal won); report the
      // stored state instead of claiming a new withdrawal.
      const current = await this.prisma.guardianConsentRecord.findFirst({
        where: {
          guardianRelationshipId: relationship.id,
          purpose: parsedPurpose.value.purpose,
          status: "REVOKED",
        },
        orderBy: { revokedAt: "desc" },
        select: { revokedAt: true },
      });

      if (!current?.revokedAt) {
        throw ApiException.notFound(context.requestId);
      }

      return serializeGuardianConsentRevocation({
        purpose: parsedPurpose.value.purpose,
        revokedAt: current.revokedAt,
      });
    }

    return serializeGuardianConsentRevocation({
      purpose: parsedPurpose.value.purpose,
      revokedAt,
    });
  }
}
