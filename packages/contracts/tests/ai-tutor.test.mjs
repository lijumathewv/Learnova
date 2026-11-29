import test from "node:test";
import assert from "node:assert/strict";

import contracts from "../.test-build/index.js";

const {
  AI_TUTOR_MAX_MESSAGE_CHARS,
  parseAiTutorChatRequest,
  serializeAiTutorChatResponse,
} = contracts;

const CONVERSATION_ID = "3f6c0b1e-2a4d-4c8b-9a11-6d0f7c2e9b31";

test("accepts a message-only request and trims the message", () => {
  const result = parseAiTutorChatRequest({ message: "  Explain fractions  " });

  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { message: "Explain fractions" });
});

test("accepts a conversation id that is a UUID", () => {
  const result = parseAiTutorChatRequest({
    message: "What is a numerator?",
    conversationId: CONVERSATION_ID,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    message: "What is a numerator?",
    conversationId: CONVERSATION_ID,
  });
});

test("rejects a body that is not an object", () => {
  for (const input of [undefined, null, "hello", 42, ["message"]]) {
    const result = parseAiTutorChatRequest(input);

    assert.equal(result.ok, false);
    assert.deepEqual(result.errors, [{ field: "body", message: "Send a JSON object." }]);
  }
});

test("rejects a missing, empty or non-string message", () => {
  for (const message of [undefined, "", "   ", 12, null]) {
    const result = parseAiTutorChatRequest({ message });

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.errors.map((issue) => issue.field),
      ["message"],
    );
  }
});

test("rejects a message longer than the hard bound", () => {
  const result = parseAiTutorChatRequest({
    message: "a".repeat(AI_TUTOR_MAX_MESSAGE_CHARS + 1),
  });

  assert.equal(result.ok, false);
  assert.equal(result.errors[0].field, "message");
  assert.ok(result.errors[0].message.includes(String(AI_TUTOR_MAX_MESSAGE_CHARS)));
});

test("rejects fields a client may not set", () => {
  const result = parseAiTutorChatRequest({
    message: "Hello",
    studentProfileId: CONVERSATION_ID,
    role: "assistant",
    credits: { creditsCharged: 0 },
  });

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.errors.map((issue) => issue.field).sort(),
    ["credits", "role", "studentProfileId"],
  );
});

test("rejects a conversation id that is not a UUID", () => {
  for (const conversationId of ["abc", 7, "", "3f6c0b1e-2a4d-4c8b-9a11"]) {
    const result = parseAiTutorChatRequest({ message: "Hello", conversationId });

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.errors.map((issue) => issue.field),
      ["conversationId"],
    );
  }
});

test("reports every invalid field in one response", () => {
  const result = parseAiTutorChatRequest({ message: "", conversationId: "nope", extra: true });

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.errors.map((issue) => issue.field).sort(),
    ["conversationId", "extra", "message"],
  );
});

test("serializes the committed response with null credits while billing is off", () => {
  const response = serializeAiTutorChatResponse({
    conversationId: CONVERSATION_ID,
    messageId: "9b2f7c1a-4d3e-4a5b-8c6d-1e2f3a4b5c6d",
    reply: "A numerator is the top number of a fraction.",
    usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
    credits: null,
  });

  assert.deepEqual(response, {
    conversationId: CONVERSATION_ID,
    messageId: "9b2f7c1a-4d3e-4a5b-8c6d-1e2f3a4b5c6d",
    reply: "A numerator is the top number of a fraction.",
    usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
    credits: null,
  });
});

test("keeps usage null when the provider reports no token counts", () => {
  const response = serializeAiTutorChatResponse({
    conversationId: CONVERSATION_ID,
    messageId: "9b2f7c1a-4d3e-4a5b-8c6d-1e2f3a4b5c6d",
    reply: "Sure.",
    usage: null,
    credits: null,
  });

  assert.equal(response.usage, null);
  assert.equal(response.credits, null);
});
