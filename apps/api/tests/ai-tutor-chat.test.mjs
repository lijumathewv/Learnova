import assert from "node:assert/strict";
import { test } from "node:test";
import { AiTutorChatService } from "../src/ai/ai-tutor-chat.service.ts";

const STUDENT_PROFILE_ID = "5f1c8a72-9b3d-4e60-8a41-2c7d9e0b3f58";
const CONVERSATION_ID = "3f6c0b1e-2a4d-4c8b-9a11-6d0f7c2e9b31";
const NEW_CONVERSATION_ID = "7a1d9c44-5b2e-4f6a-8c3d-0e1f2a3b4c5d";
const REQUEST_ID = "req-ai-tutor-0001";
const IDEMPOTENCY_KEY = "ai-tutor-idempotency-0001";

const actor = {
  userId: "0c6f5a44-1d2b-4c3e-9f80-1a2b3c4d5e6f",
  accountStatus: "ACTIVE",
  emailVerified: true,
  roles: ["STUDENT"],
  permissions: ["student:ai:use"],
};

const profile = {
  id: STUDENT_PROFILE_ID,
  grade: 7,
  preferredLanguage: "en",
  updatedAt: new Date("2026-10-01T00:00:00.000Z"),
};

const completion = {
  content: "A numerator is the top number of a fraction.",
  model: "gemini-test",
  finishReason: "stop",
  usage: { promptTokens: 11, completionTokens: 5, totalTokens: 16 },
};

/** Request stub: only the fields the service and its helpers read. */
function createRequest(headers = {}) {
  return {
    requestId: REQUEST_ID,
    headers: { "idempotency-key": IDEMPOTENCY_KEY, ...headers },
  };
}

/**
 * Builds the service with hand-written collaborators.
 *
 * The unit under test is the application service: ownership, consent,
 * idempotency and persistence. Prisma, the gateway and the ledger are replaced
 * so the checks run without a database, Redis or a live model provider.
 */
function createHarness(options = {}) {
  const calls = {
    conversationLookups: [],
    conversationUpdates: [],
    conversations: [],
    messages: [],
    usages: [],
    historyQueries: [],
    consentQueries: [],
    gateway: [],
    reserves: [],
    completed: [],
    released: [],
    transactions: 0,
    routeIds: [],
  };

  const messageIds = ["msg-user-1", "msg-assistant-1"];
  const prisma = {
    aiTutorConversation: {
      findFirst: async ({ where }) => {
        calls.conversationLookups.push(where);

        return options.conversation ?? null;
      },
      create: async ({ data }) => {
        calls.conversations.push(data);

        return { id: NEW_CONVERSATION_ID };
      },
      update: async ({ where, data }) => {
        calls.conversationUpdates.push({ where, data });

        return { id: where.id };
      },
    },
    aiTutorMessage: {
      findMany: async (query) => {
        calls.historyQueries.push(query);

        return options.history ?? [];
      },
      create: async ({ data }) => {
        calls.messages.push(data);

        return { id: messageIds.shift() ?? "msg-extra" };
      },
    },
    aiTutorUsage: {
      create: async ({ data }) => {
        calls.usages.push(data);

        return { id: "usage-1" };
      },
    },
    guardianConsentRecord: {
      findFirst: async (query) => {
        calls.consentQueries.push(query);

        return options.consent === undefined ? { id: "consent-1" } : options.consent;
      },
    },
    qualaiStudentMapping: {
      findUnique: async () => null,
    },
    $transaction: async (run) => {
      calls.transactions += 1;

      return run(prisma);
    },
  };

  const idempotency = {
    fingerprint: (scope, fields) => `fingerprint:${scope}:${JSON.stringify(fields)}`,
    reserve: async (input) => {
      calls.reserves.push(input);

      return options.reservation ?? { status: "RESERVED", recordId: "reservation-1" };
    },
    completeInTransaction: async (tx, recordId, status, body) => {
      calls.completed.push({ recordId, status, body });
    },
    release: async (recordId) => {
      calls.released.push(recordId);
    },
  };

  const gateway = {
    complete: async (request) => {
      calls.gateway.push(request);

      if (options.gatewayError) {
        throw new Error("upstream provider failure with internal detail");
      }

      return completion;
    },
  };

  const service = new AiTutorChatService(
    prisma,
    { resolve: async () => actor },
    {
      requireStudentProfile: async (request, routeId) => {
        calls.routeIds.push(routeId);

        return profile;
      },
    },
    gateway,
    idempotency,
  );

  return { service, calls };
}

