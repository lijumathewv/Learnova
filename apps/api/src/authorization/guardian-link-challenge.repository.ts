import { Inject, Injectable } from "@nestjs/common";
import {
  GUARDIAN_LINK_CHALLENGE_BYTES,
  GUARDIAN_LINK_CHALLENGE_PATTERN,
} from "@learnpassport/contracts";
import type { Prisma } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Invitation secrets and their single-use claim (Phase 4.2.5.1).
 *
 * The secret is 32 random bytes (256 bits) base64url encoded. Only the SHA-256 hex
 * digest is stored (`challengeHash`, enforced by a migration CHECK), so a database
 * read cannot be replayed as an invitation, and the digest must stay cheap to
 * recompute on every redemption attempt - a password hash would only add latency
 * against a 256-bit random input.
 *
 * Redemption is a single conditional `UPDATE`, the same pattern the refresh-token
 * and email-token repositories use: exactly one of several concurrent requests can
 * move the row out of `PENDING`, a replay finds it `CONSUMED`, and expiry is
 * evaluated by the *database* clock so two API instances cannot disagree.
 *
 * Every write here runs inside the caller's transaction so the relationship and the
 * consumed request commit together or not at all.
 */

/** A Prisma client or an interactive transaction client. */
type PrismaLike = PrismaService | Prisma.TransactionClient;

export const GUARDIAN_CHALLENGE_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export function createGuardianChallenge(): string {
  return randomBytes(GUARDIAN_LINK_CHALLENGE_BYTES).toString("base64url");
}

export function digestGuardianChallenge(challenge: string): string {
  return createHash("sha256").update(challenge).digest("hex");
}

export function isGuardianChallengeFormat(value: unknown): value is string {
  return typeof value === "string" && GUARDIAN_LINK_CHALLENGE_PATTERN.test(value);
}

export type ChallengeClaimOutcome =
  /** This request is the single winner; the caller must complete or roll back. */
  | {
      status: "CLAIMED";
      requestId: string;
      parentProfileId: string;
      /** The account that opened the invitation, so the caller can refuse a self-link. */
      requestedByUserId: string;
    }

  /** No row carries this digest: forged, mistyped or purged. */
  | { status: "INVALID" }
  | { status: "EXPIRED" }
  /** Another request (or an earlier click) already redeemed it. */
  | { status: "CONSUMED" }
  /** Cancelled, superseded, or its attempt budget is exhausted. */
  | { status: "CANCELLED" };

@Injectable()
export class GuardianLinkChallengeRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Atomically claims a secret.
   *
   * The `WHERE` clause is the whole security control: matching digest, still
   * `PENDING`, unexpired, and under its attempt budget. Zero rows updated means the
   * secret was unusable; the follow-up read classifies *why* so the student gets an
   * accurate message without learning anything about other accounts.
   */
  async claim(
    client: PrismaLike,
    input: { challengeHash: string },
  ): Promise<ChallengeClaimOutcome> {
    const rows = await client.$queryRaw<
      { id: string; parentProfileId: string; requestedByUserId: string }[]
    >`
      UPDATE "GuardianLinkRequest"
      SET "attempts" = "attempts" + 1
      WHERE "challengeHash" = ${input.challengeHash}
        AND "status" = 'PENDING'
        AND "challengeExpiresAt" > now()
        AND "attempts" < "maxAttempts"
      RETURNING "id", "parentProfileId", "requestedByUserId"
    `;

    const claimed = rows[0];

    if (claimed) {
      return {
        status: "CLAIMED",
        requestId: claimed.id,
        parentProfileId: claimed.parentProfileId,
        requestedByUserId: claimed.requestedByUserId,
      };
    }

    const existing = await client.guardianLinkRequest.findUnique({
      where: { challengeHash: input.challengeHash },
      select: { status: true, attempts: true, maxAttempts: true },
    });

    if (!existing) {
      return { status: "INVALID" };
    }

    if (existing.status === "CONSUMED") {
      return { status: "CONSUMED" };
    }

    if (existing.status === "EXPIRED") {
      return { status: "EXPIRED" };
    }

    if (existing.status === "CANCELLED" || existing.attempts >= existing.maxAttempts) {
      return { status: "CANCELLED" };
    }

    // Still PENDING and under budget, yet the UPDATE matched nothing: the database
    // clock says it expired between the statement and this read. Reporting EXPIRED
    // is the honest answer.
    return { status: "EXPIRED" };
  }

  /**
   * Marks the claimed invitation as redeemed and binds it to the relationship.
   *
   * `status = 'PENDING'` in the predicate keeps the statement safe even if it were
   * ever called without the claim's row lock; the database CHECK independently
   * rejects a CONSUMED row without a relationship.
   */
  async complete(
    client: PrismaLike,
    input: { requestId: string; relationshipId: string; consumedByUserId: string },
  ): Promise<boolean> {
    const updated = await client.guardianLinkRequest.updateMany({
      where: { id: input.requestId, status: "PENDING" },
      data: {
        status: "CONSUMED",
        consumedAt: new Date(),
        consumedByUserId: input.consumedByUserId,
        relationshipId: input.relationshipId,
      },
    });

    return updated.count === 1;
  }

  /**
   * Expires this parent's stale invitations.
   *
   * Lazy by design: the API has no scheduler, and a stale row is harmless while it
   * is expired - the claim predicate already refuses it. Sweeping on the next
   * create keeps the one-`PENDING`-per-parent invariant from blocking a parent who
   * simply let an invitation lapse.
   */
  async expireStaleForParent(client: PrismaLike, parentProfileId: string): Promise<number> {
    const expired = await client.guardianLinkRequest.updateMany({
      where: {
        parentProfileId,
        status: "PENDING",
        challengeExpiresAt: { lte: new Date() },
      },
      data: { status: "EXPIRED" },
    });

    return expired.count;
  }

  /**
   * Cancels every live invitation this parent holds.
   *
   * Called before issuing a new secret (a superseded code must stop working) and by
   * the cancel endpoint. Returns the cancelled ids so the caller can audit them.
   */
  async cancelPendingForParent(
    client: PrismaLike,
    parentProfileId: string,
  ): Promise<string[]> {
    const rows = await client.guardianLinkRequest.findMany({
      where: { parentProfileId, status: "PENDING" },
      select: { id: true },
    });

    if (rows.length === 0) {
      return [];
    }

    const ids = rows.map((row) => row.id);

    await client.guardianLinkRequest.updateMany({
      where: { id: { in: ids }, status: "PENDING" },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });

    return ids;
  }
}

