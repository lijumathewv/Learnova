import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import type Redis from "ioredis";
import { GUARDIAN_MESSAGES } from "../common/api-errors";
import type {
  GuardianConfig,
  GuardianRateLimitPolicy,
} from "../common/guardian-config";
import { digestForRateLimitKey } from "../common/request-context";
import {
  createThrottleRedisClient,
  ThrottleLimiter,
  type ThrottleResult,
} from "../common/throttle";
import { GuardianConfigService } from "./guardian-config.service";

/**
 * Redis-backed throttles for the guardian-link workflow (Phase 4.2.5.1).
 *
 * Four buckets, all of them fail-closed:
 *
 * - `request:ip`      - how many invitations one origin may open;
 * - `request:account` - how many one parent account may open, across origins;
 * - `challenge:ip`    - how many redemption attempts one origin may make;
 * - `challenge:secret`- how many attempts one presented secret may receive.
 *
 * Keys carry digests only (the client IP and the presented secret are hashed), so a
 * Redis dump reveals no address and no invitation secret. The store is Redis
 * whenever a URL is configured; an unreachable store answers `503` instead of
 * silently allowing the request.
 */
export const GUARDIAN_THROTTLE_BUCKETS = [
  "request-ip",
  "request-account",
  "challenge-ip",
  "challenge-secret",
] as const;

export type GuardianThrottleBucket = (typeof GUARDIAN_THROTTLE_BUCKETS)[number];
export type GuardianThrottleScope = "IP" | "ACCOUNT" | "SECRET";

export interface GuardianThrottleResult extends ThrottleResult {
  /** Which bucket answered the last consumption; recorded only in audit. */
  scope: GuardianThrottleScope;
}

interface BucketPlanEntry {
  policy: GuardianRateLimitPolicy;
  message: string;
  scope: GuardianThrottleScope;
}

@Injectable()
export class GuardianRateLimitService implements OnModuleDestroy {
  private readonly logger = new Logger(GuardianRateLimitService.name);
  private readonly config: GuardianConfig;
  private readonly redis: Redis | null;
  private readonly limiters: Record<GuardianThrottleBucket, ThrottleLimiter>;
  private readonly scopes: Record<GuardianThrottleBucket, GuardianThrottleScope>;

  constructor(@Inject(GuardianConfigService) configService: GuardianConfigService) {
    this.config = configService.config;
    this.redis =
      this.config.rateLimit.store === "redis" && this.config.rateLimit.redisUrl
        ? createThrottleRedisClient(
            this.config.rateLimit.redisUrl,
            this.config.rateLimit.timeoutMs,
            (message) => this.logger.warn(`Guardian rate-limit store error: ${message}`),
          )
        : null;

    const plan = this.bucketPlan();

    this.limiters = Object.fromEntries(
      GUARDIAN_THROTTLE_BUCKETS.map((bucket) => [
        bucket,
        this.build(`${this.config.rateLimit.keyPrefix}:${bucket}`, plan[bucket].policy, {
          rateLimited: plan[bucket].message,
          unavailable: GUARDIAN_MESSAGES.unavailable,
        }),
      ]),
    ) as Record<GuardianThrottleBucket, ThrottleLimiter>;

    this.scopes = Object.fromEntries(
      GUARDIAN_THROTTLE_BUCKETS.map((bucket) => [bucket, plan[bucket].scope]),
    ) as Record<GuardianThrottleBucket, GuardianThrottleScope>;

    if (this.config.rateLimit.store === "memory") {
      this.logger.warn(
        "Guardian throttle: in-memory store (single process only; not for production).",
      );
    }
  }

  /** Invitation creation, per client IP. */
  async consumeRequestIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<GuardianThrottleResult> {
    return this.consumeBucket(
      "request-ip",
      `request:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /** Invitation creation, per authenticated parent account. */
  async consumeRequestAccount(input: {
    userId: string;
    requestId: string;
  }): Promise<GuardianThrottleResult> {
    return this.consumeBucket(
      "request-account",
      `request:account:${digestForRateLimitKey(input.userId)}`,
      input.requestId,
    );
  }

  /** Challenge redemption, per client IP. */
  async consumeChallengeIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<GuardianThrottleResult> {
    return this.consumeBucket(
      "challenge-ip",
      `challenge:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /**
   * Challenge redemption, per presented secret.
   *
   * This is the bucket that bounds guessing: the raw secret is digested here and
   * only the digest becomes a store key.
   */
  async consumeChallengeSecret(input: {
    challenge: string;
    requestId: string;
  }): Promise<GuardianThrottleResult> {
    return this.consumeBucket(
      "challenge-secret",
      `challenge:secret:${digestForRateLimitKey(input.challenge)}`,
      input.requestId,
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => undefined);
    }
  }

  private consumeBucket(
    bucket: GuardianThrottleBucket,
    key: string,
    requestId: string,
  ): Promise<GuardianThrottleResult> {
    return this.limiters[bucket]
      .consume(key, requestId)
      .then((result) => ({ ...result, scope: this.scopes[bucket] }));
  }

  private bucketPlan(): Record<GuardianThrottleBucket, BucketPlanEntry> {
    const { requestIp, requestAccount, challengeIp, challengeSecret } =
      this.config.rateLimit;

    return {
      "request-ip": {
        policy: requestIp,
        message: GUARDIAN_MESSAGES.requestRateLimited,
        scope: "IP",
      },
      "request-account": {
        policy: requestAccount,
        message: GUARDIAN_MESSAGES.requestRateLimited,
        scope: "ACCOUNT",
      },
      "challenge-ip": {
        policy: challengeIp,
        message: GUARDIAN_MESSAGES.consumeRateLimited,
        scope: "IP",
      },
      "challenge-secret": {
        policy: challengeSecret,
        message: GUARDIAN_MESSAGES.consumeRateLimited,
        scope: "SECRET",
      },
    };
  }

  private build(
    keyPrefix: string,
    policy: GuardianRateLimitPolicy,
    messages: { rateLimited: string; unavailable: string },
  ): ThrottleLimiter {
    return new ThrottleLimiter({
      settings: {
        store: this.config.rateLimit.store,
        timeoutMs: this.config.rateLimit.timeoutMs,
      },
      messages,
      keyPrefix,
      points: policy.points,
      windowSeconds: policy.windowSeconds,
      blockSeconds: policy.blockSeconds,
      client: this.redis,
    });
  }
}
