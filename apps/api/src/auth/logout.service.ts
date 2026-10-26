import { Inject, Injectable } from "@nestjs/common";
import {
  parseLogoutRequest,
  type LogoutResponse,
  type SessionClientType,
  type SessionRevocationReason,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { resolveRequestContext, type RequestLike } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import { AuthAuditService } from "./auth-audit.service";
import type { AuthenticatedContext } from "./authenticated-request";
import { SessionRepositoryService } from "./session-repository.service";

export interface LogoutResult {
  status: number;
  body: LogoutResponse;
  clientType: SessionClientType;
}

/**
 * Sign-out.
 *
 * `/auth/logout` revokes the caller's current session (or every session when the
 * body asks for `allDevices: true`, which the contract already allowed);
 * `/auth/logout-all` always revokes every session. Both revoke the refresh tokens
 * of the affected sessions in the same transaction as the audit row, so a
 * revoked session cannot be refreshed afterwards.
 *
 * The guard only lets an active session reach this service, so a second logout
 * call answers 401 rather than pretending the session still existed.
 */
@Injectable()
export class LogoutService {
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthAuditService) private readonly audit: AuthAuditService,
    @Inject(SessionRepositoryService)
    private readonly sessions: SessionRepositoryService,
  ) {}

  async logout(input: {
    auth: AuthenticatedContext;
    body: unknown;
    request: RequestLike;
    /** Set by `/auth/logout-all`, which takes no body at all. */
    allDevices: boolean;
  }): Promise<LogoutResult> {
    const { requestId, clientIp } = resolveRequestContext(input.request, this.hops);
    const allDevices = input.allDevices || this.readAllDevices(input.body, requestId);
    const reason: SessionRevocationReason = allDevices
      ? "LOGOUT_ALL_DEVICES"
      : "USER_LOGOUT";
    const now = new Date();

    const revokedSessions = await this.prisma.$transaction(async (tx) => {
      const count = allDevices
        ? await this.sessions.revokeAllSessions(
            { userId: input.auth.userId, reason, at: now },
            tx,
          )
        : await this.sessions.revokeSession(
            { sessionId: input.auth.sessionId, reason, at: now },
            tx,
          );

      await this.audit.recordInTransaction(tx, {
        action: "LOGOUT_SUCCEEDED",
        subjectUserId: input.auth.userId,
        clientType: input.auth.clientType,
        requestId,
        clientIp,
        routeId: allDevices ? "auth.logout-all" : "auth.logout",
        reason,
        metadata: { allDevices, revokedSessions: count },
      });

      return count;
    });

    return {
      status: 200,
      body: { revokedSessions },
      clientType: input.auth.clientType,
    };
  }

  /**
   * `/auth/logout` accepts an optional `{ allDevices }` body. An absent body means
   * "current device only", which is the documented default.
   */
  private readAllDevices(body: unknown, requestId: string): boolean {
    if (body === undefined || body === null) {
      return false;
    }

    const parsed = parseLogoutRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(requestId, parsed.errors);
    }

    return parsed.value.allDevices;
  }
}
