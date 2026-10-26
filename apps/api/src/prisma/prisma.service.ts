import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { PrismaClient } from "@prisma/client";

/**
 * The single Prisma client for the process.
 *
 * Nest instantiates providers as singletons, so the module graph shares one
 * connection pool. Creating a client per request would exhaust PostgreSQL
 * connections; `PrismaModule` is global so no feature module constructs its own.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit(): Promise<void> {
    // Fail at startup rather than on the first registration attempt.
    await this.$connect();
    this.logger.log("Database connection established.");
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log("Database connection closed.");
  }
}
