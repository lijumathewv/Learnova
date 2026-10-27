import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  GENERIC_EMAIL_ACCEPTED_MESSAGE,
  parseIdempotencyKey,
  parseResendVerificationRequest,
  parseVerifyEmailRequest,
} from "@learnpassport/contracts";
import { AUTH_MESSAGES, ApiException } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import type { RequestLike } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import { digestEmailToken } from "../email/email-token";
import { AccountEmailService } from "./account-email.service";
import {
  EMAIL_REQUEST_ACCEPTED_STATUS,
  VERIFY_EMAIL_STATUS,
  acceptedBody,
  readAcceptedBody,
  resolveAccountLifecycleContext,
  throwForConsumeOutcome,
  type AccountLifecycleResult,
} from "./account-lifecycle";
import { AuthAuditService } from "./auth-audit.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { AuthTokenRepository } from "./auth-token.repository";
import { RegistrationIdempotencyService } from "./registration-idempotency.service";

const VERIFY_EMAIL_ROUTE = "auth.verify-email";
const RESEND_VERIFICATION_ROUTE = "auth.resend-verification";

/**
 * Email verification (Phase 4.2.4).
 *
 * `POST /auth/verify-email` consumes a single-use EMAIL_VERIFICATION token, marks
 * the address verified and - only for an account that is still
 * `PENDING_VERIFICATION` - activates it. Suspended and disabled accounts keep
 * their status: a verified address is proof of mailbox control, never a
 * reinstatement.
 *
 * What verification does **not** do:
 * - it never creates a guardian link or a guardian-consent record;
 * - it never changes teacher verification or approval (`NOT_SUBMITTED` /
 *   `NOT_APPROVED` stay as they are, so a teacher still cannot be booked);
 * - it never opens a session or returns a token, so a clicked link cannot sign
 *   someone in.
 *
 * `POST /auth/resend-verification` always answers 202 with the same generic body,
 * whether the address is unknown, already verified or ineligible, so it cannot be
 * used to enumerate accounts. A new link supersedes the previous token.
 *
 * Rate-limit rejections deliberately write no audit row: the counter is already
 * shared across instances, and letting blocked requests write rows would turn the
 * audit table into a write-amplification target. State changes are always audited.
 */
