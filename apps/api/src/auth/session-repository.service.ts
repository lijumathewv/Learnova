import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type {
  SessionClientType,
  SessionRevocationReason,
} from "@learnpassport/contracts";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Every write to `AuthSession` / `SessionRefreshToken` goes through this
 * service.
 *
 * Keeping the persistence details here means the login, refresh and logout
 * flows cannot invent their own revocation semantics, and the guard reads the
 * same record shape the writers produce.
 */

/** A Prisma client or an interactive transaction client. */
type PrismaLike = PrismaService | Prisma.TransactionClient;

export interface SessionAuthenticationRecord {
  id: string;
  userId: string;
  status: "ACTIVE" | "EXPIRED" | "REVOKED";
  clientType: SessionClientType;
  credentialVersion: number;
  createdAt: Date;
  lastActivityAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  deviceLabel: string | null;
  userAgent: string | null;
  user: {
    id: string;
    status: "PENDING_VERIFICATION" | "ACTIVE" | "SUSPENDED" | "DISABLED";
    emailVerifiedAt: Date | null;
    disabledAt: Date | null;
    credentialVersion: number | null;
    roles: { role: string }[];
  };
}

export interface CreateSessionInput {
  userId: string;
  clientType: SessionClientType;
  credentialVersion: number;
  expiresAt: Date;
  deviceLabel: string | null;
  userAgent: string | null;
  ipHash: string | null;
  createdAt: Date;
}

