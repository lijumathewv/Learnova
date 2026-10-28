import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type {
  GuardianConsentGrantedResponse,
  GuardianConsentRevokedResponse,
  GuardianLinkRevokedResponse,
} from "@learnpassport/contracts";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "./account-eligibility.guard";
import type { AuthorizationRequest } from "./authorization-context";
import { ProtectedRoute, RequirePermissions, RequireRoles } from "./authorization.decorators";
import { GuardianConsentService } from "./guardian-consent.service";
import { GuardianLinkService } from "./guardian-link.service";
import { PermissionsGuard } from "./permissions.guard";
import { RolesGuard } from "./roles.guard";

/**
 * Guardian relationship lifecycle endpoints (Phase 4.2.5.1).
 *
 *   1. `DELETE /parents/me/students/:studentId`                    - revoke my link
 *   2. `POST   /parents/me/students/:studentId/consents`           - record consent
 *   3. `DELETE /parents/me/students/:studentId/consents/:purpose`  - withdraw consent
 *
 * Every handler resolves the caller's own `ParentProfile` and then the
 * `(parentProfileId, studentProfileId)` relationship, so a parent can only act on
 * their own link. A link that does not exist answers `404` with the same body as an
 * unknown student id; a link that exists but is not active answers `403` with the
 * shared denial body. Neither answer reveals whether the student exists.
 *
 * None of these routes activates a link, verifies a guardian or grants consent on a
 * parent's behalf.
 */
@Controller("parents/me/students")
@UseGuards(AccessTokenGuard, AccountEligibilityGuard, RolesGuard, PermissionsGuard)
export class GuardianRelationshipController {
  constructor(
    @Inject(GuardianLinkService) private readonly links: GuardianLinkService,
    @Inject(GuardianConsentService)
    private readonly consents: GuardianConsentService,
  ) {}

  @Delete(":studentId")
  @RequireRoles("PARENT")
  @RequirePermissions("guardian:link:revoke")
  @ProtectedRoute("parents.me.students.revoke")
  revokeLink(
    @Param("studentId") studentId: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<GuardianLinkRevokedResponse> {
    return this.links.revokeLink(request, studentId);
  }

  @Post(":studentId/consents")
  @HttpCode(HttpStatus.OK)
  @RequireRoles("PARENT")
  @RequirePermissions("guardian:consent:record")
  @ProtectedRoute("parents.me.students.consents.grant")
  grantConsent(
    @Param("studentId") studentId: unknown,
    @Body() body: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<GuardianConsentGrantedResponse> {
    return this.consents.grant(body, request, studentId);
  }

  @Delete(":studentId/consents/:purpose")
  @RequireRoles("PARENT")
  @RequirePermissions("guardian:consent:revoke")
  @ProtectedRoute("parents.me.students.consents.revoke")
  withdrawConsent(
    @Param("studentId") studentId: unknown,
    @Param("purpose") purpose: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<GuardianConsentRevokedResponse> {
    return this.consents.revoke(request, studentId, purpose);
  }
}
