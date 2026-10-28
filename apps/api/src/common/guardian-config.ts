import { CONSENT_POLICY_VERSION_PATTERN } from "@learnpassport/contracts";
import { readInteger, type Env } from "./app-config";

/**
 * Environment-backed configuration for the guardian-link workflow
 * (Phase 4.2.5.1).
 *
 * Read once at start-up and validated the same way the authentication config is: a
 * value that would weaken a control stops the process instead of degrading a
 * request. Nothing here encodes a policy decision:
 *
 * - `GUARDIAN_LINK_TTL_SECONDS` bounds how long an invitation secret stays
 *   redeemable. The default (24 h) is an operational choice, not a legal one.
 * - `GUARDIAN_CONSENT_POLICY_VERSIONS` is an **operator-supplied allowlist** of
 *   approved consent-text versions. It is empty by default, and an empty allowlist
 *   means consent capture fails closed with `503`: this phase must never invent a
 *   policy version.
 * - The rate-limit policies bound invitation creation and secret guessing.
 */

export const DEFAULT_GUARDIAN_LINK_TTL_SECONDS = 24 * 60 * 60;
export const MIN_GUARDIAN_LINK_TTL_SECONDS = 300;
export const MAX_GUARDIAN_LINK_TTL_SECONDS = 7 * 24 * 60 * 60;

export const DEFAULT_CHALLENGE_MAX_ATTEMPTS = 5;
export const MIN_CHALLENGE_MAX_ATTEMPTS = 1;
export const MAX_CHALLENGE_MAX_ATTEMPTS = 100;

export interface GuardianRateLimitPolicy {
  points: number;
  windowSeconds: number;
  blockSeconds: number;
}

export interface GuardianRateLimitConfig {
  store: "redis" | "memory";
  redisUrl: string | null;
  keyPrefix: string;
  timeoutMs: number;
  /** Invitation creation, per client IP. */
  requestIp: GuardianRateLimitPolicy;
  /** Invitation creation, per authenticated parent account. */
  requestAccount: GuardianRateLimitPolicy;
  /** Challenge redemption, per client IP. */
  challengeIp: GuardianRateLimitPolicy;
  /** Challenge redemption, per presented secret digest. */
  challengeSecret: GuardianRateLimitPolicy;
}

export interface GuardianConfig {
  /** Lifetime of one invitation secret, in seconds. */
  requestTtlSeconds: number;
  /** Redemption attempts allowed against one secret. */
  challengeMaxAttempts: number;
  /**
   * Approved consent-policy versions. Empty means "no approved policy", which
   * makes consent capture refuse every request instead of recording a guess.
   */
  consentPolicyVersions: readonly string[];
  rateLimit: GuardianRateLimitConfig;
}

/**
 * Parses the policy-version allowlist.
 *
 * A malformed entry is a configuration error, not a warning: silently dropping it
 * would leave an operator believing a version is approved when it is not.
 */
function readPolicyVersions(env: Env): string[] {
  const raw = env.GUARDIAN_CONSENT_POLICY_VERSIONS?.trim();

  if (!raw) {
    return [];
  }

  const versions = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  for (const version of versions) {
    if (!CONSENT_POLICY_VERSION_PATTERN.test(version)) {
      throw new Error(
        `GUARDIAN_CONSENT_POLICY_VERSIONS contains an invalid version (${version.length} characters; use letters, digits, '.', '_' or '-', up to 32).`,
      );
    }
  }

  return [...new Set(versions)];
}

export function resolveGuardianConfig(env: Env = process.env): GuardianConfig {
  const storeValue =
    env.GUARDIAN_RATE_LIMIT_STORE?.trim() || env.AUTH_RATE_LIMIT_STORE?.trim() || "memory";

  if (storeValue !== "redis" && storeValue !== "memory") {
    throw new Error("GUARDIAN_RATE_LIMIT_STORE must be 'redis' or 'memory'.");
  }

  if (storeValue === "memory" && env.NODE_ENV === "production") {
    // A process-local counter is not shared between instances, so it cannot be
    // the production implementation. Refuse to start instead of pretending.
    throw new Error(
      "GUARDIAN_RATE_LIMIT_STORE=memory is not allowed when NODE_ENV=production.",
    );
  }

  const redisUrl = env.REDIS_URL?.trim() || null;

  if (storeValue === "redis" && !redisUrl) {
    throw new Error("REDIS_URL is required when GUARDIAN_RATE_LIMIT_STORE=redis.");
  }

  const windowSeconds = readInteger(env, "GUARDIAN_RATE_LIMIT_WINDOW_SECONDS", 900, 60, 86_400);
  const blockSeconds = readInteger(env, "GUARDIAN_RATE_LIMIT_BLOCK_SECONDS", 900, 1, 86_400);

  return {
    requestTtlSeconds: readInteger(
      env,
      "GUARDIAN_LINK_TTL_SECONDS",
      DEFAULT_GUARDIAN_LINK_TTL_SECONDS,
      MIN_GUARDIAN_LINK_TTL_SECONDS,
      MAX_GUARDIAN_LINK_TTL_SECONDS,
    ),
    challengeMaxAttempts: readInteger(
      env,
      "GUARDIAN_CHALLENGE_MAX_ATTEMPTS",
      DEFAULT_CHALLENGE_MAX_ATTEMPTS,
      MIN_CHALLENGE_MAX_ATTEMPTS,
      MAX_CHALLENGE_MAX_ATTEMPTS,
    ),
    consentPolicyVersions: readPolicyVersions(env),
    rateLimit: {
      store: storeValue,
      redisUrl,
      keyPrefix: env.GUARDIAN_RATE_LIMIT_PREFIX?.trim() || "learnpassport:guardian:rl",
      timeoutMs: readInteger(env, "GUARDIAN_RATE_LIMIT_TIMEOUT_MS", 1_500, 100, 10_000),
      requestIp: {
        points: readInteger(env, "GUARDIAN_REQUEST_IP_POINTS", 10, 1, 10_000),
        windowSeconds,
        blockSeconds,
      },
      requestAccount: {
        points: readInteger(env, "GUARDIAN_REQUEST_POINTS", 5, 1, 10_000),
        windowSeconds,
        blockSeconds,
      },
      challengeIp: {
        points: readInteger(env, "GUARDIAN_CHALLENGE_IP_POINTS", 20, 1, 10_000),
        windowSeconds,
        blockSeconds,
      },
      challengeSecret: {
        points: readInteger(env, "GUARDIAN_CHALLENGE_POINTS", 10, 1, 10_000),
        windowSeconds,
        blockSeconds,
      },
    },
  };
}
