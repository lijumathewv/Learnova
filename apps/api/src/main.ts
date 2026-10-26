import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./module";

/**
 * Boots the API.
 *
 * The global prefix is applied once here, so controller paths stay identical to
 * the `AUTH_ROUTES` registry entries (`auth/register/student` ->
 * `/api/v1/auth/register/student`).
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix("api/v1");
  app.enableCors({ origin: [/^http:\/\/localhost:\d+$/] });

  // Runs onModuleDestroy, so the Prisma pool and the Redis client close on
  // SIGTERM instead of keeping the process alive.
  app.enableShutdownHooks();

  const port = Number(process.env.API_PORT ?? 4000);

  await app.listen(port);

  new Logger("Bootstrap").log(
    `LearnPassport API listening on http://localhost:${port}/api/v1`,
  );
}

bootstrap().catch((error: unknown) => {
  // Start-up failures include invalid configuration (weak Argon2id values, a
  // missing REDIS_URL) that must stop the process rather than degrade silently.
  console.error(error);
  process.exit(1);
});

