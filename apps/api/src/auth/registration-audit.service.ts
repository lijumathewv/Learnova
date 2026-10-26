import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PublicRegistrationRole } from "@learnpassport/contracts";
import { resolveAuditConfig, type AuditConfig } from "../common/app-config";
import { sanitizeAuditMetadata } from "../common/audit-metadata";
import { hashIpAddress } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";

export type RegistrationAuditAction =
  | "REGISTRATION_REQUESTED"
  | "REGISTRATION_REJECTED"
  | "REGISTRATION_RATE_LIMITED"
  | "REGISTRATION_DUPLICATE";

export interface RegistrationAuditEvent {
  action: RegistrationAuditAction;
  role: PublicRegistrationRole;
  requestId: string;
  clientIp: string;
  /** The account this event is about, when it is known. */
  subjectUserId?: string | null;
  /** Short, allowlisted reason code such as `DUPLICATE_EMAIL`. */
  reason?: string;
  routeId?: string;
  throttleScope?: string;
  /** Extra allowlisted metadata; anything unknown is dropped by the sanitizer. */
  metadata?: Record<string, unknown>;
}

/**
 * Metadata keys the registration flow may record. Anything else is dropped so a
 * future caller cannot accidentally write an email address, a password, a
 * token or a free-form message into the audit trail.
 */
const ALLOWED_METADATA_KEYS: ReadonlySet<string> = new Set([
  "role",
  "reason",
  "routeId",
  "throttleScope",
  "fields",
  "accountStatus",
  "termsAccepted",
  "guardianConsentAcknowledged",
  "subjectCount",
]);


/**
 * Append-only registration audit trail.
 *
 * Rows never contain a password, a hash, a session token, an email address or
 * an IP address: the address is folded into a digest first.
 */
@Injectable()
export class RegistrationAuditService {
  private readonly logger = new Logger(RegistrationAuditService.name);
  private readonly config: AuditConfig;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    this.config = resolveAuditConfig();
  }

  /**
   * Writes the event inside the caller's transaction.
   *
   * A failure propagates: for `REGISTRATION_REQUESTED` the account creation and
   * its audit row are one unit, so a registration never commits without a trace.
   */
  async recordInTransaction(
    tx: Prisma.TransactionClient,
    event: RegistrationAuditEvent,
  ): Promise<void> {
    await tx.auditEvent.create({ data: this.toCreateInput(event) });
  }

  /**
   * Writes the event in its own statement and never throws.
   *
   * Used for rejected, throttled and duplicate attempts. Those requests have
   * already failed, so a database hiccup while auditing must not replace the
   * client-visible error with a 500. The loss is logged for alerting instead.
   */
  async recordBestEffort(event: RegistrationAuditEvent): Promise<void> {
    try {
      await this.prisma.auditEvent.create({ data: this.toCreateInput(event) });
    } catch (error) {
      this.logger.error(
        `Audit write failed action=${event.action} requestId=${event.requestId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  private toCreateInput(
    event: RegistrationAuditEvent,
  ): Prisma.AuditEventUncheckedCreateInput {
    const subjectUserId = event.subjectUserId ?? null;
    const metadata = sanitizeAuditMetadata(
      {
        ...event.metadata,
        role: event.role,
        ...(event.reason ? { reason: event.reason } : {}),
        ...(event.routeId ? { routeId: event.routeId } : {}),
        ...(event.throttleScope ? { throttleScope: event.throttleScope } : {}),
      },
      ALLOWED_METADATA_KEYS,
    );

    return {
      action: event.action,
      // Self-registration has no authenticated actor yet.
      actorUserId: null,
      subjectUserId,
      // The database CHECK requires both or neither.
      resourceType: subjectUserId ? "User" : null,
      resourceId: subjectUserId,
      requestId: event.requestId,
      ipHash: hashIpAddress(event.clientIp, this.config.ipHashSecret),
      metadata: metadata as Prisma.InputJsonObject | undefined,
    };
  }
}
