import { Controller, Get, Inject, Param, Req, UseGuards } from "@nestjs/common";
import type {
  GuardianStudentListResponse,
  GuardianStudentProfileResponse,
  ParentSelfProfileResponse,
} from "@learnpassport/contracts";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "./account-eligibility.guard";
import type { AuthorizationRequest } from "./authorization-context";
import { ProtectedRoute, RequirePermissions, RequireRoles } from "./authorization.decorators";
import { GuardianService } from "./guardian.service";
import { PermissionsGuard } from "./permissions.guard";
import { ProfileService } from "./profile.service";
import { RolesGuard } from "./roles.guard";

/**
 * Parent and guardian endpoints (Phase 4.2.5).
 *
 *   1. `GET /parents/me`                       - the caller's own parent profile
 *   2. `GET /parents/me/students`              - the caller's own verified links
 *   3. `GET /parents/me/students/:studentId`   - one linked student's limited view
 *
 * Being a parent is not enough for 2 and 3: the handler resolves the caller's own
 * `ParentProfile`, then requires an ACTIVE, independently verified, unrevoked
 * relationship *and* usable consent for the action. A missing link answers 404 so
 * the endpoint cannot be used to test whether a student id exists; an existing but
 * unverified, revoked or unconsented link answers 403.
 */
@Controller("parents")
@UseGuards(AccessTokenGuard, AccountEligibilityGuard, RolesGuard, PermissionsGuard)
export class ParentGuardianController {
  constructor(
    @Inject(ProfileService) private readonly profiles: ProfileService,
    @Inject(GuardianService) private readonly guardian: GuardianService,
  ) {}

  @Get("me")
  @RequireRoles("PARENT")
  @RequirePermissions("profile:self:read")
  @ProtectedRoute("parents.me.read")
  readOwn(@Req() request: AuthorizationRequest): Promise<ParentSelfProfileResponse> {
    return this.profiles.readParentSelf(request);
  }

  @Get("me/students")
  @RequireRoles("PARENT")
  @RequirePermissions("guardian:student:read:linked")
  @ProtectedRoute("parents.me.students.list")
  listStudents(@Req() request: AuthorizationRequest): Promise<GuardianStudentListResponse> {
    return this.guardian.listStudents(request);
  }

  @Get("me/students/:studentId")
  @RequireRoles("PARENT")
  @RequirePermissions("guardian:student:read:linked")
  @ProtectedRoute("parents.me.students.read")
  readStudent(
    @Param("studentId") studentId: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<GuardianStudentProfileResponse> {
    return this.guardian.readStudent(request, studentId);
  }
}
