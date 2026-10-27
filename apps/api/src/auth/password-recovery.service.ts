import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  GENERIC_EMAIL_ACCEPTED_MESSAGE,
  parseForgotPasswordRequest,
  parseIdempotencyKey,
  parseResetPasswordRequest,
} from "@learnpassport/contracts";
import { AUTH_MESSAGES, ApiException } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import type { RequestLike } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import { digestEmailToken } from "../email/email-token";
import { AccountEmailService } from "./account-email.service";
import {
  EMAIL_REQUEST_ACCEPTED_STATUS,
  acceptedBody,
  readAcceptedBody,
  resolveAccountLifecycleContext,
  throwForConsumeOutcome,
  type AccountLifecycleResult,
} from "./account-lifecycle";
import { AuthAuditService } from "./auth-audit.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { AuthTokenRepository } from "./auth-token.repository";
import { PasswordService } from "./password.service";
import { RegistrationIdempotencyService } from "./registration-idempotency.service";
import { SessionRepositoryService } from "./session-repository.service";

const FORGOT_PASSWORD_ROUTE = "auth.forgot-password";
const RESET_PASSWORD_ROUTE = "auth.reset-password";
const RESET_PASSWORD_STATUS = 200;

/**
 * Password recovery (Phase 4.2.4).
 *
 * `POST /auth/forgot-password`
 * - always answers 202 with one generic body for a syntactically valid request,
 *   whether or not the address is registered, so it cannot enumerate accounts;
 * - creates a single-use `PASSWORD_RESET` token (digest stored, 30 minute default
 *   lifetime) only for an eligible account, and queues the mail through the
 *   durable outbox in the same transaction;
 * - does **not** touch sessions: asking for a link must never sign anyone out.
 *
 * `POST /auth/reset-password`
 * - consumes the token atomically, writes a new Argon2id hash, increments
 *   `UserCredential.version` and revokes every active session and refresh token
 *   with the reason `PASSWORD_CHANGED`;
 * - revokes the account's other outstanding reset tokens;
 * - queues a "password changed" security notice (never the password itself);
 * - never signs the user in, so a stolen link cannot become a session;
 * - never changes `User.status`: a suspended account stays suspended, because
 *   account state is not a credential.
 */
