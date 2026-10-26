import { Inject, Injectable } from "@nestjs/common";
import {
  parseRefreshRequest,
  serializeSessionSummary,
  type MobileTokenPair,
  type RefreshResponse,
  type SessionClientType,
  type SessionSummary,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { resolveRequestContext, type RequestLike } from "../common/request-context";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { signAccessToken } from "./access-token";
import { AuthAuditService } from "./auth-audit.service";
import { AuthConfigService } from "./auth-config.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import {
  createRefreshToken,
  digestRefreshToken,
  isRefreshTokenFormat,
} from "./refresh-token";
import {
  SessionRepositoryService,
  type SessionAuthenticationRecord,
} from "./session-repository.service";
import { truncateToSession } from "./session-lifetime";
import type { IssuedSession } from "./login.service";

export interface RefreshResult {
  status: number;
  body: RefreshResponse;
  cookies: IssuedSession | null;
}

/**
 * Outcome of one rotation attempt.
 *
 * Failures that must persist a state change (reuse detection, expiry, account
 * revocation) are returned as values and rethrown *after* the transaction
 * commits. Throwing inside `$transaction` would roll the revocation back, which
 * is exactly the state an attacker would want.
 */
type RotationOutcome =
  | {
      kind: "ROTATED";
      session: SessionAuthenticationRecord;
      refreshToken: string;
      refreshExpiresAt: Date;
      lastActivityAt: Date;
    }
  | { kind: "CONCURRENT_RETRY" }
  | { kind: "REUSE_DETECTED"; userId: string | null }
  | { kind: "TOKEN_INVALID" }
  | { kind: "TOKEN_EXPIRED" }
  | { kind: "TOKEN_REVOKED" }
  | { kind: "SESSION_INVALID"; userId: string }
  | { kind: "SESSION_EXPIRED"; userId: string }
  | {
      kind: "ACCOUNT_INACTIVE";
      userId: string;
      status: "PENDING_VERIFICATION" | "SUSPENDED" | "DISABLED";
    };

/**
 * Refresh-token rotation.
 *
 * Transport is explicit per client type: a WEB caller is only accepted through
 * the `HttpOnly` cookie, a MOBILE caller only through the request body. A body
 * token on a WEB request is refused rather than tolerated, because tolerating it
 * would let JavaScript bypass the cookie's CSRF protection.
 *
 * Concurrency: the session row is locked with `SELECT ... FOR UPDATE`, the token
 * is re-read after the lock, and consumption is a conditional update. Exactly one
 * request rotates the chain; a replay inside `refreshReuseGraceSeconds` (the same
 * client double-submitting) is answered with 409 and changes nothing, while a
 * replay outside it revokes the whole session as token theft.
 */
