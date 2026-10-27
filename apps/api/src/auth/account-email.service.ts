import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AuthTokenPurpose } from "@learnpassport/contracts";
import type { EmailConfig } from "../common/email-config";
import { resolveEmailConfig } from "../common/email-config";
import { EmailOutboxService } from "../email/email-outbox.service";
import { createEmailToken, digestEmailToken } from "../email/email-token";
import { AuthTokenRepository } from "./auth-token.repository";

/**
 * Issues the token + outbox row for an account email (Phase 4.2.4).
 *
 * This is the seam between the two modules: the auth module decides *who* gets a
 * link and for *what purpose*, the email module knows *how* a message is stored
 * and delivered. Neither talks to the other's tables: tokens are created through
 * `AuthTokenRepository`, messages through `EmailOutboxService`.
 *
 * Every method takes a transaction client, so the token, the outbox row and the
 * audit event of the calling flow commit together. That is what makes "no email
 * before commit" true rather than best-effort.
 *
 * Superseding rule: issuing a token for a purpose revokes the previous active
 * token of that purpose and cancels its undelivered message, so a user who clicks
 * "resend" cannot end up with two working links and an old inbox copy.
 */
@Injectable()
export class AccountEmailService {
  private readonly config: EmailConfig;

  constructor(
    @Inject(AuthTokenRepository) private readonly tokens: AuthTokenRepository,
    @Inject(EmailOutboxService) private readonly outbox: EmailOutboxService,
  ) {
    this.config = resolveEmailConfig();
  }

  /** TTL of a verification link, in seconds (default 24 hours). */
  get verificationTtlSeconds(): number {
    return this.config.verificationTtlSeconds;
  }

  /** TTL of a password-reset link, in seconds (default 30 minutes). */
  get passwordResetTtlSeconds(): number {
    return this.config.passwordResetTtlSeconds;
  }

  async queueVerificationEmail(
    tx: Prisma.TransactionClient,
    input: { userId: string; recipientEmail: string },
  ): Promise<{ authTokenId: string; messageId: string }> {
    return this.queueLinkEmail(tx, {
      ...input,
      purpose: "EMAIL_VERIFICATION",
      kind: "EMAIL_VERIFICATION",
      ttlSeconds: this.config.verificationTtlSeconds,
    });
  }

  async queuePasswordResetEmail(
    tx: Prisma.TransactionClient,
    input: { userId: string; recipientEmail: string },
  ): Promise<{ authTokenId: string; messageId: string }> {
    return this.queueLinkEmail(tx, {
      ...input,
      purpose: "PASSWORD_RESET",
      kind: "PASSWORD_RESET",
      ttlSeconds: this.config.passwordResetTtlSeconds,
    });
  }

  /**
   * Queues the "your password changed" notice.
   *
   * Carries no token and no password: it is a security notification, and its only
   * job is to make an unauthorised reset visible to the account owner.
   */
  async queuePasswordChangedNotice(
    tx: Prisma.TransactionClient,
    input: { userId: string; recipientEmail: string },
  ): Promise<{ messageId: string }> {
    const { id } = await this.outbox.enqueue(tx, {
      userId: input.userId,
      kind: "PASSWORD_CHANGED",
      recipientEmail: input.recipientEmail,
      authTokenId: null,
      tokenSecret: null,
      maxAttempts: this.config.outbox.maxAttempts,
    });

    return { messageId: id };
  }

  /** Cancels verification mail that became pointless after a successful verify. */
  async cancelPendingVerification(
    userId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    return this.outbox.cancelPending({ userId, kind: "EMAIL_VERIFICATION" }, tx);
  }

  /** Cancels the undelivered message that carries one consumed token. */
  async cancelMessageForToken(
    authTokenId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    return this.outbox.cancelForToken(authTokenId, tx);
  }

  private async queueLinkEmail(
    tx: Prisma.TransactionClient,
    input: {
      userId: string;
      recipientEmail: string;
      purpose: AuthTokenPurpose;
      kind: "EMAIL_VERIFICATION" | "PASSWORD_RESET";
      ttlSeconds: number;
    },
  ): Promise<{ authTokenId: string; messageId: string }> {
    // Supersede before insert: the partial unique index allows one active token
    // per user and purpose, and an older link must stop working immediately.
    await this.tokens.revokeActive(tx, {
      userId: input.userId,
      purpose: input.purpose,
    });
    await this.outbox.cancelPending({ userId: input.userId, kind: input.kind });

    const rawToken = createEmailToken();
    const token = await this.tokens.issue(tx, {
      userId: input.userId,
      purpose: input.purpose,
      tokenHash: digestEmailToken(rawToken),
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1_000),
    });

    const message = await this.outbox.enqueue(tx, {
      userId: input.userId,
      kind: input.kind,
      recipientEmail: input.recipientEmail,
      authTokenId: token.id,
      // The raw token is stored only so the worker can build the link; it is
      // scrubbed from the row as soon as the message reaches a terminal state.
      tokenSecret: rawToken,
      maxAttempts: this.config.outbox.maxAttempts,
    });

    return { authTokenId: token.id, messageId: message.id };
  }
}
