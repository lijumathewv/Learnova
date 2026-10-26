import { Module } from "@nestjs/common";
import { AccessTokenGuard } from "./access-token.guard";
import { AuthAuditService } from "./auth-audit.service";
import { AuthConfigService } from "./auth-config.service";
import { AuthCookieService } from "./auth-cookie.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { AuthUserService } from "./auth-user.service";
import { AuthController } from "./auth.controller";
import { LoginService } from "./login.service";
import { LogoutService } from "./logout.service";
import { PasswordService } from "./password.service";
import { RefreshService } from "./refresh.service";
import { RegistrationAuditService } from "./registration-audit.service";
import { RegistrationController } from "./registration.controller";
import { RegistrationIdempotencyService } from "./registration-idempotency.service";
import { RegistrationRateLimitService } from "./registration-rate-limit.service";
import { RegistrationService } from "./registration.service";
import { SessionRepositoryService } from "./session-repository.service";

/**
 * Identity feature module: registration (Phase 4.2.2) and authentication
 * (Phase 4.2.3).
 *
 * `PrismaService` comes from the global `PrismaModule`. The throttle services
 * own their Redis clients, so nothing here needs an extra import. Guards are
 * exported so a future protected module can reuse `AccessTokenGuard` instead of
 * re-implementing session checks.
 */
@Module({
  controllers: [RegistrationController, AuthController],
  providers: [
    AuthConfigService,
    PasswordService,
    AuthAuditService,
    AuthUserService,
    AuthCookieService,
    AuthRateLimitService,
    SessionRepositoryService,
    RegistrationRateLimitService,
    RegistrationAuditService,
    RegistrationIdempotencyService,
    RegistrationService,
    LoginService,
    RefreshService,
    LogoutService,
    AccessTokenGuard,
  ],
  exports: [AccessTokenGuard, AuthUserService, SessionRepositoryService, AuthConfigService],
})
export class AuthModule {}

