import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_ACCESS_COOKIE_PATH,
  AUTH_CSRF_COOKIE_NAME,
  AUTH_CSRF_COOKIE_PATH,
  AUTH_REFRESH_COOKIE_NAME,
  AUTH_REFRESH_COOKIE_PATH,
} from "@learnpassport/contracts";
import { readHeader, type RequestLike } from "./request-context";
import type { AuthCookieSameSite } from "./auth-config";

/**
 * `Set-Cookie` serialization.
 *
 * Hand-written instead of relying on framework helpers so the exact attributes
 * are explicit, testable without a server and identical for every route:
 * `HttpOnly` (except the CSRF cookie), `Secure` in production, `SameSite`,
 * a narrow `Path`, an optional `Domain` and an explicit `Max-Age`.
 *
 * Values are server-generated opaque tokens, so a strict character check is
 * enough to make header injection impossible.
 */

const COOKIE_VALUE_PATTERN = /^[A-Za-z0-9._~-]{1,512}$/;
const COOKIE_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const PATH_PATTERN = /^\/[A-Za-z0-9._/-]*$/;

export interface CookieDescriptor {
  name: string;
  value: string;
  path: string;
  /** `null`/omitted produces a session cookie (no `Max-Age`). */
  maxAgeSeconds?: number | null;
  httpOnly: boolean;
  secure: boolean;
  sameSite: AuthCookieSameSite;
  domain?: string | null;
}

function attributes(
  descriptor: Omit<CookieDescriptor, "value" | "maxAgeSeconds">,
): string[] {
  if (!COOKIE_NAME_PATTERN.test(descriptor.name)) {
    throw new Error("Cookie names must be simple identifiers.");
  }

  if (!PATH_PATTERN.test(descriptor.path)) {
    throw new Error("Cookie paths must start with '/' and contain no separators.");
  }

  const parts = [`Path=${descriptor.path}`];

  if (descriptor.domain) {
    parts.push(`Domain=${descriptor.domain}`);
  }

  parts.push(`SameSite=${descriptor.sameSite === "strict" ? "Strict" : "Lax"}`);

  if (descriptor.httpOnly) {
    parts.push("HttpOnly");
  }

  if (descriptor.secure) {
    parts.push("Secure");
  }

  return parts;
}

export function serializeCookie(descriptor: CookieDescriptor): string {
  if (!COOKIE_VALUE_PATTERN.test(descriptor.value)) {
    throw new Error("Cookie values must be base64url or hex strings.");
  }

  const parts = [`${descriptor.name}=${descriptor.value}`, ...attributes(descriptor)];

  if (descriptor.maxAgeSeconds !== null && descriptor.maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(descriptor.maxAgeSeconds))}`);
  }

  return parts.join("; ");
}

/**
 * Expires the cookie in the browser. `Max-Age=0` plus an epoch `Expires` covers
 * both current and legacy clients; the name, path and domain must match the
 * originals or the browser keeps the old cookie.
 */
export function serializeClearedCookie(
  descriptor: Omit<CookieDescriptor, "value" | "maxAgeSeconds">,
): string {
  return [
    `${descriptor.name}=`,
    ...attributes(descriptor),
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ].join("; ");
}

/**
 * Parses one `Cookie` header. A duplicate name keeps the first value, which is
 * what browsers send when a narrower path shadows a broader one.
 */
export function parseCookieHeader(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();

  if (!header) {
    return cookies;
  }

  for (const entry of header.split(";")) {
    const separator = entry.indexOf("=");

    if (separator <= 0) {
      continue;
    }

    const name = entry.slice(0, separator).trim();
    const value = entry.slice(separator + 1).trim();

    if (!name || cookies.has(name)) {
      continue;
    }

    cookies.set(name, value);
  }

  return cookies;
}

export function readCookie(request: RequestLike, name: string): string | undefined {
  return parseCookieHeader(readHeader(request, "cookie")).get(name);
}

/**
 * True when the request carries a session-bearing authentication cookie.
 *
 * The CSRF cookie alone is not authentication: it is only paired with the
 * session cookies, so it does not make a request "cookie authenticated".
 */
export function hasSessionCookies(request: RequestLike): boolean {
  const cookies = parseCookieHeader(readHeader(request, "cookie"));

  return (
    cookies.has(AUTH_ACCESS_COOKIE_NAME) || cookies.has(AUTH_REFRESH_COOKIE_NAME)
  );
}

export interface AuthCookieSpec {
  accessToken: string;
  accessMaxAgeSeconds: number;
  refreshToken: string;
  refreshMaxAgeSeconds: number;
  csrfToken: string;
  csrfMaxAgeSeconds: number;
  secure: boolean;
  sameSite: AuthCookieSameSite;
  domain: string | null;
}

/**
 * Builds the full `Set-Cookie` list for a web sign-in or rotation.
 *
 * `rememberMe = false` produces a session-scoped refresh cookie: the browser
 * drops it when the window closes, while the server-side token keeps its own
 * (shorter) expiry. The access and CSRF cookies always carry a `Max-Age`,
 * because they are replaced by the next rotation anyway.
 */
export function buildAuthSetCookies(
  spec: AuthCookieSpec,
  rememberMe: boolean,
): string[] {
  const shared = {
    secure: spec.secure,
    sameSite: spec.sameSite,
    domain: spec.domain,
  };

  return [
    serializeCookie({
      name: AUTH_ACCESS_COOKIE_NAME,
      value: spec.accessToken,
      path: AUTH_ACCESS_COOKIE_PATH,
      maxAgeSeconds: spec.accessMaxAgeSeconds,
      httpOnly: true,
      ...shared,
    }),
    serializeCookie({
      name: AUTH_REFRESH_COOKIE_NAME,
      value: spec.refreshToken,
      path: AUTH_REFRESH_COOKIE_PATH,
      maxAgeSeconds: rememberMe ? spec.refreshMaxAgeSeconds : null,
      httpOnly: true,
      ...shared,
    }),
    serializeCookie({
      name: AUTH_CSRF_COOKIE_NAME,
      value: spec.csrfToken,
      path: AUTH_CSRF_COOKIE_PATH,
      maxAgeSeconds: spec.csrfMaxAgeSeconds,
      httpOnly: false,
      ...shared,
    }),
  ];
}

/**
 * Builds the `Set-Cookie` list that clears every auth cookie. The refresh
 * cookie is cleared on the same narrow path it was issued on, otherwise the
 * browser keeps sending it.
 */
export function buildAuthClearCookies(policy: {
  secure: boolean;
  sameSite: AuthCookieSameSite;
  domain: string | null;
}): string[] {
  return [
    serializeClearedCookie({
      name: AUTH_ACCESS_COOKIE_NAME,
      path: AUTH_ACCESS_COOKIE_PATH,
      httpOnly: true,
      ...policy,
    }),
    serializeClearedCookie({
      name: AUTH_REFRESH_COOKIE_NAME,
      path: AUTH_REFRESH_COOKIE_PATH,
      httpOnly: true,
      ...policy,
    }),
    serializeClearedCookie({
      name: AUTH_CSRF_COOKIE_NAME,
      path: AUTH_CSRF_COOKIE_PATH,
      httpOnly: false,
      ...policy,
    }),
  ];
}
