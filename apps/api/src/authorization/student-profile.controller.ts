import {
  Body,
  Controller,
  Get,
  Inject,
  Patch,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { StudentSelfProfileResponse } from "@learnpassport/contracts";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "./account-eligibility.guard";
import type { AuthorizationRequest } from "./authorization-context";
import { ProtectedRoute, RequirePermissions, RequireRoles } from "./authorization.decorators";
import { PermissionsGuard } from "./permissions.guard";
import { ProfileService } from "./profile.service";
import { RolesGuard } from "./roles.guard";

/**
 * Student self-service profile endpoints (Phase 4.2.5).
 *
 *   1. `GET   /students/me` - the caller's own profile
 *   2. `PATCH /students/me` - the caller's preferred learning language
 *
 * The pipeline is `AccessTokenGuard` (live session) -> `AccountEligibilityGuard`
 * (account state) -> `RolesGuard` (STUDENT, from the database) ->
 * `PermissionsGuard` (profile:self:read / profile:self:update) -> ownership check
 * in `ProfileService`. There is no path parameter and no user id in the body:
 * "me" is resolved from the session, never from the request payload.
 *
 * Route ids match `AUTHORIZATION_ROUTES` entries and are written to the audit
 * trail if a denial is recorded.
 */
@Controller("students")
@UseGuards(AccessTokenGuard, AccountEligibilityGuard, RolesGuard, PermissionsGuard)
export class StudentProfileController {
  constructor(@Inject(ProfileService) private readonly profiles: ProfileService) {}

  @Get("me")
  @RequireRoles("STUDENT")
  @RequirePermissions("profile:self:read")
  @ProtectedRoute("students.me.read")
  readOwn(@Req() request: AuthorizationRequest): Promise<StudentSelfProfileResponse> {
    return this.profiles.readStudentSelf(request);
  }

  @Patch("me")
  @RequireRoles("STUDENT")
  @RequirePermissions("profile:self:update")
  @ProtectedRoute("students.me.update")
  updateOwn(
    @Body() body: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<StudentSelfProfileResponse> {
    return this.profiles.updateStudentSelf(request, body);
  }
}
