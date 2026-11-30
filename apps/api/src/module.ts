import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { AiModule } from "./ai/ai.module";
import { AuthModule } from "./auth/auth.module";
import { CsrfOriginGuard } from "./auth/csrf-origin.guard";
import { AuthorizationModule } from "./authorization/authorization.module";
import { ApiErrorFilter } from "./common/api-error.filter";
import { RequestContextMiddleware } from "./common/request-context.middleware";
import { HealthModule } from "./health/health.module";
import { PrismaModule } from "./prisma/prisma.module";
import { PaymentModule } from "./payment/payment.module";

/**
 * Application root.
 *
 * `ApiErrorFilter` is registered as `APP_FILTER` so it also catches failures
 * raised outside a controller (middleware, guards, body parsing) and renders the
 * single `{ code, message, requestId }` envelope.
 *
 * `CsrfOriginGuard` is a global guard (Phase 4.2.3): every state-changing request
 * passes the Origin allowlist and, when it is cookie-authenticated, the CSRF
 * double submit. Registering it here means a new mutation route cannot opt out by
 * forgetting a decorator.
 */
@Module({
  imports: [
    PrismaModule,
    HealthModule,
    AuthModule,
    AuthorizationModule,
    AiModule,
    PaymentModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: ApiErrorFilter },
    { provide: APP_GUARD, useClass: CsrfOriginGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Every route needs a request id and the resolved client IP: the throttle
    // and the audit trail must agree on the same address.
    consumer.apply(RequestContextMiddleware).forRoutes("*");
  }
}


