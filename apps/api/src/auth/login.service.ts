import { Inject, Injectable } from "@nestjs/common";
import {
  parseLoginRequest,
  serializeSessionSummary,
  type LoginResponse,
  type MobileTokenPair,
  type SessionClientType,
  type SessionSummary,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import {
  readHeader,
  resolveRequestContext,
  type RequestLike,
} from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import { signAccessToken } from "./access-token";
import { AuthAuditService } from "./auth-audit.service";
import { AuthConfigService } from "./auth-config.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { AuthUserService } from "./auth-user.service";
import { PasswordService } from "./password.service";
import { createRefreshToken, digestRefreshToken } from "./refresh-token";
import { SessionRepositoryService } from "./session-repository.service";
import { truncateToSession } from "./session-lifetime";

/**
 * A session issued by login or rotation.
 *
 * `cookies: null` for a MOBILE client: the token pair is returned in the body
 * and no cookie is written. The CSRF value is added by `AuthCookieService`,
 * which can reuse the caller's existing value.
 */
export interface IssuedSession {
  accessToken: string;
  accessExpiresAt: Date;
  refreshToken: string;
  refreshExpiresAt: Date;
  rememberMe: boolean;
  clientType: SessionClientType;
}

export interface LoginResult {
  status: number;
  body: LoginResponse;
  cookies: IssuedSession | null;
}

const MAX_USER_AGENT_LENGTH = 256;
const MAX_DEVICE_LABEL_LENGTH = 64;
const DEVICE_LABEL_PATTERN = /^[\w .:-]{1,64}$/u;

/**
 * Sign-in.
 *
 * Ordering is deliberate:
 * 1. validate the body against the shared contract;
 * 2. consume the IP and account throttle buckets (fail closed);
 * 3. look the account up and verify the password, spending the same Argon2id
 *    work whether or not the address exists;
 * 4. only then reveal an account-state reason, because the caller has already
 *    proven they own the password;
 * 5. open the session and write `LOGIN_SUCCEEDED` in one transaction.
 *
 * A failed attempt never creates a session or a token.
 */
@Injectable()
export class LoginService {
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(AuthAuditService) private readonly audit: AuthAuditService,
    @Inject(AuthRateLimitService) private readonly rateLimit: AuthRateLimitService,
    @Inject(AuthConfigService) private readonly configService: AuthConfigService,
    @Inject(SessionRepositoryService)
    private readonly sessions: SessionRepositoryService,
    @Inject(AuthUserService) private readonly users: AuthUserService,
  ) {}

  async login(body: unknown, request: RequestLike): Promise<LoginResult> {
    const { requestId, clientIp } = resolveRequestContext(request, this.hops);
    const parsed = parseLoginRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(requestId, parsed.errors);
    }

    const attempt = parsed.value;
    const config = this.configService.config;

    await this.throttle(requestId, clientIp, attempt.normalizedEmail, attempt.clientType);

    const account = await this.prisma.user.findUnique({
      where: { normalizedEmail: attempt.normalizedEmail },
      select: {
        id: true,
        status: true,
        emailVerifiedAt: true,
        credential: { select: { passwordHash: true, version: true } },
      },
    });

    if (!account?.credential) {
      // Same work as a real verification, so timing does not reveal existence.
      await this.passwords.verifyAgainstDummy(attempt.password);

      await this.auditFailed(requestId, clientIp, attempt.clientType, {
        reason: "UNKNOWN_ACCOUNT",
      });

      throw ApiException.invalidCredentials(requestId);
    }

    const passwordMatches = await this.passwords.verifyPassword(
      account.credential.passwordHash,
      attempt.password,
    );

    if (!passwordMatches) {
      await this.auditFailed(requestId, clientIp, attempt.clientType, {
        reason: "INVALID_PASSWORD",
        subjectUserId: account.id,
      });

      throw ApiException.invalidCredentials(requestId);
    }

    assertAccountEligible(account.status, account.emailVerifiedAt, requestId);

    const user = await this.users.loadPublicUser(account.id);

    if (!user) {
      // The account disappeared between the two reads; treat it as a failure
      // rather than issuing a session for a row that no longer exists.
      throw ApiException.invalidCredentials(requestId);
    }

    const now = new Date();
    const credentialVersion = account.credential.version;
    const sessionExpiresAt = new Date(now.getTime() + config.sessionTtlSeconds * 1_000);
    const refreshToken = createRefreshToken();
    const refreshExpiresAt = truncateToSession(
      new Date(now.getTime() + config.refreshTokenTtlSeconds * 1_000),
      sessionExpiresAt,
    );
    const deviceLabel = attempt.clientType === "MOBILE" ? readDeviceLabel(request) : null;
    const userAgent = readUserAgent(request);

    const session = await this.prisma.$transaction(async (tx) => {
      const created = await this.sessions.createSession(tx, {
        userId: account.id,
        clientType: attempt.clientType,
        credentialVersion,
        expiresAt: sessionExpiresAt,
        deviceLabel,
        userAgent,
        ipHash: this.audit.hashClientIp(clientIp),
        createdAt: now,
      });

      await this.sessions.createRefreshToken(tx, {
        sessionId: created.id,
        tokenHash: digestRefreshToken(refreshToken),
        expiresAt: refreshExpiresAt,
        issuedAt: now,
      });

      await this.audit.recordInTransaction(tx, {
        action: "LOGIN_SUCCEEDED",
        subjectUserId: account.id,
        clientType: attempt.clientType,
        requestId,
        clientIp,
        metadata: {
          accessTokenTtlSeconds: config.accessToken.ttlSeconds,
          sessionTtlSeconds: config.sessionTtlSeconds,
        },
      });

      return created;
    });

    const signed = signAccessToken({
      userId: account.id,
      sessionId: session.id,
      issuer: config.accessToken.issuer,
      audience: config.accessToken.audience,
      ttlSeconds: config.accessToken.ttlSeconds,
      keyRing: config.accessToken.keyRing,
      now: now.getTime(),
    });

    const summary: SessionSummary = serializeSessionSummary({
      id: session.id,
      clientType: attempt.clientType,
      status: "ACTIVE",
      createdAt: session.createdAt,
      lastActivityAt: now,
      expiresAt: session.expiresAt,
      revokedAt: null,
      deviceLabel,
      userAgent,
    });

    const tokens: MobileTokenPair | undefined =
      attempt.clientType === "MOBILE"
        ? {
            accessToken: signed.token,
            accessTokenExpiresAt: signed.expiresAt.toISOString(),
            refreshToken,
            refreshTokenExpiresAt: refreshExpiresAt.toISOString(),
          }
        : undefined;

    return {
      status: 200,
      body: tokens ? { user, session: summary, tokens } : { user, session: summary },
      cookies:
        attempt.clientType === "WEB"
          ? {
              accessToken: signed.token,
              accessExpiresAt: signed.expiresAt,
              refreshToken,
              refreshExpiresAt,
              rememberMe: attempt.rememberMe,
              clientType: attempt.clientType,
            }
          : null,
    };
  }

  /**
   * Consumes the two login buckets.
   *
   * A bucket that has just been exhausted is recorded once per window instead of
   * once per blocked request, so an attack cannot amplify into audit writes. The
   * scope is recorded in the audit trail only: the client sees a plain 429.
   */
  private async throttle(
    requestId: string,
    clientIp: string,
    normalizedEmail: string,
    clientType: SessionClientType,
  ): Promise<void> {
    const ipBucket = await this.rateLimit.consumeLoginIp({ clientIp, requestId });

    const accountBucket = await this.rateLimit.consumeLoginAccount({
      normalizedEmail,
      requestId,
    });

    for (const bucket of [ipBucket, accountBucket]) {
      if (bucket.quotaExhausted) {
        await this.auditFailed(requestId, clientIp, clientType, {
          reason: "RATE_LIMITED",
          throttleScope: bucket.scope,
        });
      }
    }
  }

  private async auditFailed(
    requestId: string,
    clientIp: string,
    clientType: SessionClientType,
    options: {
      reason: string;
      subjectUserId?: string;
      throttleScope?: string;
    },
  ): Promise<void> {
    await this.audit.recordBestEffort({
      action: "LOGIN_FAILED",
      requestId,
      clientIp,
      clientType,
      routeId: "auth.login",
      subjectUserId: options.subjectUserId ?? null,
      reason: options.reason,
      throttleScope: options.throttleScope,
    });
  }
}

