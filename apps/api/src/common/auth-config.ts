import { readInteger, type Env } from "./app-config";

/**
 * Environment-backed configuration for Phase 4.2.3 authentication.
 *
 * Every value is read and validated once at start-up. A missing secret, a weak
 * production secret, an unknown or non-HTTPS origin or a contradictory TTL
 * stops the process instead of degrading a security control at request time.
 *
 * Defaults (15 min access, 7 day refresh, 30 day session) implement the values
 * approved for this phase; they are recorded in `docs/Phase4/AUTH_SESSIONS.md`.
 */

/** HS256 needs at least 256 bits of key material; a shorter secret is refused. */
export const MIN_ACCESS_TOKEN_SECRET_LENGTH = 32;

export const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const DEFAULT_REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
export const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * Values that look like a secret but are not one. They are refused in every
 * environment so a copied example value can never sign a real token.
 */
const WEAK_SECRET_VALUES = new Set([
  "changeme",
  "change-me",
  "development",
  "jwt-secret",
  "learnova",
  "learnpassport",
  "learnpassport-api",
  "password",
  "secret",
  "supersecret",
  "test",
  "test-secret",
  "your-secret-here",
]);

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const ISSUER_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;
const COOKIE_DOMAIN_PATTERN =
  /^\.?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export type AuthCookieSameSite = "lax" | "strict";

export interface AccessTokenKeyRing {
  /** Key id used for every new signature. */
  activeKeyId: string;
  /** `kid -> secret`, including the active key and any retained verify-only keys. */
  keys: ReadonlyMap<string, string>;
}

export interface AccessTokenConfig {
  issuer: string;
  audience: string;
  ttlSeconds: number;
  keyRing: AccessTokenKeyRing;
}

export interface AuthCookieConfig {
  /** `Secure` attribute. Always true in production; browsers need it over HTTPS. */
  secure: boolean;
  sameSite: AuthCookieSameSite;
  /** `Domain` attribute; `null` keeps the cookie host-only (the default). */
  domain: string | null;
  accessTtlSeconds: number;
  refreshTtlSeconds: number;
  csrfTtlSeconds: number;
}

export interface AuthConfig {
  accessToken: AccessTokenConfig;
  refreshTokenTtlSeconds: number;
  sessionTtlSeconds: number;
  /** Window in which a replay of a just-consumed token is treated as a retry. */
  refreshReuseGraceSeconds: number;
  /** Minimum gap between `lastActivityAt` writes; 0 disables the touch. */
  activityTouchSeconds: number;
  cookies: AuthCookieConfig;
  /** Exact browser origins allowed to send credentialed requests. */
  allowedOrigins: readonly string[];
}

export interface AuthRateLimitPolicy {
  points: number;
  windowSeconds: number;
  blockSeconds: number;
}

export interface AuthRateLimitConfig {
  store: "redis" | "memory";
  redisUrl: string | null;
  keyPrefix: string;
  timeoutMs: number;
  /** Attempts per client IP, across all accounts. */
  loginIp: AuthRateLimitPolicy;
  /** Attempts per normalized email, across all IPs. */
  loginAccount: AuthRateLimitPolicy;
  /** Refresh attempts per client IP. */
  refreshIp: AuthRateLimitPolicy;
  /** Refresh attempts per refresh-token digest. */
  refreshToken: AuthRateLimitPolicy;
  /** Verification-link consumption per client IP (Phase 4.2.4). */
  verifyIp: AuthRateLimitPolicy;
  /** Verification-link consumption per presented token digest. */
  verifyToken: AuthRateLimitPolicy;
  /** Resend-verification requests per client IP. */
  resendIp: AuthRateLimitPolicy;
  /** Resend-verification requests per normalized email digest. */
  resendAccount: AuthRateLimitPolicy;
  /** Forgot-password requests per client IP. */
  forgotIp: AuthRateLimitPolicy;
  /** Forgot-password requests per normalized email digest. */
  forgotAccount: AuthRateLimitPolicy;
  /** Reset-password attempts per client IP. */
  resetIp: AuthRateLimitPolicy;
  /** Reset-password attempts per presented token digest. */
  resetToken: AuthRateLimitPolicy;
}

/**
 * Development origins. They are only the default when `NODE_ENV` is not
 * `production`; a production deployment must list its origins explicitly.
 */
export const DEVELOPMENT_ALLOWED_ORIGINS = Object.freeze([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:4000",
  "http://127.0.0.1:4000",
]);