test("answers a new conversation and records usage with no credit charge", async () => {
  const { service, calls } = createHarness();

  const response = await service.chat({ message: "Explain fractions" }, createRequest());

  assert.deepEqual(response, {
    conversationId: NEW_CONVERSATION_ID,
    messageId: "msg-assistant-1",
    reply: completion.content,
    usage: completion.usage,
    credits: null,
  });

  assert.deepEqual(calls.routeIds, ["ai-tutor.chat.create"]);
  assert.equal(calls.transactions, 1);
  assert.deepEqual(calls.conversations, [{ studentProfileId: STUDENT_PROFILE_ID }]);
  assert.deepEqual(calls.conversationUpdates, []);
  assert.deepEqual(
    calls.messages.map((message) => [message.role, message.content]),
    [
      ["USER", "Explain fractions"],
      ["ASSISTANT", completion.content],
    ],
  );

  const usage = calls.usages[0];

  assert.equal(usage.status, "COMPLETED");
  assert.equal(usage.creditsCharged, 0);
  assert.equal(usage.totalTokens, 16);
  assert.equal(usage.studentProfileId, STUDENT_PROFILE_ID);

  // The gateway sees the tutor prompt plus exactly the new message.
  const [sent] = calls.gateway;

  assert.equal(sent.messages[0].role, "system");
  assert.equal(sent.messages.at(-1).content, "Explain fractions");
  assert.equal(sent.maxTokens, 1024);

  // The response and the idempotency row commit together.
  assert.equal(calls.completed.length, 1);
  assert.equal(calls.completed[0].status, 200);
  assert.equal(calls.completed[0].body.messageId, "msg-assistant-1");
  assert.deepEqual(calls.released, []);
});

test("reuses an owned conversation and includes bounded history in order", async () => {
  const { service, calls } = createHarness({
    conversation: { id: CONVERSATION_ID },
    history: [
      { role: "ASSISTANT", content: "Which fraction do you mean?" },
      { role: "USER", content: "Three quarters" },
    ],
  });

  const response = await service.chat(
    { message: "Is it bigger than a half?", conversationId: CONVERSATION_ID },
    createRequest(),
  );

  assert.equal(response.conversationId, CONVERSATION_ID);
  assert.deepEqual(calls.conversationLookups, [
    { id: CONVERSATION_ID, studentProfileId: STUDENT_PROFILE_ID },
  ]);
  assert.deepEqual(calls.conversations, []);
  assert.equal(calls.conversationUpdates.length, 1);
  assert.equal(calls.conversationUpdates[0].where.id, CONVERSATION_ID);
  assert.equal(calls.historyQueries[0].take, 20);
  // `createdAt` ties inside one turn, so `role` must be the SQL tiebreaker.
  assert.deepEqual(calls.historyQueries[0].orderBy, [
    { createdAt: "desc" },
    { role: "desc" },
  ]);

  const sent = calls.gateway[0].messages;

  assert.equal(sent[0].role, "system");
  assert.deepEqual(
    sent.slice(1).map((message) => [message.role, message.content]),
    [
      ["user", "Three quarters"],
      ["assistant", "Which fraction do you mean?"],
      ["user", "Is it bigger than a half?"],
    ],
  );
});

test("refuses a conversation owned by another student without calling the gateway", async () => {
  const { service, calls } = createHarness({ conversation: null });

  await assert.rejects(
    () => service.chat({ message: "Hello", conversationId: CONVERSATION_ID }, createRequest()),
    (error) => {
      assert.equal(error.getStatus(), 404);
      assert.equal(error.body.code, "NOT_FOUND");
      assert.equal(JSON.stringify(error.body).includes(STUDENT_PROFILE_ID), false);

      return true;
    },
  );

  assert.deepEqual(calls.gateway, []);
  assert.equal(calls.transactions, 0);
  assert.deepEqual(calls.released, ["reservation-1"]);
});

