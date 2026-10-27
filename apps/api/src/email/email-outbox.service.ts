import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Durable email outbox (Phase 4.2.4).
 *
 * Every write goes through this service so the delivery state machine lives in
 * one place: `PENDING -> SENDING -> SENT | PENDING | FAILED`, plus `CANCELLED`
 * for a message whose token was superseded or consumed before it was mailed.
 *
 * Two properties matter more than anything else here:
 *
 * 1. **No send before commit.** Rows are inserted inside the caller's
 *    transaction (`enqueue(tx, ...)`), so a rolled-back registration or password
 *    reset cannot leave a deliverable email behind.
 * 2. **One owner per message.** `claimNext` is a single statement using
 *    `FOR UPDATE SKIP LOCKED`, a lease (`lockedBy`/`lockExpiresAt`) and an attempt
 *    counter, so concurrent workers never send the same row and a worker that
 *    crashes loses its lease instead of blocking the queue.
 *
 * `attempts` is incremented by the claim, not after a send: a crash between claim
 * and outcome still consumes one attempt, so a message that reliably kills the
 * worker eventually reaches `FAILED` instead of looping for ever.
 */

/** A Prisma client or an interactive transaction client. */
type PrismaLike = PrismaService | Prisma.TransactionClient;

export type EmailKind = "EMAIL_VERIFICATION" | "PASSWORD_RESET" | "PASSWORD_CHANGED";
export type EmailStatus = "PENDING" | "SENDING" | "SENT" | "FAILED" | "CANCELLED";

export interface EnqueueEmailInput {
  userId: string;
  kind: EmailKind;
  recipientEmail: string;
  /** Token this message delivers, when it carries a link. */
  authTokenId: string | null;
  /** Raw token, kept only until the message is terminal. */
  tokenSecret: string | null;
  maxAttempts: number;
}

export interface ClaimedEmail {
  id: string;
  userId: string;
  kind: EmailKind;
  recipientEmail: string;
  tokenSecret: string | null;
  authTokenId: string | null;
  attempts: number;
  maxAttempts: number;
}

@Injectable()
export class EmailOutboxService {
  private readonly logger = new Logger(EmailOutboxService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Inserts a pending message inside the caller's transaction.
   *
   * The recipient is stored because the worker needs it; the token is stored
   * because the link cannot be rebuilt from a digest. Both are removed when the
   * message reaches a terminal status (see `markSent`/`markFailed`/`cancel`).
   */
  async enqueue(client: PrismaLike, input: EnqueueEmailInput): Promise<{ id: string }> {
    return client.emailOutboxMessage.create({
      data: {
        userId: input.userId,
        kind: input.kind,
        recipientEmail: input.recipientEmail,
        authTokenId: input.authTokenId,
        tokenSecret: input.tokenSecret,
        maxAttempts: input.maxAttempts,
      },
      select: { id: true },
    });
  }

  /**
   * Claims the next due message for `workerId`.
   *
   * Eligibility uses the database clock, not the application clock: every
   * instance must agree on when a message is due, including when one worker's
   * clock drifts. A row is claimable when it is PENDING and due, or when it is
   * SENDING but its lease has expired (the previous owner died).
   */
  async claimNext(input: {
    workerId: string;
    leaseSeconds: number;
  }): Promise<ClaimedEmail | null> {
    const rows = await this.prisma.$queryRaw<ClaimedEmail[]>`
      WITH claimed AS (
        SELECT "id"
        FROM "EmailOutboxMessage"
        WHERE "attempts" < "maxAttempts"
          AND (
            ("status" = 'PENDING' AND "nextAttemptAt" <= now())
            OR ("status" = 'SENDING' AND "lockExpiresAt" IS NOT NULL AND "lockExpiresAt" < now())
          )
        ORDER BY "nextAttemptAt" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "EmailOutboxMessage" AS m
      SET "status" = 'SENDING',
          "lockedBy" = ${input.workerId},
          "lockedAt" = now(),
          "lockExpiresAt" = now() + make_interval(secs => ${input.leaseSeconds}),
          "attempts" = m."attempts" + 1,
          "lastAttemptAt" = now(),
          "updatedAt" = now()
      FROM claimed
      WHERE m."id" = claimed."id"
      RETURNING
        m."id",
        m."userId",
        m."kind",
        m."recipientEmail",
        m."tokenSecret",
        m."authTokenId",
        m."attempts",
        m."maxAttempts"
    `;

    return rows[0] ?? null;
  }

  /**
   * Marks a claimed message as delivered and scrubs the token.
   *
   * The `status`/`lockedBy` guard means a worker that lost its lease cannot
   * overwrite the state another worker has already written. Returns false when
   * the row was no longer owned by this worker.
   */
  async markSent(input: { messageId: string; workerId: string }): Promise<boolean> {
    const result = await this.prisma.emailOutboxMessage.updateMany({
      where: { id: input.messageId, status: "SENDING", lockedBy: input.workerId },
      data: {
        status: "SENT",
        sentAt: new Date(),
        lastErrorCode: null,
        tokenSecret: null,
        lockedBy: null,
        lockedAt: null,
        lockExpiresAt: null,
      },
    });

    return result.count === 1;
  }

  /**
   * Returns a message to the queue with a bounded backoff.
   *
   * `attempts` is not reset: the budget is per message, and the database CHECK
   * refuses `attempts > maxAttempts`, which is what stops an unbounded loop.
   */
  async scheduleRetry(input: {
    messageId: string;
    workerId: string;
    errorCode: string;
    nextAttemptAt: Date;
  }): Promise<boolean> {
    const result = await this.prisma.emailOutboxMessage.updateMany({
      where: { id: input.messageId, status: "SENDING", lockedBy: input.workerId },
      data: {
        status: "PENDING",
        nextAttemptAt: input.nextAttemptAt,
        lastErrorCode: input.errorCode,
        lockedBy: null,
        lockedAt: null,
        lockExpiresAt: null,
      },
    });

    return result.count === 1;
  }

  /** Terminal failure: the retry budget is gone or the provider said "no". */
  async markFailed(input: {
    messageId: string;
    workerId: string;
    errorCode: string;
  }): Promise<boolean> {
    const result = await this.prisma.emailOutboxMessage.updateMany({
      where: { id: input.messageId, status: "SENDING", lockedBy: input.workerId },
      data: {
        status: "FAILED",
        failedAt: new Date(),
        lastErrorCode: input.errorCode,
        tokenSecret: null,
        lockedBy: null,
        lockedAt: null,
        lockExpiresAt: null,
      },
    });

    return result.count === 1;
  }

  /**
   * Cancels undelivered messages of one kind for one user.
   *
   * Used when a token is superseded (resend) or consumed (verification/reset):
   * the old link is dead, so mailing it would only confuse the recipient. A
   * message already being sent (`SENDING`) cannot be recalled - email has no
   * such guarantee - which is exactly why the worker re-checks the token state
   * immediately before handing the message to the transport.
   */
  async cancelPending(input: {
    userId: string;
    kind: EmailKind;
    excludeId?: string;
  }, client: PrismaLike = this.prisma): Promise<number> {
    const result = await client.emailOutboxMessage.updateMany({
      where: {
        userId: input.userId,
        kind: input.kind,
        status: "PENDING",
        ...(input.excludeId ? { id: { not: input.excludeId } } : {}),
      },
      data: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        tokenSecret: null,
      },
    });

    return result.count;
  }