function readSecret(env: Env, name: string): string {
  const value = env[name]?.trim();

  if (!value) {
    throw new Error(
      `${name} is required. Generate one with ` +
        '`node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"`.',
    );
  }

  if (WEAK_SECRET_VALUES.has(value.toLowerCase())) {
    throw new Error(
      `${name} is a placeholder value and cannot be used to sign tokens.`,
    );
  }

  if (value.length < MIN_ACCESS_TOKEN_SECRET_LENGTH) {
    throw new Error(
      `${name} must be at least ${MIN_ACCESS_TOKEN_SECRET_LENGTH} characters.`,
    );
  }

  return value;
}

function readKeyId(env: Env): string {
  const value = env.AUTH_ACCESS_TOKEN_KEY_ID?.trim() || "k1";

  if (!KEY_ID_PATTERN.test(value)) {
    throw new Error(
      "AUTH_ACCESS_TOKEN_KEY_ID must be 1-32 characters of letters, digits, '_' or '-'.",
    );
  }

  return value;
}

function readIssuerSetting(env: Env, name: string, fallback: string): string {
  const value = env[name]?.trim() || fallback;

  if (!ISSUER_PATTERN.test(value)) {
    throw new Error(
      `${name} must be 1-128 characters of letters, digits or '.', '_', ':', '/', '-'.`,
    );
  }

  return value;
}

/**
 * `AUTH_ACCESS_TOKEN_PREVIOUS_KEYS` carries retained verification keys during a
 * rotation: `kid:secret,kid:secret`. Keeping the old key listed lets tokens
 * signed before the rotation keep working until they expire, so a key can be
 * rotated without a database reset or a forced sign-out.
 */
function readPreviousKeys(env: Env): Map<string, string> {
  const keys = new Map<string, string>();
  const raw = env.AUTH_ACCESS_TOKEN_PREVIOUS_KEYS?.trim();

  if (!raw) {
    return keys;
  }

  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();

    if (!trimmed) {
      continue;
    }

    const separator = trimmed.indexOf(":");
    const keyId = separator > 0 ? trimmed.slice(0, separator).trim() : "";
    const secret = separator > 0 ? trimmed.slice(separator + 1).trim() : "";

    if (!KEY_ID_PATTERN.test(keyId) || !secret) {
      throw new Error(
        "AUTH_ACCESS_TOKEN_PREVIOUS_KEYS must be a comma-separated list of `kid:secret` pairs.",
      );
    }

    if (secret.length < MIN_ACCESS_TOKEN_SECRET_LENGTH) {
      throw new Error(
        `Every AUTH_ACCESS_TOKEN_PREVIOUS_KEYS secret must be at least ${MIN_ACCESS_TOKEN_SECRET_LENGTH} characters.`,
      );
    }

    if (WEAK_SECRET_VALUES.has(secret.toLowerCase())) {
      throw new Error(
        "AUTH_ACCESS_TOKEN_PREVIOUS_KEYS contains a placeholder secret that cannot verify tokens.",
      );
    }

    keys.set(keyId, secret);
  }

  return keys;
}

/** Normalizes `scheme://host[:port]` and rejects anything else (paths, wildcards). */
export function normalizeOrigin(value: string): string | null {
  const trimmed = value.trim();

  if (!trimmed || trimmed.includes("*")) {
    return null;
  }

  let parsed: URL;

  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  if (parsed.username || parsed.password) {
    return null;
  }

  // An origin allowlist entry is an origin, not a URL: no path, query or hash.
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return null;
  }

  return parsed.origin.toLowerCase();
}

function readAllowedOrigins(env: Env, isProduction: boolean): readonly string[] {
  const raw = env.AUTH_ALLOWED_ORIGINS?.trim();

  if (!raw) {
    if (isProduction) {
      throw new Error(
        "AUTH_ALLOWED_ORIGINS is required when NODE_ENV=production (comma-separated https origins).",
      );
    }

    return DEVELOPMENT_ALLOWED_ORIGINS;
  }

  const origins = new Set<string>();

  for (const entry of raw.split(",")) {
    if (!entry.trim()) {
      continue;
    }

    const origin = normalizeOrigin(entry);

    if (!origin) {
      throw new Error(
        `AUTH_ALLOWED_ORIGINS entry '${entry.trim()}' is not an origin (expected https://host[:port] without a path or wildcard).`,
      );
    }

    if (isProduction && !origin.startsWith("https://")) {
      throw new Error(
        `AUTH_ALLOWED_ORIGINS entry '${origin}' must use https in production.`,
      );
    }

    origins.add(origin);
  }

  if (origins.size === 0) {
    throw new Error("AUTH_ALLOWED_ORIGINS is empty.");
  }

  return Object.freeze([...origins]);
}

