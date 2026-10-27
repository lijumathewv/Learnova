import { readInteger, type Env } from "./app-config";

/**
 * Environment-backed configuration for transactional email (Phase 4.2.4).
 *
 * Same rule as every other configuration in this service: values are read once
 * at start-up and an unsafe combination stops the process. In particular, a
 * production deployment cannot end up with the local no-send transport or an
 * insecure link base URL, because that would silently drop verification and
 * password-reset mail for real users.
 *
 * Provider choice is a pending product decision (`docs/Phase4/IDENTITY_ARCHITECTURE.md`
 * section 14 item 3), so no vendor specific code or credential is assumed here.
 * The `http` transport posts the rendered message to a configurable endpoint and
 * is the integration point for whichever provider is later approved.
 */

export const EMAIL_TRANSPORT_KINDS = ["console", "http"] as const;
export type EmailTransportKind = (typeof EMAIL_TRANSPORT_KINDS)[number];

/** Default single-use lifetimes agreed for Phase 4.2.4. */
export const DEFAULT_VERIFICATION_TTL_SECONDS = 24 * 60 * 60;
export const DEFAULT_PASSWORD_RESET_TTL_SECONDS = 30 * 60;

export interface EmailOutboxConfig {
  /** Start the in-process worker. Off under `NODE_ENV=test` unless forced on. */
  workerEnabled: boolean;
  pollIntervalMs: number;
  /** Pause between polls when the queue was empty. */
  idlePollIntervalMs: number;
  batchSize: number;
  /** Hard ceiling for one send attempt, so a hung provider cannot block a poll. */
  requestTimeoutMs: number;
  maxAttempts: number;
  baseBackoffSeconds: number;
  maxBackoffSeconds: number;
  /** How long a claim is exclusive before another worker may take the row. */
  lockSeconds: number;
  /** Completed rows (and their recipient address) are purged after this. */
  retentionHours: number;
}

export interface EmailHttpTransportConfig {
  endpoint: string | null;
  apiKey: string | null;
}

export interface EmailConfig {
  transport: EmailTransportKind;
  fromAddress: string;
  fromName: string;
  /** Frontend origin used to build verification and reset links. */
  webBaseUrl: string;
  /**
   * Directory the local console transport writes rendered messages to.
   * `null` means "log metadata only". Never used in production (the console
   * transport is refused there), and the files contain one-time links, so the
   * directory must stay git-ignored.
   */
  consoleDirectory: string | null;
  verificationTtlSeconds: number;
  passwordResetTtlSeconds: number;
  outbox: EmailOutboxConfig;
  http: EmailHttpTransportConfig;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DEFAULT_FROM_ADDRESS = "no-reply@learnova.local";
const DEFAULT_WEB_BASE_URL = "http://localhost:3000";

function readBoolean(env: Env, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();

  if (!raw) {
    return fallback;
  }

  if (["1", "true", "yes", "on"].includes(raw)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(raw)) {
    return false;
  }

  throw new Error(`${name} must be a boolean (true/false).`);
}

function readFromAddress(env: Env, isProduction: boolean): string {
  const raw = env.EMAIL_FROM_ADDRESS?.trim() || (isProduction ? "" : DEFAULT_FROM_ADDRESS);

  if (!raw) {
    throw new Error(
      "EMAIL_FROM_ADDRESS is required when NODE_ENV=production: verification and " +
        "reset links are useless if the sender is a placeholder.",
    );
  }

  if (!EMAIL_PATTERN.test(raw)) {
    throw new Error("EMAIL_FROM_ADDRESS must be a valid email address.");
  }

  return raw;
}

function readWebBaseUrl(env: Env, isProduction: boolean): string {
  const raw = env.LEARNOVA_WEB_URL?.trim() || DEFAULT_WEB_BASE_URL;

  let parsed: URL;

  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("LEARNOVA_WEB_URL must be an absolute URL.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("LEARNOVA_WEB_URL must use http or https.");
  }

  if (isProduction && parsed.protocol !== "https:") {
    // Verification and reset links are bearer credentials: sending them over
    // plain HTTP would expose them to anyone on the path.
    throw new Error("LEARNOVA_WEB_URL must use https when NODE_ENV=production.");
  }

  return raw.replace(/\/+$/, "");
}

function readTransport(env: Env, isProduction: boolean): EmailTransportKind {
  const raw = (env.EMAIL_TRANSPORT?.trim() || "console") as EmailTransportKind;

  if (!EMAIL_TRANSPORT_KINDS.includes(raw)) {
    throw new Error("EMAIL_TRANSPORT must be either 'console' or 'http'.");
  }

  if (isProduction && raw === "console") {
    // The console transport writes to stdout and sends nothing. In production
    // that means every verification and reset request silently does nothing.
    throw new Error(
      "EMAIL_TRANSPORT=console is not allowed when NODE_ENV=production: " +
        "configure a real transport (EMAIL_TRANSPORT=http).",
    );
  }

  return raw;
}

function readHttpTransport(
  env: Env,
  transport: EmailTransportKind,
  isProduction: boolean,
): EmailHttpTransportConfig {
  const endpoint = env.EMAIL_HTTP_ENDPOINT?.trim() || null;
  const apiKey = env.EMAIL_PROVIDER_API_KEY?.trim() || null;

  if (transport !== "http") {
    return { endpoint: null, apiKey: null };
  }

  if (!endpoint) {
    throw new Error("EMAIL_HTTP_ENDPOINT is required when EMAIL_TRANSPORT=http.");
  }

  let parsed: URL;

  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error("EMAIL_HTTP_ENDPOINT must be an absolute URL.");
  }

