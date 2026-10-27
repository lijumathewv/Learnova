import { Inject, Injectable } from "@nestjs/common";
import {
  AUTHORIZATION_AUDIT_ACTION,
  type AuthorizationDenialReason,
  type GuardianConsentPurpose,
  type Permission,
  type Role,
} from "@learnpassport/contracts";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { resolveRequestContext } from "../common/request-context";
import { AuthAuditService } from "../auth/auth-audit.service";
import type { AuthorizationActor, AuthorizationRequest } from "./authorization-context";

export interface AuthorizationDenialEvent {
  request: AuthorizationRequest;
  actor: AuthorizationActor;
  reason: AuthorizationDenialReason;
  /** `AUTHORIZATION_ROUTES` id of the attempted endpoint. */
  routeId?: string | null;
  /** First role that would have satisfied the requirement. */
  requiredRole?: Role;
  requiredPermission?: Permission;
  /** Consent purpose the guardian action needed. */
  consentPurpose?: GuardianConsentPurpose;
}

/**
 * Writes `AUTHORIZATION_DENIED` rows for security-sensitive denials.
 *
 * Only three classes of denial reach this service, as documented on the enum:
 * an administrator-only action, a cross-account resource attempt and a
 * consent-gated guardian request. An ordinary role mismatch on a self-service
 * route is *not* recorded, so a user who keeps calling the wrong endpoint cannot
 * turn the append-only table into a write amplification target.
 *
 * The row never carries the target resource id, the requested path, an email
 * address or an IP address: only the caller, the fixed reason code, the route
 * identifier and the (public) permission or role names.
 */
@Injectable()
export class AuthorizationAuditService {
  private readonly hops = resolveTrustedProxyConfig().hops;

  constructor(@Inject(AuthAuditService) private readonly audit: AuthAuditService) {}

  async recordDenied(event: AuthorizationDenialEvent): Promise<void> {
    const { requestId, clientIp } = resolveRequestContext(event.request, this.hops);

    await this.audit.recordBestEffort({
      action: AUTHORIZATION_AUDIT_ACTION,
      requestId,
      clientIp,
      actorUserId: event.actor.userId,
      subjectUserId: event.actor.userId,
      clientType: event.request.auth?.clientType,
      reason: event.reason,
      routeId: event.routeId ?? undefined,
      metadata: {
        denialReason: event.reason,
        ...(event.requiredRole ? { requiredRole: event.requiredRole } : {}),
        ...(event.requiredPermission
          ? { requiredPermission: event.requiredPermission }
          : {}),
        ...(event.consentPurpose ? { consentPurpose: event.consentPurpose } : {}),
      },
    });
  }
}
