import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ApiException } from "../common/api-errors";
import { AuthorizationAuditService } from "./authorization-audit.service";
import { AuthorizationContextService, assertAccountEligible, requestIdOf } from "./authorization-context.service";
import type { AuthorizationRequest } from "./authorization-context";
import {
  isAdministrativeRoute,
  readProtectedRouteId,
  readRequiredPermissions,
  readRequiredRoles,
} from "./authorization-metadata";

/**
 * Permission gate for protected handlers (Phase 4.2.5).
 *
 * The permission set is derived from the caller's current roles through the
 * `ROLE_PERMISSIONS` matrix in the contract package, so the API holds no second
 * copy of the mapping. Every declared permission must be granted: naming two is
 * a conjunction, and widening a role later cannot silently weaken a route.
 *
 * A permission never authorizes a specific record. Ownership, guardianship and
 * consent are checked by `ResourceAuthorizationService` in the handler.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(AuthorizationAuditService)
    private readonly audit: AuthorizationAuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions = readRequiredPermissions(this.reflector, context);

    if (requiredPermissions.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthorizationRequest>();
    const requestId = requestIdOf(request);
    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, requestId);

    const missing = requiredPermissions.find(
      (permission) => !actor.permissions.includes(permission),
    );

    if (!missing) {
      return true;
    }

    if (isAdministrativeRoute(readRequiredRoles(this.reflector, context))) {
      await this.audit.recordDenied({
        request,
        actor,
        reason: "PERMISSION_REQUIRED",
        routeId: readProtectedRouteId(this.reflector, context),
        requiredPermission: missing,
      });
    }

    throw ApiException.forbidden(requestId);
  }
}
