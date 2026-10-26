import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import {
  resolveIdempotencyConfig,
  type IdempotencyConfig,
} from "../common/app-config";
import { PrismaService } from "../prisma/prisma.service";

export interface IdempotencyReservationInput {
  /** Route id from `AUTH_ROUTES`. */
  scope: string;
  key: string;
  requestHash: string;
}

export type IdempotencyReservation =
  /** This caller owns the attempt and must complete or release it. */
  | { status: "RESERVED"; recordId: string }
  /** The first attempt committed; return the stored response unchanged. */
  | { status: "REPLAY"; responseStatus: number; responseBody: unknown }
  /** Same key, different payload: the client reused a key by mistake. */
  | { status: "REUSED" }
  /** Another attempt with this key is still running. */
  | { status: "IN_PROGRESS"; retryAfterSeconds: number };

/**
 * Durable idempotency ledger for registration.
 *
 * Stored in PostgreSQL, not in memory: an in-memory map would lose its state on
 * restart and would give each instance its own view, so a retry routed to a
 * different pod could create a second account. The table has a unique
 * `(scope, key)` constraint, so the database - not application code - decides
 * which attempt wins a race.
 *
 * The stored request hash covers only non-secret fields: a password is never
 * part of a fingerprint that is persisted.
 */
@Injectable()
export class RegistrationIdempotencyService {
  private readonly logger = new Logger(RegistrationIdempotencyService.name);
  private readonly config: IdempotencyConfig;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    this.config = resolveIdempotencyConfig();
  }

  /**
   * Canonical digest of the non-secret request fields.
   *
   * Keys are sorted recursively so equivalent payloads produce one digest, and
   * the route scope is included so the same key on two routes cannot collide.
   */
  fingerprint(scope: string, fields: Record<string, unknown>): string {
    const canonical = JSON.stringify({ scope, fields: sortDeep(fields) });

    return createHash("sha256").update(canonical).digest("hex");
  }

  async reserve(
    input: IdempotencyReservationInput,
  ): Promise<IdempotencyReservation> {
    const now = Date.now();
    const expiresAt = new Date(now + this.config.ttlHours * 3_600_000);
    const lockExpiresAt = new Date(now + this.config.lockSeconds * 1_000);

    try {
      const created = await this.prisma.idempotencyKey.create({
        data: {
          scope: input.scope,
          key: input.key,
          requestHash: input.requestHash,
          lockExpiresAt,
          expiresAt,
        },
        select: { id: true },
      });

      return { status: "RESERVED", recordId: created.id };
    } catch (error) {
      // A concurrent attempt with the same key won the insert.
      if (!isUniqueConstraintError(error)) {
        throw error;
      }
    }

    return this.inspectExisting(input, now);
  }

  /**
   * Marks the reservation as committed inside the caller's transaction.
   *
   * Both the account and its idempotency row commit together, so a replay can
   * only ever return a response whose account really exists.
   */
  async completeInTransaction(
    tx: Prisma.TransactionClient,
    recordId: string,
    responseStatus: number,
    responseBody: Record<string, unknown>,
  ): Promise<void> {
    const now = new Date();

    await tx.idempotencyKey.update({
      where: { id: recordId },
      data: {
        completedAt: now,
        responseStatus,
        responseBody: responseBody as Prisma.InputJsonObject,
        // The attempt is finished; nothing may still be waiting on the lock.
        lockExpiresAt: now,
      },
    });
  }

  /**
   * Removes an unfinished reservation after a failed attempt so the client can
   * retry the same key instead of being blocked for `IDEMPOTENCY_LOCK_SECONDS`.
   *
   * Never deletes a completed row: that response must stay replayable.
   */
  async release(recordId: string): Promise<void> {
    try {
      await this.prisma.idempotencyKey.deleteMany({
        where: { id: recordId, completedAt: null },
      });
    } catch (error) {
      // Only latency is lost: the lock expires on its own.
      this.logger.warn(
        `Failed to release idempotency reservation ${recordId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  private async inspectExisting(
    input: IdempotencyReservationInput,
    now: number,
  ): Promise<IdempotencyReservation> {
    const existing = await this.prisma.idempotencyKey.findUnique({
      where: { scope_key: { scope: input.scope, key: input.key } },
      select: {
        id: true,
        requestHash: true,
        completedAt: true,
        responseStatus: true,
        responseBody: true,
        lockExpiresAt: true,
        expiresAt: true,
      },
    });

    if (!existing) {
      // The row disappeared between the insert and this read (a release). Let
      // the caller retry instead of guessing: a 409 is safer than a duplicate.
      return { status: "IN_PROGRESS", retryAfterSeconds: 1 };
    }

    const expired = existing.expiresAt.getTime() <= now;

    if (!expired && existing.requestHash !== input.requestHash) {
      return { status: "REUSED" };
    }

    if (!expired && existing.completedAt !== null && existing.responseStatus !== null) {
      return {
        status: "REPLAY",
        responseStatus: existing.responseStatus,
        responseBody: existing.responseBody,
      };
    }

    const lockedUntil = existing.lockExpiresAt.getTime();

    if (!expired && lockedUntil > now && existing.completedAt === null) {
      return {
        status: "IN_PROGRESS",
        retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - now) / 1_000)),
      };
    }

    // Take the reservation over: either the previous attempt crashed and its
    // lock expired, or the whole record is past its TTL and may be reused.
    const takeover = await this.prisma.idempotencyKey.updateMany({
      where: {
        id: existing.id,
        OR: [{ lockExpiresAt: { lte: new Date(now) } }, { expiresAt: { lte: new Date(now) } }],
      },
      data: {
        requestHash: input.requestHash,
        completedAt: null,
        responseStatus: null,
        responseBody: Prisma.DbNull,
        lockExpiresAt: new Date(now + this.config.lockSeconds * 1_000),
        expiresAt: new Date(now + this.config.ttlHours * 3_600_000),
      },
    });

    if (takeover.count === 0) {
      // Another instance took the lock first.
      return { status: "IN_PROGRESS", retryAfterSeconds: 1 };
    }

    return { status: "RESERVED", recordId: existing.id };
  }
}

/** Sorts object keys recursively so equal payloads serialize identically. */
function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortDeep);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, sortDeep(entry)]),
    );
  }

  return value;
}

/** Prisma's unique-constraint violation code (P2002). */
export function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  );
}
