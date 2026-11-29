import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAiConfig } from "../src/common/ai-config.ts";

const validEnv = {
  NODE_ENV: "development",
  AI_GATEWAY_BASE_URL: "http://127.0.0.1:20129/v1",
  AI_GATEWAY_API_KEY: "test-key-not-real",
  AI_TUTOR_MODEL: "learnpassport-tutor",
};

test("accepts valid local AI gateway configuration", () => {
  const config = resolveAiConfig(validEnv);

  assert.equal(config.gatewayBaseUrl, validEnv.AI_GATEWAY_BASE_URL);
  assert.equal(config.gatewayApiKey, validEnv.AI_GATEWAY_API_KEY);
  assert.equal(config.tutorModel, validEnv.AI_TUTOR_MODEL);
});

test("rejects missing gateway URL", () => {
  assert.throws(
    () => resolveAiConfig({ ...validEnv, AI_GATEWAY_BASE_URL: "" }),
    /AI_GATEWAY_BASE_URL is required/,
  );
});

test("rejects missing API key", () => {
  assert.throws(
    () => resolveAiConfig({ ...validEnv, AI_GATEWAY_API_KEY: "" }),
    /AI_GATEWAY_API_KEY is required/,
  );
});

test("rejects missing tutor model", () => {
  assert.throws(
    () => resolveAiConfig({ ...validEnv, AI_TUTOR_MODEL: "" }),
    /AI_TUTOR_MODEL is required/,
  );
});

test("rejects invalid gateway URL", () => {
  assert.throws(
    () => resolveAiConfig({ ...validEnv, AI_GATEWAY_BASE_URL: "not-a-url" }),
    /must be a valid URL/,
  );
});

test("rejects insecure remote HTTP gateway", () => {
  assert.throws(
    () => resolveAiConfig({
      ...validEnv,
      AI_GATEWAY_BASE_URL: "http://example.com/v1",
    }),
    /must use HTTPS/,
  );
});

test("rejects localhost HTTP gateway in production", () => {
  assert.throws(
    () => resolveAiConfig({
      ...validEnv,
      NODE_ENV: "production",
    }),
    /must use HTTPS/,
  );
});

test("accepts HTTPS gateway in production", () => {
  const config = resolveAiConfig({
    ...validEnv,
    NODE_ENV: "production",
    AI_GATEWAY_BASE_URL: "https://ai.example.com/v1",
  });

  assert.equal(config.gatewayBaseUrl, "https://ai.example.com/v1");
});

test("rejects embedded URL credentials", () => {
  assert.throws(
    () => resolveAiConfig({
      ...validEnv,
      AI_GATEWAY_BASE_URL: "https://user:password@ai.example.com/v1",
    }),
    /must not contain credentials/,
  );
});

test("removes trailing slash from gateway URL", () => {
  const config = resolveAiConfig({
    ...validEnv,
    AI_GATEWAY_BASE_URL: "http://127.0.0.1:20129/v1/",
  });

  assert.equal(config.gatewayBaseUrl, "http://127.0.0.1:20129/v1");
});
