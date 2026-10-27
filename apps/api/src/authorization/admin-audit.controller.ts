import { Controller, Get, Inject, Query, Req, UseGuards } from "@nestjs/common";
import type { AdminAuditEventListResponse } from "@learnpassport/contracts";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "./account-eligibility.guard";
import { AdminAuditService } from "./admin-audit.service";
import type { AuthorizationRequest } from "./authorization-context";
import { ProtectedRoute, RequirePermissions, RequireRoles } from "./authorization.decorators";
import { PermissionsGuard } from "./permissions.guard";
import { RolesGuard } from "./roles.guard";

/**
 * Administrative audit read (Phase 4.2.5).
 *
 * `GET /admin/audit-events` requires an `ADMIN` role (from the database) and the
 * `admin:audit:read` permission. A denial here is one of the three cases that
 * writes an `AUTHORIZATION_DENIED` row: an attempt on an administrator-only
 * endpoint is worth a trail even though the response is a plain 403.
 *
 * The caller controls exactly one thing: `?limit=`, parsed by the contract and
 * refused when it is out of range. The projection and the ordering are fixed
 * server-side.
 */
@Controller("admin")
@UseGuards(AccessTokenGuard, AccountEligibilityGuard, RolesGuard, PermissionsGuard)
export class AdminAuditController {
  constructor(@Inject(AdminAuditService) private readonly audit: AdminAuditService) {}

  @Get("audit-events")
  @RequireRoles("ADMIN")
  @RequirePermissions("admin:audit:read")
  @ProtectedRoute("admin.audit-events.list")
  listEvents(
    @Query("limit") limit: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<AdminAuditEventListResponse> {
    return this.audit.listEvents(request, limit);
  }
}
