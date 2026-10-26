/**
 * Helpers for reading authentication-related query parameters.
 *
 * Query values are untrusted input. A reset token is only ever forwarded to the
 * backend, never interpreted or "verified" in the browser.
 */

export interface TokenQueryParams {
  token?: string | string[];
}

export function readResetToken(params: TokenQueryParams): string | undefined {
  const value = Array.isArray(params.token) ? params.token[0] : params.token;

  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();

  return trimmed.length > 0 ? trimmed : undefined;
}
