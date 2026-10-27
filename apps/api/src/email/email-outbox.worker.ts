/**
 * In-process email outbox worker (Phase 4.2.4).
 *
 * Polls the outbox, claims one message at a time (see `EmailOutboxService.claimNext`
 * for the locking contract), renders it, hands it to the configured transport and
 * records the outcome. Every branch is bounded: a transient failure backs off
 * exponentially up to a ceiling, the attempt counter never exceeds `maxAttempts`,
 * and a permanent rejection is final.
 *
 * The worker is started by Nest on `onModuleInit` only when
 * `EMAIL_OUTBOX_WORKER_ENABLED` is true, which defaults to false under
 * `NODE_ENV=test`: a background loop racing a test's assertions is exactly the
 * flakiness this codebase avoids. Tests drive `runOnce()` explicitly.
 *
 * A single process owns each message, but the design does not assume one process:
 * every state change is a conditional update on `status` + `lockedBy`, so an
 * instance that loses its lease cannot overwrite another instance's result.
 */
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { buildEmailLink } from "@learnpassport/contracts";
import { randomUUID } from "node:crypto";
import type { EmailConfig } from "../common/email-config";
import { backoffSeconds, resolveEmailConfig } from "../common/email-config";
import { EmailAuditService } from "./email-audit.service";
import { EmailOutboxService, type ClaimedEmail } from "./email-outbox.service";
import {
  renderPasswordChangedEmail,
  renderPasswordResetEmail,
  renderVerificationEmail,
  type RenderedEmail,
} from "./email-templates";
import { EMAIL_TRANSPORT, EmailDeliveryError, type EmailTransport } from "./email-transport";

export interface WorkerRunSummary {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  cancelled: number;
}

const PURGE_INTERVAL_MS = 60 * 60 * 1_000;