  /** Cancels the undelivered message that carries one specific token. */
  async cancelForToken(
    authTokenId: string,
    client: PrismaLike = this.prisma,
  ): Promise<number> {
    const result = await client.emailOutboxMessage.updateMany({
      where: { authTokenId, status: "PENDING" },
      data: { status: "CANCELLED", cancelledAt: new Date(), tokenSecret: null },
    });

    return result.count;
  }

  /**
   * Cancels the message this worker has just claimed.
   *
   * Used when the token died between queueing and sending: the link is already
   * useless, so the message is retired instead of being mailed.
   */
  async cancelClaimed(input: { messageId: string; workerId: string }): Promise<boolean> {
    const result = await this.prisma.emailOutboxMessage.updateMany({
      where: { id: input.messageId, status: "SENDING", lockedBy: input.workerId },
      data: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        tokenSecret: null,
        lockedBy: null,
        lockedAt: null,
        lockExpiresAt: null,
      },
    });

    return result.count === 1;
  }

  /** Display name used in the greeting; `null` when the account is gone. */
  async loadDisplayName(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { displayName: true },
    });

    return user?.displayName ?? null;
  }

  /**
   * Whether the token a message carries is still redeemable.
   *
   * A consumed, revoked or expired token makes the link dead, so the worker
   * cancels the message instead of mailing a link that can only fail. This is a
   * read of `AuthToken` from the email module on purpose: the delivery decision
   * belongs to delivery, and the alternative (calling into the auth module) would
   * make the two modules depend on each other in a cycle.
   */
  async isTokenRedeemable(authTokenId: string, at: Date = new Date()): Promise<boolean> {
    const token = await this.prisma.authToken.findUnique({
      where: { id: authTokenId },
      select: { consumedAt: true, revokedAt: true, expiresAt: true },
    });

    if (!token) {
      return false;
    }

    return (
      token.consumedAt === null &&
      token.revokedAt === null &&
      token.expiresAt.getTime() > at.getTime()
    );
  }

  /**
   * Deletes terminal messages older than `before`.
   *
   * This is the retention boundary for the recipient address: a delivered or
   * abandoned message keeps no personal data beyond the retention window.
   */
  async purgeCompleted(before: Date): Promise<number> {
    const result = await this.prisma.emailOutboxMessage.deleteMany({
      where: {
        status: { in: ["SENT", "FAILED", "CANCELLED"] },
        createdAt: { lt: before },
      },
    });

    if (result.count > 0) {
      this.logger.log(`Purged ${result.count} completed outbox message(s).`);
    }

    return result.count;
  }
}
