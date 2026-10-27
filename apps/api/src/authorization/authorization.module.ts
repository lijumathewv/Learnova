import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "./account-eligibility.guard";
import { AdminAuditController } from "./admin-audit.controller";
import { AdminAuditService } from "./admin-audit.service";
import { AuthorizationAuditService } from "./authorization-audit.service";
import { AuthorizationContextService } from "./authorization-context.service";
import { GuardianService } from "./guardian.service";
import { ParentGuardianController } from "./parent-guardian.controller";
import { PermissionsGuard } from "./permissions.guard";
import { ProfileService } from "./profile.service";
import { ResourceAuthorizationService } from "./resource-authorization.service";
import { RolesGuard } from "./roles.guard";
import { StudentProfileController } from "./student-profile.controller";
import { TeacherProfileController } from "./teacher-profile.controller";

/**
 * Authorization feature module (Phase 4.2.5).
 *
 * Owns the four protected controllers, the three guards that make up the pipeline
 * after authentication, the context and audit services they depend on, and the
 * application services that perform the resource-level check.
 *
 * `AuthModule` is imported for `AccessTokenGuard` and the append-only
 * `AuthAuditService`, so the authorization trail is the same table as the
 * authentication trail: one place to look, one retention story. The dependency
 * direction is one-way (`AuthorizationModule` -> `AuthModule`), which is why the
 * identity module never imports this one.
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
    // Re-exported through `AuthModule`, listed here so the guards resolve inside
    // this module's injector without relying on the import's provider visibility.
    AccessTokenGuard,
  ],
  exports: [
    AuthorizationContextService,
    ResourceAuthorizationService,
    AuthorizationAuditService,
  ],
})
export class AuthorizationModule {}
