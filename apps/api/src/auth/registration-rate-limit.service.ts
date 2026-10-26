import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import {
  RateLimiterMemory,
  RateLimiterRedis,
  type RateLimiterAbstract,
} from "rate-limiter-flexible";
import Redis from "ioredis";
import {
  resolveRegistrationRateLimitConfig,
  type RegistrationRateLimitConfig,
} from "../common/app-config";
import { ApiException } from "../common/api-errors";
import { digestForRateLimitKey } from "../common/request-context";

/** Route ids from `AUTH_ROUTES` that this service throttles. */
export type RegistrationRouteId =
  | "auth.register.student"
  | "auth.register.teacher"
  | "auth.register.parent";

export type ThrottleScope = "IP" | "EMAIL";

export interface RegistrationThrottleInput {
  /** Route id this request is being throttled for. */
  routeId: RegistrationRouteId;
  requestId: string;
}

export interface RegistrationIpThrottleInput extends RegistrationThrottleInput {
  clientIp: string;
}

export interface RegistrationEmailThrottleInput extends RegistrationThrottleInput {
  normalizedEmail: string;
}

export interface ThrottleResult {
  /**
   * True when this request consumed the last point of the window. The caller
   * emits one audit row per window instead of one per blocked request, so a
   * flood of blocked attempts cannot amplify into database writes.
   */
  quotaExhausted: boolean;
}

class ThrottleStoreTimeoutError extends Error {
  constructor() {
    super("Throttle store did not answer in time.");
    this.name = "ThrottleStoreTimeoutError";
  }
}

/**
 * Registration-specific throttle.
 *
 * Two independent buckets per route:
 * - per client IP, which stops single-origin automation;
 * - per normalized email digest, which slows distributed attempts against one
 *   address.
 *
 * The default store is Redis (`RateLimiterRedis`), so every API instance shares
 * one counter. A process-local store is only allowed outside production and is
 * used by the automated tests. Unavailability fails closed with 503 instead of
 * letting unlimited registrations through.
 *
 * Rate limiting raises the cost of abuse; it does not by itself prevent it.
 */
@Injectable()
export class RegistrationRateLimitService implements OnModuleDestroy {
  private readonly logger = new Logger(RegistrationRateLimitService.name);
  private readonly config: RegistrationRateLimitConfig;
  private readonly limiter: RateLimiterAbstract;
  private readonly redis: Redis | null;

  constructor() {
    this.config = resolveRegistrationRateLimitConfig();

    if (this.config.store === "redis") {
      const client = new Redis(this.config.redisUrl as string, {
        // Never queue commands while disconnected: an unavailable store must
        // fail the request fast instead of building an unbounded backlog.
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectTimeout: this.config.timeoutMs,
        lazyConnect: false,
      });

      // ioredis emits 'error' on every failed reconnect attempt; without a
      // listener Node treats it as an unhandled error and exits.
      client.on("error", (error: Error) => {
        this.logger.warn(`Rate-limit store error: ${error.message}`);
      });

      this.redis = client;
      this.limiter = new RateLimiterRedis({
        storeClient: client,
        keyPrefix: this.config.keyPrefix,
        points: this.config.points,
        duration: this.config.windowSeconds,
        blockDuration: this.config.blockSeconds,
        rejectIfRedisNotReady: true,
      });
      this.logger.log(
        `Registration throttle: redis store, ${this.config.points}/${this.config.windowSeconds}s per IP and per email, ${this.config.blockSeconds}s block.`,
      );

      return;
    }

    this.redis = null;
    this.limiter = new RateLimiterMemory({
      keyPrefix: this.config.keyPrefix,
      points: this.config.points,
      duration: this.config.windowSeconds,
      blockDuration: this.config.blockSeconds,
    });
    this.logger.warn(
      "Registration throttle: in-memory store (single process only; not for production).",
    );
  }

  /**
   * Consumes one point from the per-IP bucket for this route.
   *
   * @throws ApiException 429 when the bucket is blocked, 503 when the store is
   * unavailable or too slow.
   */
  async consumeIpBucket(
    input: RegistrationIpThrottleInput,
  ): Promise<ThrottleResult> {
    return this.consume(
      `${input.routeId}:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /**
   * Consumes one point from the per-email bucket for this route.
   *
   * The key holds a digest, never the address: the store does not need to know
   * which email is being throttled, and a Redis dump should not contain one.
   */
  async consumeEmailBucket(
    input: RegistrationEmailThrottleInput,
  ): Promise<ThrottleResult> {
    return this.consume(
      `${input.routeId}:email:${digestForRateLimitKey(input.normalizedEmail)}`,
      input.requestId,
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      // `quit` flushes pending commands; the client is not reused after this.
      await this.redis.quit().catch(() => undefined);
    }
  }

  private async consume(
    key: string,
    requestId: string,
  ): Promise<{ quotaExhausted: boolean }> {
    try {
      const result = await withTimeout(
        this.limiter.consume(key, 1),
        this.config.timeoutMs,
      );

      return { quotaExhausted: (result?.remainingPoints ?? 1) <= 0 };
    } catch (error) {
      if (error instanceof ThrottleStoreTimeoutError) {
        this.logger.error(
          `Rate-limit store timed out after ${this.config.timeoutMs}ms requestId=${requestId}`,
        );
        throw ApiException.throttleUnavailable(requestId);
      }

      const rejection = readRateLimiterRejection(error);

      if (rejection) {
        // The library rejects with a RateLimiterRes when the bucket is blocked.
        throw ApiException.rateLimited(requestId, rejection.msBeforeNext / 1000);
      }

      this.logger.error(
        `Rate-limit store unavailable requestId=${requestId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      throw ApiException.throttleUnavailable(requestId);
    }
  }
}

/**
 * Distinguishes "the bucket is blocked" (a `RateLimiterRes` rejection) from
 * "the store is broken". Structural check instead of `instanceof` so a
 * duplicated library instance cannot misclassify it.
 */
function readRateLimiterRejection(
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

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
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
