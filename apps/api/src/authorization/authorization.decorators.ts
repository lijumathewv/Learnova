import { SetMetadata, type CustomDecorator } from "@nestjs/common";
import type { Permission, Role } from "@learnpassport/contracts";
import type { ProtectedRouteId } from "./protected-route-id";

/**
 * Authorization metadata for protected handlers (Phase 4.2.5).
 *
 * The guards read these keys; nothing else in the API may. Keeping the keys in
 * one place means a guard and a decorator cannot drift apart, and the values are
 * compile-checked against the contract vocabulary (`Role`, `Permission`).
 */
export const REQUIRED_ROLES_METADATA = "learnpassport:authorization:roles";
export const REQUIRED_PERMISSIONS_METADATA = "learnpassport:authorization:permissions";
export const PROTECTED_ROUTE_METADATA = "learnpassport:authorization:route";

/**
 * Requires at least one of the listed roles, as granted in the database right
 * now. Used together with `RequirePermissions`: a role answers "is this the kind
 * of account that may try?" and a permission answers "may that kind of account
 * perform this action?", and neither replaces the resource check.
 */
export function RequireRoles(...roles: Role[]): CustomDecorator<string> {
  return SetMetadata(REQUIRED_ROLES_METADATA, roles);
}

/**
 * Requires every listed permission.
 *
 * All-of rather than any-of is deliberate: a handler that names two permissions
 * needs both, and a role set can be widened later without silently weakening the
 * requirement.
 */
export function RequirePermissions(...permissions: Permission[]): CustomDecorator<string> {
  return SetMetadata(REQUIRED_PERMISSIONS_METADATA, permissions);
}

/**
 * Marks a handler as the implementation of an `AUTHORIZATION_ROUTES` entry.
 *
 * The identifier is written to the audit trail when a denial is recorded, so an
 * incident review can tell which protected endpoint was attempted without
 * looking up a controller or a URL. It is metadata, never a client input, and the
 * type only accepts ids that exist in the contract registry.
 */
export function ProtectedRoute(routeId: ProtectedRouteId): CustomDecorator<string> {
  return SetMetadata(PROTECTED_ROUTE_METADATA, routeId);
}
