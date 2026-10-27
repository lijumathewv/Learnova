import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_CSRF_HEADER_NAME,
  AUTH_REFRESH_COOKIE_NAME,
} from "@learnpassport/contracts";
import { AuthConfigService } from "./auth/auth-config.service";
import { resolveEmailConfig } from "./common/email-config";
import { loadEnvironmentFile } from "./common/env-file";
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
 *
 * Configuration precedence: the process environment always wins. A local `.env`
 * is read only to fill variables the process does not define, and only outside
 * `NODE_ENV=production`/`test` (see `common/env-file.ts`).
 */
async function bootstrap(): Promise<void> {
  const bootstrapLogger = new Logger("Bootstrap");
  const envFile = loadEnvironmentFile();

  if (envFile) {
    // Path and counts only: values may contain secrets. `appliedKeys` is empty
    // when every variable the file defines was already set - Prisma Client reads
    // `.env` at import time, so `DATABASE_URL` and friends normally arrive that
    // way before this call.
    bootstrapLogger.log(
      envFile.appliedKeys.length > 0
        ? `Loaded ${envFile.appliedKeys.length} variable(s) from ${envFile.path}`
        : `Read ${envFile.path} (every variable it defines was already set)`,
    );
  }

  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix("api/v1");

  // Express stamps every response with `X-Powered-By: Express`. Nothing consumes
  // it and it only helps an attacker fingerprint the stack, so it is disabled
  // before the first request. CORS, CSRF and the error envelope are unaffected.
  const httpInstance = app.getHttpAdapter().getInstance() as {
    disable?: (setting: string) => void;
  };

  httpInstance.disable?.("x-powered-by");

  // Resolved once here as well as in the providers: an invalid value must stop
  // the process before the first request, not during one.
  const authConfig = app.get(AuthConfigService).config;
  const allowedOrigins = new Set(authConfig.allowedOrigins);
  // Email configuration is validated before the first request too: a production
  // deployment must not start with the no-send transport or an insecure link base.
  const emailConfig = resolveEmailConfig();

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
      `${authConfig.allowedOrigins.length} allowed origin(s), ` +
      `email transport ${emailConfig.transport}, outbox worker ` +
      `${emailConfig.outbox.workerEnabled ? "on" : "off"})`,
  );
}

bootstrap().catch((error: unknown) => {
  // Start-up failures include invalid configuration (weak Argon2id values, a
  // missing REDIS_URL, a missing or weak AUTH_ACCESS_TOKEN_SECRET, a missing
  // production AUDIT_IP_HASH_SECRET) that must stop the process rather than
  // degrade silently.
  console.error(error);
  process.exit(1);
});


