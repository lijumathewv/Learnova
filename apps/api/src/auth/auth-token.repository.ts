import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AuthTokenPurpose } from "@learnpassport/contracts";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Every write to `AuthToken` goes through this repository (Phase 4.2.4).
 *
 * Token security properties live in one place, mirroring
 * `SessionRepositoryService` for refresh tokens:
 *
 * - only a SHA-256 hex digest is ever stored (the database CHECK enforces it);
 * - at most one active token exists per user and purpose (partial unique index),
 *   so issuing a token first revokes the previous one;
 * - consumption is a single conditional `UPDATE`, so exactly one of several
 *   concurrent requests can win and a replay is detected rather than ignored.
 *
 * Consumption compares against the *database* clock. Every API instance must
 * agree on whether a link has expired, and one instance's clock drift must not be
 * able to extend a token's life.
 */

/** A Prisma client or an interactive transaction client. */
type PrismaLike = PrismaService | Prisma.TransactionClient;

export type ConsumeOutcome =
  | { status: "CONSUMED"; tokenId: string; userId: string }
  /** No such digest: a forged, truncated or already-purged token. */
  | { status: "INVALID" }
  /** The token belongs to the other purpose (verification vs reset). */
  | { status: "WRONG_PURPOSE" }
  | { status: "ALREADY_CONSUMED" }
  | { status: "REVOKED" }
  | { status: "EXPIRED" };

@Injectable()
export class AuthTokenRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async issue(
    client: PrismaLike,
    input: {
      userId: string;
      purpose: AuthTokenPurpose;
      tokenHash: string;
      expiresAt: Date;
    },
  ): Promise<{ id: string }> {
    return client.authToken.create({
      data: {
        userId: input.userId,
        purpose: input.purpose,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
      },
      select: { id: true },
    });
  }

  /**
   * Revokes every outstanding token of one purpose for one user.
   *
   * Called before issuing a replacement (which the partial unique index also
   * enforces) and after a successful password reset, so an older link cannot be
   * redeemed later.
   */
  async revokeActive(
    client: PrismaLike,
    input: { userId: string; purpose: AuthTokenPurpose },
  ): Promise<number> {
    const result = await client.authToken.updateMany({
      where: {
        userId: input.userId,
        purpose: input.purpose,
        consumedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });

    return result.count;
  }

  /**
   * Atomically consumes a token.
   *
   * The `WHERE` clause is the whole security control: matching digest, matching
   * purpose, unconsumed, unrevoked and unexpired. Zero rows updated means the
   * token was unusable, and the follow-up read classifies *why* so the client
   * gets an accurate message without learning anything about other accounts.
   */
  async consume(
    client: PrismaLike,
    input: { tokenHash: string; purpose: AuthTokenPurpose },
  ): Promise<ConsumeOutcome> {
    const rows = await client.$queryRaw<{ id: string; userId: string }[]>`
      UPDATE "AuthToken"
      SET "consumedAt" = now()
      WHERE "tokenHash" = ${input.tokenHash}
        AND "purpose"::text = ${input.purpose}
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NULL
        AND "expiresAt" > now()
      RETURNING "id", "userId"
    `;

    const consumed = rows[0];

    if (consumed) {
      return { status: "CONSUMED", tokenId: consumed.id, userId: consumed.userId };
    }

    const existing = await client.authToken.findUnique({
      where: { tokenHash: input.tokenHash },
      select: { purpose: true, consumedAt: true, revokedAt: true, expiresAt: true },
    });

    if (!existing) {
      return { status: "INVALID" };
    }

    if (existing.purpose !== input.purpose) {
      return { status: "WRONG_PURPOSE" };
    }

    if (existing.consumedAt !== null) {
      return { status: "ALREADY_CONSUMED" };
    }

    if (existing.revokedAt !== null) {
      return { status: "REVOKED" };
    }

    // The only remaining explanation for losing the race: the token expired
    // between the UPDATE's `now()` and this read, or another request consumed it
    // after the UPDATE ran. Reporting EXPIRED is the honest answer for both.
    return { status: "EXPIRED" };
  }
}