function readCookieSecure(env: Env, isProduction: boolean): boolean {
  const raw = env.AUTH_COOKIE_SECURE?.trim().toLowerCase();

  if (!raw) {
    return isProduction;
  }

  if (raw !== "true" && raw !== "false") {
    throw new Error("AUTH_COOKIE_SECURE must be 'true' or 'false'.");
  }

  const secure = raw === "true";

  if (isProduction && !secure) {
    // A production deployment that serves auth cookies over plain HTTP would
    // leak the session to anyone on the path; refuse instead of allowing it.
    throw new Error(
      "AUTH_COOKIE_SECURE=false is not allowed when NODE_ENV=production.",
    );
  }

  return secure;
}

function readCookieSameSite(env: Env): AuthCookieSameSite {
  const raw = env.AUTH_COOKIE_SAMESITE?.trim().toLowerCase();

  if (!raw) {
    return "lax";
  }

  if (raw === "lax" || raw === "strict") {
    return raw;
  }

  // `SameSite=None` would require Secure and would remove the browser's own
  // cross-site protection, so it is not offered at all.
  throw new Error("AUTH_COOKIE_SAMESITE must be 'lax' or 'strict'.");
}

function readCookieDomain(env: Env): string | null {
  const raw = env.AUTH_COOKIE_DOMAIN?.trim();

  if (!raw) {
    return null;
  }

  if (!COOKIE_DOMAIN_PATTERN.test(raw) || raw.toLowerCase().includes("localhost")) {
    throw new Error(
      "AUTH_COOKIE_DOMAIN must be a registrable domain such as 'learnova.com' (no scheme, port or path).",
    );
  }

  return raw.toLowerCase();
}

export function resolveAuthConfig(env: Env = process.env): AuthConfig {
  const isProduction = env.NODE_ENV === "production";
  const activeKeyId = readKeyId(env);
  const keys = readPreviousKeys(env);

  // The active key always wins, so a stale entry in the previous list cannot
  // silently keep signing tokens with an old secret.
  keys.set(activeKeyId, readSecret(env, "AUTH_ACCESS_TOKEN_SECRET"));

  const accessTokenTtlSeconds = readInteger(
    env,
    "AUTH_ACCESS_TOKEN_TTL_SECONDS",
    DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
    60,
    3_600,
  );
  const refreshTokenTtlSeconds = readInteger(
    env,
    "AUTH_REFRESH_TOKEN_TTL_SECONDS",
    DEFAULT_REFRESH_TOKEN_TTL_SECONDS,
    300,
    2_592_000,
  );
  const sessionTtlSeconds = readInteger(
    env,
    "AUTH_SESSION_TTL_SECONDS",
    DEFAULT_SESSION_TTL_SECONDS,
    3_600,
    31_536_000,
  );

  if (refreshTokenTtlSeconds >= sessionTtlSeconds) {
    // A rolling refresh window at or beyond the absolute session lifetime would
    // let a session live for ever; the token must be the shorter value.
    throw new Error(
      "AUTH_REFRESH_TOKEN_TTL_SECONDS must be shorter than AUTH_SESSION_TTL_SECONDS.",
    );
  }

  return {
    accessToken: {
      issuer: readIssuerSetting(env, "AUTH_ACCESS_TOKEN_ISSUER", "learnpassport-api"),
      audience: readIssuerSetting(
        env,
        "AUTH_ACCESS_TOKEN_AUDIENCE",
        "learnpassport-clients",
      ),
      ttlSeconds: accessTokenTtlSeconds,
      keyRing: { activeKeyId, keys },
    },
    refreshTokenTtlSeconds,
    sessionTtlSeconds,
    refreshReuseGraceSeconds: readInteger(
      env,
      "AUTH_REFRESH_REUSE_GRACE_SECONDS",
      10,
      0,
      300,
    ),
    activityTouchSeconds: readInteger(
      env,
      "AUTH_SESSION_ACTIVITY_TOUCH_SECONDS",
      60,
      0,
      3_600,
    ),
    cookies: {
      secure: readCookieSecure(env, isProduction),
      sameSite: readCookieSameSite(env),
      domain: readCookieDomain(env),
      accessTtlSeconds: accessTokenTtlSeconds,
      refreshTtlSeconds: refreshTokenTtlSeconds,
      csrfTtlSeconds: sessionTtlSeconds,
    },
    allowedOrigins: readAllowedOrigins(env, isProduction),
  };
}

