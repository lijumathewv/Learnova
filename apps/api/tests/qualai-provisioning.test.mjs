import test from "node:test";
import assert from "node:assert/strict";
import { QualaiProvisioningService } from "../src/ai/qualai-provisioning.service.ts";

test("provisioning worker rejects missing QualAI configuration without an HTTP call", async () => {
  const original = {
    baseUrl: process.env.QUALAI_BASE_URL,
    apiKey: process.env.QUALAI_AI_SERVICE_API_KEY,
    productSlug: process.env.QUALAI_PRODUCT_SLUG,
  };
  delete process.env.QUALAI_BASE_URL;
  delete process.env.QUALAI_AI_SERVICE_API_KEY;
  delete process.env.QUALAI_PRODUCT_SLUG;

  const prisma = {
    qualaiStudentMapping: {
      update: async (_args) => ({ status: "RETRYABLE" }),
    },
  };
  const service = new QualaiProvisioningService(prisma, {}, {});

  await assert.rejects(
    service.provisionMapping({
      id: "mapping-1",
      studentProfileId: "11111111-1111-1111-1111-111111111111",
      externalRef: "lp-student-synthetic",
      status: "PENDING",
      retryCount: 0,
      idempotencyKey: "learnova-provision-lp-student-synthetic",
    }),
  );

  if (original.baseUrl === undefined) delete process.env.QUALAI_BASE_URL;
  else process.env.QUALAI_BASE_URL = original.baseUrl;
  if (original.apiKey === undefined) delete process.env.QUALAI_AI_SERVICE_API_KEY;
  else process.env.QUALAI_AI_SERVICE_API_KEY = original.apiKey;
  if (original.productSlug === undefined) delete process.env.QUALAI_PRODUCT_SLUG;
  else process.env.QUALAI_PRODUCT_SLUG = original.productSlug;
});
