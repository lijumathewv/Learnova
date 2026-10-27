import { Inject, Injectable } from "@nestjs/common";
import {
  ADMIN_AUDIT_DEFAULT_LIMIT,
  ADMIN_AUDIT_MAX_LIMIT,
  parseAuditEventLimit,
  serializeAuditEvent,
  type AdminAuditEventListResponse,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { PrismaService } from "../prisma/prisma.service";
import type { AuthorizationRequest } from "./authorization-context";
import { requestIdOf } from "./authorization-context.service";

/**
 * Administrative audit read (Phase 4.2.5).
 *
 * Read-only by construction: the only statement this service issues is a
 * bounded, newest-first `findMany`. There is no write path, no delete path and no
 * filter that a caller controls beyond a row count, so an administrator cannot
 * rewrite history from the API.
 *
 * Eligibility and the `ADMIN` + `admin:audit:read` checks already ran in the
 * guards; this service adds the projection and the limit contract.
 */
@Injectable()
export class AdminAuditService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async listEvents(
    request: AuthorizationRequest,
    rawLimit: unknown,
  ): Promise<AdminAuditEventListResponse> {
    const parsed = parseAuditEventLimit(
      rawLimit,
      ADMIN_AUDIT_DEFAULT_LIMIT,
      ADMIN_AUDIT_MAX_LIMIT,
    );

    if (!parsed.ok) {
      throw ApiException.validation(requestIdOf(request), parsed.errors);
    }

    const events = await this.prisma.auditEvent.findMany({
      orderBy: { createdAt: "desc" },
      take: parsed.value,
      select: {
        id: true,
        action: true,
        createdAt: true,
        actorUserId: true,
        subjectUserId: true,
        resourceType: true,
        resourceId: true,
        requestId: true,
        metadata: true,
      },
    });

    return { events: events.map((event) => serializeAuditEvent(event)) };
  }
}