export function resolveAuthRateLimitConfig(
  env: Env = process.env,
): AuthRateLimitConfig {
  const storeValue = env.AUTH_RATE_LIMIT_STORE?.trim() || "redis";

  if (storeValue !== "redis" && storeValue !== "memory") {
    throw new Error("AUTH_RATE_LIMIT_STORE must be either 'redis' or 'memory'.");
  }

  if (storeValue === "memory" && env.NODE_ENV === "production") {
    // Parallel instances would each grant a full quota, so a process-local
    // counter cannot be the production implementation.
    throw new Error(
      "AUTH_RATE_LIMIT_STORE=memory is not allowed when NODE_ENV=production.",
    );
  }

  const redisUrl = env.REDIS_URL?.trim() || null;

  if (storeValue === "redis" && !redisUrl) {
    throw new Error("REDIS_URL is required when AUTH_RATE_LIMIT_STORE=redis.");
  }

  const windowSeconds = readInteger(env, "AUTH_RATE_LIMIT_WINDOW_SECONDS", 900, 60, 86_400);
  const loginBlockSeconds = readInteger(env, "AUTH_LOGIN_BLOCK_SECONDS", 900, 1, 86_400);
  const refreshBlockSeconds = readInteger(env, "AUTH_REFRESH_BLOCK_SECONDS", 300, 1, 86_400);
  // Recovery endpoints are mail-sending or credential-changing, so their window
  // is longer than the login window and their default quota is deliberately
  // small: a legitimate user needs one or two links, not ten.
  const recoveryWindowSeconds = readInteger(
    env,
    "AUTH_RECOVERY_WINDOW_SECONDS",
    3_600,
    60,
    86_400,
  );
  const recoveryBlockSeconds = readInteger(
    env,
    "AUTH_RECOVERY_BLOCK_SECONDS",
    900,
    1,
    86_400,
  );

  return {
    store: storeValue,
    redisUrl,
    keyPrefix: env.AUTH_RATE_LIMIT_PREFIX?.trim() || "learnpassport:auth:rl",
    timeoutMs: readInteger(env, "AUTH_RATE_LIMIT_TIMEOUT_MS", 1_500, 100, 10_000),
    loginIp: {
      points: readInteger(env, "AUTH_LOGIN_IP_POINTS", 20, 1, 10_000),
      windowSeconds,
      blockSeconds: loginBlockSeconds,
    },
    loginAccount: {
      points: readInteger(env, "AUTH_LOGIN_POINTS", 10, 1, 10_000),
      windowSeconds,
      blockSeconds: loginBlockSeconds,
    },
    refreshIp: {
      points: readInteger(env, "AUTH_REFRESH_IP_POINTS", 60, 1, 10_000),
      windowSeconds,
      blockSeconds: refreshBlockSeconds,
    },
    refreshToken: {
      points: readInteger(env, "AUTH_REFRESH_POINTS", 30, 1, 10_000),
      windowSeconds,
      blockSeconds: refreshBlockSeconds,
    },
    verifyIp: {
      points: readInteger(env, "AUTH_VERIFY_IP_POINTS", 30, 1, 10_000),
      windowSeconds: recoveryWindowSeconds,
      blockSeconds: recoveryBlockSeconds,
    },
    verifyToken: {
      points: readInteger(env, "AUTH_VERIFY_POINTS", 10, 1, 10_000),
      windowSeconds: recoveryWindowSeconds,
      blockSeconds: recoveryBlockSeconds,
    },
    resendIp: {
      points: readInteger(env, "AUTH_RESEND_IP_POINTS", 10, 1, 10_000),
      windowSeconds: recoveryWindowSeconds,
      blockSeconds: recoveryBlockSeconds,
    },
    resendAccount: {
      points: readInteger(env, "AUTH_RESEND_POINTS", 3, 1, 10_000),
      windowSeconds: recoveryWindowSeconds,
      blockSeconds: recoveryBlockSeconds,
    },
    forgotIp: {
      points: readInteger(env, "AUTH_FORGOT_IP_POINTS", 10, 1, 10_000),
      windowSeconds: recoveryWindowSeconds,
      blockSeconds: recoveryBlockSeconds,
    },
    forgotAccount: {
      points: readInteger(env, "AUTH_FORGOT_POINTS", 3, 1, 10_000),
      windowSeconds: recoveryWindowSeconds,
      blockSeconds: recoveryBlockSeconds,
    },
    resetIp: {
      points: readInteger(env, "AUTH_RESET_IP_POINTS", 20, 1, 10_000),
      windowSeconds: recoveryWindowSeconds,
      blockSeconds: recoveryBlockSeconds,
    },
    resetToken: {
      points: readInteger(env, "AUTH_RESET_POINTS", 10, 1, 10_000),
      windowSeconds: recoveryWindowSeconds,
      blockSeconds: recoveryBlockSeconds,
    },
  };
}