@Injectable()
export class SessionRepositoryService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async createSession(
    client: PrismaLike,
    input: CreateSessionInput,
  ): Promise<{ id: string; expiresAt: Date; createdAt: Date }> {
    return client.authSession.create({
      data: {
        userId: input.userId,
        clientType: input.clientType,
        credentialVersion: input.credentialVersion,
        expiresAt: input.expiresAt,
        lastActivityAt: input.createdAt,
        deviceLabel: input.deviceLabel,
        userAgent: input.userAgent,
        ipHash: input.ipHash,
      },
      select: { id: true, expiresAt: true, createdAt: true },
    });
  }

  async createRefreshToken(
    client: PrismaLike,
    input: { sessionId: string; tokenHash: string; expiresAt: Date; issuedAt: Date },
  ): Promise<{ id: string }> {
    return client.sessionRefreshToken.create({
      data: {
        sessionId: input.sessionId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        issuedAt: input.issuedAt,
      },
      select: { id: true },
    });
  }

  /**
   * Serializes concurrent rotations for one session.
   *
   * A plain read-then-write would let two requests both see an unconsumed token
   * and both insert a successor. `SELECT ... FOR UPDATE` makes the second
   * request wait until the first commits, after which it observes the consumed
   * state. The database's partial unique index is the second line of defence.
   */
  async lockSession(tx: Prisma.TransactionClient, sessionId: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "AuthSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
  }

  async findRefreshToken(tx: PrismaLike, tokenHash: string) {
    return tx.sessionRefreshToken.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        sessionId: true,
        issuedAt: true,
        expiresAt: true,
        consumedAt: true,
        revokedAt: true,
        replacedByTokenId: true,
      },
    });
  }

  /**
   * Consumes the token only if it is still usable. The count is authoritative:
   * `0` means another transaction won the rotation.
   */
  async consumeRefreshToken(
    tx: Prisma.TransactionClient,
    tokenId: string,
    consumedAt: Date,
  ): Promise<number> {
    const result = await tx.sessionRefreshToken.updateMany({
      where: { id: tokenId, consumedAt: null, revokedAt: null },
      data: { consumedAt },
    });

    return result.count;
  }

  async linkRefreshTokenSuccessor(
    tx: Prisma.TransactionClient,
    tokenId: string,
    successorId: string,
  ): Promise<void> {
    await tx.sessionRefreshToken.update({
      where: { id: tokenId },
      data: { replacedByTokenId: successorId },
    });
  }

  async loadSessionForAuthentication(
    sessionId: string,
  ): Promise<SessionAuthenticationRecord | null> {
    return this.selectSession(this.prisma, sessionId);
  }

  /**
   * The same record read inside an interactive transaction, so a rotation sees
   * the state it has locked rather than a stale committed snapshot.
   */
  async loadSessionInTransaction(
    tx: Prisma.TransactionClient,
    sessionId: string,
  ): Promise<SessionAuthenticationRecord | null> {
    return this.selectSession(tx, sessionId);
  }

  private async selectSession(
    client: PrismaLike,
    sessionId: string,
  ): Promise<SessionAuthenticationRecord | null> {
    const session = await client.authSession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        userId: true,
        status: true,
        clientType: true,
        credentialVersion: true,
        createdAt: true,
        lastActivityAt: true,
        expiresAt: true,
        revokedAt: true,
        deviceLabel: true,
        userAgent: true,
        user: {
          select: {
            id: true,
            status: true,
            emailVerifiedAt: true,
            disabledAt: true,
            credential: { select: { version: true } },
            roles: { where: { revokedAt: null }, select: { role: true } },
          },
        },
      },
    });

    if (!session) {
      return null;
    }

    return {
      id: session.id,
      userId: session.userId,
      status: session.status,
      clientType: session.clientType,
      credentialVersion: session.credentialVersion,
      createdAt: session.createdAt,
      lastActivityAt: session.lastActivityAt,
      expiresAt: session.expiresAt,
      revokedAt: session.revokedAt,
      deviceLabel: session.deviceLabel,
      userAgent: session.userAgent,
      user: {
        id: session.user.id,
        status: session.user.status,
        emailVerifiedAt: session.user.emailVerifiedAt,
        disabledAt: session.user.disabledAt,
        credentialVersion: session.user.credential?.version ?? null,
        roles: session.user.roles,
      },
    };
  }

  /** Records activity without extending the absolute session expiry. */
  async touchSession(
    sessionId: string,
    at: Date,
    client: PrismaLike = this.prisma,
  ): Promise<void> {
    await client.authSession.updateMany({
      where: { id: sessionId, status: "ACTIVE" },
      data: { lastActivityAt: at },
    });
  }

  /**
   * Revokes one session and every refresh token that belongs to it.
   *
   * Only `ACTIVE` sessions change state, so a repeat call is a no-op rather than
   * an error and cannot rewrite `revokedAt`.
   */
  async revokeSession(
    input: { sessionId: string; reason: SessionRevocationReason; at: Date },
    client: PrismaLike = this.prisma,
  ): Promise<number> {
    const revoked = await client.authSession.updateMany({
      where: { id: input.sessionId, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: input.at, revokedReason: input.reason },
    });

    await client.sessionRefreshToken.updateMany({
      where: { sessionId: input.sessionId, revokedAt: null },
      data: { revokedAt: input.at },
    });

    return revoked.count;
  }

  /** Revokes every active session of a user and their refresh tokens. */
  async revokeAllSessions(
    input: { userId: string; reason: SessionRevocationReason; at: Date },
    client: PrismaLike = this.prisma,
  ): Promise<number> {
    const active = await client.authSession.findMany({
      where: { userId: input.userId, status: "ACTIVE" },
      select: { id: true },
    });

    if (active.length === 0) {
      return 0;
    }

    const sessionIds = active.map((session) => session.id);

    const revoked = await client.authSession.updateMany({
      where: { id: { in: sessionIds }, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: input.at, revokedReason: input.reason },
    });

    await client.sessionRefreshToken.updateMany({
      where: { sessionId: { in: sessionIds }, revokedAt: null },
      data: { revokedAt: input.at },
    });

    return revoked.count;
  }

  /** Marks a session whose absolute lifetime has passed as `EXPIRED`. */
  async expireSession(
    sessionId: string,
    client: PrismaLike = this.prisma,
  ): Promise<void> {
    await client.authSession.updateMany({
      where: { id: sessionId, status: "ACTIVE" },
      data: { status: "EXPIRED" },
    });
  }
}
