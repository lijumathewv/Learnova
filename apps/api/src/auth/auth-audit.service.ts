import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { SessionClientType } from "@learnpassport/contracts";
import { resolveAuditConfig, type AuditConfig } from "../common/app-config";
import { sanitizeAuditMetadata } from "../common/audit-metadata";
import { hashIpAddress } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";

export type AuthAuditAction =
  | "LOGIN_SUCCEEDED"
  | "LOGIN_FAILED"
  | "SESSION_REFRESHED"
  | "REFRESH_TOKEN_REUSE_DETECTED"
  | "LOGOUT_SUCCEEDED"
  | "SESSION_REVOKED"
  /** Phase 4.2.4: a single-use verification token was consumed. */
  | "EMAIL_VERIFIED"
  /** Phase 4.2.4: a fresh verification link was queued. */
  | "EMAIL_VERIFICATION_RESENT"
  /** Phase 4.2.4: a reset link was queued for an eligible account. */
  | "PASSWORD_RESET_REQUESTED"
  /** Phase 4.2.4: the credential rotated and every session was revoked. */
  | "PASSWORD_RESET_COMPLETED"
  /**
   * Phase 4.2.5: a security-sensitive authorization decision was refused.
   *
   * Written only for administrator-only endpoints, cross-account resource
   * attempts and consent-gated guardian requests. Metadata carries the fixed
   * `denialReason` code plus the route id, never the attempted record id.
   */
  | "AUTHORIZATION_DENIED"
  /** Phase 4.2.5.1: a parent opened a guardian-link invitation. */
  | "GUARDIAN_LINK_REQUESTED"
  /** Phase 4.2.5.1: an invitation was cancelled or superseded. */
  | "GUARDIAN_LINK_REQUEST_CANCELLED"
  /** Phase 4.2.5.1: a student account redeemed an invitation secret. */
  | "GUARDIAN_LINK_CHALLENGE_CONSUMED"
  /** Phase 4.2.5.1: a parent revoked their own guardian link. */
  | "GUARDIAN_LINK_REVOKED"
  /** Phase 4.2.5.1: explicit consent was recorded for one purpose. */
  | "GUARDIAN_CONSENT_RECORDED"
  /** Phase 4.2.5.1: consent for one purpose was withdrawn. */
  | "GUARDIAN_CONSENT_REVOKED";


export interface AuthAuditEvent {
  action: AuthAuditAction;
  requestId: string;
  clientIp: string;
  /** The account the event is about; absent for an unknown email. */
  subjectUserId?: string | null;
  /** Same as the subject for self-service actions. */
  actorUserId?: string | null;
  clientType?: SessionClientType;
  /** Short, allowlisted reason code such as `INVALID_PASSWORD`. */
  reason?: string;
  routeId?: string;
  throttleScope?: string;
  /** Extra allowlisted metadata; anything unknown is dropped by the sanitizer. */
  metadata?: Record<string, unknown>;
}

/**
 * Metadata keys an authentication event may record.
 *
 * Deliberately absent: email addresses, raw or digested tokens, session ids,
 * user agents, IP addresses and free-form text. The reason code is a fixed
 * vocabulary, not a message.
 */
const ALLOWED_METADATA_KEYS: ReadonlySet<string> = new Set([
  "reason",
  "clientType",
  "routeId",
  "throttleScope",
  "allDevices",
  "revokedSessions",
  "accountStatus",
  "accessTokenTtlSeconds",
  "sessionTtlSeconds",
  "reuseGraceApplied",
  // Phase 4.2.4 account lifecycle.
  "activated",
  "previousStatus",
  "ttlSeconds",
  "revokedTokens",
  "cancelledMessages",
  "credentialVersion",
  "notificationQueued",
  // Phase 4.2.5 authorization denials. Only fixed vocabulary values: the denial
  // reason, the route id and the public role or permission names.
  "denialReason",
  "requiredRole",
  "requiredPermission",
  "consentPurpose",
  // Phase 4.2.5.1 guardian-link lifecycle. Fixed state vocabulary only: no secret,
  // no challenge digest, no student id and no free-form text.
  "requestStatus",
  "relationshipStatus",
  "verificationStatus",
  "consentStatus",
  "guardianshipVerified",
  "policyVersion",
]);


/**
 * Append-only authentication audit trail.
 *
 * Rows never contain a password, a hash, a token, a token digest, an email
 * address or an IP address: the address is folded into a digest first and the
 * metadata allowlist rejects everything else.
 */
@Injectable()
export class AuthAuditService {
  private readonly logger = new Logger(AuthAuditService.name);
  private readonly config: AuditConfig;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    this.config = resolveAuditConfig();
  }

  /**
   * Writes the event inside the caller's transaction, so a state change and its
   * audit row commit together or not at all.
   */
  async recordInTransaction(
    tx: Prisma.TransactionClient,
    event: AuthAuditEvent,
  ): Promise<void> {
    await tx.auditEvent.create({ data: this.toCreateInput(event) });
  }

  /**
   * Writes the event in its own statement and never throws.
   *
   * Used for failed attempts: the request has already failed, so an audit hiccup
   * must not replace a 401 with a 500. The loss is logged for alerting.
   */
  async recordBestEffort(event: AuthAuditEvent): Promise<void> {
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

  /** Pseudonymized client address for `AuthSession.ipHash`. */
  hashClientIp(clientIp: string): string {
    return hashIpAddress(clientIp, this.config.ipHashSecret);
  }

  private toCreateInput(event: AuthAuditEvent): Prisma.AuditEventUncheckedCreateInput {
    const subjectUserId = event.subjectUserId ?? null;
    const metadata = sanitizeAuditMetadata(
      {
        ...event.metadata,
        ...(event.reason ? { reason: event.reason } : {}),
        ...(event.clientType ? { clientType: event.clientType } : {}),
        ...(event.routeId ? { routeId: event.routeId } : {}),
        ...(event.throttleScope ? { throttleScope: event.throttleScope } : {}),
      },
      ALLOWED_METADATA_KEYS,
    );

    return {
      action: event.action,
      // Self-service events name the subject as the actor: a null actor falls
      // back to the subject, which is how "the account owner did this" is
      // recorded (registration, by contrast, has no actor at all).
      actorUserId: event.actorUserId ?? subjectUserId,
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
