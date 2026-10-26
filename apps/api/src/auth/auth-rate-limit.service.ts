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
} as const;

/**
 * Distributed throttle for login and refresh.
 *
 * Four independent buckets, each with its own policy:
 * - `login:ip` stops single-origin automation;
 * - `login:account` slows distributed attempts against one address, which is
 *   what a credential-stuffing list looks like;
 * - `refresh:ip` bounds refresh traffic from one origin;
 * - `refresh:token` bounds attempts against one refresh digest, so a stolen
 *   token cannot be probed at full speed.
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
  private readonly limiters: {
    loginIp: ThrottleLimiter;
    loginAccount: ThrottleLimiter;
    refreshIp: ThrottleLimiter;
    refreshToken: ThrottleLimiter;
  };

  constructor() {
    this.config = resolveAuthRateLimitConfig();
    this.redis =
      this.config.store === "redis" && this.config.redisUrl
        ? createThrottleRedisClient(this.config.redisUrl, this.config.timeoutMs, (message) =>
            this.logger.warn(`Auth rate-limit store error: ${message}`),
          )
        : null;

    this.limiters = {
      loginIp: this.build("login-ip", this.config.loginIp, MESSAGES.login),
      loginAccount: this.build("login-account", this.config.loginAccount, MESSAGES.login),
      refreshIp: this.build("refresh-ip", this.config.refreshIp, MESSAGES.refresh),
      refreshToken: this.build("refresh-token", this.config.refreshToken, MESSAGES.refresh),
    };

    if (this.config.store === "memory") {
      // Allowed only outside production (the configuration refuses it there), so
      // this is a reminder rather than a failure.
      this.logger.warn(
        "Auth throttle: in-memory store (single process only; not for production).",
      );
    }
  }

  /** Consumes one point from the per-IP login bucket. */
  async consumeLoginIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return {
      ...(await this.limiters.loginIp.consume(
        `login:ip:${digestForRateLimitKey(input.clientIp)}`,
        input.requestId,
      )),
      scope: "IP",
    };
  }

  /** Consumes one point from the per-account login bucket. */
  async consumeLoginAccount(input: {
    normalizedEmail: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return {
      ...(await this.limiters.loginAccount.consume(
        `login:account:${digestForRateLimitKey(input.normalizedEmail)}`,
        input.requestId,
      )),
      scope: "ACCOUNT",
    };
  }

  /** Consumes one point from the per-IP refresh bucket. */
  async consumeRefreshIp(input: {
    clientIp: string;
    requestId: string;
  }): Promise<AuthThrottleResult> {
    return {
      ...(await this.limiters.refreshIp.consume(
        `refresh:ip:${digestForRateLimitKey(input.clientIp)}`,
        input.requestId,
      )),
      scope: "IP",
    };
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
    return {
      ...(await this.limiters.refreshToken.consume(
        `refresh:token:${digestForRateLimitKey(input.refreshToken)}`,
        input.requestId,
      )),
      scope: "TOKEN",
    };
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
