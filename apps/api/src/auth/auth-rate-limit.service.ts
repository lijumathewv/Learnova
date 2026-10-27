import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import type Redis from "ioredis";
import {
  resolveAuthRateLimitConfig,
  type AuthRateLimitConfig,
  type AuthRateLimitPolicy,
} from "../common/auth-config";
import { AUTH_MESSAGES } from "../common/api-errors";
import { digestForRateLimitKey } from "../common/request-context";
import {
  createThrottleRedisClient,
  ThrottleLimiter,
  type ThrottleResult,
} from "../common/throttle";

/** Route ids from `AUTH_ROUTES` that this service throttles. */
export type AuthRouteId = "auth.login" | "auth.refresh";

export type AuthThrottleScope = "IP" | "ACCOUNT" | "TOKEN";

/**
 * Every bucket this service owns (Phase 4.2.4 added the recovery group).
 *
 * The bucket name is also the Redis key prefix, so a counter can never be shared
 * between two different policies by accident.
 */
export const AUTH_THROTTLE_BUCKETS = [
  "login-ip",
  "login-account",
  "refresh-ip",
  "refresh-token",
  "verify-ip",
  "verify-token",
  "resend-ip",
  "resend-account",
  "forgot-ip",
  "forgot-account",
  "reset-ip",
  "reset-token",
] as const;
export type AuthThrottleBucket = (typeof AUTH_THROTTLE_BUCKETS)[number];

export interface AuthThrottleResult extends ThrottleResult {
  /** Which bucket answered the last consumption; recorded only in audit. */
  scope: AuthThrottleScope;
}

const MESSAGES = {
  login: {
    rateLimited: AUTH_MESSAGES.loginRateLimited,
    unavailable: AUTH_MESSAGES.unavailable,
  },
  refresh: {
    rateLimited: AUTH_MESSAGES.refreshRateLimited,
    unavailable: AUTH_MESSAGES.unavailable,
  },
  verify: {
    rateLimited: AUTH_MESSAGES.verifyRateLimited,
    unavailable: AUTH_MESSAGES.unavailable,
  },
  resend: {
    rateLimited: AUTH_MESSAGES.resendRateLimited,
    unavailable: AUTH_MESSAGES.unavailable,
  },
  forgot: {
    rateLimited: AUTH_MESSAGES.forgotRateLimited,
    unavailable: AUTH_MESSAGES.unavailable,
  },
  reset: {
    rateLimited: AUTH_MESSAGES.resetRateLimited,
    unavailable: AUTH_MESSAGES.unavailable,
  },
} as const;

/** Bucket -> (policy, message group, audit scope). One table, no drift. */
function bucketPlan(config: AuthRateLimitConfig): Record<
  AuthThrottleBucket,
  { policy: AuthRateLimitPolicy; messages: { rateLimited: string; unavailable: string }; scope: AuthThrottleScope }
> {
  return {
    "login-ip": { policy: config.loginIp, messages: MESSAGES.login, scope: "IP" },
    "login-account": { policy: config.loginAccount, messages: MESSAGES.login, scope: "ACCOUNT" },
    "refresh-ip": { policy: config.refreshIp, messages: MESSAGES.refresh, scope: "IP" },
    "refresh-token": { policy: config.refreshToken, messages: MESSAGES.refresh, scope: "TOKEN" },
    "verify-ip": { policy: config.verifyIp, messages: MESSAGES.verify, scope: "IP" },
    "verify-token": { policy: config.verifyToken, messages: MESSAGES.verify, scope: "TOKEN" },
    "resend-ip": { policy: config.resendIp, messages: MESSAGES.resend, scope: "IP" },
    "resend-account": { policy: config.resendAccount, messages: MESSAGES.resend, scope: "ACCOUNT" },
    "forgot-ip": { policy: config.forgotIp, messages: MESSAGES.forgot, scope: "IP" },
    "forgot-account": { policy: config.forgotAccount, messages: MESSAGES.forgot, scope: "ACCOUNT" },
    "reset-ip": { policy: config.resetIp, messages: MESSAGES.reset, scope: "IP" },
    "reset-token": { policy: config.resetToken, messages: MESSAGES.reset, scope: "TOKEN" },
  };
}

/**
 * Distributed throttle for every authentication endpoint.
 *
 * Login and refresh (Phase 4.2.3): `login:ip` stops single-origin automation,
 * `login:account` slows distributed attempts against one address (what a
 * credential-stuffing list looks like), `refresh:ip` bounds refresh traffic from
 * one origin and `refresh:token` bounds attempts against one refresh digest.
 *
 * Verification and recovery (Phase 4.2.4): `verify:ip`/`verify:token` bound
 * guessing at a verification link, `resend:ip`/`resend:account` bound
 * verification mail so one address or origin cannot flood an inbox,
 * `forgot:ip`/`forgot:account` do the same for reset mail, and
 * `reset:ip`/`reset:token` bound attempts against one reset digest.
 *
 * Keys carry digests, never addresses or tokens, so a Redis dump reveals no
 * personal data. The store is Redis in every environment that has a Redis URL;
 * unavailability fails closed with 503 (never "allow everything").
 */
