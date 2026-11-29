import { AI_TUTOR_MAX_MESSAGE_CHARS } from "@learnpassport/contracts";
import { readInteger, type Env } from "../common/app-config";

export interface AiTutorConfig {
  /** Upper bound for one student message, in characters. */
  maxMessageChars: number;
  /** `max_tokens` passed to the gateway for the AI reply. */
  maxOutputTokens: number;
  /** Number of prior messages included as conversation context. */
  contextMessages: number;
}

/**
 * Bounded, environment-configurable AI Tutor limits.
 *
 * Every value is read once at start-up with the same "reject, never clamp"
 * rule used elsewhere in the API. The message cap cannot exceed the contract's
 * hard bound (`AI_TUTOR_MAX_MESSAGE_CHARS`), so the request parser and the
 * runtime limit can never disagree about what is too large.
 */
export function resolveAiTutorConfig(env: Env = process.env): AiTutorConfig {
  return {
    maxMessageChars: readInteger(
      env,
      "AI_TUTOR_MAX_MESSAGE_CHARS",
      4000,
      1,
      AI_TUTOR_MAX_MESSAGE_CHARS,
    ),
    maxOutputTokens: readInteger(env, "AI_TUTOR_MAX_OUTPUT_TOKENS", 1024, 1, 8192),
    contextMessages: readInteger(env, "AI_TUTOR_CONTEXT_MESSAGES", 20, 0, 100),
  };
}
