import { Module } from "@nestjs/common";
import { resolveEmailConfig } from "../common/email-config";
import { EmailAuditService } from "./email-audit.service";
import { EmailOutboxService } from "./email-outbox.service";
import { EmailOutboxWorker } from "./email-outbox.worker";
import {
  EMAIL_TRANSPORT,
  createEmailTransport,
  type EmailTransport,
} from "./email-transport";

/**
 * Transactional email: outbox persistence, templates, transport and worker.
 *
 * The transport is built once from configuration, so a bad email configuration
 * (console transport in production, missing provider credentials, an insecure
 * link base URL) stops the process at start-up instead of failing the first
 * verification request.
 *
 * The worker lives here and is exported only as a provider: starting it is
 * `onModuleInit`'s decision, gated by `EMAIL_OUTBOX_WORKER_ENABLED`, which is off
 * under `NODE_ENV=test`. Nothing outside this module may deliver a message
 * directly - callers enqueue rows and let the worker do it.
 */
@Module({
  providers: [
    EmailOutboxService,
    EmailAuditService,
    {
      provide: EMAIL_TRANSPORT,
      // No injected dependencies: the factory reads configuration itself, which
      // keeps the transport replaceable in a test by overriding the token.
      useFactory: (): EmailTransport => createEmailTransport(resolveEmailConfig()),
    },
    EmailOutboxWorker,
  ],
  exports: [EmailOutboxService, EmailAuditService, EMAIL_TRANSPORT],
})
export class EmailModule {}
