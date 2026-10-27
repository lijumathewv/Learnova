import type { AUTHORIZATION_ROUTES } from "@learnpassport/contracts";

/**
 * The identifiers of every route the Phase 4.2.5 authorization layer protects.
 *
 * Derived from the contract registry rather than declared again, so a controller
 * that mentions a route id the registry does not contain fails to compile, and an
 * audit row can never name a route that does not exist.
 */
export type ProtectedRouteId = (typeof AUTHORIZATION_ROUTES)[number]["id"];
