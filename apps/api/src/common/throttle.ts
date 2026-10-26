import {
  RateLimiterMemory,
  RateLimiterRedis,
  type RateLimiterAbstract,
} from "rate-limiter-flexible";
import Redis from "ioredis";
import { ApiException } from "./api-errors";

/**
 * Shared building blocks for the Redis-backed throttles.
 *
 * Phase 4.2.2 (registration) and Phase 4.2.3 (login, refresh) must behave
 * identically: one counter shared by every API instance in production, a
 * process-local store only outside production, and a fail-closed answer (503 +
 * `Retry-After`) whenever the store is unavailable or too slow. Keeping the
 * mechanics here means the two features cannot drift apart.
 */

export interface ThrottleSettings {
  store: "redis" | "memory";
  timeoutMs: number;
}

export interface ThrottleMessages {
  /** Returned with 429 when the bucket is blocked. */
  rateLimited: string;
  /** Returned with 503 when the store cannot answer. */
  unavailable: string;
}

export interface ThrottleResult {
  /**
   * True when this request consumed the last point of the window. Callers emit
   * one audit row per window instead of one per blocked request, so a flood of
   * blocked attempts cannot amplify into database writes.
   */
  quotaExhausted: boolean;
}

export class ThrottleStoreTimeoutError extends Error {
  constructor() {
    super("Throttle store did not answer in time.");
    this.name = "ThrottleStoreTimeoutError";
  }
}

/**
 * Creates the Redis client used by a throttle.
 *
 * `enableOfflineQueue: false` and a single retry mean an unavailable store
 * fails the request fast instead of building an unbounded backlog.
 */
export function createThrottleRedisClient(
  url: string,
  timeoutMs: number,
  onError: (message: string) => void,
): Redis {
  const client = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: timeoutMs,
    lazyConnect: false,
  });

  // ioredis emits 'error' on every failed reconnect attempt; without a listener
  // Node treats it as an unhandled error and exits.
  client.on("error", (error: Error) => {
    onError(error.message);
  });

  return client;
}

export interface ThrottleLimiterOptions {
  settings: ThrottleSettings;
  messages: ThrottleMessages;
  /** Full key prefix for this bucket, e.g. `learnpassport:auth:rl:login-ip`. */
  keyPrefix: string;
  points: number;
  windowSeconds: number;
  blockSeconds: number;
  /** Shared client; `null` selects the in-process store. */
  client: Redis | null;
}

/**
 * One fixed-window bucket with a fail-closed error contract.
 *
 * `RateLimiterRedis` rejects with a `RateLimiterRes` when the bucket is blocked
 * and with a driver error when the store is unavailable; the two cases map to
 * 429 and 503 respectively and are never silently swallowed.
 */
export class ThrottleLimiter {
  private readonly limiter: RateLimiterAbstract;

  constructor(private readonly options: ThrottleLimiterOptions) {
    this.limiter =
      options.settings.store === "redis" && options.client
        ? new RateLimiterRedis({
            storeClient: options.client,
            keyPrefix: options.keyPrefix,
            points: options.points,
            duration: options.windowSeconds,
            blockDuration: options.blockSeconds,
          })
        : new RateLimiterMemory({
            keyPrefix: options.keyPrefix,
            points: options.points,
            duration: options.windowSeconds,
            blockDuration: options.blockSeconds,
          });
  }

  async consume(key: string, requestId: string): Promise<ThrottleResult> {
    try {
      const result = await withTimeout(
        this.limiter.consume(key, 1),
        this.options.settings.timeoutMs,
      );

      return { quotaExhausted: (result?.remainingPoints ?? 1) <= 0 };
    } catch (error) {
      if (error instanceof ThrottleStoreTimeoutError) {
        throw ApiException.throttleUnavailable(
          requestId,
          this.options.messages.unavailable,
        );
      }

      const rejection = readRateLimiterRejection(error);

      if (rejection) {
        throw ApiException.rateLimited(
          requestId,
          rejection.msBeforeNext / 1000,
          this.options.messages.rateLimited,
        );
      }

      throw ApiException.throttleUnavailable(
        requestId,
        this.options.messages.unavailable,
      );
    }
  }
}

/**
 * Distinguishes "the bucket is blocked" (a `RateLimiterRes` rejection) from
 * "the store is broken". Structural check instead of `instanceof` so a
 * duplicated library instance cannot misclassify it.
 */
export function readRateLimiterRejection(
  value: unknown,
): { msBeforeNext: number } | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const candidate = value as {
    msBeforeNext?: unknown;
    remainingPoints?: unknown;
  };

  if (
    typeof candidate.msBeforeNext !== "number" ||
    typeof candidate.remainingPoints !== "number"
  ) {
    return null;
  }

  return { msBeforeNext: candidate.msBeforeNext };
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  // A late rejection after the timeout must not become an unhandled rejection.
  promise.catch(() => undefined);

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ThrottleStoreTimeoutError());
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