test("refuses a student without AI tutoring consent before reserving a key", async () => {
  const { service, calls } = createHarness({ consent: null });

  await assert.rejects(
    () => service.chat({ message: "Hello" }, createRequest()),
    (error) => {
      assert.equal(error.getStatus(), 403);
      assert.equal(error.body.code, "FORBIDDEN");

      return true;
    },
  );

  assert.equal(calls.consentQueries[0].where.purpose, "AI_TUTORING");
  assert.equal(calls.consentQueries[0].where.status, "GRANTED");
  assert.deepEqual(calls.gateway, []);
  assert.deepEqual(calls.reserves, []);
  assert.deepEqual(calls.released, []);
});

test("replays the stored response for a repeated idempotency key", async () => {
  const stored = {
    conversationId: NEW_CONVERSATION_ID,
    messageId: "msg-assistant-1",
    reply: completion.content,
    usage: completion.usage,
    credits: null,
  };

  const { service, calls } = createHarness({
    reservation: { status: "REPLAY", responseStatus: 200, responseBody: stored },
  });

  const response = await service.chat({ message: "Explain fractions" }, createRequest());

  assert.deepEqual(response, stored);
  assert.deepEqual(calls.gateway, []);
  assert.deepEqual(calls.messages, []);
  assert.deepEqual(calls.released, []);
});

test("answers 409 when the key was already used for a different payload", async () => {
  const { service, calls } = createHarness({ reservation: { status: "REUSED" } });

  await assert.rejects(
    () => service.chat({ message: "Explain fractions" }, createRequest()),
    (error) => {
      assert.equal(error.getStatus(), 409);

      return true;
    },
  );

  assert.deepEqual(calls.gateway, []);
});

test("answers 503 and releases the reservation when the gateway fails", async () => {
  const { service, calls } = createHarness({ gatewayError: true });

  await assert.rejects(
    () => service.chat({ message: "Explain fractions" }, createRequest()),
    (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.body?.code, "SERVICE_UNAVAILABLE");
      // Provider detail must never reach the student.
      assert.equal(error.body.message.includes("upstream"), false);

      return true;
    },
  );

  assert.equal(calls.transactions, 0);
  assert.deepEqual(calls.messages, []);
  assert.deepEqual(calls.released, ["reservation-1"]);
});

test("rejects an invalid conversation id and a malformed idempotency key", async () => {
  const { service, calls } = createHarness();

  await assert.rejects(
    () => service.chat({ message: "Hello", conversationId: "not-a-uuid" }, createRequest()),
    (error) => {
      assert.equal(error.getStatus(), 400);
      assert.equal(error.body.code, "VALIDATION_FAILED");

      return true;
    },
  );

  await assert.rejects(
    () => service.chat({ message: "Hello" }, createRequest({ "idempotency-key": "short" })),
    (error) => {
      assert.equal(error.getStatus(), 400);

      return true;
    },
  );

  assert.deepEqual(calls.gateway, []);
  assert.deepEqual(calls.reserves, []);
});

test("enforces the runtime message limit below the contract bound", async () => {
  const previous = process.env.AI_TUTOR_MAX_MESSAGE_CHARS;

  process.env.AI_TUTOR_MAX_MESSAGE_CHARS = "50";

  try {
    const { service, calls } = createHarness();

    await assert.rejects(
      () => service.chat({ message: "a".repeat(60) }, createRequest()),
      (error) => {
        assert.equal(error.getStatus(), 400);
        assert.ok(JSON.stringify(error.body).includes("50"));

        return true;
      },
    );

    assert.deepEqual(calls.gateway, []);
  } finally {
    if (previous === undefined) {
      delete process.env.AI_TUTOR_MAX_MESSAGE_CHARS;
    } else {
      process.env.AI_TUTOR_MAX_MESSAGE_CHARS = previous;
    }
  }
});