@Injectable()
export class VerificationService {
  private readonly logger = new Logger(VerificationService.name);
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthTokenRepository) private readonly tokens: AuthTokenRepository,
    @Inject(AccountEmailService) private readonly accountEmail: AccountEmailService,
    @Inject(AuthRateLimitService) private readonly rateLimit: AuthRateLimitService,
    @Inject(AuthAuditService) private readonly audit: AuthAuditService,
    @Inject(RegistrationIdempotencyService)
    private readonly idempotency: RegistrationIdempotencyService,
  ) {}

  async verifyEmail(body: unknown, request: RequestLike): Promise<AccountLifecycleResult> {
    const context = resolveAccountLifecycleContext(request, this.hops);

    // 1. Throttles run before any database work, so guessing a token costs the
    //    attacker a store round trip and nothing else.
    await this.rateLimit.consumeVerifyIp({
      clientIp: context.clientIp,
      requestId: context.requestId,
    });

    const parsed = parseVerifyEmailRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    await this.rateLimit.consumeVerifyToken({
      token: parsed.value.token,
      requestId: context.requestId,
    });

    // 2. The route registry marks this mutation `idempotency: REQUIRED`.
    const key = parseIdempotencyKey(context.idempotencyKey ?? undefined);

    if (!key.ok) {
      throw ApiException.validation(context.requestId, key.errors);
    }

    const tokenHash = digestEmailToken(parsed.value.token);
    const successBody = acceptedBody(AUTH_MESSAGES.emailVerified);

    const reservation = await this.idempotency.reserve({
      scope: VERIFY_EMAIL_ROUTE,
      key: key.value,
      // The token digest, not the token: the fingerprint is persisted.
      requestHash: this.idempotency.fingerprint(VERIFY_EMAIL_ROUTE, { tokenHash }),
    });

    if (reservation.status === "REPLAY") {
      return {
        status: reservation.responseStatus ?? VERIFY_EMAIL_STATUS,
        body: readAcceptedBody(reservation.responseBody, context.requestId),
      };
    }

    if (reservation.status === "REUSED") {
      throw ApiException.idempotencyConflict(context.requestId, "REUSED");
    }

    if (reservation.status === "IN_PROGRESS") {
      throw ApiException.idempotencyConflict(context.requestId, "IN_PROGRESS");
    }

    try {
      await this.prisma.$transaction(
        async (tx) => {
          const consumed = await this.tokens.consume(tx, {
            tokenHash,
            purpose: "EMAIL_VERIFICATION",
          });

          if (consumed.status !== "CONSUMED") {
            throwForConsumeOutcome(consumed, context.requestId);
          }

          const user = await tx.user.findUnique({
            where: { id: consumed.userId },
            select: { id: true, status: true, emailVerifiedAt: true },
          });

          if (!user) {
            // The account was removed between queueing and consumption.
            throw ApiException.emailLinkInvalid(context.requestId);
          }

          // Only an unverified pending account becomes ACTIVE. A suspended or
          // disabled account records the verification and keeps its status.
          const activated =
            user.status === "PENDING_VERIFICATION" && user.emailVerifiedAt === null;
          const now = new Date();

          await tx.user.update({
            where: { id: user.id },
            data: {
              emailVerifiedAt: user.emailVerifiedAt ?? now,
              ...(activated ? { status: "ACTIVE" as const } : {}),
            },
          });

          // Any other verification mail for this account is now pointless.
          await this.accountEmail.cancelPendingVerification(user.id, tx);

          await this.audit.recordInTransaction(tx, {
            action: "EMAIL_VERIFIED",
            subjectUserId: user.id,
            requestId: context.requestId,
            clientIp: context.clientIp,
            routeId: VERIFY_EMAIL_ROUTE,
            metadata: {
              accountStatus: activated ? "ACTIVE" : user.status,
              previousStatus: user.status,
              activated,
            },
          });

          await this.idempotency.completeInTransaction(
            tx,
            reservation.recordId,
            VERIFY_EMAIL_STATUS,
            { accepted: true, message: successBody.message },
          );
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
    } catch (error) {
      // The attempt did not commit: free the key so the client can retry.
      await this.idempotency.release(reservation.recordId);

      if (error instanceof ApiException) {
        throw error;
      }

      this.logger.error(
        `Email verification failed requestId=${context.requestId}: ${
          error instanceof Error ? error.name : "unknown error"
        }`,
      );
      throw ApiException.internal(context.requestId);
    }

    return { status: VERIFY_EMAIL_STATUS, body: successBody };
  }

  async resendVerification(
    body: unknown,
    request: RequestLike,
  ): Promise<AccountLifecycleResult> {
    const context = resolveAccountLifecycleContext(request, this.hops);

    await this.rateLimit.consumeResendIp({
      clientIp: context.clientIp,
      requestId: context.requestId,
    });

    const parsed = parseResendVerificationRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    await this.rateLimit.consumeResendAccount({
      normalizedEmail: parsed.value.normalizedEmail,
      requestId: context.requestId,
    });

    // One body for every outcome: unknown address, already verified, suspended
    // and successfully queued are indistinguishable.
    const generic = acceptedBody(GENERIC_EMAIL_ACCEPTED_MESSAGE);

    const user = await this.prisma.user.findUnique({
      where: { normalizedEmail: parsed.value.normalizedEmail },
      select: { id: true, email: true, status: true, emailVerifiedAt: true },
    });

    // A new link only helps an account that is still waiting for verification.
    // Suspended and disabled accounts are excluded: verification must never look
    // like a route back into a blocked account.
    const eligible =
      user !== null &&
      user.emailVerifiedAt === null &&
      user.status === "PENDING_VERIFICATION";

    if (!eligible) {
      return { status: EMAIL_REQUEST_ACCEPTED_STATUS, body: generic };
    }

    try {
      await this.prisma.$transaction(
        async (tx) => {
          await this.accountEmail.queueVerificationEmail(tx, {
            userId: user.id,
            recipientEmail: user.email,
          });

          await this.audit.recordInTransaction(tx, {
            action: "EMAIL_VERIFICATION_RESENT",
            subjectUserId: user.id,
            requestId: context.requestId,
            clientIp: context.clientIp,
            routeId: RESEND_VERIFICATION_ROUTE,
            metadata: {
              accountStatus: user.status,
              ttlSeconds: this.accountEmail.verificationTtlSeconds,
            },
          });
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
    } catch (error) {
      // Returning an error here would turn a queueing failure into an
      // account-existence oracle. The caller keeps the generic acknowledgement and
      // operators get the log line they need to investigate.
      this.logger.error(
        `Verification email could not be queued requestId=${context.requestId}: ${
          error instanceof Error ? error.name : "unknown error"
        }`,
      );
    }

    return { status: EMAIL_REQUEST_ACCEPTED_STATUS, body: generic };
  }
}