  if (parsed.protocol !== "https:" && isProduction) {
    // The request carries the provider API key and the recipient's address.
    throw new Error("EMAIL_HTTP_ENDPOINT must use https when NODE_ENV=production.");
  }

  if (!apiKey) {
    throw new Error("EMAIL_PROVIDER_API_KEY is required when EMAIL_TRANSPORT=http.");
  }

  return { endpoint, apiKey };
}

export function resolveEmailConfig(env: Env = process.env): EmailConfig {
  const isProduction = env.NODE_ENV === "production";
  const transport = readTransport(env, isProduction);

  return {
    transport,
    fromAddress: readFromAddress(env, isProduction),
    fromName: env.EMAIL_FROM_NAME?.trim() || "Learnova",
    webBaseUrl: readWebBaseUrl(env, isProduction),
    consoleDirectory:
      transport === "console" ? env.EMAIL_CONSOLE_OUTBOX_DIR?.trim() || null : null,
    verificationTtlSeconds: readInteger(
      env,
      "EMAIL_VERIFICATION_TTL_SECONDS",
      DEFAULT_VERIFICATION_TTL_SECONDS,
      300,
      7 * 24 * 60 * 60,
    ),
    passwordResetTtlSeconds: readInteger(
      env,
      "PASSWORD_RESET_TTL_SECONDS",
      DEFAULT_PASSWORD_RESET_TTL_SECONDS,
      300,
      24 * 60 * 60,
    ),
    outbox: {
      // A background loop must never surprise a test run: it would race the
      // assertions about PENDING rows. Tests that exercise the worker start it
      // explicitly.
      workerEnabled: readBoolean(
        env,
        "EMAIL_OUTBOX_WORKER_ENABLED",
        env.NODE_ENV !== "test",
      ),
      pollIntervalMs: readInteger(env, "EMAIL_OUTBOX_POLL_INTERVAL_MS", 5_000, 100, 300_000),
      idlePollIntervalMs: readInteger(
        env,
        "EMAIL_OUTBOX_IDLE_POLL_INTERVAL_MS",
        15_000,
        100,
        600_000,
      ),
      batchSize: readInteger(env, "EMAIL_OUTBOX_BATCH_SIZE", 10, 1, 100),
      requestTimeoutMs: readInteger(env, "EMAIL_OUTBOX_TIMEOUT_MS", 10_000, 500, 60_000),
      maxAttempts: readInteger(env, "EMAIL_OUTBOX_MAX_ATTEMPTS", 5, 1, 20),
      baseBackoffSeconds: readInteger(
        env,
        "EMAIL_OUTBOX_BASE_BACKOFF_SECONDS",
        30,
        1,
        3_600,
      ),
      maxBackoffSeconds: readInteger(
        env,
        "EMAIL_OUTBOX_MAX_BACKOFF_SECONDS",
        3_600,
        1,
        86_400,
      ),
      lockSeconds: readInteger(env, "EMAIL_OUTBOX_LOCK_SECONDS", 60, 30, 3_600),
      retentionHours: readInteger(env, "EMAIL_OUTBOX_RETENTION_HOURS", 72, 1, 24 * 30),
    },
    http: readHttpTransport(env, transport, isProduction),
  };
}

/**
 * Exponential backoff with a ceiling, in seconds.
 *
 * `attempt` is 1 for the first retry, so the delays are base, 2*base, 4*base...
 * capped at `maxBackoffSeconds`. Bounded by construction: a transient provider
 * outage degrades into a slow retry loop, never into a hot loop or an unbounded
 * number of attempts (`maxAttempts` is enforced by the outbox).
 */
export function backoffSeconds(
  attempt: number,
  baseSeconds: number,
  maxSeconds: number,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const exponential = baseSeconds * 2 ** Math.min(safeAttempt - 1, 20);

  return Math.min(exponential, maxSeconds);
}