@Injectable()
export class AuthRateLimitService implements OnModuleDestroy {
  private readonly logger = new Logger(AuthRateLimitService.name);
  private readonly config: AuthRateLimitConfig;
  private readonly redis: Redis | null;
  private readonly limiters: Record<AuthThrottleBucket, ThrottleLimiter>;
  private readonly scopes: Record<AuthThrottleBucket, AuthThrottleScope>;

  constructor() {
    this.config = resolveAuthRateLimitConfig();
    this.redis =
      this.config.store === "redis" && this.config.redisUrl
        ? createThrottleRedisClient(this.config.redisUrl, this.config.timeoutMs, (message) =>
            this.logger.warn(`Auth rate-limit store error: ${message}`),
          )
        : null;

    const plan = bucketPlan(this.config);

    this.limiters = Object.fromEntries(
      AUTH_THROTTLE_BUCKETS.map((bucket) => [
        bucket,
        this.build(bucket, plan[bucket].policy, plan[bucket].messages),
      ]),
    ) as Record<AuthThrottleBucket, ThrottleLimiter>;
    this.scopes = Object.fromEntries(
      AUTH_THROTTLE_BUCKETS.map((bucket) => [bucket, plan[bucket].scope]),
    ) as Record<AuthThrottleBucket, AuthThrottleScope>;

    if (this.config.store === "memory") {
      // Allowed only outside production (the configuration refuses it there), so
      // this is a reminder rather than a failure.
      this.logger.warn(
        "Auth throttle: in-memory store (single process only; not for production).",
      );
    }
  }

  /**
   * Consumes one point from `bucket` for `key`.
   *
   * Callers pass a scope-prefixed digest key (`verify:ip:<digest>`), so two
   * policies can never collide even though they share this method.
   */
  async consumeBucket(
    bucket: AuthThrottleBucket,
    key: string,
    requestId: string,
  ): Promise<AuthThrottleResult> {
    const result = await this.limiters[bucket].consume(key, requestId);

    return { ...result, scope: this.scopes[bucket] };
  }

  /** Consumes one point from the per-IP login bucket. */
  async consumeLoginIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "login-ip",
      `login:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /** Consumes one point from the per-account login bucket. */
  async consumeLoginAccount(input: {
    normalizedEmail: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "login-account",
      `login:account:${digestForRateLimitKey(input.normalizedEmail)}`,
      input.requestId,
    );
  }

  /** Consumes one point from the per-IP refresh bucket. */
  async consumeRefreshIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "refresh-ip",
      `refresh:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /**
   * Consumes one point from the per-token refresh bucket.
   *
   * Only the digest reaches the store; the raw token never leaves the request.
   */
  async consumeRefreshToken(input: {
    refreshToken: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "refresh-token",
      `refresh:token:${digestForRateLimitKey(input.refreshToken)}`,
      input.requestId,
    );
  }

  /** Verification-link consumption, per client IP. */
  async consumeVerifyIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "verify-ip",
      `verify:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /**
   * Verification-link consumption, per presented token.
   *
   * This bucket is what stops token guessing: the raw value is digested here and
   * only the digest becomes a store key.
   */
  async consumeVerifyToken(input: {
    token: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "verify-token",
      `verify:token:${digestForRateLimitKey(input.token)}`,
      input.requestId,
    );
  }

  /** Resend-verification requests, per client IP. */
  async consumeResendIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "resend-ip",
      `resend:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /** Resend-verification requests, per normalized email digest. */
  async consumeResendAccount(input: {
    normalizedEmail: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "resend-account",
      `resend:account:${digestForRateLimitKey(input.normalizedEmail)}`,
      input.requestId,
    );
  }

  /** Forgot-password requests, per client IP. */
  async consumeForgotIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "forgot-ip",
      `forgot:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /** Forgot-password requests, per normalized email digest. */
  async consumeForgotAccount(input: {
    normalizedEmail: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "forgot-account",
      `forgot:account:${digestForRateLimitKey(input.normalizedEmail)}`,
      input.requestId,
    );
  }

  /** Reset-password attempts, per client IP. */
  async consumeResetIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "reset-ip",
      `reset:ip:${digestForRateLimitKey(input.clientIp)}`,
      input.requestId,
    );
  }

  /** Reset-password attempts, per presented token. */
  async consumeResetToken(input: {
    token: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return this.consumeBucket(
      "reset-token",
      `reset:token:${digestForRateLimitKey(input.token)}`,
      input.requestId,
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => undefined);
    }
  }

  private build(
    suffix: string,
    policy: AuthRateLimitPolicy,
    messages: { rateLimited: string; unavailable: string },
  ): ThrottleLimiter {
    return new ThrottleLimiter({
      settings: {
        store: this.config.store,
        timeoutMs: this.config.timeoutMs,
      },
      messages,
      keyPrefix: `${this.config.keyPrefix}:${suffix}`,
      points: policy.points,
      windowSeconds: policy.windowSeconds,
      blockSeconds: policy.blockSeconds,
      client: this.redis,
    });
  }
}
