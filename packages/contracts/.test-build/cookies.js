"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.AUTH_BEARER_SCHEME = exports.AUTH_BEARER_HEADER_NAME = exports.AUTH_COOKIE_NAMES = exports.CSRF_SAFE_METHODS = exports.AUTH_CSRF_COOKIE_PATH = exports.AUTH_REFRESH_COOKIE_PATH = exports.AUTH_ACCESS_COOKIE_PATH = exports.AUTH_CSRF_HEADER_NAME = exports.AUTH_CSRF_COOKIE_NAME = exports.AUTH_REFRESH_COOKIE_NAME = exports.AUTH_ACCESS_COOKIE_NAME = void 0;
exports.isCsrfSafeMethod = isCsrfSafeMethod;
exports.isAuthCookieName = isAuthCookieName;
/** `HttpOnly` access token cookie. Path `/` because every API route needs it. */
exports.AUTH_ACCESS_COOKIE_NAME = "lp_access";
/** `HttpOnly` rotating refresh token cookie, scoped to the auth routes. */
exports.AUTH_REFRESH_COOKIE_NAME = "lp_refresh";
/** Double-submit CSRF value. Readable by the web client on purpose. */
exports.AUTH_CSRF_COOKIE_NAME = "lp_csrf";
/** Request header that must echo `AUTH_CSRF_COOKIE_NAME` on unsafe requests. */
exports.AUTH_CSRF_HEADER_NAME = "x-csrf-token";
exports.AUTH_ACCESS_COOKIE_PATH = "/";
exports.AUTH_REFRESH_COOKIE_PATH = "/api/v1/auth";
exports.AUTH_CSRF_COOKIE_PATH = "/";
/** Methods that never change server state and therefore need no CSRF token. */
exports.CSRF_SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
exports.AUTH_COOKIE_NAMES = [
    exports.AUTH_ACCESS_COOKIE_NAME,
    exports.AUTH_REFRESH_COOKIE_NAME,
    exports.AUTH_CSRF_COOKIE_NAME,
];
/**
 * Header a MOBILE client uses instead of cookies. Bearer tokens are not
 * cookie-authenticated, so they are not subject to the CSRF double submit; the
 * token itself is the proof of possession.
 */
exports.AUTH_BEARER_HEADER_NAME = "authorization";
exports.AUTH_BEARER_SCHEME = "Bearer";
function isCsrfSafeMethod(method) {
    return exports.CSRF_SAFE_METHODS.includes((method ?? "GET").toUpperCase());
}
function isAuthCookieName(value) {
    return exports.AUTH_COOKIE_NAMES.includes(value);
}