@Injectable()
export class EmailOutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailOutboxWorker.name);
  /** Unique per process, so a lease can be traced to the instance that took it. */
  private readonly workerId = `${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly config: EmailConfig;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopping = false;
  private lastPurgeAt = 0;

  constructor(
    @Inject(EmailOutboxService) private readonly outbox: EmailOutboxService,
    @Inject(EmailAuditService) private readonly audit: EmailAuditService,
    @Inject(EMAIL_TRANSPORT) private readonly transport: EmailTransport,
  ) {
    this.config = resolveEmailConfig();
  }

  onModuleInit(): void {
    if (!this.config.outbox.workerEnabled) {
      this.logger.log(
        "Email outbox worker is off (EMAIL_OUTBOX_WORKER_ENABLED does not enable it here).",
      );
      return;
    }

    this.logger.log(
      `Email outbox worker started transport=${this.transport.name} ` +
        `poll=${this.config.outbox.pollIntervalMs}ms maxAttempts=${this.config.outbox.maxAttempts}`,
    );
    this.schedule(0);
  }

  onModuleDestroy(): void {
    this.stopping = true;

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * Processes up to `limit` claimed messages.
   *
   * Public so the integration tests can drive delivery deterministically instead
   * of waiting for a timer.
   */
  async runOnce(limit = 1): Promise<WorkerRunSummary> {
    const summary: WorkerRunSummary = {
      claimed: 0,
      sent: 0,
      retried: 0,
      failed: 0,
      cancelled: 0,
    };

    while (summary.claimed < limit && !this.stopping) {
      const message = await this.outbox.claimNext({
        workerId: this.workerId,
        leaseSeconds: this.config.outbox.lockSeconds,
      });

      if (!message) {
        break;
      }

      summary.claimed += 1;
      summary[await this.deliver(message)] += 1;
    }

    if (summary.claimed === 0) {
      await this.maybePurge();
    }

    return summary;
  }

  private async deliver(
    message: ClaimedEmail,
  ): Promise<"sent" | "retried" | "failed" | "cancelled"> {
    // A link whose token is already consumed, revoked or expired can only fail,
    // so mailing it would just confuse the recipient.
    if (
      message.authTokenId &&
      !(await this.outbox.isTokenRedeemable(message.authTokenId))
    ) {
      await this.outbox.cancelClaimed({
        messageId: message.id,
        workerId: this.workerId,
      });

      return "cancelled";
    }

    const rendered = await this.render(message);

    if (!rendered) {
      this.logger.warn(
        `Outbox message ${message.id} has no usable link or template; cancelling.`,
      );
      await this.outbox.cancelClaimed({
        messageId: message.id,
        workerId: this.workerId,
      });

      return "cancelled";
    }

    try {
      await this.transport.send(
        {
          kind: message.kind,
          to: message.recipientEmail,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          messageId: message.id,
        },
        { timeoutMs: this.config.outbox.requestTimeoutMs },
      );
    } catch (error) {
      return this.handleFailure(message, error);
    }

    const marked = await this.outbox.markSent({
      messageId: message.id,
      workerId: this.workerId,
    });

    if (!marked) {
      // Another worker took the lease; its outcome is the authoritative one.
      this.logger.warn(
        `Outbox message ${message.id} was re-claimed while sending; discarding this result.`,
      );

      return "cancelled";
    }

    return "sent";
  }

  private async handleFailure(
    message: ClaimedEmail,
    error: unknown,
  ): Promise<"retried" | "failed" | "cancelled"> {
    const deliveryError = error instanceof EmailDeliveryError ? error : null;
    const errorCode = deliveryError?.code ?? "TRANSPORT_ERROR";
    const failure = deliveryError?.failure ?? "TRANSIENT";
    const exhausted = message.attempts >= message.maxAttempts;

    if (failure === "PERMANENT" || exhausted) {
      const marked = await this.outbox.markFailed({
        messageId: message.id,
        workerId: this.workerId,
        errorCode,
      });

      if (!marked) {
        return "cancelled";
      }

      await this.audit.recordDeliveryFailure({
        userId: message.userId,
        messageId: message.id,
        kind: message.kind,
        errorCode,
        attempts: message.attempts,
        maxAttempts: message.maxAttempts,
        transport: this.transport.name,
      });

      this.logger.error(
        `Email delivery failed messageId=${message.id} kind=${message.kind} ` +
          `attempts=${message.attempts}/${message.maxAttempts} code=${errorCode}`,
      );

      return "failed";
    }

    const delaySeconds = backoffSeconds(
      message.attempts,
      this.config.outbox.baseBackoffSeconds,
      this.config.outbox.maxBackoffSeconds,
    );

    const marked = await this.outbox.scheduleRetry({
      messageId: message.id,
      workerId: this.workerId,
      errorCode,
      nextAttemptAt: new Date(Date.now() + delaySeconds * 1_000),
    });

    if (!marked) {
      return "cancelled";
    }

    this.logger.warn(
      `Email delivery retry scheduled messageId=${message.id} ` +
        `attempts=${message.attempts}/${message.maxAttempts} code=${errorCode} in ${delaySeconds}s`,
    );

    return "retried";
  }

  private async render(message: ClaimedEmail): Promise<RenderedEmail | null> {
    const branding = { productName: this.config.fromName };
    const displayName = (await this.outbox.loadDisplayName(message.userId)) ?? "";

    if (message.kind === "PASSWORD_CHANGED") {
      // The change happens seconds before the queue insert, so the send time is
      // the only timestamp needed and no extra column has to hold it.
      return renderPasswordChangedEmail({
        displayName,
        changedAtIso: new Date().toISOString(),
        branding,
      });
    }

    if (!message.tokenSecret) {
      return null;
    }

    const link = buildEmailLink(
      this.config.webBaseUrl,
      message.kind === "EMAIL_VERIFICATION" ? "verifyEmail" : "resetPassword",
      message.tokenSecret,
    );

    return message.kind === "EMAIL_VERIFICATION"
      ? renderVerificationEmail({
          displayName,
          link,
          ttlSeconds: this.config.verificationTtlSeconds,
          branding,
        })
      : renderPasswordResetEmail({
          displayName,
          link,
          ttlSeconds: this.config.passwordResetTtlSeconds,
          branding,
        });
  }

  /**
   * Deletes delivered and abandoned messages past the retention window.
   *
   * Runs at most hourly and only when the queue is empty, so housekeeping never
   * delays a real message.
   */
  private async maybePurge(): Promise<void> {
    const now = Date.now();

    if (now - this.lastPurgeAt < PURGE_INTERVAL_MS) {
      return;
    }

    this.lastPurgeAt = now;

    try {
      await this.outbox.purgeCompleted(
        new Date(now - this.config.outbox.retentionHours * 3_600_000),
      );
    } catch (error) {
      this.logger.error(
        `Outbox purge failed: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopping) {
      return;
    }

    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);

    // Never keep the process alive just for the poller.
    this.timer.unref?.();
  }

  /** One poll. Never throws: an unexpected error must not stop the loop. */
  private async tick(): Promise<void> {
    if (this.running || this.stopping) {
      return;
    }

    this.running = true;

    try {
      const summary = await this.runOnce(this.config.outbox.batchSize);

      this.schedule(
        summary.claimed > 0
          ? this.config.outbox.pollIntervalMs
          : this.config.outbox.idlePollIntervalMs,
      );
    } catch (error) {
      this.logger.error(
        `Email outbox poll failed: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      this.schedule(this.config.outbox.idlePollIntervalMs);
    } finally {
      this.running = false;
    }
  }
}
