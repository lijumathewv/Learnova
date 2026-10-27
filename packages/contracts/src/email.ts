/**
 * Links the API mails to a user (Phase 4.2.4).
 *
 * The API and the web application must agree on the two routes and on the query
 * parameter name, because a token delivered to the wrong path is a dead link.
 * Keeping that agreement here means a route rename breaks the build instead of
 * silently bouncing every verification email.
 *
 * Rules enforced by `buildEmailLink`:
 * - the path must be one of the published routes;
 * - the token is percent-encoded, so no shell/browser character can split it;
 * - the link never carries an email address, a user id or a display name - the
 *   token is the only identifier, and it is single use.
 */

export const WEB_AUTH_EMAIL_PATHS = Object.freeze({
  verifyEmail: "/verify-email",
  resetPassword: "/reset-password",
});

export type WebAuthEmailRoute = keyof typeof WEB_AUTH_EMAIL_PATHS;

/** Query parameter the web pages read (`readResetToken`). */
export const EMAIL_TOKEN_QUERY_PARAM = "token";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,512}$/;

export class EmailLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailLinkError";
  }
}

/**
 * Builds an absolute link like `https://app.learnova.example/verify-email?token=...`.
 *
 * `baseUrl` is deployment configuration (`LEARNOVA_WEB_URL`), never user input.
 * A trailing slash is tolerated; anything else that is not an absolute URL is
 * refused, because a relative or malformed link would be unusable in an email
 * client and a `javascript:`-style value would be dangerous.
 */
export function buildEmailLink(
  baseUrl: string,
  route: WebAuthEmailRoute,
  token: string,
): string {
  const trimmedBase = baseUrl.trim();

  if (!/^https?:\/\/[^/\s]+/i.test(trimmedBase)) {
    throw new EmailLinkError("Email links need an absolute http(s) base URL.");
  }

  if (!TOKEN_PATTERN.test(token)) {
    throw new EmailLinkError("Email link tokens must be opaque base64url values.");
  }

  const path = WEB_AUTH_EMAIL_PATHS[route];

  if (!path) {
    throw new EmailLinkError(`Unknown email link route: ${String(route)}`);
  }

  return `${trimmedBase.replace(/\/+$/, "")}${path}?${EMAIL_TOKEN_QUERY_PARAM}=${encodeURIComponent(token)}`;
}
