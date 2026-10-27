import {
  Body,
  Controller,
  Get,
  Inject,
  Patch,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { TeacherSelfProfileResponse } from "@learnpassport/contracts";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "./account-eligibility.guard";
import type { AuthorizationRequest } from "./authorization-context";
import { ProtectedRoute, RequirePermissions, RequireRoles } from "./authorization.decorators";
import { PermissionsGuard } from "./permissions.guard";
import { ProfileService } from "./profile.service";
import { RolesGuard } from "./roles.guard";

/**
 * Teacher self-service profile endpoints (Phase 4.2.5).
 *
 *   1. `GET   /teachers/me` - the caller's own teaching profile
 *   2. `PATCH /teachers/me` - introduction and years of experience
 *
 * Verification and approval are read-only here. Moving `verificationStatus` or
 * `approvalStatus` is a review workflow this phase does not own, and the request
 * parser rejects both fields outright rather than silently ignoring them.
 */
@Controller("teachers")
@UseGuards(AccessTokenGuard, AccountEligibilityGuard, RolesGuard, PermissionsGuard)
export class TeacherProfileController {
  constructor(@Inject(ProfileService) private readonly profiles: ProfileService) {}

  @Get("me")
  @RequireRoles("TEACHER")
  @RequirePermissions("profile:self:read")
  @ProtectedRoute("teachers.me.read")
  readOwn(@Req() request: AuthorizationRequest): Promise<TeacherSelfProfileResponse> {
    return this.profiles.readTeacherSelf(request);
  }

  @Patch("me")
  @RequireRoles("TEACHER")
  @RequirePermissions("teacher:profile:update")
  @ProtectedRoute("teachers.me.update")
  updateOwn(
    @Body() body: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<TeacherSelfProfileResponse> {
    return this.profiles.updateTeacherSelf(request, body);
  }
}
