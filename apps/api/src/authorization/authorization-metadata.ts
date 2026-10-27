import type { ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import type { Permission, Role } from "@learnpassport/contracts";
import {
  PROTECTED_ROUTE_METADATA,
  REQUIRED_PERMISSIONS_METADATA,
  REQUIRED_ROLES_METADATA,
} from "./authorization.decorators";

/**
 * Reads the authorization decorators for the handler that is about to run.
 *
 * `getAllAndOverride` looks at the handler first and the controller second, so a
 * class-level default can be tightened per route. Empty arrays mean "no
 * requirement was declared", which the guards treat as "nothing to enforce":
 * authentication is still required, because the protected controllers apply
 * `AccessTokenGuard` first.
 */
export function readRequiredRoles(
  reflector: Reflector,
  context: ExecutionContext,
): readonly Role[] {
  return (
    reflector.getAllAndOverride<readonly Role[]>(REQUIRED_ROLES_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]) ?? []
  );
}

export function readRequiredPermissions(
  reflector: Reflector,
  context: ExecutionContext,
): readonly Permission[] {
  return (
    reflector.getAllAndOverride<readonly Permission[]>(REQUIRED_PERMISSIONS_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]) ?? []
  );
}

export function readProtectedRouteId(
  reflector: Reflector,
  context: ExecutionContext,
): string | undefined {
  return reflector.getAllAndOverride<string>(PROTECTED_ROUTE_METADATA, [
    context.getHandler(),
    context.getClass(),
  ]);
}

/**
 * Administrative denials are audited; self-service ones are not.
 *
 * Derived from the declared roles rather than from a separate flag, so a route
 * cannot accidentally become an unaudited administrator endpoint.
 */
export function isAdministrativeRoute(roles: readonly Role[]): boolean {
  return roles.includes("ADMIN");
}
