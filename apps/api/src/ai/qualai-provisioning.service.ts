import { Inject, Injectable, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from "@nestjs/common";
import { AuthorizationContextService } from "../authorization/authorization-context.service";
import type { AuthorizationRequest } from "../authorization/authorization-context";
import { ResourceAuthorizationService } from "../authorization/resource-authorization.service";
import { PrismaService } from "../prisma/prisma.service";
import { randomUUID } from "node:crypto";

@Injectable()
export class QualaiProvisioningService implements OnModuleInit, OnModuleDestroy {
  private provisioningTimer: ReturnType<typeof setInterval> | null = null;
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(ResourceAuthorizationService)
    private readonly resources: ResourceAuthorizationService,
  ) {}

  onModuleInit(): void {
    if (process.env.QUALAI_PROVISIONING_WORKER_ENABLED?.trim().toLowerCase() !== "true") {
      return;
    }
    setTimeout(() => {
      void this.provisionPendingMappings().catch(() => undefined);
    }, 1_000);
    this.provisioningTimer = setInterval(() => {
      void this.provisionPendingMappings().catch(() => undefined);
    }, 30_000);
  }

  onModuleDestroy(): void {
    if (this.provisioningTimer) clearInterval(this.provisioningTimer);
  }

  async status(request: AuthorizationRequest): Promise<unknown> {
    const studentProfileId = await this.studentProfileId(request);
    const mapping = await this.prisma.qualaiStudentMapping.findUnique({
      where: { studentProfileId },
    });
    return {
      status: mapping?.status ?? "PENDING",
      externalRef: mapping?.externalRef ?? null,
      organizationId: mapping?.qualaiOrganizationId ?? null,
      walletId: mapping?.qualaiWalletId ?? null,
      retryCount: mapping?.retryCount ?? 0,
      nextRetryAt: mapping?.nextRetryAt?.toISOString() ?? null,
      lastError: null,
    };
  }

  async provision(request: AuthorizationRequest): Promise<unknown> {
    const studentProfileId = await this.studentProfileId(request);
    let mapping = await this.prisma.qualaiStudentMapping.findUnique({
      where: { studentProfileId },
    });

    if (mapping?.status === "COMPLETED") {
      return this.status(request);
    }

    if (!mapping) {
      const externalRef = `lp-student-${randomUUID()}`;
      mapping = await this.prisma.qualaiStudentMapping.create({
        data: {
          studentProfileId,
          externalRef,
          idempotencyKey: `learnova-provision-${externalRef}`,
          status: "PENDING",
        },
      });
    }

    return this.provisionMapping(mapping);
  }

  async provisionPendingMappings(): Promise<{ attempted: number; completed: number }> {
    const now = new Date();
    const mappings = await this.prisma.qualaiStudentMapping.findMany({
      where: {
        status: { in: ["PENDING", "RETRYABLE"] },
        OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
        studentProfile: { user: { status: "ACTIVE" } },
      },
      take: 10,
      include: { studentProfile: { include: { user: true } } },
      orderBy: { createdAt: "asc" },
    });

    let attempted = 0;
    let completed = 0;
    for (const mapping of mappings) {
      attempted++;
      const result = await this.provisionMapping(mapping);
      if (typeof result === "object" && result !== null &&
          "status" in result && result.status === "COMPLETED") {
        completed++;
      }
    }
    return { attempted, completed };
  }

  private async provisionMapping(mapping: {
    id: string;
    studentProfileId: string;
    externalRef: string;
    status: string;
    retryCount: number;
    idempotencyKey: string;
  }): Promise<unknown> {

    const baseUrl = process.env.QUALAI_BASE_URL?.trim();
    const apiKey = process.env.QUALAI_AI_SERVICE_API_KEY?.trim();
    const productSlug = process.env.QUALAI_PRODUCT_SLUG?.trim();
    if (!baseUrl || !apiKey || !productSlug) {
      const nextRetryCount = mapping.retryCount + 1;
      await this.prisma.qualaiStudentMapping.update({
        where: { id: mapping.id },
        data: {
          status: nextRetryCount >= 10 ? "REVIEW_REQUIRED" : "RETRYABLE",
          retryCount: nextRetryCount,
          nextRetryAt: nextRetryCount >= 10 ? null : new Date(Date.now() + 60_000),
          lastError: nextRetryCount >= 10
            ? "Provisioning retry budget exhausted"
            : "QualAI provisioning configuration unavailable",
        },
      });
      throw new ServiceUnavailableException(
        "QualAI provisioning is temporarily unavailable.",
      );
    }

    if (mapping.retryCount >= 10) {
      await this.prisma.qualaiStudentMapping.update({
        where: { id: mapping.id },
        data: { status: "REVIEW_REQUIRED", lastError: "Provisioning retry budget exhausted" },
      });
      return {
        status: "REVIEW_REQUIRED",
        externalRef: mapping.externalRef,
        organizationId: null,
        walletId: null,
        retryCount: mapping.retryCount,
        nextRetryAt: null,
        lastError: "Provisioning retry budget exhausted",
      };
    }
    const name = `Synthetic Learnova student ${mapping.studentProfileId.slice(0, 8)}`;

    await this.prisma.qualaiStudentMapping.update({
      where: { id: mapping.id },
      data: { status: "PROCESSING" },
    });

    try {
      const response = await fetch(
        `${baseUrl.replace(/\/+$/, "")}/api/v1/customers/register`,
        {
          method: "POST",
          headers: {
            "X-QualAI-Key": apiKey,
            "Idempotency-Key": mapping.idempotencyKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            external_ref: mapping.externalRef,
            name,
          }),
        },
      );
      if (!response.ok) {
        throw new Error("QualAI provisioning request failed");
      }
      const body = await response.json() as {
        organization_id?: string;
        wallet?: { wallet_id?: string };
      };
      if (!body.organization_id) {
        throw new Error("QualAI provisioning response omitted organization");
      }
      if (!body.wallet?.wallet_id) {
        throw new Error("QualAI provisioning response omitted wallet");
      }
      await this.prisma.qualaiStudentMapping.update({
        where: { id: mapping.id },
        data: {
          status: "COMPLETED",
          qualaiOrganizationId: body.organization_id,
          qualaiWalletId: body.wallet.wallet_id,
          retryCount: 0,
          lastError: null,
          nextRetryAt: null,
        },
      });
      const completed = await this.prisma.qualaiStudentMapping.findUnique({
        where: { id: mapping.id },
      });
      return {
        status: completed?.status ?? "COMPLETED",
        externalRef: completed?.externalRef ?? mapping.externalRef,
        organizationId: completed?.qualaiOrganizationId ?? null,
        walletId: completed?.qualaiWalletId ?? null,
        retryCount: completed?.retryCount ?? 0,
        nextRetryAt: completed?.nextRetryAt?.toISOString() ?? null,
        lastError: null,
      };
    } catch {
      const nextRetryCount = mapping.retryCount + 1;
      await this.prisma.qualaiStudentMapping.update({
        where: { id: mapping.id },
        data: {
          status: nextRetryCount >= 10 ? "REVIEW_REQUIRED" : "RETRYABLE",
          retryCount: nextRetryCount,
          nextRetryAt: nextRetryCount >= 10 ? null : new Date(Date.now() + 60_000),
          lastError: nextRetryCount >= 10
            ? "Provisioning retry budget exhausted"
            : "QualAI provisioning failed",
        },
      });
      throw new ServiceUnavailableException(
        "QualAI provisioning is temporarily unavailable.",
      );
    }
  }

  private async studentProfileId(request: AuthorizationRequest): Promise<string> {
    await this.context.resolve(request);
    const profile = await this.resources.requireStudentProfile(
      request,
      "students.me.read",
    );
    return profile.id;
  }
}
