import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ApiException } from "../common/api-errors";
import { AuthorizationAuditService } from "./authorization-audit.service";
import { AuthorizationContextService, assertAccountEligible, requestIdOf } from "./authorization-context.service";
import type { AuthorizationRequest } from "./authorization-context";
import {
  isAdministrativeRoute,
  readProtectedRouteId,
  readRequiredRoles,
} from "./authorization-metadata";

/**
 * Role gate for protected handlers (Phase 4.2.5).
 *
 * The role set comes from `AuthorizationContextService`, i.e. from `UserRole`
 * rows that are not revoked. A token claim is never consulted: access tokens do
 * not carry roles at all, precisely so a stale token cannot grant a role that a
 * previous request had.
 *
 * A denial is an `AUTHORIZATION_DENIED` audit row only for administrative
 * routes. Every other denial is answered with the same 403 body, which reveals
 * neither the required role nor whether the caller has a different one.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(AuthorizationAuditService)
    private readonly audit: AuthorizationAuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = readRequiredRoles(this.reflector, context);

    if (requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthorizationRequest>();
    const requestId = requestIdOf(request);
    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, requestId);

    if (requiredRoles.some((role) => actor.roles.includes(role))) {
      return true;
    }

    if (isAdministrativeRoute(requiredRoles)) {
      await this.audit.recordDenied({
        request,
        actor,
        reason: "ROLE_REQUIRED",
        routeId: readProtectedRouteId(this.reflector, context),
        requiredRole: "ADMIN",
      });
    }

    throw ApiException.forbidden(requestId);
  }
}