@Injectable()
export class PasswordRecoveryService {
  private readonly logger = new Logger(PasswordRecoveryService.name);
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthTokenRepository) private readonly tokens: AuthTokenRepository,
    @Inject(AccountEmailService) private readonly accountEmail: AccountEmailService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(AuthRateLimitService) private readonly rateLimit: AuthRateLimitService,
    @Inject(AuthAuditService) private readonly audit: AuthAuditService,
    @Inject(SessionRepositoryService)
    private readonly sessions: SessionRepositoryService,
    @Inject(RegistrationIdempotencyService)
    private readonly idempotency: RegistrationIdempotencyService,
  ) {}

  async forgotPassword(
    body: unknown,
    request: RequestLike,
  ): Promise<AccountLifecycleResult> {
    const context = resolveAccountLifecycleContext(request, this.hops);

    await this.rateLimit.consumeForgotIp({
      clientIp: context.clientIp,
      requestId: context.requestId,
    });

    const parsed = parseForgotPasswordRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    await this.rateLimit.consumeForgotAccount({
      normalizedEmail: parsed.value.normalizedEmail,
      requestId: context.requestId,
    });

    const generic = acceptedBody(GENERIC_EMAIL_ACCEPTED_MESSAGE);

    const user = await this.prisma.user.findUnique({
      where: { normalizedEmail: parsed.value.normalizedEmail },
      select: {
        id: true,
        email: true,
        status: true,
        credential: { select: { id: true } },
      },
    });

    // Eligibility is decided here and reported nowhere. An account needs a
    // credential to reset, and a disabled account is administratively blocked so
    // it is not mailed. Pending and suspended accounts stay eligible: a reset
    // never changes account status, so it cannot bypass either gate.
    const eligible =
      user !== null && user.credential !== null && user.status !== "DISABLED";

    if (!eligible) {
      return { status: EMAIL_REQUEST_ACCEPTED_STATUS, body: generic };
    }

    try {
      await this.prisma.$transaction(
        async (tx) => {
          await this.accountEmail.queuePasswordResetEmail(tx, {
            userId: user.id,
            recipientEmail: user.email,
          });

          await this.audit.recordInTransaction(tx, {
            action: "PASSWORD_RESET_REQUESTED",
            subjectUserId: user.id,

            requestId: context.requestId,
            clientIp: context.clientIp,
            routeId: FORGOT_PASSWORD_ROUTE,
            metadata: {
              accountStatus: user.status,
              ttlSeconds: this.accountEmail.passwordResetTtlSeconds,
            },
          });
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
    } catch (error) {
      // Same reasoning as resend-verification: an error here would become an
      // account-existence oracle. Log for operators, answer generically.
      this.logger.error(
        `Password reset email could not be queued requestId=${context.requestId}: ${
          error instanceof Error ? error.name : "unknown error"
        }`,
      );
    }

    return { status: EMAIL_REQUEST_ACCEPTED_STATUS, body: generic };
  }

  async resetPassword(
    body: unknown,
    request: RequestLike,
  ): Promise<AccountLifecycleResult> {
    const context = resolveAccountLifecycleContext(request, this.hops);

    await this.rateLimit.consumeResetIp({
      clientIp: context.clientIp,
      requestId: context.requestId,
    });

    // The contract parser is the registration parser, so the password policy
    // cannot drift between sign-up and reset.
    const parsed = parseResetPasswordRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    await this.rateLimit.consumeResetToken({
      token: parsed.value.token,
      requestId: context.requestId,
    });

    const key = parseIdempotencyKey(context.idempotencyKey ?? undefined);

    if (!key.ok) {
      throw ApiException.validation(context.requestId, key.errors);
    }

    const tokenHash = digestEmailToken(parsed.value.token);
    const successBody = acceptedBody(AUTH_MESSAGES.passwordChanged);

    const reservation = await this.idempotency.reserve({
      scope: RESET_PASSWORD_ROUTE,
      key: key.value,
      requestHash: this.idempotency.fingerprint(RESET_PASSWORD_ROUTE, { tokenHash }),
    });

    if (reservation.status === "REPLAY") {
      return {
        status: reservation.responseStatus ?? RESET_PASSWORD_STATUS,
        body: readAcceptedBody(reservation.responseBody, context.requestId),
      };
    }

    if (reservation.status === "REUSED") {
      throw ApiException.idempotencyConflict(context.requestId, "REUSED");
    }

    if (reservation.status === "IN_PROGRESS") {
      throw ApiException.idempotencyConflict(context.requestId, "IN_PROGRESS");
    }

    // Hash before opening the transaction: Argon2id is deliberately slow and must
    // not hold a database connection. An invalid token therefore still costs the
    // same as a valid one, which is part of flattening the timing signal.
    const passwordHash = await this.passwords.hashPassword(
      parsed.value.password,
      context.requestId,
    );

    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          const consumed = await this.tokens.consume(tx, {
            tokenHash,
            purpose: "PASSWORD_RESET",
          });

          if (consumed.status !== "CONSUMED") {
            throwForConsumeOutcome(consumed, context.requestId);
          }

          const user = await tx.user.findUnique({
            where: { id: consumed.userId },
            select: {
              id: true,
              email: true,
              credential: { select: { version: true } },
            },
          });

          if (!user?.credential) {
            throw ApiException.emailLinkInvalid(context.requestId);
          }

          const now = new Date();
          const nextVersion = user.credential.version + 1;

          await tx.userCredential.update({
            where: { userId: user.id },
            data: {
              passwordHash,
              version: { increment: 1 },
              passwordChangedAt: now,
            },
          });

          // Every session dies with the old credential. The version bump already
          // invalidates them in the guard; this makes the revocation immediate and
          // explicit, and kills the refresh tokens too.
          const revokedSessions = await this.sessions.revokeAllSessions(
            { userId: user.id, reason: "PASSWORD_CHANGED", at: now },
            tx,
          );

          // Any other reset link for this account stops working, and the message
          // that carried the token we just consumed is retired.
          await this.tokens.revokeActive(tx, {
            userId: user.id,
            purpose: "PASSWORD_RESET",
          });
          await this.accountEmail.cancelMessageForToken(consumed.tokenId, tx);

          // Security notice only: it carries no password and no token.
          await this.accountEmail.queuePasswordChangedNotice(tx, {
            userId: user.id,
            recipientEmail: user.email,
          });

          await this.audit.recordInTransaction(tx, {
            action: "PASSWORD_RESET_COMPLETED",
            subjectUserId: user.id,

            requestId: context.requestId,
            clientIp: context.clientIp,
            routeId: RESET_PASSWORD_ROUTE,
            // No password, no digest, no token: identifiers and counts only.
            metadata: {
              credentialVersion: nextVersion,
              revokedSessions,
              notificationQueued: true,
            },
          });

          await this.idempotency.completeInTransaction(
            tx,
            reservation.recordId,
            RESET_PASSWORD_STATUS,
            { accepted: true, message: successBody.message },
          );

          return { revokedSessions };
        },
        { timeout: 15_000, maxWait: 5_000 },
      );

      this.logger.log(
        `Password reset completed revokedSessions=${result.revokedSessions} requestId=${context.requestId}`,
      );
    } catch (error) {
      await this.idempotency.release(reservation.recordId);

      if (error instanceof ApiException) {
        throw error;
      }

      this.logger.error(
        `Password reset failed requestId=${context.requestId}: ${
          error instanceof Error ? error.name : "unknown error"
        }`,
      );
      throw ApiException.internal(context.requestId);
    }

    // No cookie, no token, no session: the user must sign in with the new password.
    return { status: RESET_PASSWORD_STATUS, body: successBody };
  }
}
