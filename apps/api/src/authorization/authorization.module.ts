import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "./account-eligibility.guard";
import { AdminAuditController } from "./admin-audit.controller";
import { AdminAuditService } from "./admin-audit.service";
import { AuthorizationAuditService } from "./authorization-audit.service";
import { AuthorizationContextService } from "./authorization-context.service";
import { GuardianChallengeService } from "./guardian-challenge.service";
import { GuardianConfigService } from "./guardian-config.service";
import { GuardianConsentService } from "./guardian-consent.service";
import { GuardianLinkChallengeRepository } from "./guardian-link-challenge.repository";
import { GuardianLinkController } from "./guardian-link.controller";
import { GuardianLinkService } from "./guardian-link.service";
import { GuardianRateLimitService } from "./guardian-rate-limit.service";
import { GuardianRelationshipController } from "./guardian-relationship.controller";
import { GuardianService } from "./guardian.service";
import { ParentGuardianController } from "./parent-guardian.controller";
import { PermissionsGuard } from "./permissions.guard";
import { ProfileService } from "./profile.service";
import { ResourceAuthorizationService } from "./resource-authorization.service";
import { RolesGuard } from "./roles.guard";
import { StudentProfileController } from "./student-profile.controller";
import { TeacherProfileController } from "./teacher-profile.controller";

/**
 * Authorization feature module (Phase 4.2.5 and 4.2.5.1).
 *
 * Owns the protected controllers, the three guards that make up the pipeline after
 * authentication, the context and audit services they depend on, and the application
 * services that perform the resource-level check.
 *
 * Phase 4.2.5.1 adds the guardian-link lifecycle to the same module on purpose: the
 * invitation, challenge, consent and revocation services all make their decisions
 * through `ResourceAuthorizationService` and `AuthorizationContextService`, and
 * splitting them into a second module would duplicate the guard chain or create a
 * circular import between the two.
 *
 * `AuthModule` is imported for `AccessTokenGuard`, the append-only `AuthAuditService`
 * and the route-agnostic idempotency ledger, so the authorization trail is the same
 * table as the authentication trail: one place to look, one retention story. The
 * dependency direction is one-way (`AuthorizationModule` -> `AuthModule`), which is
 * why the identity module never imports this one.
 *
 * `PrismaService` arrives from the global `PrismaModule`.
 */
@Module({
  imports: [AuthModule],
  controllers: [
    StudentProfileController,
    ParentGuardianController,
    TeacherProfileController,
    AdminAuditController,
    GuardianLinkController,
    GuardianRelationshipController,
  ],
  providers: [
    AuthorizationContextService,
    AuthorizationAuditService,
    ResourceAuthorizationService,
    AccountEligibilityGuard,
    RolesGuard,
    PermissionsGuard,
    ProfileService,
    GuardianService,
    AdminAuditService,
    GuardianConfigService,
    GuardianRateLimitService,
    GuardianLinkChallengeRepository,
    GuardianLinkService,
    GuardianChallengeService,
    GuardianConsentService,
    // Re-exported through `AuthModule`, listed here so the guards resolve inside
    // this module's injector without relying on the import's provider visibility.
    AccessTokenGuard,
  ],
  exports: [
    // Phase 4.3: the AI Tutor module reuses the same guard pipeline instead of
    // re-implementing session, role and permission checks.
    AccountEligibilityGuard,
    RolesGuard,
    PermissionsGuard,
    AuthorizationContextService,
    ResourceAuthorizationService,
    AuthorizationAuditService,
  ],
})
export class AuthorizationModule {}
