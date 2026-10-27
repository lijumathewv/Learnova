import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { sanitizeAuditMetadata } from "../common/audit-metadata";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Audit trail for email delivery (Phase 4.2.4).
 *
 * Deliberately narrow: only permanent delivery failures are recorded. A success
 * is already visible in the outbox row, and auditing every retry would let a
 * provider outage amplify into thousands of audit rows.
 *
 * The row carries no recipient address, no subject, no link and no token: the
 * metadata allowlist accepts a short kind/code/attempt triple and nothing else.
 * `requestId` is null because a worker is not handling a request, and the
 * message id becomes the resource so an operator can join the row to the outbox.
 */
@Injectable()
export class EmailAuditService {
  private readonly logger = new Logger(EmailAuditService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Never throws: a failure has already been handled by the outbox, and losing
   * the audit row must not abort the worker's batch.
   */
  async recordDeliveryFailure(event: {
    userId: string;
    messageId: string;
    kind: string;
    errorCode: string;
    attempts: number;
    maxAttempts: number;
    transport: string;
  }): Promise<void> {
    const metadata = sanitizeAuditMetadata(
      {
        kind: event.kind,
        errorCode: event.errorCode,
        attempts: event.attempts,
        maxAttempts: event.maxAttempts,
        transport: event.transport,
      },
      ALLOWED_METADATA_KEYS,
    );

    try {
      await this.prisma.auditEvent.create({
        data: {
          action: "EMAIL_DELIVERY_FAILED",
          actorUserId: null,
          subjectUserId: event.userId,
          // The database CHECK requires both or neither.
          resourceType: "EmailOutboxMessage",
          resourceId: event.messageId,
          requestId: null,
          ipHash: null,
          metadata: metadata as Prisma.InputJsonObject | undefined,
        },
      });
    } catch (error) {
      this.logger.error(
        `Audit write failed action=EMAIL_DELIVERY_FAILED messageId=${event.messageId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }
}

/** Short, allowlisted metadata keys for a delivery failure. */
const ALLOWED_METADATA_KEYS: ReadonlySet<string> = new Set([
  "kind",
  "errorCode",
  "attempts",
  "maxAttempts",
  "transport",
]);
