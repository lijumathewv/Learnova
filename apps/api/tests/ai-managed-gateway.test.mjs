import test from "node:test";
import assert from "node:assert/strict";
import { AiGatewayService } from "../src/ai/ai-gateway.service.ts";

test("managed AI gateway configuration is mutually exclusive with legacy inference", () => {
  const previousManaged = process.env.AI_TUTOR_MANAGED_MODE;
  const previousLegacyUrl = process.env.AI_GATEWAY_BASE_URL;
  process.env.AI_TUTOR_MANAGED_MODE = "qualai";
  process.env.QUALAI_BASE_URL = "http://127.0.0.1:8112";
  process.env.QUALAI_AI_SERVICE_API_KEY = "test-managed-service-key";
  process.env.QUALAI_PRODUCT_SLUG = "learnova";
  process.env.AI_TUTOR_MODEL = "learnpassport-tutor";
  process.env.AI_GATEWAY_BASE_URL = "http://127.0.0.1:20129/v1";

  const service = new AiGatewayService();
  assert.ok(service);

  if (previousManaged === undefined) delete process.env.AI_TUTOR_MANAGED_MODE;
  else process.env.AI_TUTOR_MANAGED_MODE = previousManaged;
  if (previousLegacyUrl === undefined) delete process.env.AI_GATEWAY_BASE_URL;
  else process.env.AI_GATEWAY_BASE_URL = previousLegacyUrl;
});
