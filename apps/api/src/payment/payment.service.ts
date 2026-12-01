import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { createHmac, randomUUID } from "node:crypto";
import { AuthorizationContextService } from "../authorization/authorization-context.service";
import type { AuthorizationRequest } from "../authorization/authorization-context";
import { ResourceAuthorizationService } from "../authorization/resource-authorization.service";
import { PrismaService } from "../prisma/prisma.service";

interface PaymentPackage {
  code: string;
  version: number;
  name: string;
  amountMinor: number;
  currency: string;
}

function canonicalUtcVerifiedAt(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("Invalid verified payment timestamp");
  }
  const iso = date.toISOString();
  const match = /^(.+)\.([0-9]{3})Z$/.exec(iso);
  return match ? `${match[1]}.${match[2]}000Z` : iso;
}

@Injectable()
export class PaymentService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(ResourceAuthorizationService)
    private readonly resources: ResourceAuthorizationService,
  ) {}

  async packages(): Promise<{ packages: PaymentPackage[] }> {
    const raw = process.env.PAYMENT_PACKAGES_JSON?.trim();
    if (!raw) return { packages: [] };
    try {
      const parsed = JSON.parse(raw) as PaymentPackage[];
      return {
        packages: parsed.filter(
          (item) =>
            typeof item.code === "string" &&
            typeof item.version === "number" &&
            typeof item.amountMinor === "number" &&
            item.amountMinor > 0 &&
            /^[A-Z]{3}$/.test(item.currency),
        ),
      };
    } catch {
      return { packages: [] };
    }
  }

  async initiate(
    request: AuthorizationRequest,
    body: unknown,
  ): Promise<unknown> {
    const profile = await this.studentProfile(request);
    if (
      typeof body !== "object" ||
      body === null ||
      !("packageCode" in body) ||
      !("packageVersion" in body)
    ) {
      throw new Error("Invalid purchase request");
    }
    const packageCode = String(body.packageCode);
    const packageVersion = Number(body.packageVersion);
    const packageConfig = (await this.packages()).packages.find(
      (item) =>
        item.code === packageCode &&
        item.version === packageVersion,
    );
    if (!packageConfig) throw new Error("Purchase package unavailable");

    const purchaseId = randomUUID();
    const orderId = `simulated-order-${randomUUID()}`;
    const purchase = await this.prisma.learnovaPaymentPurchase.create({
      data: {
        studentProfileId: profile.id,
        packageCode: packageConfig.code,
        packageVersion: packageConfig.version,
        amountMinor: packageConfig.amountMinor,
        currency: packageConfig.currency,
        paymentProvider: "simulated",
        providerOrderId: orderId,
        qualaiPurchaseId: purchaseId,
        status: "PENDING",
      },
    });
    return {
      purchaseId: purchase.id,
      qualaiPurchaseId: purchaseId,
      providerOrderId: orderId,
      status: purchase.status,
      amountMinor: purchase.amountMinor,
      currency: purchase.currency,
    };
  }

  async confirm(
    request: AuthorizationRequest,
    purchaseId: string,
  ): Promise<unknown> {
    if (process.env.NODE_ENV === "production") {
      throw new ServiceUnavailableException(
        "Live payment confirmation is not enabled.",
      );
    }
    const profile = await this.studentProfile(request);
    const purchase = await this.prisma.learnovaPaymentPurchase.findFirst({
      where: { id: purchaseId, studentProfileId: profile.id },
    });
    if (!purchase) throw new Error("Purchase not found");
    if (purchase.status === "COMPLETED") return purchase;
    const paymentId = `simulated-payment-${randomUUID()}`;
    return this.prisma.learnovaPaymentPurchase.update({
      where: { id: purchase.id },
      data: {
        providerPaymentId: paymentId,
        status: "PAYMENT_VERIFIED",
      },
    });
  }

  async allocate(
    request: AuthorizationRequest,
    purchaseId: string,
  ): Promise<unknown> {
    const profile = await this.studentProfile(request);
    const mapping = await this.prisma.qualaiStudentMapping.findUnique({
      where: { studentProfileId: profile.id },
    });
    const purchase = await this.prisma.learnovaPaymentPurchase.findFirst({
      where: { id: purchaseId, studentProfileId: profile.id },
    });
    if (!mapping?.qualaiOrganizationId || !purchase) {
      throw new ServiceUnavailableException(
        "Payment allocation is temporarily unavailable.",
      );
    }
    if (purchase.status === "COMPLETED") return purchase;

    const baseUrl = process.env.QUALAI_BASE_URL?.trim();
    const apiKey = process.env.QUALAI_BILLING_SERVICE_API_KEY?.trim();
    const serviceToken =
      process.env.QUALAI_CREDIT_PURCHASE_SERVICE_TOKEN?.trim();
    const assertionSecret =
      process.env.QUALAI_PURCHASE_ASSERTION_SECRET?.trim();
    if (!baseUrl || !apiKey || !serviceToken || !assertionSecret) {
      await this.prisma.learnovaPaymentPurchase.update({
        where: { id: purchase.id },
        data: {
          status: "RECONCILIATION_REQUIRED",
          failureReason: "QualAI allocation configuration unavailable",
        },
      });
      throw new ServiceUnavailableException(
        "QualAI payment allocation is temporarily unavailable.",
      );
    }
    if (
      purchase.status !== "PAYMENT_VERIFIED" &&
      purchase.status !== "RECONCILIATION_REQUIRED"
    ) {
      throw new Error("Payment has not been verified");
    }

    const qualaiPurchaseId = purchase.qualaiPurchaseId ?? randomUUID();
    await this.prisma.learnovaPaymentPurchase.update({
      where: { id: purchase.id },
      data: { status: "ALLOCATION_PENDING", failureReason: null },
    });
    const payload = {
      purchase_id: qualaiPurchaseId,
      organization_external_ref: mapping.externalRef,
      package_code: purchase.packageCode,
      package_version: purchase.packageVersion,
      payment: {
        provider: "razorpay",
        environment: process.env.NODE_ENV === "production" ? "live" : "test",
        status: "captured",
        order_id: purchase.providerOrderId,
        payment_id:
          purchase.providerPaymentId ?? `simulated-payment-${randomUUID()}`,
        verified_event_id: null,
        verification_source: "checkout",
        verified_at: canonicalUtcVerifiedAt(purchase.createdAt),
        amount_minor: purchase.amountMinor,
        currency: purchase.currency,
      },
    };
    const now = Math.floor(Date.now() / 1000);
    const encodeSegment = (value: object): string =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const assertionHeader = encodeSegment({ alg: "HS256", typ: "JWT" });
    const assertionPayload = encodeSegment({
      iss: "itineraryops-backend",
      aud: "qualai-credit-purchase",
      iat: now,
      exp: now + 180,
      jti: randomUUID(),
      idempotency_key: `purchase:${qualaiPurchaseId}`,
      data: payload,
    });
    const signingInput = `${assertionHeader}.${assertionPayload}`;
    const assertionSignature = createHmac("sha256", assertionSecret)
      .update(signingInput)
      .digest("base64url");
    const assertion = `${signingInput}.${assertionSignature}`;

    const response = await fetch(
      `${baseUrl.replace(/\/+$/, "")}/api/v2/credits/purchases`,
      {
        method: "POST",
        headers: {
          "X-QualAI-Key": apiKey,
          Authorization: `Bearer ${serviceToken}`,
          "X-Actor-Assertion": assertion,
          "Idempotency-Key":           `purchase:${qualaiPurchaseId}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    if (!response.ok) {
      await this.prisma.learnovaPaymentPurchase.update({
        where: { id: purchase.id },
        data: {
          status: "RECONCILIATION_REQUIRED",
          failureReason: "QualAI allocation rejected",
        },
      });
      throw new ServiceUnavailableException(
        "QualAI payment allocation is temporarily unavailable.",
      );
    }
    const allocated = await response.json() as {
      receipt_id?: string;
      transaction_id?: string;
    };
    return this.prisma.learnovaPaymentPurchase.update({
      where: { id: purchase.id },
      data: {
        status: "COMPLETED",
        qualaiPurchaseId,
        qualaiReceiptId: allocated.receipt_id ?? null,
        qualaiTransactionId: allocated.transaction_id ?? null,
        failureReason: null,
      },
    });
  }

  private async studentProfile(
    request: AuthorizationRequest,
  ): Promise<{ id: string }> {
    await this.context.resolve(request);
    return this.resources.requireStudentProfile(
      request,
      "students.me.read",
    );
  }
}
