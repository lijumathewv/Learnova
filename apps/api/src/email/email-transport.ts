import { Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EmailConfig } from "../common/email-config";

/**
 * Email transport abstraction (Phase 4.2.4).
 *
 * Business logic never talks to a provider: it enqueues a message, and the
 * worker hands the rendered result to whichever `EmailTransport` configuration
 * selected. Adding a vendor later means adding one class here, not touching the
 * verification or reset flows.
 *
 * Two implementations ship today:
 * - `console`: the local no-send transport. It writes rendered messages to a
 *   directory (or logs metadata only when no directory is configured), so a
 *   developer can follow a link without any provider account.
 * - `http`: a provider-neutral JSON POST. It is the integration point for
 *   whichever email provider is approved, and it runs only in the API process,
 *   so provider credentials never reach a client bundle.
 *
 * Failures are classified so the outbox can decide between retrying and giving
 * up: a timeout or a 5xx is transient, a 4xx rejection (bad address, blocked
 * sender) is permanent.
 */

export type EmailMessageKind = "EMAIL_VERIFICATION" | "PASSWORD_RESET" | "PASSWORD_CHANGED";

export interface OutgoingEmail {
  kind: EmailMessageKind;
  /** Recipient address. Never logged by a transport. */
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Outbox row id, used as a provider idempotency hint. */
  messageId: string;
}

export type EmailFailureClass = "TRANSIENT" | "PERMANENT";

/**
 * A delivery failure with a short allowlisted code.
 *
 * `code` matches the database CHECK (`^[A-Z0-9_]{1,40}$`), so it is safe to
 * persist. The message stays generic: provider responses can echo the recipient
 * address and must never be stored or logged.
 */
export class EmailDeliveryError extends Error {
  constructor(
    readonly code: string,
    readonly failure: EmailFailureClass,
    message: string,
  ) {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

export interface EmailTransport {
  readonly name: string;
  send(message: OutgoingEmail, options: { timeoutMs: number }): Promise<void>;
}

/**
 * Injection token for the selected transport.
 *
 * A string token, not a class: the implementation is chosen from configuration at
 * start-up, and the dev runner transpiles with esbuild, which emits no
 * `design:paramtypes` metadata for implicit injection.
 */
export const EMAIL_TRANSPORT = "LEARNOVA_EMAIL_TRANSPORT";

/**
 * Local development transport: nothing leaves the machine.
 *
 * With `EMAIL_CONSOLE_OUTBOX_DIR` set, each message is written as a `.txt` file
 * with `0600` permissions. That file contains the one-time link, which is why the
 * directory is git-ignored and the transport is refused in production. Without
 * the variable only the kind, the message id and the subject are logged - never
 * the recipient, the link or the token.
 */
export class ConsoleEmailTransport implements EmailTransport {
  readonly name = "console";
  private readonly logger = new Logger(ConsoleEmailTransport.name);

  constructor(private readonly directory: string | null) {}

  async send(message: OutgoingEmail): Promise<void> {
    if (!this.directory) {
      this.logger.log(
        `No-send console transport: queued ${message.kind} message ${message.messageId} ` +
          "(set EMAIL_CONSOLE_OUTBOX_DIR to capture the rendered body locally).",
      );
      return;
    }

    // Unique per message so two messages in the same millisecond cannot collide.
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = join(
      this.directory,
      `${stamp}-${message.kind}-${message.messageId}-${randomUUID().slice(0, 8)}.txt`,
    );

    await mkdir(this.directory, { recursive: true });
    await writeFile(
      file,
      [
        `To: ${message.to}`,
        `Subject: ${message.subject}`,
        `Message-Id: ${message.messageId}`,
        "",
        message.text,
        "",
        "--- html ---",
        message.html,
      ].join("\n"),
      { encoding: "utf8", mode: 0o600 },
    );

    this.logger.log(
      `No-send console transport: wrote ${message.kind} message ${message.messageId} to ${file}`,
    );
  }
}

/** Provider-neutral JSON transport. */
export class HttpEmailTransport implements EmailTransport {
  readonly name = "http";

  constructor(
    private readonly endpoint: string,
    private readonly apiKey: string,
    private readonly fromAddress: string,
    private readonly fromName: string,
  ) {}

  async send(message: OutgoingEmail, options: { timeoutMs: number }): Promise<void> {
    const payload = JSON.stringify({
      messageId: message.messageId,
      kind: message.kind,
      from: { address: this.fromAddress, name: this.fromName },
      to: [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
    });

    let response: Response;

    try {
      response = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
          // Lets a provider that supports it deduplicate a retried message.
          "idempotency-key": message.messageId,
        },
        body: payload,
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");

      throw new EmailDeliveryError(
        timedOut ? "PROVIDER_TIMEOUT" : "PROVIDER_UNREACHABLE",
        "TRANSIENT",
        "The email provider could not be reached.",
      );
    }

    if (response.ok) {
      return;
    }

    // 408/425/429 and 5xx are worth retrying; every other 4xx means the message
    // (or the sender) is unacceptable, so another attempt fails the same way.
    const transient =
      response.status === 408 ||
      response.status === 425 ||
      response.status === 429 ||
      response.status >= 500;

    throw new EmailDeliveryError(
      `PROVIDER_HTTP_${response.status}`,
      transient ? "TRANSIENT" : "PERMANENT",
      "The email provider rejected the message.",
    );
  }
}

export function createEmailTransport(config: EmailConfig): EmailTransport {
  if (config.transport === "http") {
    if (!config.http.endpoint || !config.http.apiKey) {
      // The configuration already refuses this combination; this guard keeps the
      // factory total for a hand-built config in a test.
      throw new Error("The http email transport needs an endpoint and an API key.");
    }

    return new HttpEmailTransport(
      config.http.endpoint,
      config.http.apiKey,
      config.fromAddress,
      config.fromName,
    );
  }

  return new ConsoleEmailTransport(config.consoleDirectory);
}
