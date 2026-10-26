/**
 * Environment-backed configuration for the registration endpoints.
 *
 * Values are read once at application start and validated there: an invalid or
 * weakening value fails the process instead of being silently clamped at
 * request time. Every default is documented in docs/Phase4/REGISTRATION_API.md
 * and is provisional until the pending rate-limit/lockout decision in
 * docs/Phase4/IDENTITY_ARCHITECTURE.md section 14 is approved.
 */

export type RateLimitStore = "redis" | "memory";

export interface RegistrationRateLimitConfig {
  store: RateLimitStore;
  redisUrl: string | null;
  keyPrefix: string;
  /** Requests allowed per window, per IP and per normalized email. */
  points: number;
  windowSeconds: number;
  blockSeconds: number;
  /** Upper bound for a single store round trip before failing closed. */
  timeoutMs: number;
}

export interface PasswordHashConfig {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
  outputLength: number;
}

export interface TrustedProxyConfig {
  /** Number of reverse proxies allowed to append `X-Forwarded-For`. */
  hops: number;
}

export interface IdempotencyConfig {
  ttlHours: number;
  lockSeconds: number;
}

export interface AuditConfig {
  ipHashSecret: string | null;
}

export type Env = Record<string, string | undefined>;

/** OWASP's Argon2id minimum: 19 MiB memory, 2 iterations, 1 lane. */
export const ARGON2_MIN_MEMORY_KIB = 19_456;
export const ARGON2_MIN_TIME_COST = 2;
/** Minimum `AUDIT_IP_HASH_SECRET` length outside production. */
export const MIN_HASH_SECRET_LENGTH = 16;
/**
 * Minimum `AUDIT_IP_HASH_SECRET` length in production.
 *
 * An HMAC key needs 256 bits of unpredictable material to stop an attacker who
 * holds an audit digest from testing candidate addresses offline. Production
 * therefore has to provide at least 32 characters; shorter values are refused at
 * start-up rather than accepted for convenience.
 */
export const MIN_PRODUCTION_HASH_SECRET_LENGTH = 32;

/**
 * Reads a bounded whole number from the environment.
 *
 * Exported for the Phase 4.2.3 authentication configuration, which validates its
 * own values with the same "reject, never clamp" rule.
 */
export function readInteger(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name]?.trim();

  if (!raw) {
    return fallback;
  }

  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a whole number between ${min} and ${max}.`);
  }

  const value = Number(raw);

  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}.`);
  }

  return value;
}

export function resolveRegistrationRateLimitConfig(
  env: Env = process.env,
): RegistrationRateLimitConfig {
  const storeValue = env.REGISTRATION_RATE_LIMIT_STORE?.trim() || "redis";

  if (storeValue !== "redis" && storeValue !== "memory") {
    throw new Error(
      "REGISTRATION_RATE_LIMIT_STORE must be either 'redis' or 'memory'.",
    );
  }

  if (storeValue === "memory" && env.NODE_ENV === "production") {
    // Process-local counters cannot be the production implementation: parallel
    // instances would each grant a full quota.
    throw new Error(
      "REGISTRATION_RATE_LIMIT_STORE=memory is not allowed when NODE_ENV=production.",
    );
  }

  const redisUrl = env.REDIS_URL?.trim() || null;

  if (storeValue === "redis" && !redisUrl) {
    throw new Error(
      "REDIS_URL is required when REGISTRATION_RATE_LIMIT_STORE=redis.",
    );
  }

  return {
    store: storeValue,
    redisUrl,
    keyPrefix: env.REGISTRATION_RATE_LIMIT_PREFIX?.trim() || "learnpassport:rl",
    points: readInteger(env, "REGISTRATION_RATE_LIMIT_POINTS", 10, 1, 1_000),
    windowSeconds: readInteger(
      env,
      "REGISTRATION_RATE_LIMIT_WINDOW_SECONDS",
      900,
      60,
      86_400,
    ),
    blockSeconds: readInteger(
      env,
      "REGISTRATION_RATE_LIMIT_BLOCK_SECONDS",
      900,
      1,
      86_400,
    ),
    timeoutMs: readInteger(env, "REGISTRATION_RATE_LIMIT_TIMEOUT_MS", 1_500, 100, 10_000),
  };
}

export function resolvePasswordHashConfig(
  env: Env = process.env,
): PasswordHashConfig {
  return {
    // Floors cannot be lowered through configuration: a deployment may harden
    // Argon2id, never weaken it.
    memoryCost: readInteger(
      env,
      "ARGON2_MEMORY_KIB",
      ARGON2_MIN_MEMORY_KIB,
      ARGON2_MIN_MEMORY_KIB,
      1_048_576,
    ),
    timeCost: readInteger(env, "ARGON2_TIME_COST", ARGON2_MIN_TIME_COST, ARGON2_MIN_TIME_COST, 10),
    parallelism: readInteger(env, "ARGON2_PARALLELISM", 1, 1, 8),
    outputLength: readInteger(env, "ARGON2_OUTPUT_LENGTH", 32, 32, 64),
  };
}

export function resolveTrustedProxyConfig(env: Env = process.env): TrustedProxyConfig {
  return {
    // Default 0: `X-Forwarded-For` is ignored and the socket peer address is
    // used. Set it to the real number of proxies in front of the API.
    hops: readInteger(env, "TRUST_PROXY_HOPS", 0, 0, 5),
  };
}

export function resolveIdempotencyConfig(env: Env = process.env): IdempotencyConfig {
  return {
    ttlHours: readInteger(env, "IDEMPOTENCY_TTL_HOURS", 24, 1, 168),
    lockSeconds: readInteger(env, "IDEMPOTENCY_LOCK_SECONDS", 60, 5, 600),
  };
}

export function resolveAuditConfig(env: Env = process.env): AuditConfig {
  const secret = env.AUDIT_IP_HASH_SECRET?.trim() || null;
  const isProduction = env.NODE_ENV === "production";

  if (secret === null) {
    if (isProduction) {
      // A production deployment must key its IP digests: an unkeyed SHA-256 over
      // the IPv4 space is reversible by brute force. Refusing to start is the
      // only fail-closed option, because the audit row is written on every
      // attempt and there is no safe fallback.
      throw new Error(
        "AUDIT_IP_HASH_SECRET is required when NODE_ENV=production: audit IP " +
          "digests must be keyed HMAC-SHA256 values.",
      );
    }

    return { ipHashSecret: null };
  }

  const minimumLength = isProduction
    ? MIN_PRODUCTION_HASH_SECRET_LENGTH
    : MIN_HASH_SECRET_LENGTH;

  if (secret.length < minimumLength) {
    throw new Error(
      isProduction
        ? `AUDIT_IP_HASH_SECRET must be at least ${MIN_PRODUCTION_HASH_SECRET_LENGTH} characters when NODE_ENV=production.`
        : `AUDIT_IP_HASH_SECRET must be at least ${MIN_HASH_SECRET_LENGTH} characters.`,
    );
  }

  return { ipHashSecret: secret };
}