@Injectable()
export class RefreshService {
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthAuditService) private readonly audit: AuthAuditService,
    @Inject(AuthRateLimitService) private readonly rateLimit: AuthRateLimitService,
    @Inject(AuthConfigService) private readonly configService: AuthConfigService,
    @Inject(SessionRepositoryService)
    private readonly sessions: SessionRepositoryService,
  ) {}

  async refresh(
    body: unknown,
    input: { request: RequestLike; cookieRefreshToken: string | undefined },
  ): Promise<RefreshResult> {
    const { requestId, clientIp } = resolveRequestContext(input.request, this.hops);
    const parsed = parseRefreshRequest(body ?? {});

    if (!parsed.ok) {
      throw ApiException.validation(requestId, parsed.errors);
    }

    const clientType: SessionClientType = parsed.value.clientType;
    const rawToken = resolveRefreshToken(
      parsed.value.refreshToken,
      input.cookieRefreshToken,
      clientType,
      requestId,
    );

    await this.rateLimit.consumeRefreshIp({ clientIp, requestId });
    await this.rateLimit.consumeRefreshToken({ refreshToken: rawToken, requestId });

    const config = this.configService.config;
    const now = new Date();

    const outcome = await this.prisma.$transaction((tx) =>
      this.rotate(tx, {
        digest: digestRefreshToken(rawToken),
        now,
        requestId,
        clientIp,
        graceMs: config.refreshReuseGraceSeconds * 1_000,
        refreshTtlMs: config.refreshTokenTtlSeconds * 1_000,
      }),
    );

    if (outcome.kind !== "ROTATED") {
      throw this.fail(outcome, requestId);
    }

    const signed = signAccessToken({
      userId: outcome.session.userId,
      sessionId: outcome.session.id,
      issuer: config.accessToken.issuer,
      audience: config.accessToken.audience,
      ttlSeconds: config.accessToken.ttlSeconds,
      keyRing: config.accessToken.keyRing,
      now: now.getTime(),
    });

    const summary: SessionSummary = serializeSessionSummary({
      id: outcome.session.id,
      clientType: outcome.session.clientType,
      status: "ACTIVE",
      createdAt: outcome.session.createdAt,
      lastActivityAt: outcome.lastActivityAt,
      expiresAt: outcome.session.expiresAt,
      revokedAt: null,
      deviceLabel: outcome.session.deviceLabel,
      userAgent: outcome.session.userAgent,
    });

    const tokens: MobileTokenPair | undefined =
      clientType === "MOBILE"
        ? {
            accessToken: signed.token,
            accessTokenExpiresAt: signed.expiresAt.toISOString(),
            refreshToken: outcome.refreshToken,
            refreshTokenExpiresAt: outcome.refreshExpiresAt.toISOString(),
          }
        : undefined;

    return {
      status: 200,
      body: tokens ? { session: summary, tokens } : { session: summary },
      cookies:
        clientType === "WEB"
          ? {
              accessToken: signed.token,
              accessExpiresAt: signed.expiresAt,
              refreshToken: outcome.refreshToken,
              refreshExpiresAt: outcome.refreshExpiresAt,
              // A rotation keeps the browser cookie persistent: the user already
              // chose "remember me" (or not) at sign-in.
              rememberMe: true,
              clientType,
            }
          : null,
    };
  }

  /**
   * The rotation itself, inside one transaction.
   *
   * Every branch that changes state writes the change and its audit row here and
   * returns a value; nothing throws, so the caller can commit before answering.
   */
  private async rotate(
    tx: Prisma.TransactionClient,
    input: {
      digest: string;
      now: Date;
      requestId: string;
      clientIp: string;
      graceMs: number;
      refreshTtlMs: number;
    },
  ): Promise<RotationOutcome> {
    const known = await this.sessions.findRefreshToken(tx, input.digest);

    if (!known) {
      return { kind: "TOKEN_INVALID" };
    }

    // Serialize every rotation of this session, then re-read the token: the
    // request that was waiting sees the state the winner committed.
    await this.sessions.lockSession(tx, known.sessionId);

    const token = await this.sessions.findRefreshToken(tx, input.digest);
    const session = token
      ? await this.sessions.loadSessionInTransaction(tx, token.sessionId)
      : null;

    if (!token || !session) {
      return { kind: "TOKEN_INVALID" };
    }

    if (token.consumedAt) {
      const ageMs = input.now.getTime() - token.consumedAt.getTime();

      if (ageMs <= input.graceMs) {
        // Same client, two in-flight requests: keep the session alive and let it
        // retry with the token the winning request already received.
        return { kind: "CONCURRENT_RETRY" };
      }

      await this.sessions.revokeSession(
        { sessionId: session.id, reason: "TOKEN_REUSE_DETECTED", at: input.now },
        tx,
      );

      await this.audit.recordInTransaction(tx, {
        action: "REFRESH_TOKEN_REUSE_DETECTED",
        subjectUserId: session.userId,
        clientType: session.clientType,
        requestId: input.requestId,
        clientIp: input.clientIp,
        routeId: "auth.refresh",
        reason: "TOKEN_ALREADY_CONSUMED",
        metadata: { reuseGraceApplied: false },
      });

      return { kind: "REUSE_DETECTED", userId: session.userId };
    }

    if (token.revokedAt) {
      return { kind: "TOKEN_REVOKED" };
    }

    if (token.expiresAt.getTime() <= input.now.getTime()) {
      return { kind: "TOKEN_EXPIRED" };
    }

    if (session.status === "REVOKED") {
      return { kind: "SESSION_INVALID", userId: session.userId };
    }

    if (session.status === "EXPIRED") {
      return { kind: "SESSION_EXPIRED", userId: session.userId };
    }

    if (session.expiresAt.getTime() <= input.now.getTime()) {
      // The absolute session lifetime has passed; the token is irrelevant.
      await this.sessions.expireSession(session.id, tx);

      return { kind: "SESSION_EXPIRED", userId: session.userId };
    }

    if (session.credentialVersion !== session.user.credentialVersion) {
      await this.revokeWithinTransaction(tx, session, input, {
        reason: "PASSWORD_CHANGED",
        auditReason: "CREDENTIAL_VERSION_CHANGED",
      });

      return { kind: "SESSION_INVALID", userId: session.userId };
    }

    if (session.user.status !== "ACTIVE" || !session.user.emailVerifiedAt) {
      const status =
        session.user.status === "ACTIVE" ? "PENDING_VERIFICATION" : session.user.status;

      await this.revokeWithinTransaction(tx, session, input, {
        reason: "ADMIN_REVOKED",
        auditReason: "ACCOUNT_NOT_ACTIVE",
      });

      return { kind: "ACCOUNT_INACTIVE", userId: session.userId, status };
    }

    const consumed = await this.sessions.consumeRefreshToken(tx, token.id, input.now);

    if (consumed !== 1) {
      // The conditional update lost a race even though the row was locked.
      return { kind: "CONCURRENT_RETRY" };
    }

    const refreshToken = createRefreshToken();
    const refreshExpiresAt = truncateToSession(
      new Date(input.now.getTime() + input.refreshTtlMs),
      session.expiresAt,
    );

    const successor = await this.sessions.createRefreshToken(tx, {
      sessionId: session.id,
      tokenHash: digestRefreshToken(refreshToken),
      expiresAt: refreshExpiresAt,
      issuedAt: input.now,
    });

    await this.sessions.linkRefreshTokenSuccessor(tx, token.id, successor.id);
    await this.sessions.touchSession(session.id, input.now, tx);

    await this.audit.recordInTransaction(tx, {
      action: "SESSION_REFRESHED",
      subjectUserId: session.userId,
      clientType: session.clientType,
      requestId: input.requestId,
      clientIp: input.clientIp,
      routeId: "auth.refresh",
    });

    return {
      kind: "ROTATED",
      session,
      refreshToken,
      refreshExpiresAt,
      lastActivityAt: input.now,
    };
  }

  private async revokeWithinTransaction(
    tx: Prisma.TransactionClient,
    session: SessionAuthenticationRecord,
    input: { now: Date; requestId: string; clientIp: string },
    options: { reason: "PASSWORD_CHANGED" | "ADMIN_REVOKED"; auditReason: string },
  ): Promise<void> {
    await this.sessions.revokeSession(
      { sessionId: session.id, reason: options.reason, at: input.now },
      tx,
    );

    await this.audit.recordInTransaction(tx, {
      action: "SESSION_REVOKED",
      subjectUserId: session.userId,
      clientType: session.clientType,
      requestId: input.requestId,
      clientIp: input.clientIp,
      routeId: "auth.refresh",
      reason: options.auditReason,
    });
  }

  /**
   * Maps a committed failure to the client-facing error.
   *
   * State-changing failures have already written their audit row inside the
   * transaction; routine ones (expired or unknown token) are not audited so a
   * broken client cannot flood the table.
   */
  private fail(
    outcome: Exclude<RotationOutcome, { kind: "ROTATED" }>,
    requestId: string,
  ): ApiException {
    switch (outcome.kind) {
      case "CONCURRENT_RETRY":
        return ApiException.refreshInProgress(requestId);
      case "REUSE_DETECTED":
        return ApiException.tokenAlreadyConsumed(requestId);
      case "TOKEN_EXPIRED":
        return ApiException.tokenExpired(requestId);
      case "TOKEN_INVALID":
      case "TOKEN_REVOKED":
        return ApiException.tokenInvalid(requestId);
      case "SESSION_INVALID":
      case "SESSION_EXPIRED":
        return ApiException.sessionInvalid(requestId);
      case "ACCOUNT_INACTIVE":
        if (outcome.status === "DISABLED") {
          return ApiException.accountDisabled(requestId);
        }

        return outcome.status === "SUSPENDED"
          ? ApiException.accountSuspended(requestId)
          : ApiException.emailNotVerified(requestId);
    }
  }
}

/**
 * Picks the raw token for the declared client type.
 *
 * A WEB request must not carry a body token: accepting one would give JavaScript
 * a way around the cookie and therefore around the CSRF double submit.
 */
function resolveRefreshToken(
  bodyToken: string | undefined,
  cookieToken: string | undefined,
  clientType: SessionClientType,
  requestId: string,
): string {
  if (clientType === "WEB") {
    if (bodyToken) {
      throw ApiException.validation(requestId, [
        {
          field: "refreshToken",
          message: "Web clients send the HttpOnly refresh cookie, not a body token.",
        },
      ]);
    }

    if (!isRefreshTokenFormat(cookieToken)) {
      throw ApiException.tokenInvalid(requestId);
    }

    return cookieToken;
  }

  if (!isRefreshTokenFormat(bodyToken)) {
    throw ApiException.tokenInvalid(requestId);
  }

  return bodyToken;
}
