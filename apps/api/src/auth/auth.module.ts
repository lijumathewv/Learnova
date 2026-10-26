import { Module } from "@nestjs/common";
import { PasswordService } from "./password.service";
import { RegistrationAuditService } from "./registration-audit.service";
import { RegistrationController } from "./registration.controller";
import { RegistrationIdempotencyService } from "./registration-idempotency.service";
import { RegistrationRateLimitService } from "./registration-rate-limit.service";
import { RegistrationService } from "./registration.service";

/**
 * Registration feature module.
 *
 * `PrismaService` is provided by the global `PrismaModule`, and the rate-limit
 * service owns its Redis client, so nothing here needs an extra import.
 */
@Module({
  controllers: [RegistrationController],
  providers: [
    PasswordService,
    RegistrationRateLimitService,
    RegistrationAuditService,
    RegistrationIdempotencyService,
    RegistrationService,
  ],
})
export class AuthModule {}
