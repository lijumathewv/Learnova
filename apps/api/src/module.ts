import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { AuthModule } from "./auth/auth.module";
import { ApiErrorFilter } from "./common/api-error.filter";
import { RequestContextMiddleware } from "./common/request-context.middleware";
import { HealthModule } from "./health/health.module";
import { PrismaModule } from "./prisma/prisma.module";

/**
 * Application root.
 *
 * `ApiErrorFilter` is registered as `APP_FILTER` so it also catches failures
 * raised outside a controller (middleware, guards, body parsing) and renders the
 * single `{ code, message, requestId }` envelope.
 */
@Module({
  imports: [PrismaModule, HealthModule, AuthModule],
  providers: [{ provide: APP_FILTER, useClass: ApiErrorFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Every route needs a request id and the resolved client IP: the throttle
    // and the audit trail must agree on the same address.
    consumer.apply(RequestContextMiddleware).forRoutes("*");
  }
}

