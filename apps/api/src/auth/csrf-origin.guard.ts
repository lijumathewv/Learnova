import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { AUTH_CSRF_COOKIE_NAME, isCsrfSafeMethod } from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { hasSessionCookies, readCookie } from "../common/cookies";
import { csrfTokensMatch, evaluateOrigin, readCsrfHeader } from "../common/csrf";
import { resolveRequestContext, type RequestLike } from "../common/request-context";
import { AuthConfigService } from "./auth-config.service";

/**
 * CSRF and cross-origin protection for every state-changing request.
 *
 * Registered as a global guard so a future cookie-authenticated mutation cannot
 * forget it. Two checks:
 *
 * 1. `Origin` (or `Referer` as a fallback) must match the configured allowlist
 *    whenever it is present. A cross-site form post or `fetch` therefore fails
 *    even before authentication is considered.
 * 2. A cookie-authenticated unsafe request must also echo the CSRF cookie in
 *    `x-csrf-token`, and must carry an `Origin` at all. Browsers always send one
 *    for unsafe methods; a request without it and with cookies is not a browser
 *    flow and is refused.
 *
 * Native clients send no cookies, so they are unaffected: their bearer token is
 * itself the proof of possession.
 */
@Injectable()
export class CsrfOriginGuard implements CanActivate {
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(AuthConfigService) private readonly configService: AuthConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestLike>();

    if (isCsrfSafeMethod(request.method)) {
      return true;
    }

    const { requestId } = resolveRequestContext(request, this.hops);
    const origin = evaluateOrigin(request, this.configService.config.allowedOrigins);

    if (origin.present && !origin.allowed) {
      throw ApiException.securityCheckFailed(requestId);
    }

    if (!hasSessionCookies(request)) {
      // Bearer-only or anonymous request: nothing ambient to forge.
      return true;
    }

    if (!origin.present) {
      throw ApiException.securityCheckFailed(requestId);
    }

    if (
      !csrfTokensMatch(
        readCookie(request, AUTH_CSRF_COOKIE_NAME),
        readCsrfHeader(request),
      )
    ) {
      throw ApiException.securityCheckFailed(requestId);
    }

    return true;
  }
}
