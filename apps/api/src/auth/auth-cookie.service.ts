import { Inject, Injectable } from "@nestjs/common";
import { AUTH_CSRF_COOKIE_NAME } from "@learnpassport/contracts";
import { buildAuthClearCookies, buildAuthSetCookies, readCookie } from "../common/cookies";
import { createCsrfToken, isCsrfTokenFormat } from "../common/csrf";
import type { RequestLike } from "../common/request-context";
import { AuthConfigService } from "./auth-config.service";
import type { IssuedSession } from "./login.service";

/** The minimal response surface the cookie writer needs. */
export interface CookieResponse {
  setHeader(name: string, value: string | string[]): unknown;
}

/**
 * Writes and clears the browser authentication cookies.
 *
 * Cookies are only ever set for WEB sessions. A MOBILE login receives its token
 * pair in the body and no cookies at all, so a native client never depends on a
 * browser cookie jar.
 */
@Injectable()
export class AuthCookieService {
  constructor(
    @Inject(AuthConfigService) private readonly configService: AuthConfigService,
  ) {}

  private get policy() {
    return this.configService.config.cookies;
  }

  /** Applies the three auth cookies for a web sign-in or rotation. */
  apply(response: CookieResponse, request: RequestLike, session: IssuedSession): void {
    const now = Date.now();

    response.setHeader(
      "set-cookie",
      buildAuthSetCookies(
        {
          accessToken: session.accessToken,
          accessMaxAgeSeconds: toMaxAgeSeconds(session.accessExpiresAt, now),
          refreshToken: session.refreshToken,
          refreshMaxAgeSeconds: toMaxAgeSeconds(session.refreshExpiresAt, now),
          csrfToken: this.resolveCsrfToken(request),
          csrfMaxAgeSeconds: this.policy.csrfTtlSeconds,
          secure: this.policy.secure,
          sameSite: this.policy.sameSite,
          domain: this.policy.domain,
        },
        session.rememberMe,
      ),
    );
  }


  /**
   * Clears every auth cookie. The attributes must match the ones used when the
   * cookie was set, or the browser keeps the old value.
   */
  clear(response: CookieResponse): void {
    response.setHeader(
      "set-cookie",
      buildAuthClearCookies({
        secure: this.policy.secure,
        sameSite: this.policy.sameSite,
        domain: this.policy.domain,
      }),
    );
  }

  /**
   * Reuses the caller's existing CSRF cookie when it is well formed.
   *
   * Rotating the value on every refresh would break a browser with two open
   * tabs that both hold the value from before the rotation; the token is
   * therefore stable for the life of the cookie and is replaced at sign-in.
   */
  resolveCsrfToken(request: RequestLike): string {
    const existing = readCookie(request, AUTH_CSRF_COOKIE_NAME);

    return isCsrfTokenFormat(existing) ? existing : createCsrfToken();
  }
}

function toMaxAgeSeconds(expiresAt: Date, now: number): number {
  return Math.max(0, Math.floor((expiresAt.getTime() - now) / 1_000));
}
