/**
 * Browser cookie and CSRF transport shared by the API and the web client.
 *
 * Phase 4.2.3 authenticates browsers with `HttpOnly` cookies instead of tokens
 * in JavaScript-readable storage. The names, the paths and the CSRF header are
 * part of the contract because `apps/web` must send the header value it can
 * read from the CSRF cookie, and both sides must agree on the exact cookie.
 *
 * Rules the API enforces (documented in `docs/Phase4/AUTH_SESSIONS.md`):
 * - the access and refresh cookies are `HttpOnly`; only the CSRF cookie is
 *   readable by JavaScript, because a double-submit token has to be echoed;
 * - no `Domain` attribute is sent unless an operator configures one, so the
 *   cookies stay on the API host and are not shared with unrelated subdomains;
 * - the refresh cookie is scoped to the auth path only;
 * - no cookie is set for a MOBILE login: that client receives a token pair in
 *   the response body and never depends on cookies.
 */

/** `HttpOnly` access token cookie. Path `/` because every API route needs it. */
export const AUTH_ACCESS_COOKIE_NAME = "lp_access";

/** `HttpOnly` rotating refresh token cookie, scoped to the auth routes. */
export const AUTH_REFRESH_COOKIE_NAME = "lp_refresh";

/** Double-submit CSRF value. Readable by the web client on purpose. */
export const AUTH_CSRF_COOKIE_NAME = "lp_csrf";

/** Request header that must echo `AUTH_CSRF_COOKIE_NAME` on unsafe requests. */
export const AUTH_CSRF_HEADER_NAME = "x-csrf-token";

export const AUTH_ACCESS_COOKIE_PATH = "/";
export const AUTH_REFRESH_COOKIE_PATH = "/api/v1/auth";
export const AUTH_CSRF_COOKIE_PATH = "/";

/** Methods that never change server state and therefore need no CSRF token. */
export const CSRF_SAFE_METHODS = ["GET", "HEAD", "OPTIONS"] as const;
export type CsrfSafeMethod = (typeof CSRF_SAFE_METHODS)[number];

export const AUTH_COOKIE_NAMES = [
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_REFRESH_COOKIE_NAME,
  AUTH_CSRF_COOKIE_NAME,
] as const;
export type AuthCookieName = (typeof AUTH_COOKIE_NAMES)[number];

/**
 * Header a MOBILE client uses instead of cookies. Bearer tokens are not
 * cookie-authenticated, so they are not subject to the CSRF double submit; the
 * token itself is the proof of possession.
 */
export const AUTH_BEARER_HEADER_NAME = "authorization";
export const AUTH_BEARER_SCHEME = "Bearer";

export function isCsrfSafeMethod(method: string | undefined): boolean {
  return (CSRF_SAFE_METHODS as readonly string[]).includes(
    (method ?? "GET").toUpperCase(),
  );
}

export function isAuthCookieName(value: string): value is AuthCookieName {
  return (AUTH_COOKIE_NAMES as readonly string[]).includes(value);
}
