import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_BEARER_SCHEME,
  isRole,
  type Role,
} from "@learnpassport/contracts";
import { ApiException, AUTH_MESSAGES } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { readCookie } from "../common/cookies";
import { readHeader, resolveRequestContext } from "../common/request-context";
import { verifyAccessToken } from "./access-token";
import { AuthConfigService } from "./auth-config.service";
import type { AuthenticatedRequest } from "./authenticated-request";
import { SessionRepositoryService } from "./session-repository.service";

/**
 * Reusable authentication guard for protected routes.
 *
 * A token alone is never enough: the issued token names a session, and the
 * session row decides whether the caller is still signed in. Revocation,
 * suspension, password change (credential version) and absolute expiry are
 * therefore enforced on every request, not just at sign-in.
 *
 * Transport: `Authorization: Bearer <jwt>` for native clients, the `HttpOnly`
 * access cookie for browsers. Bearer takes precedence when both are present; it
 * cannot be used to skip CSRF, because the CSRF guard keys off the presence of
 * session cookies, not off this guard's decision.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(AuthConfigService) private readonly configService: AuthConfigService,
    @Inject(SessionRepositoryService)
    private readonly sessions: SessionRepositoryService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const { requestId } = resolveRequestContext(request, this.hops);
    const config = this.configService.config;

    const { token, transport } = this.readToken(request, requestId);

    const verification = verifyAccessToken(token, {
      issuer: config.accessToken.issuer,
      audience: config.accessToken.audience,
      keyRing: config.accessToken.keyRing,
    });

    if (!verification.ok) {
      throw verification.reason === "EXPIRED"
        ? ApiException.tokenExpired(requestId)
        : ApiException.sessionInvalid(requestId, AUTH_MESSAGES.tokenInvalid);
    }

    const { claims } = verification;
    const session = await this.sessions.loadSessionForAuthentication(claims.sid);

    if (!session || session.userId !== claims.sub) {
      // The token is signed but its session is gone: revoked, deleted or never
      // issued by this database.
      throw ApiException.sessionInvalid(requestId);
    }

    if (session.status === "REVOKED") {
      throw ApiException.sessionInvalid(requestId);
    }

    if (session.status === "EXPIRED" || session.expiresAt.getTime() <= Date.now()) {
      await this.sessions.expireSession(session.id);
      throw ApiException.sessionInvalid(requestId);
    }

    if (session.credentialVersion !== session.user.credentialVersion) {
      // A password change bumped the credential version. Revoke lazily so a
      // stale session cannot be reused if this request is retried.
      await this.sessions.revokeSession({
        sessionId: session.id,
        reason: "PASSWORD_CHANGED",
        at: new Date(),
      });
      throw ApiException.sessionInvalid(requestId);
    }

    if (session.user.status === "DISABLED") {
      throw ApiException.accountDisabled(requestId);
    }

    if (session.user.status === "SUSPENDED") {
      throw ApiException.accountSuspended(requestId);
    }

    if (session.user.status !== "ACTIVE" || !session.user.emailVerifiedAt) {
      throw ApiException.emailNotVerified(requestId);
    }

    request.auth = {
      userId: session.userId,
      sessionId: session.id,
      sessionExpiresAt: session.expiresAt,
      clientType: session.clientType,
      accessTokenId: claims.jti,
      roles: session.user.roles
        .map((assignment) => assignment.role)
        .filter((role): role is Role => isRole(role)),
      transport,
    };

    if (config.activityTouchSeconds > 0) {
      const staleBefore =
        Date.now() - config.activityTouchSeconds * 1_000;

      if (session.lastActivityAt.getTime() < staleBefore) {
        // Best effort: failing to record activity must not fail the request.
        await this.sessions.touchSession(session.id, new Date()).catch(() => undefined);
      }
    }

    return true;
  }

  /**
   * Reads the bearer or cookie token.
   *
   * A present but malformed `Authorization` header fails loudly instead of
   * silently falling back to the cookie, so a broken mobile client is not
   * accidentally authenticated as whoever owns the browser session.
   */
  private readToken(
    request: AuthenticatedRequest,
    requestId: string,
  ): { token: string; transport: "COOKIE" | "BEARER" } {
    const header = readHeader(request, "authorization");

    if (header) {
      const [scheme, ...rest] = header.split(" ");
      const value = rest.join(" ").trim();

      if (
        scheme?.toLowerCase() !== AUTH_BEARER_SCHEME.toLowerCase() ||
        value.length === 0
      ) {
        throw ApiException.authenticationRequired(requestId);
      }

      return { token: value, transport: "BEARER" };
    }

    const cookie = readCookie(request, AUTH_ACCESS_COOKIE_NAME);

    if (!cookie) {
      throw ApiException.authenticationRequired(requestId);
    }

    return { token: cookie, transport: "COOKIE" };
  }
}
