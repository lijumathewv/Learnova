import { Global, Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";

/** Exposes one Prisma client to every feature module. */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
