import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_CSRF_HEADER_NAME,
  AUTH_REFRESH_COOKIE_NAME,
} from "@learnpassport/contracts";
import { AuthConfigService } from "./auth/auth-config.service";
import { AppModule } from "./module";

/**
 * Boots the API.
 *
 * The global prefix is applied once here, so controller paths stay identical to
 * the `AUTH_ROUTES` registry entries (`auth/register/student` ->
 * `/api/v1/auth/register/student`).
 *
 * CORS uses an exact origin allowlist with credentials enabled. A wildcard (or
 * echoing whatever origin asked) would let any site read authenticated
 * responses, so an unknown origin receives no `Access-Control-Allow-Origin`
 * header and the browser blocks it.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix("api/v1");

  // Resolved once here as well as in the providers: an invalid value must stop
  // the process before the first request, not during one.
  const authConfig = app.get(AuthConfigService).config;
  const allowedOrigins = new Set(authConfig.allowedOrigins);

  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      if (!origin) {
        // No Origin header: a non-browser client. Nothing to authorise, and no
        // CORS header is needed.
        callback(null, false);
        return;
      }

      callback(null, allowedOrigins.has(origin.toLowerCase()));
    },
    credentials: true,
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "content-type",
      "authorization",
      "idempotency-key",
      "x-request-id",
      AUTH_CSRF_HEADER_NAME,
      "x-device-label",
    ],
    exposedHeaders: ["x-request-id", "retry-after"],
    maxAge: 600,
  });

  // Runs onModuleDestroy, so the Prisma pool and the Redis clients close on
  // SIGTERM instead of keeping the process alive.
  app.enableShutdownHooks();

  const port = Number(process.env.API_PORT ?? 4000);

  await app.listen(port);

  new Logger("Bootstrap").log(
    `LearnPassport API listening on http://localhost:${port}/api/v1 ` +
      `(access cookie ${AUTH_ACCESS_COOKIE_NAME}, refresh cookie ${AUTH_REFRESH_COOKIE_NAME}, ` +
      `access ttl ${authConfig.accessToken.ttlSeconds}s, session ttl ${authConfig.sessionTtlSeconds}s, ` +
      `${authConfig.allowedOrigins.length} allowed origin(s))`,
  );
}

bootstrap().catch((error: unknown) => {
  // Start-up failures include invalid configuration (weak Argon2id values, a
  // missing REDIS_URL, a missing or weak AUTH_ACCESS_TOKEN_SECRET) that must stop
  // the process rather than degrade silently.
  console.error(error);
  process.exit(1);
});


