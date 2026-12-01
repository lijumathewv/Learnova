/**
 * Public contracts for authenticated student AI Tutor conversations.
 *
 * These types define the API boundary, not authorization or billing
 * enforcement. The backend validates input, resolves student ownership and
 * enforces guardian consent. Credit accounting is not enabled: billing stays
 * disabled, so `credits` is always null and no wallet is touched.
 */

import type { ContractResult, FieldIssue } from "./errors";
import { isUuid } from "./validation";

export interface AiTutorChatRequest {
  /** Omit when starting a new conversation. */
  conversationId?: string;
  /** Student's question or learning request. */
  message: string;
}

export interface AiTutorTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AiTutorCreditUsage {
  creditsCharged: number;
  creditsRemaining: number;
}

export interface AiTutorChatResponse {
  conversationId: string;
  messageId: string;
  reply: string;
  usage: AiTutorTokenUsage | null;
  /** Null if QualAI returns no authoritative wallet projection. */
  credits: AiTutorCreditUsage | null;
}

export interface AiTutorConversationMessage {
  id: string;
  role: "USER" | "ASSISTANT";
  content: string;
  createdAt: string;
}

export interface AiTutorConversationSummary {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiTutorConversationDetail extends AiTutorConversationSummary {
  messages: AiTutorConversationMessage[];
}

/** Hard upper bound for one student message; runtime limits may be lower. */
export const AI_TUTOR_MAX_MESSAGE_CHARS = 8000;

const AI_TUTOR_ALLOWED_FIELDS = ["message", "conversationId"];

/**
 * Validation for `POST /api/v1/ai-tutor/chat`.
 *
 * The message is the only required field; `conversationId` is an optional UUID
 * that must be owned by the authenticated student (enforced by the backend, not
 * by this parser). Unknown fields are rejected so a client cannot smuggle role,
 * status, ids or billing fields through the body.
 */
export function parseAiTutorChatRequest(
  input: unknown,
): ContractResult<AiTutorChatRequest> {
  if (!isRecord(input)) {
    return { ok: false, errors: [{ field: "body", message: "Send a JSON object." }] };
  }

  const errors: FieldIssue[] = [];

  for (const field of Object.keys(input)) {
    if (!AI_TUTOR_ALLOWED_FIELDS.includes(field)) {
      errors.push({ field, message: "This field is not supported." });
    }
  }

  const message = typeof input.message === "string" ? input.message.trim() : "";

  if (message.length < 1 || message.length > AI_TUTOR_MAX_MESSAGE_CHARS) {
    errors.push({
      field: "message",
      message: `Send a message of 1-${AI_TUTOR_MAX_MESSAGE_CHARS} characters.`,
    });
  }

  let conversationId: string | undefined;

  if (input.conversationId !== undefined) {
    if (!isUuid(input.conversationId)) {
      errors.push({
        field: "conversationId",
        message: "conversationId must be a UUID.",
      });
    } else {
      conversationId = input.conversationId;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value:
      conversationId === undefined
        ? { message }
        : { message, conversationId },
  };
}

/**
 * Builds the public response from the committed database rows.
 *
 * `credits` is null until student credit billing is implemented: this endpoint
 * never reserves, charges or otherwise mutates a wallet.
 */
export function serializeAiTutorChatResponse(input: {
  conversationId: string;
  messageId: string;
  reply: string;
  usage: AiTutorTokenUsage | null;
  credits: AiTutorCreditUsage | null;
}): AiTutorChatResponse {
  return {
    conversationId: input.conversationId,
    messageId: input.messageId,
    reply: input.reply,
    usage: input.usage,
    credits: input.credits,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
