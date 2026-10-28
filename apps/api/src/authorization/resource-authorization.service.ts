import { Inject, Injectable } from "@nestjs/common";
import {
  isActiveGuardianRelationship,
  resolveGuardianAccessDecision,
  type AuthorizationDenialReason,
  type GuardianAccessDecision,
  type GuardianConsentPurpose,
  type GuardianConsentStatus,
  type GuardianRelationshipStatus,
  type GuardianStudentAction,
  type GuardianVerificationStatus,
  type TeacherApprovalStatus,
  type TeacherVerificationStatus,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { PrismaService } from "../prisma/prisma.service";
import { AuthorizationAuditService } from "./authorization-audit.service";
import {
  AuthorizationContextService,
  assertAccountEligible,
  requestIdOf,
} from "./authorization-context.service";
import type { AuthorizationActor, AuthorizationRequest } from "./authorization-context";
import type { ProtectedRouteId } from "./protected-route-id";

/**
 * Columns the student self-service endpoints are allowed to read.
 *
 * Declared as an object type alias rather than an interface so the contract
 * serializers, which accept any extra fields via an index signature, take it
 * without a cast: TypeScript infers an implicit index signature for object type
 * aliases but not for interfaces.
 */
export type StudentProfileRecord = {
  id: string;
  grade: number;
  preferredLanguage: string;
  updatedAt: Date;
};

/** Columns the teacher self-service endpoints are allowed to read. */
export type TeacherProfileRecord = {
  id: string;
  introduction: string;
  yearsOfExperience: number;
  verificationStatus: TeacherVerificationStatus;
  approvalStatus: TeacherApprovalStatus;
  updatedAt: Date;
  subjects: { subject: { code: string } }[];
  classLevels: { grade: number }[];
  languages: { languageCode: string }[];
};

export interface ParentProfileRecord {
  id: string;
  /** Links this parent holds that are ACTIVE and independently verified. */
  verifiedGuardianLinks: number;
}

/** The limited view of a student a guardian is allowed to receive. */
export type LinkedStudentRecord = {
  id: string;
  displayName: string;
  grade: number;
  preferredLanguage: string;
};

export interface GuardianStudentAccess {
  relationshipId: string;
  decision: GuardianAccessDecision;
  student: LinkedStudentRecord;
}

/** One visible guardian link with the consent state the caller may see. */
export type GuardianLinkRecord = {
  studentProfileId: string;
  status: GuardianRelationshipStatus;
  verificationStatus: GuardianVerificationStatus;
  verifiedAt: Date | null;
  revokedAt: Date | null;
  consents: {
    purpose: GuardianConsentPurpose;
    status: GuardianConsentStatus;
    revokedAt: Date | null;
  }[];
};

type DenialStatus = "FORBIDDEN" | "NOT_FOUND";

/**
 * A relationship the caller owns, as the lifecycle endpoints need to see it
 * (Phase 4.2.5.1).
 */
export type GuardianRelationshipRecord = {
  id: string;
  status: GuardianRelationshipStatus;
  verificationStatus: GuardianVerificationStatus;
  verifiedAt: Date | null;
  revokedAt: Date | null;
};
/**
 * Resource-level authorization (Phase 4.2.5).
 *
 * A role and a permission only prove that the caller is the right *kind* of
 * account. This service proves the caller may touch *this* record:
 *
 * - self-service routes read the profile row owned by the authenticated user, so
 *   a client cannot name somebody else's profile at all;
 * - guardian routes resolve the caller's own link and then evaluate the
 *   relationship and consent rows through the contract rules, so a valid link
 *   without consent still sees nothing;
 * - every denial fails closed and writes one `AUTHORIZATION_DENIED` row that
 *   contains no target identifier.
 */
@Injectable()
export class ResourceAuthorizationService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(AuthorizationAuditService)
    private readonly audit: AuthorizationAuditService,
  ) {}

  async requireStudentProfile(
    request: AuthorizationRequest,
    routeId: ProtectedRouteId,
  ): Promise<StudentProfileRecord> {
    const actor = await this.resolveActor(request);

    const profile = await this.prisma.studentProfile.findUnique({
      where: { userId: actor.userId },
      select: { id: true, grade: true, preferredLanguage: true, updatedAt: true },
    });

    if (!profile) {
      throw await this.denial(request, actor, {
        reason: "PROFILE_NOT_FOUND",
        routeId,
        status: "FORBIDDEN",
      });
    }

    return profile;
  }

  async requireTeacherProfile(
    request: AuthorizationRequest,
    routeId: ProtectedRouteId,
  ): Promise<TeacherProfileRecord> {
    const actor = await this.resolveActor(request);

    const profile = await this.prisma.teacherProfile.findUnique({
      where: { userId: actor.userId },
      select: {
        id: true,
        introduction: true,
        yearsOfExperience: true,
        verificationStatus: true,
        approvalStatus: true,
        updatedAt: true,
        subjects: { select: { subject: { select: { code: true } } } },
        classes: { select: { grade: true } },
        languages: { select: { languageCode: true } },
      },
    });

    if (!profile) {
      throw await this.denial(request, actor, {
        reason: "PROFILE_NOT_FOUND",
        routeId,
        status: "FORBIDDEN",
      });
    }

    // `classLevels` is the name the response serializer consumes; the `classes`
    // relation is what Prisma exposes, so the mapping happens here instead of
    // leaking the relation name into the contract.
    return { ...profile, classLevels: profile.classes };
  }

  async requireParentProfile(
    request: AuthorizationRequest,
    routeId: ProtectedRouteId,
  ): Promise<ParentProfileRecord> {
    const actor = await this.resolveActor(request);

    const profile = await this.prisma.parentProfile.findUnique({
      where: { userId: actor.userId },
      select: {
        id: true,
        guardianRelationships: {
          where: {
            status: "ACTIVE",
            verificationStatus: "VERIFIED",
            revokedAt: null,
            verifiedAt: { not: null },
          },
          select: { id: true },
        },
      },
    });

    if (!profile) {
      throw await this.denial(request, actor, {
        reason: "PROFILE_NOT_FOUND",
        routeId,
        status: "FORBIDDEN",
      });
    }

    return {
      id: profile.id,
      verifiedGuardianLinks: profile.guardianRelationships.length,
    };
  }

  /**
   * Every link the caller may see, with its consent state.
   *
   * Only links that are ACTIVE, independently verified and not revoked are
   * returned: a pending request is not an authorization to know anything about a
   * student, not even that the link exists.
   */
  async listGuardianLinks(
    request: AuthorizationRequest,
    routeId: ProtectedRouteId,
  ): Promise<GuardianLinkRecord[]> {
    const actor = await this.resolveActor(request);
    const parentProfileId = await this.requireParentProfileId(request, actor, routeId);

    const links = await this.prisma.guardianStudentRelationship.findMany({
      where: { parentProfileId },
      orderBy: { createdAt: "asc" },
      select: {
        studentProfileId: true,
        status: true,
        verificationStatus: true,
        verifiedAt: true,
        revokedAt: true,
        consents: { select: { purpose: true, status: true, revokedAt: true } },
      },
    });

    return links.filter((link) => isActiveGuardianRelationship(link));
  }

  /**
   * The caller's own relationship with one student, in whatever state it is
   * (Phase 4.2.5.1).
   *
   * Revocation and consent capture must be able to address a link that is *not*
   * currently usable - a parent has to be able to withdraw consent or revoke a link
   * that is still pending - so this check proves ownership only and leaves the
   * state decision to the caller. `requireActive` adds the full valid-link rule,
   * which consent capture needs.
   *
   * A link that does not exist answers 404 with the same body as an unknown student
   * id, so `:studentId` still cannot be used to discover which students exist.
   */
  async requireOwnGuardianRelationship(input: {
    request: AuthorizationRequest;
    routeId: ProtectedRouteId;
    studentProfileId: string;
    requireActive?: boolean;
  }): Promise<GuardianRelationshipRecord> {
    const actor = await this.resolveActor(input.request);
    const parentProfileId = await this.requireParentProfileId(
      input.request,
      actor,
      input.routeId,
    );

    const relationship = await this.prisma.guardianStudentRelationship.findUnique({
      where: {
        parentProfileId_studentProfileId: {
          parentProfileId,
          studentProfileId: input.studentProfileId,
        },
      },
      select: {
        id: true,
        status: true,
        verificationStatus: true,
        verifiedAt: true,
        revokedAt: true,
      },
    });

    if (!relationship) {
      throw await this.denial(input.request, actor, {
        reason: "NOT_LINKED",
        routeId: input.routeId,
        status: "NOT_FOUND",
      });
    }

    if (input.requireActive && !isActiveGuardianRelationship(relationship)) {
      throw await this.denial(input.request, actor, {
        reason: "RELATIONSHIP_NOT_ACTIVE",
        routeId: input.routeId,
        status: "FORBIDDEN",
      });
    }

    return relationship;
  }

  /**
   * The single check behind `GET /parents/me/students/:studentId`.
   *
   * Order: an active verified link first, then the consent purpose the action
   * requires. An absent link answers 404 with the same body as an unknown student
   * id, so the endpoint cannot be used to discover which students exist.
   */
  async requireGuardianStudentAccess(input: {
    request: AuthorizationRequest;
    routeId: ProtectedRouteId;
    studentProfileId: string;
    action: GuardianStudentAction;
  }): Promise<GuardianStudentAccess> {
    const actor = await this.resolveActor(input.request);
    const parentProfileId = await this.requireParentProfileId(
      input.request,
      actor,
      input.routeId,
    );

    const relationship = await this.prisma.guardianStudentRelationship.findUnique({
      where: {
        parentProfileId_studentProfileId: {
          parentProfileId,
          studentProfileId: input.studentProfileId,
        },
      },
      select: {
        id: true,
        status: true,
        verificationStatus: true,
        verifiedAt: true,
        revokedAt: true,
        consents: { select: { purpose: true, status: true, revokedAt: true } },
      },
    });

    const decision = resolveGuardianAccessDecision({
      relationship,
      consents: relationship?.consents ?? [],
      action: input.action,
    });

    if (!decision.allowed || !relationship) {
      throw await this.denial(input.request, actor, {
        reason: decision.reason ?? "RESOURCE_NOT_FOUND",
        routeId: input.routeId,
        // No link means "there is nothing here for you" (404). A link that exists
        // but is unverified, revoked or unconsented is a 403.
        status: decision.reason === "NOT_LINKED" ? "NOT_FOUND" : "FORBIDDEN",
        consentPurpose:
          decision.reason === "CONSENT_REQUIRED" ? decision.requiredPurpose : undefined,
      });
    }

    const student = await this.prisma.studentProfile.findUnique({
      where: { id: input.studentProfileId },
      select: {
        id: true,
        grade: true,
        preferredLanguage: true,
        user: { select: { displayName: true } },
      },
    });

    if (!student) {
      throw await this.denial(input.request, actor, {
        reason: "RESOURCE_NOT_FOUND",
        routeId: input.routeId,
        status: "NOT_FOUND",
      });
    }

    return {
      relationshipId: relationship.id,
      decision,
      student: {
        id: student.id,
        displayName: student.user?.displayName ?? "",
        grade: student.grade,
        preferredLanguage: student.preferredLanguage,
      },
    };
  }

  private async resolveActor(request: AuthorizationRequest): Promise<AuthorizationActor> {
    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, requestIdOf(request));

    return actor;
  }

  private async requireParentProfileId(
    request: AuthorizationRequest,
    actor: AuthorizationActor,
    routeId: ProtectedRouteId,
  ): Promise<string> {
    const profile = await this.prisma.parentProfile.findUnique({
      where: { userId: actor.userId },
      select: { id: true },
    });

    if (!profile) {
      throw await this.denial(request, actor, {
        reason: "PROFILE_NOT_FOUND",
        routeId,
        status: "FORBIDDEN",
      });
    }

    return profile.id;
  }

  /**
   * Records the denial, then hands back the envelope to throw.
   *
   * Returning the exception instead of throwing it lets every caller write
   * `throw await this.denial(...)`. The compiler then treats the denied branch as
   * terminating, so the record read below is known to be non-null and the handler
   * cannot continue with an undefined record even if the audit write is the last
   * statement that ran.
   */
  private async denial(
    request: AuthorizationRequest,
    actor: AuthorizationActor,
    input: {
      reason: AuthorizationDenialReason;
      routeId: ProtectedRouteId;
      status: DenialStatus;
      consentPurpose?: GuardianConsentPurpose;
    },
  ): Promise<ApiException> {
    await this.audit.recordDenied({
      request,
      actor,
      reason: input.reason,
      routeId: input.routeId,
      consentPurpose: input.consentPurpose,
    });

    const requestId = requestIdOf(request);

    return input.status === "NOT_FOUND"
      ? ApiException.notFound(requestId)
      : ApiException.forbidden(requestId);
  }
}
