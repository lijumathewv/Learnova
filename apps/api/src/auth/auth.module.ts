import { Module } from "@nestjs/common";
import { EmailModule } from "../email/email.module";
import { AccessTokenGuard } from "./access-token.guard";
import { AccountEmailService } from "./account-email.service";
import { AccountLifecycleController } from "./account-lifecycle.controller";
import { AuthAuditService } from "./auth-audit.service";
import { AuthConfigService } from "./auth-config.service";
import { AuthCookieService } from "./auth-cookie.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { AuthTokenRepository } from "./auth-token.repository";
import { AuthUserService } from "./auth-user.service";
import { AuthController } from "./auth.controller";
import { LoginService } from "./login.service";
import { LogoutService } from "./logout.service";
import { PasswordRecoveryService } from "./password-recovery.service";
import { PasswordService } from "./password.service";
import { RefreshService } from "./refresh.service";
import { RegistrationAuditService } from "./registration-audit.service";
import { RegistrationController } from "./registration.controller";
import { RegistrationIdempotencyService } from "./registration-idempotency.service";
import { RegistrationRateLimitService } from "./registration-rate-limit.service";
import { RegistrationService } from "./registration.service";
import { SessionRepositoryService } from "./session-repository.service";
import { VerificationService } from "./verification.service";

/**
 * Identity feature module: registration (Phase 4.2.2), authentication
 * (Phase 4.2.3) and email verification plus password recovery (Phase 4.2.4).
 *
 * `PrismaService` comes from the global `PrismaModule`. The throttle services own
 * their Redis clients, so nothing here needs an extra import. `EmailModule`
 * supplies the outbox and the mail transport: this module decides *who* is mailed
 * and *why*, the email module decides *how*. That direction is one-way, which is
 * why the email module never imports this one.
 *
 * Guards are exported so a future protected module can reuse `AccessTokenGuard`
 * instead of re-implementing session checks.
 */
@Module({
  imports: [EmailModule],
  controllers: [RegistrationController, AuthController, AccountLifecycleController],
  providers: [
    AuthConfigService,
    PasswordService,
    AuthAuditService,
    AuthUserService,
    AuthCookieService,
    AuthRateLimitService,
    SessionRepositoryService,
    AuthTokenRepository,
    AccountEmailService,
    RegistrationRateLimitService,
    RegistrationAuditService,
    RegistrationIdempotencyService,
    RegistrationService,
    LoginService,
    RefreshService,
    LogoutService,
    VerificationService,
    PasswordRecoveryService,
    AccessTokenGuard,
  ],
  exports: [
    AccessTokenGuard,
    AuthUserService,
    SessionRepositoryService,
    AuthConfigService,
    // Phase 4.2.5: the authorization layer records denials in the same
    // append-only trail, so the audit service is shared instead of duplicated.
    AuthAuditService,
    // Phase 4.2.5.1: the durable idempotency ledger is route-agnostic - it is keyed
    // by (scope, key) and knows nothing about registration - so the guardian
    // challenge redemption reuses it instead of adding a second mechanism.
    RegistrationIdempotencyService,
  ],
})
export class AuthModule {}


