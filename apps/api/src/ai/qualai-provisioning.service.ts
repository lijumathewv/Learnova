import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { AuthorizationContextService } from "../authorization/authorization-context.service";
import type { AuthorizationRequest } from "../authorization/authorization-context";
import { ResourceAuthorizationService } from "../authorization/resource-authorization.service";
import { PrismaService } from "../prisma/prisma.service";
import { randomUUID } from "node:crypto";

@Injectable()
export class QualaiProvisioningService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(ResourceAuthorizationService)
    private readonly resources: ResourceAuthorizationService,
  ) {}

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

    const baseUrl = process.env.QUALAI_BASE_URL?.trim();
    const apiKey = process.env.QUALAI_AI_SERVICE_API_KEY?.trim();
    const productSlug = process.env.QUALAI_PRODUCT_SLUG?.trim();
    if (!baseUrl || !apiKey || !productSlug) {
      await this.prisma.qualaiStudentMapping.update({
        where: { id: mapping.id },
        data: { status: "RETRYABLE", retryCount: { increment: 1 } },
      });
      throw new ServiceUnavailableException(
        "QualAI provisioning is temporarily unavailable.",
      );
    }

    const student = await this.prisma.studentProfile.findUnique({
      where: { id: studentProfileId },
      include: { user: { select: { displayName: true } } },
    });
    const name =
      student?.user.displayName?.trim() ||
      `Synthetic Learnova student ${studentProfileId.slice(0, 8)}`;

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
      await this.prisma.qualaiStudentMapping.update({
        where: { id: mapping.id },
        data: {
          status: "COMPLETED",
          qualaiOrganizationId: body.organization_id,
          qualaiWalletId: body.wallet?.wallet_id ?? null,
          retryCount: 0,
          lastError: null,
          nextRetryAt: null,
        },
      });
      return this.status(request);
    } catch {
      await this.prisma.qualaiStudentMapping.update({
        where: { id: mapping.id },
        data: {
          status: "RETRYABLE",
          retryCount: { increment: 1 },
          nextRetryAt: new Date(Date.now() + 60_000),
          lastError: "QualAI provisioning failed",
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
