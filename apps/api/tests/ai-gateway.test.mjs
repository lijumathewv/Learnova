import assert from "node:assert/strict";
import { afterEach, test, mock } from "node:test";
import { AiGatewayService } from "../src/ai/ai-gateway.service.ts";

const originalFetch = globalThis.fetch;
const originalEnv = {
  AI_GATEWAY_BASE_URL: process.env.AI_GATEWAY_BASE_URL,
  AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
  AI_TUTOR_MODEL: process.env.AI_TUTOR_MODEL,
};

function createService() {
  process.env.AI_GATEWAY_BASE_URL = "http://127.0.0.1:20129/v1";
  process.env.AI_GATEWAY_API_KEY = "unit-test-key";
  process.env.AI_TUTOR_MODEL = "learnpassport-tutor";
  return new AiGatewayService();
}

const request = {
  messages: [{ role: "user", content: "Hello" }],
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  mock.reset();
});

test("returns a successful AI response and token usage", async () => {
  const service = createService();

  globalThis.fetch = mock.fn(async (url, options) => {
    assert.equal(url, "http://127.0.0.1:20129/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer unit-test-key");

    const body = JSON.parse(options.body);
    assert.equal(body.model, "learnpassport-tutor");

    return new Response(JSON.stringify({
      model: "gemini-3.1-flash-lite",
      choices: [{
        index: 0,
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: "Hello student!",
          reasoning_content: "Internal reasoning",
        },
      }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
      },
    }), { status: 200 });
  });

  const result = await service.complete(request);

  assert.equal(result.content, "Hello student!");
  assert.equal(result.model, "gemini-3.1-flash-lite");
  assert.deepEqual(result.usage, {
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
  });
  assert.equal("reasoning_content" in result, false);
});

test("rejects empty messages before calling gateway", async () => {
  const service = createService();
  const fetchMock = mock.fn();
  globalThis.fetch = fetchMock;

  await assert.rejects(
    service.complete({ messages: [] }),
    /valid, non-empty messages/,
  );

  assert.equal(fetchMock.mock.callCount(), 0);
});

test("handles gateway HTTP failures safely", async () => {
  const service = createService();

  globalThis.fetch = mock.fn(async () =>
    new Response("Provider secret error", { status: 503 }),
  );

  await assert.rejects(
    service.complete(request),
    /AI tutor is temporarily unavailable/,
  );
});

test("rejects malformed gateway responses", async () => {
  const service = createService();

  globalThis.fetch = mock.fn(async () =>
    new Response(JSON.stringify({ choices: [] }), { status: 200 }),
  );

  await assert.rejects(
    service.complete(request),
    /AI tutor is temporarily unavailable/,
  );
});

test("rejects invalid token usage without exposing it", async () => {
  const service = createService();

  globalThis.fetch = mock.fn(async () =>
    new Response(JSON.stringify({
      model: "gemini-3.1-flash-lite",
      choices: [{
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content: "Hello" },
      }],
      usage: {
        prompt_tokens: -1,
        completion_tokens: 5,
        total_tokens: 4,
      },
    }), { status: 200 }),
  );

  const result = await service.complete(request);
  assert.equal(result.usage, null);
});

test("handles an aborted gateway request", async () => {
  const service = createService();

  globalThis.fetch = mock.fn(async (_url, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });

      // Simulate a request that has already been aborted.
      options.signal.dispatchEvent(new Event("abort"));
    }),
  );

  await assert.rejects(
    service.complete(request),
    /AI tutor is temporarily unavailable/,
  );
});