/**
 * Account-state gate, applied only after a correct password.
 *
 * Teacher approval is intentionally not checked here: an unapproved teacher may
 * sign in and complete their profile, they simply cannot be booked until an
 * administrator approves them (see IDENTITY_ARCHITECTURE.md section 9).
 */
function assertAccountEligible(
  status: "PENDING_VERIFICATION" | "ACTIVE" | "SUSPENDED" | "DISABLED",
  emailVerifiedAt: Date | null,
  requestId: string,
): void {
  if (status === "DISABLED") {
    throw ApiException.accountDisabled(requestId);
  }

  if (status === "SUSPENDED") {
    throw ApiException.accountSuspended(requestId);
  }

  if (status !== "ACTIVE" || !emailVerifiedAt) {
    // Never activate silently: verification is a separate, token-backed step.
    throw ApiException.emailNotVerified(requestId);
  }
}

function readUserAgent(request: RequestLike): string | null {
  const value = readHeader(request, "user-agent");

  return value ? value.slice(0, MAX_USER_AGENT_LENGTH) : null;
}

/**
 * Optional `x-device-label` for MOBILE sessions (for example "Pixel 7").
 *
 * It is a display hint, not an identifier, so anything that is not a short
 * identifier is dropped instead of being stored.
 */
function readDeviceLabel(request: RequestLike): string | null {
  const value = readHeader(request, "x-device-label");

  if (!value || value.length > MAX_DEVICE_LABEL_LENGTH) {
    return null;
  }

  return DEVICE_LABEL_PATTERN.test(value) ? value : null;
}
