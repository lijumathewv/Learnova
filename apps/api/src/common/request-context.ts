import { createHash, createHmac, randomUUID } from "node:crypto";

/**
 * Minimal structural view of an Express request.
 *
 * The API deliberately avoids `@types/express`: only these fields are used, and
 * keeping the contract structural means the request context can be unit tested
 * with plain objects.
 */
export interface RequestLike {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  /** Attached by RequestContextMiddleware. */
  requestId?: string;
  clientIp?: string;
}

export interface ResponseLike {
  setHeader(name: string, value: string): unknown;
}

export interface RequestContext {
  requestId: string;
  /** Peer address, or the address behind exactly `hops` trusted proxies. */
  clientIp: string;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{8,64}$/;
const UNKNOWN_IP = "unknown";

export function createRequestId(): string {
  return randomUUID();
}

/**
 * Reuses a client-supplied `X-Request-Id` only when it is well formed, so logs
 * cannot be polluted with attacker-controlled text.
 */
export function resolveRequestId(request: RequestLike): string {
  const header = readHeader(request, "x-request-id");

  return header && REQUEST_ID_PATTERN.test(header) ? header : createRequestId();
}

export function readHeader(
  request: RequestLike,
  name: string,
): string | undefined {
  const value = request.headers?.[name];

  if (typeof value === "string") {
    return value.trim() || undefined;
  }

  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0].trim() || undefined;
  }

  return undefined;
}

/**
 * Client IP resolution.
 *
 * `hops` is the number of reverse proxies in front of the API (default 0).
 * With 0, `X-Forwarded-For` is ignored entirely: a direct client cannot spoof
 * its address because the header is never read. With N > 0 the Nth entry from
 * the right is the address the outermost trusted proxy saw, and everything a
 * client appended to the left of it is discarded.
 */
export function resolveClientIp(request: RequestLike, hops: number): string {
  const socketAddress = normalizeIpAddress(request.socket?.remoteAddress);

  if (hops <= 0) {
    return socketAddress ?? UNKNOWN_IP;
  }

  const forwarded = readHeader(request, "x-forwarded-for");

  if (!forwarded) {
    return socketAddress ?? UNKNOWN_IP;
  }

  const entries = forwarded
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const index = entries.length - hops;

  if (index < 0) {
    // Fewer forwarded entries than trusted proxies: the header is not
    // trustworthy for this request.
    return socketAddress ?? UNKNOWN_IP;
  }

  return normalizeIpAddress(entries[index]) ?? socketAddress ?? UNKNOWN_IP;
}

/** Strips the IPv4-mapped IPv6 prefix so both forms share one rate-limit key. */
export function normalizeIpAddress(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();

  if (trimmed.length === 0) {
    return null;
  }

  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);

  return mapped ? mapped[1] : trimmed;
}

export function resolveRequestContext(
  request: RequestLike,
  hops: number,
): RequestContext {
  return {
    requestId: request.requestId ?? resolveRequestId(request),
    clientIp: request.clientIp ?? resolveClientIp(request, hops),
  };
}

/**
 * Pseudonymized IP digest stored in `AuditEvent.ipHash` (64 hex characters, as
 * the database CHECK requires).
 *
 * With `AUDIT_IP_HASH_SECRET` set this is an HMAC and the digest cannot be
 * recomputed without the secret. Without it the digest is a plain SHA-256 of a
 * low-entropy value, which is pseudonymization, not anonymization: brute force
 * over the IPv4 space is feasible. Documented as a known limitation.
 */
export function hashIpAddress(ip: string, secret: string | null): string {
  return secret
    ? createHmac("sha256", secret).update(ip).digest("hex")
    : createHash("sha256").update(ip).digest("hex");
}

/** Short, non-reversible digest used to build rate-limit keys. */
export function digestForRateLimitKey(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}
